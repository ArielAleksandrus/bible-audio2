import { Injectable, inject } from '@angular/core';

import { Track } from '../models/track';
import { AnalyticsService } from './analytics.service';
import { AudioService } from './audio.service';
import { PreferencesService } from './preferences.service';

/** While playing, the time heard so far is reported at least this often (so a killed app loses little). */
const REPORT_EVERY_MS = 5 * 60 * 1000;
/** Slack for position updates that arrive late or in bursts. */
const SLACK_S = 3;

/**
 * How long people actually listen, chapter by chapter, for the statistics
 * panel: a `chapter_start` when a chapter starts playing, and `listen` events
 * with the real time heard (audio time divided by the speed).
 *
 * Time is counted from the player's position, not from a clock: each step
 * forward of the position counts, unless it is bigger than the time that
 * passed allows (that is a seek, not listening). In the store apps the page
 * may be asleep while the OS player plays on; the position then jumps forward
 * when the app wakes, and that jump counts, since the clock moved as much.
 * Works the same for both engines (web and native).
 */
@Injectable({ providedIn: 'root' })
export class ListeningStatsService {
  private readonly audio = inject(AudioService);
  private readonly analytics = inject(AnalyticsService);
  private readonly prefs = inject(PreferencesService);

  private track: Track | null = null;
  private lastPos = 0;
  private lastAt = 0;
  /** Audio seconds heard of `track` and not reported yet. */
  private audioSeconds = 0;
  private lastReportAt = Date.now();
  /** The chapter a `chapter_start` was last sent for. */
  private startedId: string | null = null;

  constructor() {
    this.audio.currentTrack$.subscribe(track => {
      if (track?.id === this.track?.id) return;
      this.report();
      this.track = track;
      this.lastPos = 0;
      this.lastAt = 0;
    });

    this.audio.isPlaying$.subscribe(playing => {
      const track = this.audio.currentTrack$.value;
      if (playing && track && track.id !== this.startedId) {
        this.startedId = track.id;
        this.analytics.chapterStarted(track);
      }
      if (!playing) this.report();
    });

    this.audio.timeUpdate$.subscribe(({ currentTime }) => this.position(currentTime));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.report();
    });
  }

  private position(pos: number) {
    if (!this.track || !isFinite(pos)) return;
    const now = Date.now();
    if (this.lastAt) {
      const step = pos - this.lastPos;
      const allowed = ((now - this.lastAt) / 1000) * this.rate() + SLACK_S;
      if (step > 0 && step <= allowed) this.audioSeconds += step;
    }
    this.lastPos = pos;
    this.lastAt = now;
    if (now - this.lastReportAt >= REPORT_EVERY_MS) this.report();
  }

  private report() {
    this.lastReportAt = Date.now();
    if (!this.track || this.audioSeconds < 1) return;
    const rate = this.rate();
    this.analytics.listened(this.track, this.audioSeconds / rate, rate);
    this.audioSeconds = 0;
  }

  private rate(): number {
    return this.prefs.playbackRate || 1;
  }
}
