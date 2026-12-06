import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';

import { ListeningStatsService } from './listening-stats.service';
import { AnalyticsService } from './analytics.service';
import { AudioService } from './audio.service';
import { PreferencesService } from './preferences.service';
import { Track } from '../models/track';
import { appTestProviders } from '../../testing/test-providers';

const t1 = { id: 'otb-gn-1', book: 'Gênesis', chapter: 1 } as Track;
const t2 = { id: 'otb-gn-2', book: 'Gênesis', chapter: 2 } as Track;

describe('ListeningStatsService', () => {
  let audio: {
    currentTrack$: BehaviorSubject<Track | null>;
    isPlaying$: BehaviorSubject<boolean>;
    timeUpdate$: BehaviorSubject<{ currentTime: number; duration: number }>;
    trackEnded$: Subject<Track | null>;
  };
  let analytics: { chapterStarted: ReturnType<typeof vi.fn>; listened: ReturnType<typeof vi.fn> };

  function at(seconds: number) {
    audio.timeUpdate$.next({ currentTime: seconds, duration: 300 });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    audio = {
      currentTrack$: new BehaviorSubject<Track | null>(null),
      isPlaying$: new BehaviorSubject(false),
      timeUpdate$: new BehaviorSubject({ currentTime: 0, duration: 0 }),
      trackEnded$: new Subject(),
    };
    analytics = { chapterStarted: vi.fn(), listened: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        ...appTestProviders(),
        { provide: AudioService, useValue: audio },
        { provide: AnalyticsService, useValue: analytics },
      ],
    });
    TestBed.inject(ListeningStatsService);
  });
  afterEach(() => { vi.useRealTimers(); TestBed.resetTestingModule(); });

  it('reports the time heard when paused, and a start once per chapter', () => {
    audio.currentTrack$.next(t1);
    audio.isPlaying$.next(true);
    at(0);
    for (let s = 1; s <= 60; s += 1) { vi.advanceTimersByTime(1000); at(s); }
    audio.isPlaying$.next(false);
    expect(analytics.listened).toHaveBeenCalledWith(t1, 60, 1);

    audio.isPlaying$.next(true);
    expect(analytics.chapterStarted).toHaveBeenCalledTimes(1);
  });

  it('does not count a seek forward as listening', () => {
    audio.currentTrack$.next(t1);
    audio.isPlaying$.next(true);
    at(0);
    vi.advanceTimersByTime(10_000); at(10);
    vi.advanceTimersByTime(1000); at(200); // seek
    vi.advanceTimersByTime(5000); at(205);
    audio.currentTrack$.next(t2);
    expect(analytics.listened).toHaveBeenCalledWith(t1, 15, 1);
  });

  it('counts real time at a faster speed, and a jump after the app slept', () => {
    TestBed.inject(PreferencesService).setPlaybackRate(1.5);
    audio.currentTrack$.next(t1);
    audio.isPlaying$.next(true);
    at(0);
    // The app slept two minutes while the OS player played on at 1.5×: 180 s of audio.
    vi.advanceTimersByTime(120_000); at(180);
    audio.isPlaying$.next(false);
    expect(analytics.listened).toHaveBeenCalledWith(t1, 120, 1.5);
  });
});
