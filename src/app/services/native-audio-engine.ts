import { BehaviorSubject, Subscription } from 'rxjs';
import {
  Playlist as PlaylistPlugin,
  RmxAudioStatusMessage,
  type AudioTrack,
  type OnStatusCallbackData,
  type OnStatusCallbackUpdateData,
  type OnStatusTrackChangedData,
  type OnStatusErrorCallbackData,
} from '@dwbn/capacitor-plugin-playlist';

import { AudioEngine, CarQueue, CarQueueResolver } from './audio-engine';
import { AudioDownloaderService } from './audio-downloader.service';
import { AnalyticsService } from './analytics.service';
import { Track } from '../models/track';
import { nativePlatform, nativeSafeUrl } from '../utils/platform.util';
import { artworkUri } from '../storage/artwork';

const ARTIST = 'Bíblia Narrada';

/** Native trackId of a chapter queued by Android Auto: car:{bookIdx}:{chapter} (BibleCarMediaService.java). */
const CAR_TRACK = /^car:(\d+):(\d+)$/;
/** The same for a reading plan: carplan:{startDay}:{day}:{portion}:{planId}. */
const CAR_PLAN_TRACK = /^carplan:(\d+):(\d+):(\d+):(.+)$/;

/** A native trackId made in the car: which queue it belongs to, and its place in it. */
function carTrack(trackId: string | undefined): { key: string; queue: CarQueue; indexIn(tracks: Track[]): number } | null {
  const book = CAR_TRACK.exec(trackId ?? '');
  if (book) {
    const chapter = Number(book[2]);
    return {
      key: `book:${book[1]}`,
      queue: { bookIdx: Number(book[1]) },
      indexIn: tracks => tracks.findIndex(t => t.chapter === chapter),
    };
  }
  const plan = CAR_PLAN_TRACK.exec(trackId ?? '');
  if (!plan) return null;
  const [startDay, day, portion] = plan.slice(1, 4).map(Number);
  return {
    key: `plan:${startDay}:${plan[4]}`,
    queue: { planId: plan[4], startDay },
    indexIn: tracks => {
      const first = tracks.findIndex(t => t.planDay === day);
      return first >= 0 && tracks[first + portion]?.planDay === day ? first + portion : -1;
    },
  };
}

type PlaylistApi = Pick<typeof PlaylistPlugin,
  'setOptions' | 'initialize' | 'addListener' | 'setPlaylistItems' | 'playTrackByIndex' | 'replaceItem' |
  'play' | 'pause' | 'skipForward' | 'skipBack' | 'seekTo' | 'clearAllItems' |
  'selectTrackByIndex' | 'setPlaybackRate'>;

/**
 * Native (Android/iOS) playback engine.
 *
 * The whole playlist is handed to the OS media player once:
 * - Android: Media3 ExoPlayer inside a `mediaPlayback` foreground service,
 *   with a MediaSession (notification, lock screen, Bluetooth/car buttons,
 *   Android Auto).
 * - iOS: AVQueuePlayer with `UIBackgroundModes: audio`, Now Playing info and
 *   MPRemoteCommandCenter (lock screen, Control Center, CarPlay/Bluetooth).
 *
 * Track-to-track advance happens natively, so none of WebAudioEngine's
 * locked-screen workarounds are needed: no second element, no muted priming,
 * no early hand-off, no "resume a spurious pause from inside the event".
 * This class only translates the plugin's status stream into the same
 * observables the UI already consumes.
 */
export class NativeAudioEngine implements AudioEngine {
  readonly currentTrack$ = new BehaviorSubject<Track | null>(null);
  readonly isPlaying$ = new BehaviorSubject<boolean>(false);
  readonly timeUpdate$ = new BehaviorSubject<{ currentTime: number; duration: number }>({
    currentTime: 0,
    duration: 0,
  });
  private readonly trackEndedSource = new BehaviorSubject<Track | null>(null);
  readonly trackEnded$ = this.trackEndedSource.asObservable();

  private playlist: Track[] = [];
  private index = 0;
  private hasNextFlag = false;
  private hasPreviousFlag = false;
  /** Bumped on every new playlist so stale status events / replacements are ignored. */
  private generation = 0;
  /** What Android Auto queued (carTrack's key), while the native queue is the car's and not this engine's. */
  private carKey: string | null = null;
  private resolveCarQueue: CarQueueResolver | null = null;
  private onCarQueue: (tracks: Track[]) => void = () => {};
  private adoptingCar = false;
  /** Replacing or clearing the native queue: what it still reports is about the old one. */
  private changingQueue = 0;
  private ready: Promise<void>;
  private downloadSub: Subscription;
  /**
   * Chosen speed. Android (ExoPlayer) keeps a speed across chapters and
   * pauses once it's set. iOS doesn't: AVPlayer's speed IS its play state —
   * play() puts it back to 1, and setting it on a paused player starts
   * playback — so there it is only ever sent while playing, and sent again
   * each time playback starts or moves to another chapter.
   */
  private rate = 1;

