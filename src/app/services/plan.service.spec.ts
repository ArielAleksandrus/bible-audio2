import { PlanService } from './plan.service';
import { Plan } from '../models/plan';

describe('PlanService.keepCompleted (what save() does before writing)', () => {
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
    expect(serv.keepCompleted(stale, stored)).toBe(true);
    expect(heard(stale, 1)).toEqual([true, true, false]);
    expect(heard(stale, 2)).toEqual([true]);
    expect(stale.goals[1].completed).toBe(true);
    expect(stale.goals[0].completed).toBe(false);
  });

  it('nothing to bring back: reports no change', () => {
    const same = structuredClone(stored);
    expect(serv.keepCompleted(same, stored)).toBe(false);
  });

  it('resetting a day unmarks only that day', () => {
    const reset = structuredClone(stored);
    reset.goals[0].portions.forEach(x => x.completed = false);
    reset.goals[0].completed = false;
    serv.keepCompleted(reset, stored, [1]);
    expect(heard(reset, 1)).toEqual([false, false, false]);
    expect(heard(reset, 2)).toEqual([true]);
  });

  it('a chapter that is not the same one in that position is not copied', () => {
    const other = fresh();
    other.goals[0].portions[0] = { bookIdx: MK, chapter: 9 };
    serv.keepCompleted(other, stored);
    expect(heard(other, 1)).toEqual([false, true, false]);
  });
});
