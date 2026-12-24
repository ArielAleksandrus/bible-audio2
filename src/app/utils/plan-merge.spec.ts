import { mergePlans, progressScore, sameRun } from './plan-merge';
import { Plan } from '../models/plan';

describe('mergePlans (most advanced progress wins)', () => {
  const MK = 40;
  const START = '2026-12-01T10:00:00.000Z';
  const fresh = (over: Partial<Plan> = {}): Plan => ({
    id: 'p', title: 'p', days: 3, status: 'started', startedAt: START,
    goals: [
      { day: 1, portions: [{ bookIdx: MK, chapter: 1 }, { bookIdx: MK, chapter: 2 }] },
      { day: 2, portions: [{ bookIdx: MK, chapter: 3 }, { bookIdx: MK, chapter: 4 }] },
      { day: 3, portions: [{ bookIdx: MK, chapter: 5 }] },
    ],
    ...over,
  });
  /** Marks the given [day, portionIdx] pairs as heard, as the app would. */
  const heard = (p: Plan, ...marks: [number, number][]): Plan => {
    for (const [day, idx] of marks) p.goals.find(g => g.day === day)!.portions[idx].completed = true;
    for (const g of p.goals) g.completed = g.portions.every(x => x.completed);
    return p;
  };
  const marks = (p: Plan) => p.goals.map(g => g.portions.map(x => !!x.completed));

  it('local more advanced (heard offline) wins over the older cloud copy', () => {
    const local = heard(fresh({ updatedAt: 1 }), [1, 0], [1, 1], [2, 0]);
    const remote = heard(fresh({ updatedAt: 2 }), [1, 0]); // newer timestamp, less progress
    const m = mergePlans(local, remote);
    expect(marks(m.plan)).toEqual([[true, true], [true, false], [false]]);
    expect(m.localChanged).toBe(false);
    expect(m.remoteChanged).toBe(true);
    expect(m.plan.stoppedAt).toEqual({ day: 2, portionIdx: 1 });
    expect(m.plan.daysRemaining).toBe(2);
  });

  it('cloud more advanced (another device) wins over the older local copy', () => {
    const local = heard(fresh({ updatedAt: 5 }), [1, 0]);
    const remote = heard(fresh({ updatedAt: 1 }), [1, 0], [1, 1], [2, 0], [2, 1]);
    const m = mergePlans(local, remote);
    expect(marks(m.plan)).toEqual([[true, true], [true, true], [false]]);
    expect(m.localChanged).toBe(true);
    expect(m.remoteChanged).toBe(false);
  });

  it('progress made on each side (offline phone + another device) is kept from both', () => {
    const local = heard(fresh(), [1, 0], [2, 0]);
    const remote = heard(fresh(), [1, 1], [3, 0]);
    const m = mergePlans(local, remote);
    expect(marks(m.plan)).toEqual([[true, true], [true, false], [true]]);
    expect(m.plan.goals.map(g => !!g.completed)).toEqual([true, false, true]);
    expect(m.localChanged).toBe(true);
    expect(m.remoteChanged).toBe(true);
  });

  it('the same progress on both sides changes nothing', () => {
    const local = heard(fresh({ updatedAt: 1, lastUsedAt: 1 }), [1, 0]);
    const remote = heard(fresh({ updatedAt: 9, lastUsedAt: 9 }), [1, 0]);
    const m = mergePlans(local, remote);
    expect(m.localChanged).toBe(false);
    expect(m.remoteChanged).toBe(false);
    expect(m.plan.lastUsedAt).toBe(9);
    expect(m.plan.updatedAt).toBe(9);
  });

  it('never changes its arguments', () => {
    const local = heard(fresh(), [1, 0]);
    const remote = heard(fresh(), [2, 0]);
    const before = [structuredClone(local), structuredClone(remote)];
    mergePlans(local, remote);
    expect([local, remote]).toEqual(before);
  });

  it('a plan restarted here (newer run) is not filled with the old run from the cloud', () => {
    const local = fresh({ startedAt: '2026-12-20T08:00:00.000Z' });
    const remote = heard(fresh(), [1, 0], [1, 1], [2, 0]);
    const m = mergePlans(local, remote);
    expect(progressScore(m.plan)).toBe(0);
    expect(m.plan.startedAt).toBe('2026-12-20T08:00:00.000Z');
    expect(m.localChanged).toBe(false);
    expect(m.remoteChanged).toBe(true);
  });

  it('a plan restarted on another device (newer run in the cloud) replaces the old run here', () => {
    const local = heard(fresh(), [1, 0], [1, 1]);
    const remote = heard(fresh({ startedAt: '2026-12-20T08:00:00.000Z' }), [1, 0]);
    const m = mergePlans(local, remote);
    expect(marks(m.plan)).toEqual([[true, false], [false, false], [false]]);
    expect(m.localChanged).toBe(true);
    expect(m.remoteChanged).toBe(false);
  });

  it('a copy without startedAt (older app) counts as the same run', () => {
    const local = heard(fresh({ startedAt: undefined }), [1, 0]);
    const remote = heard(fresh(), [1, 1]);
    expect(sameRun(local, remote)).toBe(true);
    const m = mergePlans(local, remote);
    expect(marks(m.plan)[0]).toEqual([true, true]);
    expect(m.plan.startedAt).toBe(START);
  });

  it('a finished plan stays finished', () => {
    const all: [number, number][] = [[1, 0], [1, 1], [2, 0], [2, 1], [3, 0]];
    const remote = heard(fresh({ status: 'completed' }), ...all);
    const local = heard(fresh(), [1, 0], [1, 1], [2, 0], [2, 1]);
    const m = mergePlans(local, remote);
    expect(m.plan.status).toBe('completed');
    expect(m.localChanged).toBe(true);
  });

  it('a mark in a position that holds another chapter on the other side is not copied', () => {
    const remote = heard(fresh(), [2, 0], [2, 1]);
    remote.goals[0].portions[0].chapter = 99;
    const local = heard(fresh(), [1, 0]);
    const m = mergePlans(local, remote);
    expect(m.plan.goals[0].portions[0]).toEqual({ bookIdx: MK, chapter: 99 });
    expect(marks(m.plan)[1]).toEqual([true, true]);
  });

  it('a day unmarked on one side is not marked again by the other, whichever side it is', () => {
    const before = heard(fresh(), [1, 0], [1, 1], [2, 0]);
    const reset = heard(fresh(), [2, 0]);
    reset.goals[0].resetAt = 5;
    for (const [m, mine] of [[mergePlans(reset, before), true], [mergePlans(before, reset), false]] as const) {
      expect(marks(m.plan)).toEqual([[false, false], [true, false], [false]]);
      expect(m.plan.goals[0].resetAt).toBe(5);
      expect(m.localChanged).toBe(!mine);
      expect(m.remoteChanged).toBe(mine);
    }
  });

  it('a day unmarked in a plan finished on the other side leaves it under way', () => {
    const all: [number, number][] = [[1, 0], [1, 1], [2, 0], [2, 1], [3, 0]];
    const reset = heard(fresh(), ...all.slice(2));
    reset.goals[0].resetAt = 5;
    const m = mergePlans(reset, heard(fresh({ status: 'completed' }), ...all));
    expect(m.plan.status).toBe('started');
  });

  it('a run started without knowing the older one joins it', () => {
    const local = heard(fresh({ startedAt: '2026-12-20T08:00:00.000Z', replaces: [] }), [3, 0]);
    const m = mergePlans(local, heard(fresh(), [1, 0]));
    expect(marks(m.plan)).toEqual([[true, false], [false, false], [true]]);
    expect(m.plan.startedAt).toBe(START);
    expect(m.plan.replaces).toBeUndefined();
  });
});
