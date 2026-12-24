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
    private var currentCatalog: CarPlayBibleCatalog?
    private var endObserver: NSObjectProtocol?
    private var timeObserver: Any?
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
        guard let player else { return }
        player.pause()
        removeObservers(from: player)
        player.replaceCurrentItem(with: nil)
        self.player = nil
        items = []
        index = 0
        currentCatalog = nil
        wasPlayingWhenInterrupted = false
        for entry in commandTargets {
            entry.command.removeTarget(entry.target)
        }
        commandTargets = []
    }

    /// Phone calls and navigation prompts.
    private func handleInterruption(_ type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
        guard isActive else { return }
        switch type {
        case .began:
            wasPlayingWhenInterrupted = isPlaying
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

    func play(items: [CarPlayBibleCatalog.QueueItem], startIndex: Int, catalog: CarPlayBibleCatalog) {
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
        activePlayer.play()
        isPlaying = true
        updateNowPlaying(isPlaying: true)
    }

    func play() {
        guard isActive else { return }
        configureAudioSession()
        isPlaying = true
        player?.play()
        updateNowPlaying(isPlaying: true)
    }

    func pause() {
        guard isActive else { return }
        isPlaying = false
        wasPlayingWhenInterrupted = false
        player?.pause()
        updateNowPlaying(isPlaying: false)
    }

    func togglePlayPause() {
        guard let player else { return }
        if player.rate > 0 {
            pause()
        } else {
            play()
        }
    }

    func nextChapter() {
        guard let catalog = currentCatalog, index + 1 < items.count else { return }
        play(items: items, startIndex: index + 1, catalog: catalog)
    }

    private func chapterEnded() {
        if let ended = currentItem, ended.plan != nil {
            currentCatalog?.writeHeard(ended)
            onPlanProgress?()
        }
        guard index + 1 < items.count else {
            isPlaying = false
            updateNowPlaying(isPlaying: false)
            return
        }
        nextChapter()
    }

    func previousChapter() {
        guard let catalog = currentCatalog, index > 0 else { return }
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
                self?.player?.seek(to: target)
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

        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 1, preferredTimescale: 2),
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.updateNowPlaying(isPlaying: (self.player?.rate ?? 0) > 0)
            }
        }
    }

    private func removeObservers(from player: AVPlayer) {
        if let endObserver {
            NotificationCenter.default.removeObserver(endObserver)
            self.endObserver = nil
        }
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