  constructor(
    private downloader: AudioDownloaderService,
    private analytics: AnalyticsService,
    private platform: 'android' | 'ios' | 'web' = nativePlatform(),
    private artwork: () => Promise<string | null> = () => artworkUri(platform),
    private readonly Playlist: PlaylistApi = PlaylistPlugin,
  ) {
    this.ready = this.init().catch(err => console.error('NativeAudioEngine: init failed', err));

    // A chapter queued while still on the network gets swapped for its local
    // file as soon as it finishes downloading, so a playlist started online
    // keeps playing after the connection drops (car, airplane mode…).
    this.downloadSub = this.downloader.trackDownloaded$.subscribe(track => this.useLocalFileFor(track));
  }

  private async init(): Promise<void> {
    await this.Playlist.setOptions({
      verbose: false,
      resetStreamOnPause: false,
      options: { icon: 'ic_stat_notification' },
    });
    await this.Playlist.initialize();
    await this.Playlist.addListener('status', ({ status }) => this.onStatus(status));
  }

  /**
   * Plugin bug (capacitor-plugin-playlist 8.4.x, Android): the ticker that
   * emits PLAYBACK_POSITION is started only by initialize(), and stopped for
   * good when the media service is destroyed (player closed, or idle for a
   * while). The next playback then runs with no position/duration events —
   * the in-app player sits at 0:00 while the notification (which reads
   * ExoPlayer directly) is fine — until the app is restarted. initialize()
   * just re-wires the plugin's status callback and restarts the ticker, so
   * call it again whenever playback (re)starts.
   */
  private restartPositionTicker(): Promise<void> {
    if (this.platform !== 'android') return Promise.resolve();
    return this.Playlist.initialize().catch(err => console.warn('NativeAudioEngine: initialize failed', err));
  }

  // === PLAYBACK ===

  async playTrack(track: Track, playlist?: Track[], startIndex = 0): Promise<void> {
    if (playlist) {
      await this.playPlaylist(playlist, startIndex);
      return;
    }
    const idx = this.playlist.findIndex(t => t.id === track.id);
    if (idx >= 0) {
      await this.ready;
      await this.restartPositionTicker();
      await this.Playlist.playTrackByIndex({ index: idx });
    } else {
      await this.playPlaylist([track], 0);
    }
  }

  playPlaylist(tracks: Track[], startIndex = 0): Promise<void> {
    return this.queuePlaylist(tracks, startIndex, true);
  }

  /** Queue the playlist with its first chapter selected but paused; play() starts it. */
  loadPlaylist(tracks: Track[], startIndex = 0): Promise<void> {
    return this.queuePlaylist(tracks, startIndex, false);
  }

  private async queuePlaylist(tracks: Track[], startIndex: number, autoplay: boolean): Promise<void> {
    if (tracks.length === 0) return;
    await this.ready;
    const gen = ++this.generation;
    this.changingQueue++;
    try {
      await this.replaceQueue(gen, tracks, startIndex, autoplay);
    } finally {
      this.changingQueue--;
    }
  }

  private async replaceQueue(gen: number, tracks: Track[], startIndex: number, autoplay: boolean): Promise<void> {
    this.carKey = null;
    this.playlist = tracks;
    this.index = startIndex;
    this.updateNavFlags();
    this.currentTrack$.next(tracks[startIndex] ?? null);
    this.timeUpdate$.next({ currentTime: 0, duration: 0 });
    this.resumeAt = null;
    this.pendingLocal.clear(); // the queue built below already has what is downloaded

    const items = await Promise.all(tracks.map((t, i) => this.toNativeItem(t, i, gen)));
    if (gen !== this.generation) return;

    await this.restartPositionTicker();
    await this.Playlist.setPlaylistItems({
      items,
      options: { startPaused: true, retainPosition: false },
    });
    if (autoplay) {
      await this.Playlist.playTrackByIndex({ index: startIndex });
    } else {
      await this.Playlist.selectTrackByIndex({ index: startIndex });
      this.isPlaying$.next(false);
    }
  }

