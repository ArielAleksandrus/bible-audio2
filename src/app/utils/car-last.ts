import type { Track } from '../models/track';

/**
 * The last chapter heard, for the car to go on from ("Continue" and the play
 * button) with the app closed. There are two of these files, one per writer:
 * the app's (CAR_LAST_APP_FILE) and the native side's (car-last.json, written
 * while playing in the car); the car follows the latest `at`. Read by
 * BibleCarCatalog.java and CarPlayBibleCatalog.swift.
 */
export interface CarLast {
  bookIdx: number;
  chapter: number;
  /** Set when it was heard from a reading plan. */
  planId?: string;
  day?: number;
  positionMs: number;
  /** ms since epoch. */
  at: number;
}

/** How often the position is saved while playing (same in BibleCarMediaService.java and CarPlayPlaybackManager.swift). */
export const CAR_LAST_EVERY_MS = 10_000;

export function carLastOf(track: Track | null, seconds: number, at: number): CarLast | null {
  if (!track || track.bookIdx == null || !track.chapter) return null;
  return {
    bookIdx: track.bookIdx,
    chapter: track.chapter,
    ...(track.planId && track.planDay != null ? { planId: track.planId, day: track.planDay } : {}),
    positionMs: Math.max(0, Math.round(seconds * 1000)),
    at,
  };
}

/** A chapter counts as being heard after this long: the player announces it before its position. */
const SETTLE_MS = 1000;

/**
 * Follows the player and says what to save: a chapter that started, every
 * CAR_LAST_EVERY_MS while it plays, and when it is paused. A chapter only
 * selected, never played, is not saved: it must not take the place of what
 * was being heard in the car.
 */
export class CarLastTracker {
  private key = '';
  private since = 0;
  private savedAt: number | null = null;
  private wasPlaying = false;

  next(track: Track | null, seconds: number, playing: boolean, now: number): CarLast | null {
    const paused = this.wasPlaying && !playing;
    this.wasPlaying = playing;
    const last = carLastOf(track, seconds, now);
    if (!last) return null;
    const key = `${last.bookIdx}:${last.chapter}:${last.day ?? ''}:${last.planId ?? ''}`;
    if (key !== this.key) {
      this.key = key;
      this.since = now;
      this.savedAt = null;
      return null;
    }
    if (!playing && !paused) return null;
    if (this.savedAt === null ? now - this.since < SETTLE_MS : !paused && now - this.savedAt < CAR_LAST_EVERY_MS) return null;
    this.savedAt = now;
    return last;
  }
}
