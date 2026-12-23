import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { PlanProgressService } from './plan-progress.service';
import { AudioService } from './audio.service';
import { PlanService } from './plan.service';
import { PlanStatsService } from './plan-stats.service';
import { PlanCelebrationService } from './plan-celebration.service';
import { appTestProviders } from '../../testing/test-providers';
import { Plan } from '../models/plan';
import { Track } from '../models/track';

describe('PlanProgressService', () => {
  const MK = 40; // Marcos
  let ended: BehaviorSubject<Track | null>;
  let stored: Record<string, Plan>;
  let service: PlanProgressService;

  const plan = (): Plan => ({
    id: 'annual', title: 'Annual', days: 2, status: 'started',
    goals: [
      { day: 1, portions: [{ bookIdx: MK, chapter: 6 }, { bookIdx: MK, chapter: 7 }] },
      { day: 2, portions: [{ bookIdx: MK, chapter: 8 }] },
    ],
  });
  const track = (chapter: number, extra: Partial<Track> = {}): Track => ({
    id: `x-mc-${chapter}`, book: 'Marcos', chapter, title: `Marcos ${chapter}`, fileName: '', url: '',
    status: 'done', bookIdx: MK, planId: 'annual', planDay: 1, ...extra,
  });
  const settle = () => new Promise(r => setTimeout(r, 0));

  beforeEach(() => {
    ended = new BehaviorSubject<Track | null>(null);
    stored = { annual: plan() };
    TestBed.configureTestingModule({
      providers: [
        ...appTestProviders(),
        { provide: AudioService, useValue: { trackEnded$: ended } },
        { provide: PlanService, useValue: {
          get: vi.fn(async (id: string) => structuredClone(stored[id])),
          save: vi.fn(async (p: Plan) => { stored[p.id] = structuredClone(p); }),
          stoppedAt: new PlanService(null as never).stoppedAt,
          catalogPlans: vi.fn(async () => [{ ...plan(), status: undefined }]),
          catalogHasAll: vi.fn(() => true),
          incrementCompletionCount: vi.fn(async () => 1),
        } },
        { provide: PlanStatsService, useValue: { countComplete: vi.fn(), countStart: vi.fn() } },
        { provide: PlanCelebrationService, useValue: { show: vi.fn(async () => {}) } },
      ],
    });
    service = TestBed.inject(PlanProgressService);
  });

  it('marks the chapter heard to its end with the Plans page closed', async () => {
    ended.next(track(6));
    await settle();
    expect(stored['annual'].goals[0].portions[0].completed).toBe(true);
    expect(stored['annual'].goals[0].completed).toBe(false);
    expect(stored['annual'].stoppedAt).toEqual({ day: 1, portionIdx: 1 });
  });

  describe('heard in the car', () => {
    const heard = (chapter: number, at: number, day = 1) => ({ planId: 'annual', day, bookIdx: MK, chapter, at });

    it('says when it is done with a chapter, so the car file can go', async () => {
      expect(await service.heardInCar(heard(6, 4000))).toBe(true);
      // Heard twice in the car (or also with the app open): marked once, still done.
      expect(await service.heardInCar(heard(6, 5000))).toBe(true);
      expect(stored['annual'].goals[0].portions.filter(p => p.completed).length).toBe(1);
    });

    it('asks to try again later when it could not save, without losing the next chapters', async () => {
      const planServ = TestBed.inject(PlanService) as unknown as { save: ReturnType<typeof vi.fn> };
      planServ.save.mockRejectedValueOnce(new Error('IndexedDB busy'));
      expect(await service.heardInCar(heard(6, 4000))).toBe(false);
      expect(stored['annual'].goals[0].portions[0].completed).toBeFalsy();
      expect(await service.heardInCar(heard(7, 4100))).toBe(true);
      expect(await service.heardInCar(heard(6, 4000))).toBe(true);
      expect(stored['annual'].goals[0].completed).toBe(true);
    });

    it('a plan it cannot find: tried again later unless the plans were all loaded', async () => {
      const planServ = TestBed.inject(PlanService) as unknown as { catalogHasAll: ReturnType<typeof vi.fn> };
      const other = { ...heard(6, 4000), planId: 'not-loaded' };
      planServ.catalogHasAll.mockReturnValue(false);
      expect(await service.heardInCar(other)).toBe(false);
      planServ.catalogHasAll.mockReturnValue(true);
      expect(await service.heardInCar(other)).toBe(true);
      expect(stored['not-loaded']).toBeUndefined();
    });

    it('marks the chapter, but not for a run started later', async () => {
      stored['annual'].startedAt = new Date(5000).toISOString();
      await service.heardInCar(heard(6, 4000));
      expect(stored['annual'].goals[0].portions[0].completed).toBeFalsy();
      await service.heardInCar(heard(6, 6000));
      expect(stored['annual'].goals[0].portions[0].completed).toBe(true);
    });

    it('starts a plan that was not under way', async () => {
      delete stored['annual'];
      await service.heardInCar(heard(6, 4000));
      await service.heardInCar(heard(7, 5000));
      expect(stored['annual'].status).toBe('started');
      expect(stored['annual'].goals[0].completed).toBe(true);
    });

    it('does not start over a plan its last chapter just finished', async () => {
      const done = { ...plan(), status: 'completed' as const, updatedAt: 10_000 };
      for (const goal of done.goals) for (const p of goal.portions) (p as { completed?: boolean }).completed = true;
      stored['annual'] = done;
      await service.heardInCar(heard(8, 9_900, 2));
      expect(stored['annual'].status).toBe('completed');
    });
  });

  it('keeps both chapters when two end close together', async () => {
    ended.next(track(6));
    ended.next(track(7));
    await settle();
    expect(stored['annual'].goals[0].completed).toBe(true);
    expect(stored['annual'].daysRemaining).toBe(1);
  });

  it('leaves plans alone for chapters not played from a plan', async () => {
    const updates: Plan[] = [];
    service.planUpdated$.subscribe(p => updates.push(p));
    ended.next(track(6, { planId: undefined, planDay: undefined }));
    await settle();
    expect(stored['annual'].goals[0].portions[0].completed).toBeUndefined();
    expect(updates).toEqual([]);
  });

  it('completes the plan after its last chapter', async () => {
    const celebration = TestBed.inject(PlanCelebrationService);
    for (const [chapter, day] of [[6, 1], [7, 1], [8, 2]]) ended.next(track(chapter, { planDay: day }));
    await settle();
    expect(stored['annual'].status).toBe('completed');
    expect(TestBed.inject(PlanStatsService).countComplete).toHaveBeenCalledWith('annual');
    // the celebration opens once, with the plan and how many times it was finished
    expect(celebration.show).toHaveBeenCalledTimes(1);
    expect(vi.mocked(celebration.show).mock.calls[0][0].id).toBe('annual');
  });
});
