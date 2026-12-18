package live.nlabs.bible.car;

import android.app.PendingIntent;
import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.MediaSession;
import androidx.media3.session.SessionError;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

import org.dwbn.plugins.playlist.PlaylistRuntime;
import org.dwbn.plugins.playlist.manager.PlaylistManager;

import java.util.List;

/**
 * Android Auto browsable Media3 {@link MediaLibraryService} for Bíblia Narrada.
 *
 * <p>Exposes the Bible hierarchy (Continuar, Baixados, Salmos, Antigo Testamento, Novo Testamento)
 * to Android Auto and shares the underlying {@link ExoPlayer} with {@link PlaylistManager} when
 * the app's playback service is already running, or owns an {@link ExoPlayer} when launched cold
 * from the car head unit.
 *
 * <p>Explicitly grants {@link Player#COMMAND_PLAY_PAUSE} and standard playback commands to Android
 * Auto, Android Automotive, notification, and legacy {@code MediaController} clients so Media3
 * 1.11.1 does not downgrade them to read-only {@code DEFAULT_UNTRUSTED_PLAYER_COMMANDS}.
 */
@OptIn(markerClass = UnstableApi.class)
public class BibleCarMediaService extends MediaLibraryService {

    public static final String SESSION_ID = "live.nlabs.bible.car";

    @Nullable
    private MediaLibrarySession mediaLibrarySession;
    @Nullable
    private ExoPlayer ownedPlayer;

    @Override
    public void onCreate() {
        super.onCreate();
        setShowNotificationForIdlePlayer(SHOW_NOTIFICATION_FOR_IDLE_PLAYER_NEVER);

        PlaylistManager playlistManager = PlaylistRuntime.getPlaylistManager(getApplicationContext());
        ExoPlayer activePlayer = playlistManager.getPlayer();
        ExoPlayer targetPlayer;
        if (activePlayer != null) {
            targetPlayer = activePlayer;
        } else {
            ExoPlayer created = new ExoPlayer.Builder(this)
                    .setAudioAttributes(
                            new AudioAttributes.Builder()
                                    .setUsage(C.USAGE_MEDIA)
                                    .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                                    .build(),
                            /* handleAudioFocus= */ true
                    )
                    .setHandleAudioBecomingNoisy(true)
                    .setWakeMode(C.WAKE_MODE_NETWORK)
                    .build();
            ownedPlayer = created;
            targetPlayer = created;
        }

        ForwardingPlayer carPlayer = new CarForwardingPlayer(targetPlayer);
        MediaLibrarySession.Builder builder =
                new MediaLibrarySession.Builder(this, carPlayer, new CarLibrarySessionCallback())
                        .setId(SESSION_ID);

        PendingIntent sessionActivity = buildSessionActivity();
        if (sessionActivity != null) {
            builder.setSessionActivity(sessionActivity);
        }

        mediaLibrarySession = builder.build();
    }

