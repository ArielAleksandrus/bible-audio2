import AVFoundation
import Foundation
import MediaPlayer

/// Native AVPlayer-backed playback controller used when the user starts a chapter
/// from CarPlay (including cold launches while the phone screen is locked).
/// Updates `MPNowPlayingInfoCenter` and `MPRemoteCommandCenter` so CarPlay's
/// `CPNowPlayingTemplate`, lock screen, and steering-wheel controls stay in sync.
@MainActor
final class CarPlayPlaybackManager {
    static let shared = CarPlayPlaybackManager()

    private var player: AVPlayer?
    private var items: [CarPlayBibleCatalog.QueueItem] = []
    private var index = 0
    private var currentItem: CarPlayBibleCatalog.QueueItem? {
        items.indices.contains(index) ? items[index] : nil
    }
    /// A plan's chapter was heard to its end: the lists on screen are out of date.
    var onPlanProgress: (() -> Void)?
    /// "Continue" on the Home tab is out of date.
    var onLastChanged: (() -> Void)?
    private var currentCatalog: CarPlayBibleCatalog?
    private var endObserver: NSObjectProtocol?
    private var failureObserver: NSObjectProtocol?
    private var statusObserver: NSKeyValueObservation?
    private var timeObserver: Any?
    /// How often the position is saved while playing (CAR_LAST_EVERY_MS in car-last.ts).
    private static let saveLastEvery: TimeInterval = 10
    private var lastSavedAt = Date.distantPast
    private var lastSavedItem = ""
    /// Where the current chapter must start, until it is loaded and can be moved there.
    private var startAt: Double = 0
    /// Chapters in a row that could not be played; as on Android, it gives up after a few.
    private var failuresInARow = 0
    private static let maxFailuresInARow = 3
    private var commandTargets: [(command: MPRemoteCommand, target: Any)] = []
    private var wasPlayingWhenInterrupted = false

    /// The app's own player (the playlist plugin) and this one are two players in
    /// one process, so each tells the other when it takes over the audio. The
    /// plugin's half is added by scripts/patch-playlist-plugin.mjs.
    private static let carPlayWillPlay = Notification.Name("live.nlabs.bible.carPlayWillPlay")
    private static let appWillPlay = Notification.Name("live.nlabs.bible.appWillPlay")

