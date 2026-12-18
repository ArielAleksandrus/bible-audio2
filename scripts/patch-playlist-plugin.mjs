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
 * Idempotent: safe to run on every `npm install` / `npm ci`.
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

patchCallback();
patchMediaService();