    @Nullable
    @Override
    public MediaLibrarySession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        syncPlayerDelegateIfNeeded();
        return mediaLibrarySession;
    }

    @Override
    public void onDestroy() {
        if (mediaLibrarySession != null) {
            mediaLibrarySession.release();
            mediaLibrarySession = null;
        }
        if (ownedPlayer != null) {
            ownedPlayer.release();
            ownedPlayer = null;
        }
        super.onDestroy();
    }

    /**
     * If the phone UI started {@code MediaService} after Android Auto connected, re-point our
     * {@link MediaLibrarySession} at the live {@link PlaylistManager} player so controls (pause,
     * play, skip) and Now Playing metadata stay synchronized.
     */
    private void syncPlayerDelegateIfNeeded() {
        MediaLibrarySession session = mediaLibrarySession;
        if (session == null) return;
        ExoPlayer shared = PlaylistRuntime.getPlaylistManager(getApplicationContext()).getPlayer();
        if (shared != null && shared != ownedPlayer) {
            if (ownedPlayer != null && ownedPlayer.isPlaying()) {
                ownedPlayer.pause();
            }
            Player current = session.getPlayer();
            if (!(current instanceof CarForwardingPlayer)
                    || ((CarForwardingPlayer) current).getWrappedPlayer() != shared) {
                session.setPlayer(new CarForwardingPlayer(shared));
            }
        }
    }

    @Nullable
    private PendingIntent buildSessionActivity() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch == null) return null;
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
                this,
                0,
                launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private BibleCarCatalog currentCatalog() {
        return BibleCarCatalog.load(getApplicationContext());
    }

    private static boolean shouldGrantPlaybackCommands(
            @NonNull MediaSession session,
            @NonNull MediaSession.ControllerInfo controller
    ) {
        return controller.isTrusted()
                || session.isMediaNotificationController(controller)
                || session.isAutoCompanionController(controller)
                || session.isAutomotiveController(controller)
                || controller.getControllerVersion() == MediaSession.ControllerInfo.LEGACY_CONTROLLER_VERSION;
    }

    private static final class CarForwardingPlayer extends ForwardingPlayer {
        CarForwardingPlayer(@NonNull Player player) {
            super(player);
        }

        @NonNull
        @Override
        public Commands getAvailableCommands() {
            return super.getAvailableCommands()
                    .buildUpon()
                    .add(COMMAND_PLAY_PAUSE)
                    .add(COMMAND_STOP)
                    .build();
        }
    }

    private final class CarLibrarySessionCallback implements MediaLibrarySession.Callback {

        @NonNull
        @Override
        public MediaSession.ConnectionResult onConnect(
                @NonNull MediaSession session,
                @NonNull MediaSession.ControllerInfo controller
        ) {
            if (shouldGrantPlaybackCommands(session, controller)) {
                return new MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)
                        .setAvailableSessionCommands(
                                MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS
                        )
                        .setAvailablePlayerCommands(
                                MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS
                        )
                        .build();
            }
            return MediaLibrarySession.Callback.super.onConnect(session, controller);
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(
                @NonNull MediaLibrarySession session,
                @NonNull MediaSession.ControllerInfo browser,
                @Nullable LibraryParams params
        ) {
            return Futures.immediateFuture(LibraryResult.ofItem(currentCatalog().getRootItem(), params));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(
                @NonNull MediaLibrarySession session,
                @NonNull MediaSession.ControllerInfo browser,
                @NonNull String parentId,
                int page,
                int pageSize,
                @Nullable LibraryParams params
        ) {
            List<MediaItem> all = currentCatalog().getChildren(parentId);
            return Futures.immediateFuture(LibraryResult.ofItemList(paginate(all, page, pageSize), params));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<MediaItem>> onGetItem(
                @NonNull MediaLibrarySession session,
                @NonNull MediaSession.ControllerInfo browser,
                @NonNull String mediaId
        ) {
            MediaItem item = currentCatalog().getItem(mediaId);
            if (item == null) {
                return Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_BAD_VALUE));
            }
            return Futures.immediateFuture(LibraryResult.ofItem(item, /* params= */ null));
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<Void>> onSearch(
                @NonNull MediaLibrarySession session,
                @NonNull MediaSession.ControllerInfo browser,
                @NonNull String query,
                @Nullable LibraryParams params
        ) {
            List<MediaItem> matches = currentCatalog().search(query);
            session.notifySearchResultChanged(browser, query, matches.size(), params);
            return Futures.immediateFuture(LibraryResult.ofVoid());
        }

        @NonNull
        @Override
        public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetSearchResult(
                @NonNull MediaLibrarySession session,
                @NonNull MediaSession.ControllerInfo browser,
                @NonNull String query,
                int page,
                int pageSize,
                @Nullable LibraryParams params
        ) {
            List<MediaItem> matches = currentCatalog().search(query);
            return Futures.immediateFuture(LibraryResult.ofItemList(paginate(matches, page, pageSize), params));
        }

        @NonNull
        @Override
        public ListenableFuture<List<MediaItem>> onAddMediaItems(
                @NonNull MediaSession session,
                @NonNull MediaSession.ControllerInfo controller,
                @NonNull List<MediaItem> mediaItems
        ) {
            BibleCarCatalog catalog = currentCatalog();
            ImmutableList.Builder<MediaItem> resolved = ImmutableList.builder();
            for (MediaItem item : mediaItems) {
                MediaItem found = catalog.getItem(item.mediaId);
                resolved.add(found != null ? found : item);
            }
            return Futures.immediateFuture(resolved.build());
        }

        @NonNull
        @Override
        public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onSetMediaItems(
                @NonNull MediaSession session,
                @NonNull MediaSession.ControllerInfo controller,
                @NonNull List<MediaItem> mediaItems,
                int startIndex,
                long startPositionMs
        ) {
            syncPlayerDelegateIfNeeded();
            if (mediaItems.size() == 1) {
                BibleCarCatalog.ChapterPlaybackQueue queue =
                        currentCatalog().buildQueueForMediaId(mediaItems.get(0).mediaId);
                if (queue != null && !queue.items.isEmpty()) {
                    return Futures.immediateFuture(
                            new MediaSession.MediaItemsWithStartPosition(
                                    queue.items,
                                    queue.startIndex,
                                    Math.max(0L, startPositionMs)
                            )
                    );
                }
            }
            return MediaLibrarySession.Callback.super.onSetMediaItems(
                    session, controller, mediaItems, startIndex, startPositionMs
            );
        }

        @NonNull
        @Override
        public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onPlaybackResumption(
                @NonNull MediaSession session,
                @NonNull MediaSession.ControllerInfo controller
        ) {
            syncPlayerDelegateIfNeeded();
            BibleCarCatalog.ChapterPlaybackQueue queue = currentCatalog().buildResumptionQueue();
            return Futures.immediateFuture(
                    new MediaSession.MediaItemsWithStartPosition(queue.items, queue.startIndex, 0L)
            );
        }

        private ImmutableList<MediaItem> paginate(List<MediaItem> all, int page, int pageSize) {
            if (all.isEmpty() || page < 0 || pageSize <= 0) {
                return ImmutableList.copyOf(all);
            }
            int from = page * pageSize;
            if (from >= all.size()) {
                return ImmutableList.of();
            }
            int to = Math.min(all.size(), from + pageSize);
            return ImmutableList.copyOf(all.subList(from, to));
        }
    }
}
