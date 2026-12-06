import { TestBed } from '@angular/core/testing';
import { AlertController } from '@ionic/angular';

import { RATING_PROMPT_ENABLED, RatingPromptService } from './rating-prompt.service';
import { AnalyticsService } from './analytics.service';
import { AudioService } from './audio.service';
import { Track } from '../models/track';
import { appTestProviders } from '../../testing/test-providers';

const DAY = 24 * 60 * 60 * 1000;
const track = { id: 'otb-sl-1', book: 'Salmos', chapter: 1 } as Track;

describe('RatingPromptService', () => {
  let role: string;
  let created: any[];

  function setup() {
    localStorage.clear();
    created = [];
    role = 'later';
    TestBed.configureTestingModule({
      providers: [
        ...appTestProviders(),
        { provide: RATING_PROMPT_ENABLED, useValue: true },
        {
          provide: AlertController,
          useValue: {
            create: vi.fn(async (opts: unknown) => {
              created.push(opts);
              return { present: vi.fn().mockResolvedValue(undefined), onDidDismiss: vi.fn(async () => ({ role })) };
            }),
          },
        },
      ],
    });
    const service = TestBed.inject(RatingPromptService);
    const analytics = TestBed.inject(AnalyticsService);
    const event = vi.spyOn(analytics, 'event');
    service.platform = 'android';
    service.systemReview = vi.fn().mockResolvedValue(undefined);
    service.openStore = vi.fn();
    service.listen();
    return { service, analytics, event };
  }

  beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] }));
  afterEach(() => { vi.useRealTimers(); TestBed.resetTestingModule(); });

  it('asks only after a whole chapter, at the next opening', async () => {
    const { service, analytics } = setup();
    // The opening AnalyticsService announces at startup: nothing heard yet, so no question.
    await vi.advanceTimersByTimeAsync(5000);
    expect(created.length).toBe(0);
    expect(service.due(Date.now())).toBe(false);

    analytics.chapterCompleted$.next(track);
    // The same moment the chapter ended is not a later opening.
    expect(service.due(Date.now())).toBe(false);

    vi.advanceTimersByTime(DAY);
    analytics.opened$.next({ cold: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(created.length).toBe(1);
  });

  it('"Rate now" opens the store and never asks again', async () => {
    const { service, analytics, event } = setup();
    analytics.chapterCompleted$.next(track);
    vi.advanceTimersByTime(DAY);
    role = 'rate';
    await service.ask();
    expect(service.openStore).toHaveBeenCalledWith('market://details?id=live.nlabs.biblia');
    expect(event).toHaveBeenCalledWith('rating', { action: 'shown' });
    expect(event).toHaveBeenCalledWith('rating', { action: 'rate' });
    expect(service.due(Date.now() + 365 * DAY)).toBe(false);
  });

  it('"Not now" asks again a month later; "Don\'t ask again" is final', async () => {
    const { service, analytics, event } = setup();
    analytics.chapterCompleted$.next(track);
    vi.advanceTimersByTime(DAY);
    await service.ask();
    expect(event).toHaveBeenCalledWith('rating', { action: 'later' });
    expect(service.due(Date.now() + 10 * DAY)).toBe(false);
    expect(service.due(Date.now() + 31 * DAY)).toBe(true);

    role = 'never';
    await service.ask();
    expect(event).toHaveBeenCalledWith('rating', { action: 'never' });
    expect(service.due(Date.now() + 365 * DAY)).toBe(false);
  });

  it('does not interrupt a chapter that is playing, nor ask on the web', async () => {
    const { service, analytics } = setup();
    analytics.chapterCompleted$.next(track);
    vi.advanceTimersByTime(DAY);
    TestBed.inject(AudioService).isPlaying$.next(true);
    await service.ask();
    expect(created.length).toBe(0);
    TestBed.inject(AudioService).isPlaying$.next(false);
    service.platform = 'web';
    await service.ask();
    expect(created.length).toBe(0);
  });

  it('iOS: requests the system sheet with no dialog of ours, and again ~4 months later', async () => {
    const { service, analytics, event } = setup();
    service.platform = 'ios';
    analytics.chapterCompleted$.next(track);
    vi.advanceTimersByTime(DAY);
    await service.ask();
    expect(created.length).toBe(0);
    expect(service.systemReview).toHaveBeenCalledTimes(1);
    expect(service.openStore).not.toHaveBeenCalled();
    expect(event).toHaveBeenCalledWith('rating', { action: 'system' });
    expect(service.due(Date.now() + 31 * DAY)).toBe(false);
    expect(service.due(Date.now() + 121 * DAY)).toBe(true);
  });
});
