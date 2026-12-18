#!/usr/bin/env node
/**
 * Patches @dwbn/capacitor-plugin-playlist's Media3 MediaSession callback so
 * Android Auto, Android Automotive, Bluetooth AVRCP, and legacy MediaController
 * clients receive COMMAND_PLAY_PAUSE (and skip commands) on connect.
 *
 * Root cause: Media3 1.11.1's AcceptedResultBuilder(session, controller) grants
 * only DEFAULT_UNTRUSTED_PLAYER_COMMANDS (read-only, without COMMAND_PLAY_PAUSE)
 * when controller.isTrusted() is false. Because PlaylistMediaSessionCallback only
 * granted playback commands to session.isMediaNotificationController(controller),
 * Android Auto rendered the Pause button (from the platform session state) but
 * MediaSessionLegacyStub.onPause() silently dropped the command.
 *
 * It also adds two small hooks that keep the car and the phone on one player:
 * - Android, PlaylistManager.playerObserver: tells BibleCarMediaService when
 *   the plugin's player is created and right before it is released.
 * - iOS, two notifications between the plugin's player and CarPlay's own
 *   (CarPlayPlaybackManager.swift), so one stops and lets go of the car and
 *   lock-screen buttons when the other starts.
 *
 * If a plugin update changes the code patched here, this fails loudly instead
 * of shipping an app without the fix. Idempotent: safe to run on every `npm install` / `npm ci`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serviceDir = path.join(
  rootDir,
  'node_modules/@dwbn/capacitor-plugin-playlist/android/src/main/java/org/dwbn/plugins/playlist/service'
);

const callbackPath = path.join(serviceDir, 'PlaylistMediaSessionCallback.kt');
const mediaServicePath = path.join(serviceDir, 'MediaService.kt');

function patchCallback() {
  if (!fs.existsSync(callbackPath)) {
    console.warn('[patch-playlist-plugin] PlaylistMediaSessionCallback.kt not found, skipping.');
    return;
  }
  const src = fs.readFileSync(callbackPath, 'utf8');
  if (src.includes('isAutoCompanionController(controller)')) {
    console.log('[patch-playlist-plugin] PlaylistMediaSessionCallback.kt already patched.');
    return;
  }
  const target = 'if (session.isMediaNotificationController(controller)) {';
  if (!src.includes(target)) {
    throw new Error('[patch-playlist-plugin] Unexpected PlaylistMediaSessionCallback.kt format.');
  }
  const replacement = `if (
            session.isMediaNotificationController(controller) ||
            session.isAutoCompanionController(controller) ||
            session.isAutomotiveController(controller) ||
            controller.controllerVersion == MediaSession.ControllerInfo.LEGACY_CONTROLLER_VERSION
        ) {`;
  fs.writeFileSync(callbackPath, src.replace(target, replacement), 'utf8');
  console.log('[patch-playlist-plugin] Patched PlaylistMediaSessionCallback.kt for Android Auto / legacy controllers.');
}

function patchMediaService() {
  if (!fs.existsSync(mediaServicePath)) {
    console.warn('[patch-playlist-plugin] MediaService.kt not found, skipping.');
    return;
  }
  const src = fs.readFileSync(mediaServicePath, 'utf8');
  if (src.includes('session.connectedControllers')) {
    console.log('[patch-playlist-plugin] MediaService.kt already patched.');
    return;
  }
  const target = `    fun refreshSkipAvailability() {
        val session = mediaSession ?: return
        val controller = session.mediaNotificationControllerInfo ?: return
        val retain = playlistManager.videoHandoffForegroundRetain
        val videoAttached = VideoPlayerBridge.hasActivePlayer()
        session.setAvailableCommands(
            controller,
            MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS,
            MediaNotificationPolicy.playerCommandsForMediaNotification(
                MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS,
                MediaNotificationPolicy.mediaNotificationSkipPreviousEnabled(
                    playlistManager.isPreviousAvailable,
                    retain,
                    videoAttached
                ),
                MediaNotificationPolicy.mediaNotificationSkipNextEnabled(
                    playlistManager.isNextAvailable,
                    retain,
                    videoAttached
                )
            )
        )
    }`;
  if (!src.includes(target)) {
    throw new Error('[patch-playlist-plugin] Unexpected MediaService.kt refreshSkipAvailability format.');
  }
  const replacement = `    fun refreshSkipAvailability() {
        val session = mediaSession ?: return
        val retain = playlistManager.videoHandoffForegroundRetain
        val videoAttached = VideoPlayerBridge.hasActivePlayer()
        val commands = MediaNotificationPolicy.playerCommandsForMediaNotification(
            MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS,
            MediaNotificationPolicy.mediaNotificationSkipPreviousEnabled(
                playlistManager.isPreviousAvailable,
                retain,
                videoAttached
            ),
            MediaNotificationPolicy.mediaNotificationSkipNextEnabled(
                playlistManager.isNextAvailable,
                retain,
                videoAttached
            )
        )
        val targets = buildSet {
            session.mediaNotificationControllerInfo?.let { add(it) }
            for (c in session.connectedControllers) {
                if (
                    session.isMediaNotificationController(c) ||
                    session.isAutoCompanionController(c) ||
                    session.isAutomotiveController(c) ||
                    c.controllerVersion == MediaSession.ControllerInfo.LEGACY_CONTROLLER_VERSION
                ) {
                    add(c)
                }
            }
        }
        for (controller in targets) {
            session.setAvailableCommands(
                controller,
                MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS,
                commands
            )
        }
    }`;
  fs.writeFileSync(mediaServicePath, src.replace(target, replacement), 'utf8');
  console.log('[patch-playlist-plugin] Patched MediaService.kt to refresh commands for Android Auto / legacy controllers.');
}

/** Applies [target, replacement] pairs to a file, each target exactly once. */
function patchFile(file, marker, pairs) {
  const name = path.basename(file);
  if (!fs.existsSync(file)) {
    console.warn(`[patch-playlist-plugin] ${name} not found, skipping.`);
    return;
  }
  let src = fs.readFileSync(file, 'utf8');
  if (src.includes(marker)) {
    console.log(`[patch-playlist-plugin] ${name} already patched.`);
    return;
  }
  for (const [target, replacement] of pairs) {
    if (src.split(target).length !== 2) {
      throw new Error(`[patch-playlist-plugin] Unexpected ${name} format near: ${target.trim().split('\n')[0]}`);
    }
    src = src.replace(target, () => replacement);
  }
  fs.writeFileSync(file, src, 'utf8');
  console.log(`[patch-playlist-plugin] Patched ${name}.`);
}

