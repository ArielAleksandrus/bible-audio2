import { BehaviorSubject, Observable } from 'rxjs';
import { Track } from '../models/track';

/**
 * What the UI (mini player, Home, Plans) needs from a playback backend.
 * AudioService picks one implementation at startup:
 *
 * - WebAudioEngine: HTMLAudioElement + Media Session (PWA/browser).
 * - NativeAudioEngine: the OS media player via @dwbn/capacitor-plugin-playlist
 *   (Android Media3 foreground service / iOS AVQueuePlayer).
 */
/** What was chosen on the car's screen: a book, or a reading plan from one of its days on. */
export type CarQueue = { bookIdx: number } | { planId: string; startDay: number };

/**
 * Rebuilds, as app tracks, the queue the car made: the whole book, or the
 * plan's days, in order. Undefined when it can't be told (yet).
 */
export type CarQueueResolver = (queue: CarQueue) => Promise<Track[] | undefined>;

export interface AudioEngine {
  readonly currentTrack$: BehaviorSubject<Track | null>;
  readonly isPlaying$: BehaviorSubject<boolean>;
  readonly timeUpdate$: BehaviorSubject<{ currentTime: number; duration: number }>;
  /** Emits a chapter that played through to its end (drives plan progress). */
  readonly trackEnded$: Observable<Track | null>;

  playTrack(track: Track, playlist?: Track[], startIndex?: number): Promise<void>;
  playPlaylist(tracks: Track[], startIndex?: number): Promise<void>;
  /**
   * Queue a playlist and show its first chapter in the player without
   * starting it; the user's own tap on play (play()) starts it.
   */
  loadPlaylist(tracks: Track[], startIndex?: number): Promise<void>;
  setPlaylist(tracks: Track[], startIndex?: number): void;

  play(): void;
  pause(): void;
  toggle(): void;
  stop(): void;
  seekTo(seconds: number): void;
  skip(seconds: number): void;
  next(): void;
  previous(): void;
  hasNext(): boolean;
  hasPrevious(): boolean;

  /** 1 = normal speed. Stays in force across chapters until changed again. */
  setPlaybackRate(rate: number): void;
}