  setPlaylist(tracks: Track[], startIndex = 0): void {
    this.playlist = tracks;
    this.index = startIndex;
    this.updateNavFlags();
  }

  play(): void {
    void this.ready.then(async () => {
      await this.restartPositionTicker();
      // iOS: already silent, so the moment to bring in what was downloaded.
      if (this.platform === 'ios' && !this.isPlaying$.value && await this.rebuildWithLocalFiles().catch(() => false)) return;
      await this.Playlist.play();
    });
  }

  pause(): void {
    void this.ready.then(() => this.Playlist.pause());
  }

  toggle(): void {
    if (this.isPlaying$.value) this.pause();
    else this.play();
  }

  stop(): void {
    this.generation++;
    this.carKey = null;
    this.changingQueue++;
    this.playlist = [];
    this.index = 0;
    this.resumeAt = null;
    this.pendingLocal.clear();
    this.updateNavFlags();
    this.isPlaying$.next(false);
    void this.ready.then(async () => {
      await this.Playlist.pause();
      await this.Playlist.clearAllItems();
    }).finally(() => this.changingQueue--);
  }

  seekTo(seconds: number): void {
    this.resumeAt = null;
    this.timeUpdate$.next({ currentTime: Math.floor(seconds), duration: this.timeUpdate$.value.duration });
    void this.ready.then(() => this.Playlist.seekTo({ position: seconds }));
  }

  skip(seconds: number): void {
    const { currentTime, duration } = this.timeUpdate$.value;
    const target = Math.max(0, Math.min(currentTime + seconds, duration || currentTime + seconds));
    this.seekTo(target);
  }

  next(): void {
    if (!this.hasNext()) return;
    void this.ready.then(() => this.Playlist.skipForward());
  }

  previous(): void {
    if (!this.hasPrevious()) return;
    void this.ready.then(() => this.Playlist.skipBack());
  }

  hasNext(): boolean {
    return this.hasNextFlag;
  }

  hasPrevious(): boolean {
    return this.hasPreviousFlag;
  }

  setPlaybackRate(rate: number): void {
    if (!isFinite(rate) || rate <= 0) return;
    this.rate = rate;
    if (this.platform === 'android' || this.isPlaying$.value) this.pushRate();
  }

  private pushRate(): void {
    const rate = this.rate;
    void this.ready
      .then(() => this.Playlist.setPlaybackRate({ rate }))
      .catch(err => console.warn('NativeAudioEngine: setPlaybackRate failed', err));
  }

  /**
   * Playback just started or moved to another chapter. At normal speed
   * there is nothing to restore (that is what both players fall back to).
   */
  private restoreRate(): void {
    if (this.rate !== 1) this.pushRate();
  }

  // === STATUS STREAM ===

  connectCar(resolve: CarQueueResolver, onQueue: (tracks: Track[]) => void): void {
    this.resolveCarQueue = resolve;
    this.onCarQueue = onQueue;
  }

  /**
   * The car put a book or a plan in the native queue (there is only one queue, shared):
   * show it here as if it had been chosen in the app. Tried again at the next
   * status event (one a second while playing) when the Bible isn't loaded yet.
   */
  private async adoptCarQueue(car: NonNullable<ReturnType<typeof carTrack>>, status: OnStatusCallbackData): Promise<void> {
    if (this.adoptingCar || this.changingQueue || !this.resolveCarQueue) return;
    this.adoptingCar = true;
    try {
      const gen = this.generation;
      const tracks = await this.resolveCarQueue(car.queue);
      const index = tracks ? car.indexIn(tracks) : -1;
      if (!tracks || index < 0 || gen !== this.generation || this.changingQueue) return;
      this.generation++;
      this.carKey = car.key;
      this.playlist = tracks;
      this.onCarQueue(tracks);
      this.index = index;
      this.updateNavFlags();
      this.currentTrack$.next(tracks[index]);
      this.timeUpdate$.next({ currentTime: 0, duration: 0 });
      if (status.msgType !== RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED) this.onStatus(status);
    } catch (err) {
      console.warn('NativeAudioEngine: could not follow the car queue', err);
    } finally {
      this.adoptingCar = false;
    }
  }