function patchPlaylistManager() {
  patchFile(path.join(serviceDir, '../manager/PlaylistManager.kt'), 'playerObserver', [
    [
      `    private var player: ExoPlayer? = null
`,
      `    private var player: ExoPlayer? = null

    /** Runs when the player is attached, and when it is detached, before it is released. */
    var playerObserver: Runnable? = null
`,
    ],
    [
      `        playbackStatusListener.get()?.onPlayerAttached(exoPlayer)
`,
      `        playbackStatusListener.get()?.onPlayerAttached(exoPlayer)
        playerObserver?.run()
`,
    ],
    [
      `        releaseAllDrmSessions()
        player = null
`,
      `        releaseAllDrmSessions()
        player = null
        playerObserver?.run()
`,
    ],
  ]);
}

function patchIosPlayer() {
  const file = path.join(
    rootDir,
    'node_modules/@dwbn/capacitor-plugin-playlist/ios/Sources/PlaylistPlugin/RmxAudioPlayer.swift'
  );
  patchFile(file, 'carPlayWillPlay', [
    [
      `    private var commandCenterRegistered = false
`,
      `    private var commandCenterRegistered = false
    /// CarPlay's own player is the one playing: the remote buttons are its, not ours.
    private var carPlayOwnsCommands = false
`,
    ],
    [
      `    func playCommand(_ isCommand: Bool) {
        wasPlayingInterrupted = false
`,
      `    func playCommand(_ isCommand: Bool) {
        wasPlayingInterrupted = false
        carPlayOwnsCommands = false
        NotificationCenter.default.post(name: Notification.Name("live.nlabs.bible.appWillPlay"), object: nil)
`,
    ],
    [
      `        if !commandCenterRegistered {
`,
      `        if !commandCenterRegistered && !carPlayOwnsCommands {
`,
    ],
    [
      `    @objc func queueCleared(_ notification: Notification?) {
`,
      `    @objc func carPlayWillPlay(_ notification: Notification) {
        guard !carPlayOwnsCommands else { return }
        carPlayOwnsCommands = true
        isWaitingToStartPlayback = false
        wasPlayingInterrupted = false
        avQueuePlayer.pause()
        deregisterMusicControlsEventListener()
    }

    @objc func queueCleared(_ notification: Notification?) {
`,
    ],
    [
      `        // Listen to when the queue player tells us it emptied the items list
`,
      `        listener.addObserver(self, selector: #selector(carPlayWillPlay(_:)), name: Notification.Name("live.nlabs.bible.carPlayWillPlay"), object: nil)

        // Listen to when the queue player tells us it emptied the items list
`,
    ],
  ]);
}

patchCallback();
patchMediaService();
patchPlaylistManager();
patchIosPlayer();
