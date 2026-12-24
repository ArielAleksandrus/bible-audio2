import { CAR_LAST_EVERY_MS, CarLastTracker, carLastOf } from './car-last';
import type { Track } from '../models/track';

const track = (chapter: number, extra: Partial<Track> = {}): Track => ({
  id: `otb-Sl-${chapter}`, book: 'Salmos', bookIdx: 18, chapter, title: `Salmos ${chapter}`,
  fileName: '', url: '', status: 'done', ...extra,
});

describe('the last chapter heard, saved for the car', () => {
  it('carries the plan and the day when it comes from a plan', () => {
    expect(carLastOf(track(23, { planId: 'a', planDay: 2 }), 61.5, 9))
      .toEqual({ bookIdx: 18, chapter: 23, planId: 'a', day: 2, positionMs: 61500, at: 9 });
    expect(carLastOf(track(23), 0, 9)).toEqual({ bookIdx: 18, chapter: 23, positionMs: 0, at: 9 });
    expect(carLastOf(null, 0, 9)).toBeNull();
  });

  it('saves once it plays, from time to time, on a new chapter and on pause', () => {
    const t = new CarLastTracker();
    // The chapter is announced first, still with the previous one's position.
    expect(t.next(track(1), 700, true, 1000)).toBeNull();
    expect(t.next(track(1), 1, true, 2000)?.positionMs).toBe(1000);
    expect(t.next(track(1), 5, true, 6000)).toBeNull();
    expect(t.next(track(1), 11, true, 2000 + CAR_LAST_EVERY_MS)?.positionMs).toBe(11_000);
    expect(t.next(track(2), 11, true, 13_000)).toBeNull();
    expect(t.next(track(2), 1, true, 14_000)).toMatchObject({ chapter: 2, positionMs: 1000 });
    expect(t.next(track(2), 3, false, 16_000)?.positionMs).toBe(3000);
    expect(t.next(track(2), 3, false, 99_000)).toBeNull();
  });

  it('a chapter selected but not played is not saved', () => {
    const t = new CarLastTracker();
    expect(t.next(track(1), 0, false, 1)).toBeNull();
    expect(t.next(track(1), 0, false, 5000)).toBeNull();
    expect(t.next(track(1), 0, true, 6000)?.chapter).toBe(1);
    expect(t.next(track(5), 9, true, 7000)).toBeNull(); // chosen while the other one played…
    expect(t.next(track(5), 0, false, 7200)).toBeNull(); // …and left ready, paused
    expect(t.next(track(5), 0, false, 60_000)).toBeNull();
  });

  it('the same chapter in a plan and out of it are different items', () => {
    const t = new CarLastTracker();
    t.next(track(1), 0, true, 1);
    t.next(track(1), 1, true, 1001);
    const inPlan = track(1, { planId: 'a', planDay: 1 });
    expect(t.next(inPlan, 0, true, 1100)).toBeNull();
    expect(t.next(inPlan, 1, true, 2100)?.planId).toBe('a');
  });
});