  private onStatus(status: OnStatusCallbackData): void {
    const car = carTrack(status.trackId);
    if (car && car.key !== this.carKey) {
      void this.adoptCarQueue(car, status);
      return;
    }
    switch (status.msgType) {
      case RmxAudioStatusMessage.RMXSTATUS_TRACK_CHANGED: {
        const data = status.value as OnStatusTrackChangedData;
        const idx = this.indexFromTrackId(data?.currentItem?.trackId ?? status.trackId);
        if (idx == null) return;
        // The same chapter, put back by rebuildWithLocalFiles(): nothing changed for the listener.
        const putBack = this.resumeAt?.index === idx;
        this.index = idx;
        this.hasNextFlag = !!data.hasNext;
        this.hasPreviousFlag = !!data.hasPrevious;
        if (!putBack) {
          this.resumeAt = null;
          this.currentTrack$.next(this.playlist[idx] ?? null);
          this.timeUpdate$.next({ currentTime: 0, duration: 0 });
          this.scheduleRebuild();
        }
        if (this.isPlaying$.value) this.restoreRate();
        return;
      }

      case RmxAudioStatusMessage.RMXSTATUS_PLAYING: {
        // Only on the paused → playing edge: if the player reports "playing"
        // again in answer to the speed change itself, that must not loop.
        const started = !this.isPlaying$.value;
        this.isPlaying$.next(true);
        this.updateTime(status.value as OnStatusCallbackUpdateData);
        if (started) {
          this.restoreRate();
          this.scheduleRebuild();
        }
        return;
      }

      case RmxAudioStatusMessage.RMXSTATUS_PAUSE:
        this.isPlaying$.next(false);
        this.updateTime(status.value as OnStatusCallbackUpdateData);
        return;

      case RmxAudioStatusMessage.RMXSTATUS_PLAYBACK_POSITION:
      case RmxAudioStatusMessage.RMXSTATUS_DURATION:
      case RmxAudioStatusMessage.RMXSTATUS_SEEK:
      case RmxAudioStatusMessage.RMXSTATUS_CANPLAY:
      case RmxAudioStatusMessage.RMXSTATUS_LOADED: {
        const data = status.value as OnStatusCallbackUpdateData;
        // iOS: a queue waiting for its chapter to load calls play() once it is
        // ready, and that puts the speed back to 1.
        if (status.msgType === RmxAudioStatusMessage.RMXSTATUS_CANPLAY && this.platform === 'ios' && this.isPlaying$.value) {
          this.restoreRate();
        }
        if (this.indexFromTrackId(status.trackId) !== this.index) return;
        if (status.msgType === RmxAudioStatusMessage.RMXSTATUS_PLAYBACK_POSITION) this.checkResumed(data);
        this.updateTime(data);
        if (data?.status === 'playing' && !this.isPlaying$.value) {
          this.isPlaying$.next(true);
          this.restoreRate();
        }
        return;
      }

      case RmxAudioStatusMessage.RMXSTATUS_COMPLETED: {
        // Fires only when a chapter plays through to its end (not on a
        // manual skip) — same contract as WebAudioEngine's trackEnded$.
        const idx = this.indexFromTrackId(status.trackId);
        const ended = idx != null ? this.playlist[idx] : null;
        if (ended) {
          this.trackEndedSource.next(ended);
          this.analytics.chapterCompleted(ended);
        }
        return;
      }

      case RmxAudioStatusMessage.RMXSTATUS_PLAYLIST_COMPLETED:
        this.isPlaying$.next(false);
        this.hasNextFlag = false;
        return;

      case RmxAudioStatusMessage.RMXSTATUS_ERROR: {
        const err = status.value as OnStatusErrorCallbackData;
        console.error('NativeAudioEngine: playback error', status.trackId, err?.code, err?.message);
        return;
      }
    }
  }

  private updateTime(data: OnStatusCallbackUpdateData | undefined): void {
    if (!data) return;
    const currentTime = Math.max(Math.floor(data.currentPosition || 0), this.resumeAt?.seconds ?? 0);
    const duration = Math.floor(data.duration || 0) || this.timeUpdate$.value.duration;
    this.timeUpdate$.next({ currentTime, duration });
  }

  private updateNavFlags(): void {
    this.hasNextFlag = this.playlist.length > 1 && this.index < this.playlist.length - 1;
    this.hasPreviousFlag = this.playlist.length > 1 && this.index > 0;
  }

  // === ITEMS ===

  /**
   * Native trackIds must be unique within the queue (the Android side drops
   * duplicate ids on add), but a reading plan can list the same chapter on
   * two different days — so the queue position is baked into the id, along
   * with the playlist generation so late events from a replaced playlist
   * can't be mistaken for the current one.
   */
  private nativeId(gen: number, index: number, track: Track): string {
    return `${gen}:${index}:${track.id}`;
  }

