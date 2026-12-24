package live.nlabs.bible.car;

import android.app.Notification;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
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
import org.dwbn.plugins.playlist.data.AudioTrack;
import org.dwbn.plugins.playlist.manager.PlaylistManager;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import live.nlabs.bible.R;

/**
 * Android Auto's way into the app: a browsable Media3 {@link MediaLibraryService}.
 *
 * <p>There is a single player, the one the app itself uses: the playlist plugin's. This service
 * plays nothing on its own. A chapter chosen in the car goes into the plugin's queue
 * ({@link PlaylistManager}), so the phone and the car always show the same chapter and any
 * play/pause works on both. The plugin's player only exists while its {@code MediaService} is
 * running, so the session is re-pointed each time it comes and goes
 * ({@code PlaylistManager.playerObserver}, added by scripts/patch-playlist-plugin.mjs); in between
 * the session holds an empty player that never plays.
 *
 * <p>Playback commands are granted explicitly: Media3 1.11 connects a controller it does not
 * consider trusted (Android Auto among them) without {@link Player#COMMAND_PLAY_PAUSE}, and then
 * drops its play and pause silently.
 */
@OptIn(markerClass = UnstableApi.class)
public class BibleCarMediaService extends MediaLibraryService {

    public static final String SESSION_ID = "live.nlabs.bible.car";
    /** Queue ids the app recognises as a queue made in the car: car:{bookIdx}:{chapter}. */
    static final String CAR_TRACK_PREFIX = "car:";
    /** The same for a reading plan: carplan:{startDay}:{day}:{portion}:{planId}. */
    static final String CAR_PLAN_TRACK_PREFIX = "carplan:";

    private static final String TAG = "BibleCarMediaService";
    private static final String START_CHANNEL_ID = "car_start";
    private static final int START_NOTIFICATION_ID = 7301;

    @Nullable
    private MediaLibrarySession mediaLibrarySession;
    /** What the session holds while the app's player does not exist. Never given anything to play. */
    @Nullable
    private ExoPlayer idlePlayer;
    private PlaylistManager playlistManager;
    private final Runnable playerObserver = this::followAppPlayer;
    /** The player being followed: its chapters' ends, for the plans, and where it is, for "Continue". */
    @Nullable
    private Player heardFrom;
    /** How often the position is saved while playing (CAR_LAST_EVERY_MS in car-last.ts). */
    private static final long SAVE_LAST_EVERY_MS = 10_000L;
    private final Handler handler = new Handler(Looper.getMainLooper());
    /** One write at a time, off the main thread: an older position never lands over a newer one. */
    private final ExecutorService lastWriter = Executors.newSingleThreadExecutor();
    /** The chapter {@link #last} describes. */
    @Nullable
    private String lastTrackId;
    @Nullable
    private BibleCarCatalog.LastPlayed last;
    private final Runnable saveLastPeriodically = new Runnable() {
        @Override
        public void run() {
            saveLast();
            handler.postDelayed(this, SAVE_LAST_EVERY_MS);
        }
    };
    private final Player.Listener heardListener = new Player.Listener() {
        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            handler.removeCallbacks(saveLastPeriodically);
            if (isPlaying) saveLastPeriodically.run();
            else saveLast();
        }

