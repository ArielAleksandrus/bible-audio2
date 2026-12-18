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
    private var currentBook: CarPlayBibleCatalog.Book?
    private var currentChapter: Int = 1
    private var currentCatalog: CarPlayBibleCatalog?
    private var endObserver: NSObjectProtocol?
    private var timeObserver: Any?
    private var remoteCommandsRegistered = false

    private init() {}

    var isActive: Bool {
        player != nil && currentBook != nil
    }

    func play(book: CarPlayBibleCatalog.Book, chapter: Int, catalog: CarPlayBibleCatalog) {
        guard chapter >= 1, chapter <= book.chapters,
              let url = catalog.audioURL(for: book, chapter: chapter) else {
            return
        }

        configureAudioSession()
        registerRemoteCommandsIfNeeded()

        currentBook = book
        currentChapter = chapter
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
        updateNowPlaying(isPlaying: true)
    }

    func play() {
        player?.play()
        updateNowPlaying(isPlaying: true)
    }

    func pause() {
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
        guard let book = currentBook, let catalog = currentCatalog,
              currentChapter < book.chapters else { return }
        play(book: book, chapter: currentChapter + 1, catalog: catalog)
    }

    func previousChapter() {
        guard let book = currentBook, let catalog = currentCatalog,
              currentChapter > 1 else { return }
        play(book: book, chapter: currentChapter - 1, catalog: catalog)
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [])
        try? session.setActive(true)
    }

    private func registerRemoteCommandsIfNeeded() {
        guard !remoteCommandsRegistered else { return }
        remoteCommandsRegistered = true

        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.play() }
            return .success
        }

        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.pause() }
            return .success
        }

        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.togglePlayPause() }
            return .success
        }

        center.nextTrackCommand.isEnabled = true
        center.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.nextChapter() }
            return .success
        }

        center.previousTrackCommand.isEnabled = true
        center.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.previousChapter() }
            return .success
        }

        center.changePlaybackPositionCommand.isEnabled = true
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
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
                self?.nextChapter()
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
        guard let book = currentBook else { return }
        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = "\(book.name) \(currentChapter)"
        info[MPMediaItemPropertyArtist] = CarPlayBibleCatalog.artistName
        info[MPMediaItemPropertyAlbumTitle] = book.name
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0

        if let currentItem = player?.currentItem {
            let elapsed = CMTimeGetSeconds(currentItem.currentTime())
            if elapsed.isFinite && elapsed >= 0 {
                info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
            }
            let duration = CMTimeGetSeconds(currentItem.duration)
            if duration.isFinite && duration > 0 {
                info[MPMediaItemPropertyPlaybackDuration] = duration
            }
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info

        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.isEnabled = currentChapter < book.chapters
        center.previousTrackCommand.isEnabled = currentChapter > 1
    }
}