  private indexFromTrackId(trackId: string | undefined): number | null {
    if (!trackId) return null;
    const car = carTrack(trackId);
    if (car) {
      if (car.key !== this.carKey) return null;
      const at = car.indexIn(this.playlist);
      return at >= 0 ? at : null;
    }
    const [gen, idx] = trackId.split(':');
    if (Number(gen) !== this.generation) return null;
    const n = Number(idx);
    return Number.isInteger(n) && n >= 0 && n < this.playlist.length ? n : null;
  }

  private async toNativeItem(track: Track, index: number, gen: number): Promise<AudioTrack> {
    const local = await this.downloader.localUrl(track).catch(() => null);
    return {
      trackId: this.nativeId(gen, index, track),
      assetUrl: local || nativeSafeUrl(track.url),
      isStream: false,
      title: track.title,
      artist: ARTIST,
      album: track.book,
      albumArt: (await this.artwork()) ?? undefined,
    };
  }

  /**
   * Android (Media3) swaps a queued, non-current item in place without
   * touching the one that's playing, so it's done per chapter right away.
   *
   * iOS's plugin has no in-place swap: every replaceItem() rebuilds the whole
   * queue, and several in a row lose the position and leave the player paused.
   * So there the queue is rebuilt once, with every downloaded chapter, and
   * only when it is needed: on play(), or while playing if the next chapter
   * would still come from the network, once downloads go quiet.
   */
  private pendingLocal = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** iOS, queue just rebuilt: where the current chapter must go on from. */
  private resumeAt: { index: number; seconds: number } | null = null;

  private useLocalFileFor(track: Track): void {
    if (!this.playlist.some(t => t.id === track.id)) return;
    this.pendingLocal.add(track.id);
    if (this.platform === 'android') void this.flushLocalSwaps();
    else this.scheduleRebuild();
  }

  private nextIsPending(): boolean {
    const next = this.playlist[this.index + 1];
    return !!next && this.pendingLocal.has(next.id);
  }

  private scheduleRebuild(): void {
    if (this.platform === 'android' || !this.nextIsPending()) return;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      // Paused: play() does it.
      if (!this.isPlaying$.value || !this.nextIsPending()) return;
      this.rebuildWithLocalFiles(true).catch(err =>
        console.warn('NativeAudioEngine: could not bring in the local files', err));
    }, 4000);
  }

  /**
   * iOS: hands the queue over again, in one call, with the chapters downloaded
   * since, and goes on playing from the same point. Returns whether it did.
   */
  private async rebuildWithLocalFiles(onlyWhilePlaying = false): Promise<boolean> {
    if (this.changingQueue || !this.playlist.some(t => this.pendingLocal.has(t.id))) return false;
    const gen = this.generation;
    const ids = [...this.pendingLocal];
    const items = await Promise.all(this.playlist.map((t, i) => this.toNativeItem(t, i, gen)));
    if (gen !== this.generation || (onlyWhilePlaying && !this.isPlaying$.value)) return false;

    for (const id of ids) this.pendingLocal.delete(id);
    this.resumeAt = { index: this.index, seconds: this.timeUpdate$.value.currentTime };
    this.changingQueue++;
    try {
      await this.Playlist.setPlaylistItems({
        items,
        options: { startPaused: false, retainPosition: true, playFromId: items[this.index].trackId },
      });
    } catch (err) {
      this.resumeAt = null;
      throw err;
    } finally {
      this.changingQueue--;
    }
    return true;
  }

  /** The first position after a rebuild: if the plugin dropped the seek, do it here. */
  private checkResumed(data: OnStatusCallbackUpdateData | undefined): void {
    const at = this.resumeAt;
    if (!at || !data) return;
    this.resumeAt = null;
    if ((data.currentPosition || 0) < at.seconds - 2) this.seekTo(at.seconds);
  }

  private async flushLocalSwaps(): Promise<void> {
    const ids = new Set(this.pendingLocal);
    this.pendingLocal.clear();
    const gen = this.generation;
    await this.ready;
    for (let i = 0; i < this.playlist.length; i++) {
      if (gen !== this.generation) return;
      const track = this.playlist[i];
      if (i === this.index || !ids.has(track.id)) continue;
      try {
        const item = await this.toNativeItem(track, i, gen);
        if (item.assetUrl === nativeSafeUrl(track.url)) continue; // not actually local yet
        await this.Playlist.replaceItem({ index: i, item });
      } catch (err) {
        console.warn('NativeAudioEngine: could not swap in local file for', track.id, err);
      }
    }
  }
}