        @Override
        public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
            if (heardFrom != null && heardFrom.isPlaying()) saveLast();
        }

        @Override
        public void onPositionDiscontinuity(
                @NonNull Player.PositionInfo oldPosition,
                @NonNull Player.PositionInfo newPosition,
                int reason
        ) {
            if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) heardToTheEnd(oldPosition.mediaItem);
        }

        @Override
        public void onPlaybackStateChanged(int playbackState) {
            if (playbackState == Player.STATE_ENDED && heardFrom != null) {
                heardToTheEnd(heardFrom.getCurrentMediaItem());
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        playlistManager = PlaylistRuntime.getPlaylistManager(getApplicationContext());
        idlePlayer = new ExoPlayer.Builder(this).build();

        MediaLibrarySession.Builder builder =
                new MediaLibrarySession.Builder(this, new CarPlayer(currentPlayer()), new CarLibrarySessionCallback())
                        .setId(SESSION_ID);
        PendingIntent sessionActivity = buildSessionActivity();
        if (sessionActivity != null) {
            builder.setSessionActivity(sessionActivity);
        }
        mediaLibrarySession = builder.build();
        followChapterEnds(currentPlayer());
        playlistManager.setPlayerObserver(playerObserver);
    }

    @Nullable
    @Override
    public MediaLibrarySession onGetSession(@NonNull MediaSession.ControllerInfo controllerInfo) {
        return mediaLibrarySession;
    }

    /**
     * Android starts this service in the foreground when a Bluetooth or car button is pressed with
     * the app closed, and kills the app if no notification follows. The lasting one belongs to the
     * plugin's MediaService, so this only answers the system and goes away.
     */
    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        try {
            NotificationManagerCompat.from(this).createNotificationChannel(
                    new NotificationChannelCompat.Builder(START_CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW)
                            .setName(BibleCarCatalog.ARTIST_NAME)
                            .build());
            Notification notification = new NotificationCompat.Builder(this, START_CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_notification)
                    .setContentTitle(BibleCarCatalog.ARTIST_NAME)
                    .build();
            ServiceCompat.startForeground(
                    this,
                    START_NOTIFICATION_ID,
                    notification,
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                            : 0);
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (RuntimeException e) {
            Log.w(TAG, "could not enter the foreground", e);
        }
        return super.onStartCommand(intent, flags, startId);
    }

    /** The plugin's MediaService already shows the notification of what is playing. */
    @NonNull
    @Override
    public ListenableFuture<Void> onUpdateNotificationAsync(
            @NonNull MediaSession session,
            boolean startInForegroundRequired
    ) {
        return Futures.immediateFuture(null);
    }

    /**
     * The default pauses every player of a service that is not in the foreground, which this one
     * never is: closing the app on the phone would silence the car.
     */
    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
    }

    @Override
    public void onDestroy() {
        if (playlistManager.getPlayerObserver() == playerObserver) {
            playlistManager.setPlayerObserver(null);
        }
        followChapterEnds(null);
        lastWriter.shutdown(); // What was already handed to it is still written.
        if (mediaLibrarySession != null) {
            mediaLibrarySession.release();
            mediaLibrarySession = null;
        }
        if (idlePlayer != null) {
            idlePlayer.release();
            idlePlayer = null;
        }
        super.onDestroy();
    }

    @NonNull
    private Player currentPlayer() {
        ExoPlayer shared = playlistManager.getPlayer();
        return shared != null ? shared : Objects.requireNonNull(idlePlayer);
    }

    /** The app's player was created, or is about to be released. Always on the main thread. */
    private void followAppPlayer() {
        MediaLibrarySession session = mediaLibrarySession;
        if (session == null) return;
        Player next = currentPlayer();
        Player current = session.getPlayer();
        if (current instanceof CarPlayer && ((CarPlayer) current).getWrappedPlayer() == next) return;
        session.setPlayer(new CarPlayer(next));
        followChapterEnds(next);
    }

    private void followChapterEnds(@Nullable Player player) {
        handler.removeCallbacks(saveLastPeriodically);
        if (heardFrom != null) {
            // About to be released while playing: the last chance to know where it was.
            if (heardFrom.isPlaying()) saveLast();
            heardFrom.removeListener(heardListener);
        }
        heardFrom = player;
        if (player == null) return;
        player.addListener(heardListener);
        if (player.isPlaying()) saveLastPeriodically.run();
    }

    /**
     * Remembers the chapter playing and its position, for "Continue" and the play button to go on
     * from there after the app was closed. Chapters queued by the app are remembered by the app.
     */
    private void saveLast() {
        MediaItem item = heardFrom == null ? null : heardFrom.getCurrentMediaItem();
        String mediaId = item == null ? null : catalogId(item.mediaId);
        if (mediaId == null) return;
        boolean changed = !mediaId.equals(lastTrackId);
        if (changed) {
            last = currentCatalog().describe(mediaId);
            lastTrackId = mediaId;
        }
        BibleCarCatalog.LastPlayed playing = last;
        if (playing == null) return;
        // Played to its end: from the beginning, not from its last second.
        long position = heardFrom.getPlaybackState() == Player.STATE_ENDED ? 0L : heardFrom.getCurrentPosition();
        long now = System.currentTimeMillis();
        File dir = getFilesDir();
        lastWriter.execute(() -> {
            if (!BibleCarCatalog.writeLast(dir, playing, position, now) || !changed) return;
            handler.post(() -> notifyChanged(BibleCarCatalog.HOME_ID));
        });
    }

    /** The catalog's id of a chapter queued in the car; null for the app's own queue. */
    @Nullable
    private static String catalogId(String trackId) {
        if (trackId.startsWith(CAR_PLAN_TRACK_PREFIX)) {
            return BibleCarCatalog.PLAN_ITEM_PREFIX + trackId.substring(CAR_PLAN_TRACK_PREFIX.length());
        }
        if (trackId.startsWith(CAR_TRACK_PREFIX)) {
            return BibleCarCatalog.CHAPTER_PREFIX + trackId.substring(CAR_TRACK_PREFIX.length());
        }
        return null;
    }

    private void notifyChanged(String... parents) {
        MediaLibrarySession session = mediaLibrarySession;
        if (session == null) return;
        BibleCarCatalog updated = currentCatalog();
        for (String parent : parents) {
            session.notifyChildrenChanged(parent, updated.getChildren(parent).size(), null);
        }
    }

    /** A plan's chapter chosen in the car counts in the plan, even with the app closed. */
    private void heardToTheEnd(@Nullable MediaItem item) {
        if (item == null || !item.mediaId.startsWith(CAR_PLAN_TRACK_PREFIX)) return;
        String planId = currentCatalog().writeHeard(
                item.mediaId.substring(CAR_PLAN_TRACK_PREFIX.length()), System.currentTimeMillis());
        if (planId == null) return;
        notifyChanged(BibleCarCatalog.PLANS_ID, BibleCarCatalog.PLAN_PREFIX + planId);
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

    /**
     * The player the session controls. Everything goes straight to the app's player, except
     * loading chapters: that goes through {@link PlaylistManager}, which keeps the queue the app
     * reads, and which starts the plugin's MediaService when there is no player yet.
     */
    private final class CarPlayer extends ForwardingPlayer {
        /** Chapters queued while the plugin's service was still starting; -1 = none. */
        private long pendingPositionMs = -1L;

        CarPlayer(@NonNull Player player) {
            super(player);
        }

        private boolean hasAppPlayer() {
            return getWrappedPlayer() != idlePlayer;
        }

        private void load(List<MediaItem> items, int startIndex, long startPositionMs) {
            List<AudioTrack> tracks = new ArrayList<>(items.size());
            for (MediaItem item : items) {
                AudioTrack track = toAudioTrack(item);
                if (track != null) tracks.add(track);
            }
            if (tracks.isEmpty()) return;
            int index = Math.max(0, Math.min(startIndex, tracks.size() - 1));
            long position = Math.max(0L, startPositionMs);
            playlistManager.clearItems();
            playlistManager.addAllItems(tracks);
            playlistManager.setCurrentPosition(index);
            playlistManager.beginPlayback(position, /* startPaused= */ true);
            pendingPositionMs = hasAppPlayer() ? -1L : position;
        }

        @Override
        public void setMediaItem(@NonNull MediaItem mediaItem) {
            load(Collections.singletonList(mediaItem), 0, 0L);
        }

        @Override
        public void setMediaItem(@NonNull MediaItem mediaItem, long startPositionMs) {
            load(Collections.singletonList(mediaItem), 0, startPositionMs);
        }

        @Override
        public void setMediaItem(@NonNull MediaItem mediaItem, boolean resetPosition) {
            load(Collections.singletonList(mediaItem), 0, 0L);
        }

        @Override
        public void setMediaItems(@NonNull List<MediaItem> mediaItems) {
            load(mediaItems, 0, 0L);
        }

        @Override
        public void setMediaItems(@NonNull List<MediaItem> mediaItems, boolean resetPosition) {
            load(mediaItems, 0, 0L);
        }

        @Override
        public void setMediaItems(@NonNull List<MediaItem> mediaItems, int startIndex, long startPositionMs) {
            load(mediaItems, startIndex, startPositionMs);
        }

        @Override
        public void prepare() {
            if (hasAppPlayer()) super.prepare();
        }

        @Override
        public void play() {
            setPlayWhenReady(true);
        }

        @Override
        public void pause() {
            setPlayWhenReady(false);
        }

        @Override
        public void setPlayWhenReady(boolean playWhenReady) {
            if (hasAppPlayer()) {
                super.setPlayWhenReady(playWhenReady);
            } else if (pendingPositionMs >= 0) {
                // The plugin's service has not created its player yet: what it does when it is
                // ready follows the last thing asked here.
                playlistManager.beginPlayback(pendingPositionMs, !playWhenReady);
            }
        }
    }

    @Nullable
    private AudioTrack toAudioTrack(MediaItem item) {
        if (item.localConfiguration == null) return null;
        String trackId;
        if (item.mediaId.startsWith(BibleCarCatalog.CHAPTER_PREFIX)) {
            trackId = CAR_TRACK_PREFIX + item.mediaId.substring(BibleCarCatalog.CHAPTER_PREFIX.length());
        } else if (item.mediaId.startsWith(BibleCarCatalog.PLAN_ITEM_PREFIX)) {
            trackId = CAR_PLAN_TRACK_PREFIX + item.mediaId.substring(BibleCarCatalog.PLAN_ITEM_PREFIX.length());
        } else {
            return null;
        }
        try {
            JSONObject config = new JSONObject()
                    .put("trackId", trackId)
                    .put("assetUrl", item.localConfiguration.uri.toString())
                    .put("isStream", false)
                    .put("title", String.valueOf(item.mediaMetadata.title))
                    .put("artist", BibleCarCatalog.ARTIST_NAME)
                    .put("album", String.valueOf(item.mediaMetadata.albumTitle));
            // Written by the app the first time it plays something (src/app/storage/artwork.ts).
            File artwork = new File(getFilesDir(), "artwork-512.png");
            if (artwork.isFile()) config.put("albumArt", Uri.fromFile(artwork).toString());
            return new AudioTrack(config);
        } catch (JSONException e) {
            return null;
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
            if (mediaItems.size() == 1) {
                BibleCarCatalog.ChapterPlaybackQueue queue = queueFor(mediaItems.get(0));
                if (queue != null && !queue.items.isEmpty()) {
                    return Futures.immediateFuture(
                            new MediaSession.MediaItemsWithStartPosition(
                                    queue.items,
                                    queue.startIndex,
                                    startPositionMs > 0 ? startPositionMs : queue.startPositionMs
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
            BibleCarCatalog.ChapterPlaybackQueue queue = currentCatalog().buildResumptionQueue();
            return Futures.immediateFuture(
                    new MediaSession.MediaItemsWithStartPosition(
                            queue.items, queue.startIndex, queue.startPositionMs)
            );
        }

        /** A chapter tapped on the screen, or what was asked by voice ("tocar Salmos 23"). */
        @Nullable
        private BibleCarCatalog.ChapterPlaybackQueue queueFor(MediaItem item) {
            BibleCarCatalog catalog = currentCatalog();
            String query = item.requestMetadata.searchQuery;
            if (query == null) {
                return catalog.buildQueueForMediaId(item.mediaId);
            }
            List<MediaItem> found = catalog.search(query);
            return found.isEmpty()
                    ? catalog.buildResumptionQueue()
                    : catalog.buildQueueForMediaId(found.get(0).mediaId);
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