    private init() {
        let center = NotificationCenter.default
        center.addObserver(forName: Self.appWillPlay, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.handOverToApp() }
        }
        center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
                .flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            let options = AVAudioSession.InterruptionOptions(
                rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            )
            MainActor.assumeIsolated {
                self?.handleInterruption(type, shouldResume: options.contains(.shouldResume))
            }
        }
    }

    /// Stops the app's player and frees the car and lock-screen buttons from it.
    /// Runs before this player registers its own.
    private func takeOverFromApp() {
        NotificationCenter.default.post(name: Self.carPlayWillPlay, object: nil)
    }

    /// The user started something on the phone: that player owns the buttons now.
    private func handOverToApp() {
        guard let player else {
            releaseCommands()
            return
        }
        saveLast()
        player.pause()
        removeObservers(from: player)
        player.replaceCurrentItem(with: nil)
        self.player = nil
        items = []
        index = 0
        startAt = 0
        currentCatalog = nil
        wasPlayingWhenInterrupted = false
        isPlaying = false
        releaseCommands()
    }

    private func releaseCommands() {
        for entry in commandTargets {
            entry.command.removeTarget(entry.target)
        }
        commandTargets = []
    }

    /// CarPlay connected: with nothing playing, the car's play button goes on from the last
    /// chapter heard. Whoever already has something in the player keeps the buttons.
    func carConnected() {
        guard !isActive, Self.nothingInAnyPlayer else { return }
        registerRemoteCommandsIfNeeded()
    }

    /// CarPlay disconnected without anything played here: the buttons are nobody's again.
    func carDisconnected() {
        if !isActive { releaseCommands() }
    }

    private static var nothingInAnyPlayer: Bool {
        MPNowPlayingInfoCenter.default().nowPlayingInfo?.isEmpty ?? true
    }

    /// Goes on from the last chapter heard, in its plan or book, at the same point.
    @discardableResult
    func resumeLast() -> Bool {
        let catalog = CarPlayBibleCatalog.load()
        guard let queue = catalog.resumeQueue() else { return false }
        play(queue, catalog: catalog)
        return true
    }

    /// Phone calls and navigation prompts.
    private func handleInterruption(_ type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
        guard isActive else { return }
        switch type {
        case .began:
            wasPlayingWhenInterrupted = isPlaying
            saveLast()
            isPlaying = false
            updateNowPlaying(isPlaying: false)
        case .ended:
            if wasPlayingWhenInterrupted && shouldResume {
                play()
            }
            wasPlayingWhenInterrupted = false
        default:
            break
        }
    }

    /// What the user asked for. The player's own rate is already 0 by the time
    /// an interruption is announced.
    private var isPlaying = false

    var isActive: Bool {
        player != nil && currentItem != nil
    }

    func play(_ queue: CarPlayBibleCatalog.Queue, catalog: CarPlayBibleCatalog) {
        failuresInARow = 0
        play(items: queue.items, startIndex: queue.start, catalog: catalog, seconds: queue.seconds)
    }

    private func play(
        items: [CarPlayBibleCatalog.QueueItem],
        startIndex: Int,
        catalog: CarPlayBibleCatalog,
        seconds: Double = 0
    ) {
        guard items.indices.contains(startIndex),
              let url = catalog.audioURL(for: items[startIndex].book, chapter: items[startIndex].chapter) else {
            return
        }

        takeOverFromApp()
        configureAudioSession()
        registerRemoteCommandsIfNeeded()

        self.items = items
        index = startIndex
        currentCatalog = catalog

        let item = AVPlayerItem(url: url)
        if let existing = player {
            removeObservers(from: existing)
            existing.replaceCurrentItem(with: item)
        } else {
            player = AVPlayer(playerItem: item)
        }

        guard let activePlayer = player else { return }
        attachObservers(to: activePlayer, item: item)
        startAt = seconds
        // With a point to start from, it plays once loaded and moved there (chapterReady).
        if seconds <= 0 { activePlayer.play() }
        isPlaying = true
        updateNowPlaying(isPlaying: true)
        saveLast(seconds: seconds)
    }

    func play() {
        guard isActive else {
            if Self.nothingInAnyPlayer { resumeLast() }
            return
        }
        if player?.currentItem?.status == .failed, let catalog = currentCatalog {
            // It could not be played before (no connection): try it again.
            failuresInARow = 0
            play(items: items, startIndex: index, catalog: catalog, seconds: position)
            return
        }
        configureAudioSession()
        isPlaying = true
        if startAt <= 0 { player?.play() }
        updateNowPlaying(isPlaying: true)
    }

    /// Moved by hand on the car's or the phone's screen.
    private func seek(to target: CMTime) {
        if startAt > 0 {
            // Still loading: it will start there.
            startAt = max(0.1, CMTimeGetSeconds(target))
        } else {
            player?.seek(to: target)
        }
    }

    private func chapterReady() {
        failuresInARow = 0
        guard startAt > 0, let player else { return }
        let target = CMTime(seconds: startAt, preferredTimescale: 600)
        startAt = 0
        player.seek(to: target)
        if isPlaying { player.play() }
        updateNowPlaying(isPlaying: isPlaying)
    }

    func pause() {
        guard isActive else { return }
        saveLast()
        isPlaying = false
        wasPlayingWhenInterrupted = false
        player?.pause()
        updateNowPlaying(isPlaying: false)
    }

    func togglePlayPause() {
        if let player, player.rate > 0 {
            pause()
        } else {
            play()
        }
    }

    func nextChapter() {
        guard let catalog = currentCatalog, index + 1 < items.count else { return }
        failuresInARow = 0
        play(items: items, startIndex: index + 1, catalog: catalog)
    }

    private func chapterEnded() {
        if let ended = currentItem, ended.plan != nil {
            currentCatalog?.writeHeard(ended)
            onPlanProgress?()
        }
        guard index + 1 < items.count else {
            // From the beginning next time, not from its last second.
            saveLast(seconds: 0)
            isPlaying = false
            updateNowPlaying(isPlaying: false)
            return
        }
        nextChapter()
    }

    /// The chapter can't be played, or stopped halfway: usually one that isn't downloaded, with
    /// no connection. Goes on to the next one that can, as Android Auto does. The one left
    /// behind is not marked as heard in its plan.
    private func chapterFailed(_ item: AVPlayerItem, error: Error?) {
        guard let catalog = currentCatalog, item === player?.currentItem else { return }
        failuresInARow += 1
        let offline = Self.isConnectionError(error ?? item.error)
        guard isPlaying, failuresInARow <= Self.maxFailuresInARow,
              let next = catalog.nextPlayable(after: index, in: items, offline: offline) else {
            isPlaying = false
            player?.pause()
            updateNowPlaying(isPlaying: false)
            return
        }
        play(items: items, startIndex: next, catalog: catalog)
    }

    /// AVFoundation wraps the network's error in its own.
    private static func isConnectionError(_ error: Error?) -> Bool {
        var current = error as NSError?
        while let found = current {
            if found.domain == NSURLErrorDomain { return true }
            current = found.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }

    /// Where the current chapter is or, until it is loaded, where it will start.
    private var position: Double {
        if startAt > 0 { return startAt }
        let seconds = player.map { CMTimeGetSeconds($0.currentTime()) } ?? 0
        return seconds.isFinite ? max(0, seconds) : 0
    }

    /// Remembers the chapter and its position, for "Continue" and the play button to go on from
    /// there after the app was closed.
    private func saveLast(seconds: Double? = nil) {
        guard let item = currentItem else { return }
        lastSavedAt = Date()
        currentCatalog?.writeLast(item, seconds: seconds ?? position)
        let key = "\(item.book.index):\(item.chapter):\(item.plan?.day ?? 0):\(item.plan?.planId ?? "")"
        guard key != lastSavedItem else { return }
        lastSavedItem = key
        onLastChanged?()
    }

    func previousChapter() {
        guard let catalog = currentCatalog, index > 0 else { return }
        failuresInARow = 0
        play(items: items, startIndex: index - 1, catalog: catalog)
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [])
        try? session.setActive(true)
    }

    private func registerRemoteCommandsIfNeeded() {
        let center = MPRemoteCommandCenter.shared()
        // The app's player turns this one off when it lets the buttons go.
        center.changePlaybackPositionCommand.isEnabled = true
        guard commandTargets.isEmpty else { return }

        func register(
            _ command: MPRemoteCommand,
            _ handler: @escaping (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus
        ) {
            command.isEnabled = true
            commandTargets.append((command, command.addTarget(handler: handler)))
        }
        register(center.playCommand) { [weak self] _ in
            Task { @MainActor in self?.play() }
            return .success
        }

        register(center.pauseCommand) { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }

        register(center.togglePlayPauseCommand) { [weak self] _ in
            Task { @MainActor in self?.togglePlayPause() }
            return .success
        }

        register(center.nextTrackCommand) { [weak self] _ in
            Task { @MainActor in self?.nextChapter() }
            return .success
        }

        register(center.previousTrackCommand) { [weak self] _ in
            Task { @MainActor in self?.previousChapter() }
            return .success
        }

        register(center.changePlaybackPositionCommand) { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let target = CMTime(seconds: posEvent.positionTime, preferredTimescale: 600)
            Task { @MainActor in
                self?.seek(to: target)
                self?.updateNowPlaying(isPlaying: (self?.player?.rate ?? 0) > 0)
            }
            return .success
        }
    }

    private func attachObservers(to player: AVPlayer, item: AVPlayerItem) {
        endObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.chapterEnded()
            }
        }

        failureObserver = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] note in
            let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            Task { @MainActor in
                self?.chapterFailed(item, error: error)
            }
        }

        statusObserver = item.observe(\.status) { [weak self] item, _ in
            Task { @MainActor in
                guard let self, item === self.player?.currentItem else { return }
                switch item.status {
                case .failed: self.chapterFailed(item, error: item.error)
                case .readyToPlay: self.chapterReady()
                default: break
                }
            }
        }

        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 1, preferredTimescale: 2),
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                let playing = (self.player?.rate ?? 0) > 0
                self.updateNowPlaying(isPlaying: playing)
                if playing, self.position > 0, Date().timeIntervalSince(self.lastSavedAt) >= Self.saveLastEvery {
                    self.saveLast()
                }
            }
        }
    }

    private func removeObservers(from player: AVPlayer) {
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
        if let failureObserver {
            NotificationCenter.default.removeObserver(failureObserver)
            self.failureObserver = nil
        }
        statusObserver?.invalidate()
        statusObserver = nil
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
            self.timeObserver = nil
        }
    }

    private func updateNowPlaying(isPlaying: Bool) {
        guard let current = currentItem else { return }
        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = "\(current.book.name) \(current.chapter)"
        info[MPMediaItemPropertyArtist] = CarPlayBibleCatalog.artistName
        info[MPMediaItemPropertyAlbumTitle] = current.plan?.title ?? current.book.name
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0

        if let playerItem = player?.currentItem {
            let elapsed = CMTimeGetSeconds(playerItem.currentTime())
            if elapsed.isFinite && elapsed >= 0 {
                info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
            }
            let duration = CMTimeGetSeconds(playerItem.duration)
            if duration.isFinite && duration > 0 {
                info[MPMediaItemPropertyPlaybackDuration] = duration
            }
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info

        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.isEnabled = index + 1 < items.count
        center.previousTrackCommand.isEnabled = index > 0
    }
}
