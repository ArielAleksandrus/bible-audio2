import { PlanService } from './plan.service';
import { Plan } from '../models/plan';

describe('PlanService.reconcile (what save() does before writing)', () => {
  const MK = 40;
  const fresh = (): Plan => ({
    id: 'p', title: 'p', days: 2, status: 'started',
    goals: [
      { day: 1, portions: [{ bookIdx: MK, chapter: 1 }, { bookIdx: MK, chapter: 2 }, { bookIdx: MK, chapter: 3 }] },
      { day: 2, portions: [{ bookIdx: MK, chapter: 4 }] },
    ],
  });
  const heard = (p: Plan, day: number) =>
    p.goals.find(g => g.day === day)!.portions.map(x => !!x.completed);
  const serv = new PlanService(null as never);
  let stored: Plan;

  beforeEach(() => {
    stored = fresh();
    stored.goals[0].portions[0].completed = true;
    stored.goals[0].portions[1].completed = true;
    stored.goals[1].portions[0].completed = stored.goals[1].completed = true;
  });

  it('an older copy (no marks) gets back the chapters already heard', () => {
    const stale = fresh();
    serv.reconcile(stale, stored);
    expect(heard(stale, 1)).toEqual([true, true, false]);
    expect(heard(stale, 2)).toEqual([true]);
    expect(stale.goals[1].completed).toBe(true);
    expect(stale.goals[0].completed).toBe(false);
  });

  it('nothing to bring back: changes nothing', () => {
    const same = structuredClone(stored);
    serv.reconcile(same, stored);
    expect(heard(same, 1)).toEqual(heard(stored, 1));
    expect(heard(same, 2)).toEqual(heard(stored, 2));
    expect(same.stoppedAt).toBeUndefined();
  });

  it('resetting a day unmarks only that day', () => {
    const reset = structuredClone(stored);
    reset.goals[0].portions.forEach(x => x.completed = false);
    reset.goals[0].completed = false;
    serv.reconcile(reset, stored, { resetDays: [1] });
    expect(heard(reset, 1)).toEqual([false, false, false]);
    expect(heard(reset, 2)).toEqual([true]);
  });

  it('a chapter that is not the same one in that position is not copied', () => {
    const other = fresh();
    other.goals[0].portions[0] = { bookIdx: MK, chapter: 9 };
    serv.reconcile(other, stored);
    expect(heard(other, 1)).toEqual([false, true, false]);
  });

  it('a copy from before the day was unmarked does not bring its marks back', () => {
    const stale = structuredClone(stored);
    const reset = structuredClone(stored);
    reset.goals[0].portions.forEach(x => x.completed = false);
    serv.reconcile(reset, stored, { resetDays: [1] });
    expect(reset.goals[0].resetAt).toBeGreaterThan(0);
    serv.reconcile(stale, reset);
    expect(heard(stale, 1)).toEqual([false, false, false]);
    expect(heard(stale, 2)).toEqual([true]);
  });

  it('unmarking twice always leaves a later reset, even with the clock behind', () => {
    const future = Date.now() + 3_600_000;
    stored.goals[0].resetAt = future;
    const reset = structuredClone(stored);
    serv.reconcile(reset, stored, { resetDays: [1] });
    expect(reset.goals[0].resetAt).toBe(future + 1);
  });

  describe('runs of the plan', () => {
    const OLD = '2026-12-01T10:00:00.000Z';
    const NEW = '2026-12-20T10:00:00.000Z';
    beforeEach(() => { stored.startedAt = OLD; });

    it('a run restarted elsewhere is saved whole, without the old marks', () => {
      const newer = { ...fresh(), startedAt: NEW };
      serv.reconcile(newer, stored);
      expect(heard(newer, 1)).toEqual([false, false, false]);
      expect(newer.startedAt).toBe(NEW);
    });

    it('an old copy saved over a newer run becomes the newer run', () => {
      const newer = { ...fresh(), startedAt: NEW };
      const old = structuredClone(stored);
      serv.reconcile(old, newer);
      expect(old).toEqual(newer);
    });

    it('starting over notes the run it replaces; a first start notes none', () => {
      const again = { ...fresh(), startedAt: NEW };
      serv.reconcile(again, stored, { restart: true });
      expect(again.replaces).toEqual([Date.parse(OLD)]);
      const first = { ...fresh(), startedAt: NEW };
      serv.reconcile(first, undefined, { restart: true });
      expect(first.replaces).toEqual([]);
    });
  });
});
