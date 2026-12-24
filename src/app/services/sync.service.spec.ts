import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';

import { SyncService, SYNC_ENABLED } from './sync.service';
import { AuthService } from './auth.service';
import { PlanService, SaveOptions } from './plan.service';
import { PLAN_REMOTE, PlanRemote, RemoteCompletion, SYNC_TRIGGERS, SyncTriggers } from '../storage/plan-remote';
import { Plan } from '../models/plan';
import { PlanProgressService, CarHeardChapter } from './plan-progress.service';
import { AudioService } from './audio.service';
import { AnalyticsService } from './analytics.service';
import { PlanStatsService } from './plan-stats.service';
import { PlanCelebrationService } from './plan-celebration.service';
import { replacedRuns } from '../utils/plan-merge';
import type { RemovedPlanRuns } from '../utils/removed-plan-runs';
import { CarHeardFolder, drainCarHeard } from '../utils/car-heard-drain';

const MK = 40;
const UID = 'u1';
const START = '2026-12-01T10:00:00.000Z';

const fresh = (over: Partial<Plan> = {}): Plan => ({
  id: 'annual', title: 'Annual', days: 3, status: 'started', startedAt: START,
  goals: [
    { day: 1, portions: [{ bookIdx: MK, chapter: 1 }, { bookIdx: MK, chapter: 2 }] },
    { day: 2, portions: [{ bookIdx: MK, chapter: 3 }, { bookIdx: MK, chapter: 4 }] },
    { day: 3, portions: [{ bookIdx: MK, chapter: 5 }] },
  ],
  ...over,
});
const heard = (p: Plan, ...marks: [number, number][]): Plan => {
  for (const [day, idx] of marks) p.goals.find(g => g.day === day)!.portions[idx].completed = true;
  for (const g of p.goals) g.completed = g.portions.every(x => x.completed);
  return p;
};
const marks = (p: Plan | undefined) => p?.goals.map(g => g.portions.map(x => !!x.completed));
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)); };

/**
 * Firestore as the app sees it: online, reads come from the server; offline,
 * from the device cache (which already includes this device's own writes),
 * and writes only resolve once the server has them.
 */
class FakeRemote implements PlanRemote {
  server = new Map<string, Plan>();
  cache = new Map<string, Plan>();
  online = true;
  private queue: (() => void)[] = [];
  completions: Record<string, RemoteCompletion> = {};

  async listPlans(): Promise<Plan[]> {
    if (this.online) this.cache = new Map([...this.server].map(([k, v]) => [k, structuredClone(v)]));
    return [...this.cache.values()].map(p => structuredClone(p));
  }
  async getPlan(_uid: string, id: string): Promise<Plan | undefined> {
    if (this.online && this.server.has(id)) this.cache.set(id, structuredClone(this.server.get(id)!));
    const p = this.online ? this.server.get(id) : this.cache.get(id);
    return p && structuredClone(p);
  }
  putPlan(_uid: string, plan: Plan): Promise<void> {
    const copy = structuredClone(plan);
    this.cache.set(plan.id, copy);
    const apply = () => void this.server.set(plan.id, structuredClone(copy));
    if (this.online) { apply(); return Promise.resolve(); }
    return new Promise(res => this.queue.push(() => { apply(); res(); }));
  }
  deletePlan(_uid: string, id: string): Promise<void> {
    this.cache.delete(id);
    const apply = () => void this.server.delete(id);
    if (this.online) { apply(); return Promise.resolve(); }
    return new Promise(res => this.queue.push(() => { apply(); res(); }));
  }
  async listCompletions() { return structuredClone(this.completions); }
  async putCompletion(_uid: string, id: string, count: number, lastCompletedAt?: number) {
    this.completions[id] = lastCompletedAt ? { count, lastCompletedAt } : { count };
  }
  async deleteAll() { this.server.clear(); this.cache.clear(); }

  goOffline() { this.online = false; }
  goOnline() { this.online = true; const q = this.queue; this.queue = []; q.forEach(f => f()); }
  /** The app was closed and Firestore's queue didn't survive (cache fell back to memory). */
  loseQueue() { this.queue = []; this.cache = new Map(); }
  get queued() { return this.queue.length; }
}

/** PlanService over a Map, with the real reconcile/stoppedAt rules. */
class FakePlanService {
  store = new Map<string, Plan>();
  planSaved$ = new Subject<Plan>();
  planDeleted$ = new Subject<string>();
  completionCountChanged$ = new Subject<{ planId: string; count: number; lastCompletedAt?: number }>();
  private real = new PlanService(null as never);
  private removed = (this.real as unknown as { removed: RemovedPlanRuns }).removed;
  counts: Record<string, number> = {};

  async get(id: string) { const p = this.store.get(id); return p && structuredClone(p); }
  async getAll() { return [...this.store.values()].map(p => structuredClone(p)); }
  async save(plan: Plan, opts: SaveOptions = {}) {
    this.real.reconcile(plan, this.store.get(plan.id), opts);
    plan.updatedAt = Date.now();
    this.store.set(plan.id, structuredClone(plan));
    if (opts.restart) this.removed.forget(plan.id);
    if (!opts.silent) this.planSaved$.next(plan);
  }
  async delete(id: string) {
    this.removed.add(id, replacedRuns(this.store.get(id)));
    this.store.delete(id);
    this.planDeleted$.next(id);
  }
  stoppedAt(plan: Plan) { return this.real.stoppedAt(plan); }
  async catalogPlans() { return [fresh({ status: undefined, startedAt: undefined })]; }
  catalogHasAll() { return true; }
  async incrementCompletionCount() { return 1; }
  async getAllCompletionCounts() { return { ...this.counts }; }
  async getAllCompletionDates() { return {}; }
  async setCompletionCount(id: string, count: number, lastCompletedAt?: number) {
    this.counts[id] = count;
    this.completionCountChanged$.next({ planId: id, count, lastCompletedAt });
  }
}

describe('SyncService (offline progress and reconnection)', () => {
  let remote: FakeRemote;
  let plans: FakePlanService;
  let user$: BehaviorSubject<{ uid: string } | null>;
  let reconnect: (() => void)[];
  let resume: (() => void)[];

  const triggers: SyncTriggers = {
    onReconnect: fn => void reconnect.push(fn),
    onResume: fn => void resume.push(fn),
  };

  /** Opens the app: a new SyncService (as after the app was closed), signed in. */
  const openApp = () => {
    TestBed.resetTestingModule();
    reconnect = [];
    resume = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: SYNC_ENABLED, useValue: true },
        { provide: PLAN_REMOTE, useValue: remote },
        { provide: SYNC_TRIGGERS, useValue: triggers },
        { provide: PlanService, useValue: plans },
        { provide: AuthService, useValue: { user$, get currentUser() { return user$.value; } } },
        // For the chapters heard in the car (PlanProgressService.heardInCar).
        { provide: AudioService, useValue: { trackEnded$: new BehaviorSubject(null) } },
        { provide: AnalyticsService, useValue: { planStarted: () => {}, planCompleted: () => {} } },
        { provide: PlanStatsService, useValue: { countStart: () => {}, countComplete: () => {} } },
        { provide: PlanCelebrationService, useValue: { show: async () => {} } },
      ],
    });
    return TestBed.inject(SyncService);
  };

  /** A chapter heard to its end, as PlanProgressService saves it. */
  const hear = async (day: number, idx: number) => {
    const p = (await plans.get('annual'))!;
    heard(p, [day, idx]);
    await plans.save(p);
    await settle();
  };

  beforeEach(() => {
    localStorage.clear();
    remote = new FakeRemote();
    plans = new FakePlanService();
    user$ = new BehaviorSubject<{ uid: string } | null>({ uid: UID });
    const start = heard(fresh(), [1, 0]);
    plans.store.set('annual', structuredClone(start));
    remote.server.set('annual', structuredClone(start));
  });

  it('progress heard offline stays on the device and survives reopening the app offline', async () => {
    openApp();
    await settle();
    remote.goOffline();
    await hear(1, 1);
    await hear(2, 0);

    // The app is closed and opened again, still without internet.
    const sync = openApp();
    await settle();
    await sync.syncNow(); // must not hang waiting on writes the server can't confirm yet

    expect(marks(plans.store.get('annual'))).toEqual([[true, true], [true, false], [false]]);
    expect(marks(remote.server.get('annual'))).toEqual([[true, false], [false, false], [false]]);
    expect(sync.unsyncedPlanIds()).toEqual(['annual']);
  });

  it('when the connection comes back, the offline progress is sent without reopening the app', async () => {
    const sync = openApp();
    await settle();
    remote.goOffline();
    await hear(1, 1);
    await hear(2, 0);
    remote.loseQueue(); // even if Firestore's own offline queue was lost

    remote.goOnline();
    reconnect.forEach(fn => fn());
    await new Promise(r => setTimeout(r, 600)); // debounce
    await sync.syncNow();
    await settle();

    expect(marks(remote.server.get('annual'))).toEqual([[true, true], [true, false], [false]]);
    expect(sync.unsyncedPlanIds()).toEqual([]);
  });

  it('returning to the app also syncs (resume)', async () => {
    const sync = openApp();
    await settle();
    remote.goOffline();
    await hear(1, 1);
    remote.loseQueue();
    remote.goOnline();
    resume.forEach(fn => fn());
    await new Promise(r => setTimeout(r, 600));
    await sync.syncNow();
    await settle();
    expect(marks(remote.server.get('annual'))![0]).toEqual([true, true]);
  });

  it('pending offline progress from a previous session is sent on the next app start', async () => {
    openApp();
    await settle();
    remote.goOffline();
    await hear(1, 1);
    remote.loseQueue();
    remote.goOnline();

    openApp(); // app reopened with internet: sign-in restore triggers the sync
    await settle();
    expect(marks(remote.server.get('annual'))![0]).toEqual([true, true]);
  });

  it('the cloud is more advanced (another device): the device takes that progress', async () => {
    remote.server.set('annual', heard(fresh(), [1, 0], [1, 1], [2, 0], [2, 1]));
    const sync = openApp();
    await settle();
    await sync.syncNow();
    expect(marks(plans.store.get('annual'))).toEqual([[true, true], [true, true], [false]]);
    expect(plans.store.get('annual')!.stoppedAt).toEqual({ day: 3, portionIdx: 0 });
  });

  it('progress on both sides (offline here, another device there) is joined on both', async () => {
    const sync = openApp();
    await settle();
    remote.goOffline();
    await hear(1, 1);
    remote.loseQueue();
    // meanwhile another device heard day 3
    remote.server.set('annual', heard(fresh(), [1, 0], [3, 0]));
    remote.goOnline();
    await sync.syncNow();
    await settle();
    const both = [[true, true], [false, false], [true]];
    expect(marks(plans.store.get('annual'))).toEqual(both);
    expect(marks(remote.server.get('annual'))).toEqual(both);
  });

  it('a device with an older copy cannot put the cloud back when it saves', async () => {
    openApp();
    await settle();
    // another device got further meanwhile; this one never re-read the cloud
    remote.server.set('annual', heard(fresh(), [1, 0], [1, 1], [2, 0]));
    const stale = (await plans.get('annual'))!;
    stale.lastUsedAt = Date.now();
    await plans.save(stale); // e.g. "Abrir" on the plans page
    await settle();
    expect(marks(remote.server.get('annual'))).toEqual([[true, true], [true, false], [false]]);
    expect(marks(plans.store.get('annual'))).toEqual([[true, true], [true, false], [false]]);
  });

  it('a plan restarted here is not refilled from the old run in the cloud', async () => {
    remote.server.set('annual', heard(fresh(), [1, 0], [1, 1], [2, 0]));
    const sync = openApp();
    await settle();
    await sync.syncNow();
    const restarted = fresh({ startedAt: '2026-12-22T09:00:00.000Z' });
    await plans.save(restarted, { restart: true });
    await settle();
    await sync.syncNow();
    expect(marks(plans.store.get('annual'))).toEqual([[false, false], [false, false], [false]]);
    expect(remote.server.get('annual')!.startedAt).toBe('2026-12-22T09:00:00.000Z');
  });

  it('a plan deleted offline is not brought back by the cloud copy', async () => {
    const sync = openApp();
    await settle();
    remote.goOffline();
    await plans.delete('annual');
    remote.loseQueue();
    remote.goOnline();
    openApp();
    await settle();
    await TestBed.inject(SyncService).syncNow();
    expect(plans.store.has('annual')).toBe(false);
    expect(remote.server.has('annual')).toBe(false);
    expect(sync).toBeTruthy();
  });

  describe('chapters heard in the car (Android Auto / CarPlay) with the app closed', () => {
    const AT = Date.parse('2026-12-20T10:00:00.000Z');
    const carFile = (day: number, chapter: number, at: number, planId = 'annual') =>
      JSON.stringify({ planId, day, bookIdx: MK, chapter, at } satisfies CarHeardChapter);
    /** car-heard/ as the native side leaves it (BibleCarCatalog.writeHeard / CarPlayBibleCatalog.writeHeard). */
    const folderOf = (files: Record<string, string>): CarHeardFolder & { files: Record<string, string> } => ({
      files,
      list: async () => Object.keys(files),
      read: async name => files[name],
      remove: async name => { delete files[name]; },
    });
    /** What CarCatalogSyncService.collectHeard does when the app opens or comes back. */
    const collect = (folder: CarHeardFolder) => {
      const progress = TestBed.inject(PlanProgressService);
      return drainCarHeard(folder, h => progress.heardInCar(h));
    };

    it('offline: marked on the device when the app opens, and sent when the connection comes back', async () => {
      remote.goOffline();
      // Heard in the car on a trip, app closed, no internet; day 1 ch. 2 twice (Android Auto and later CarPlay).
      const folder = folderOf({
        [`${AT}-1-1.json`]: carFile(1, 2, AT),
        [`${AT + 1}-1-1.json`]: carFile(1, 2, AT + 1),
        [`${AT + 2}-2-0.json`]: carFile(2, 3, AT + 2),
        [`${AT + 3}-2-1.tmp`]: '{"planId":"ann', // the car was still writing it
      });

      const sync = openApp(); // the app opens, still offline
      await settle();
      expect(await collect(folder)).toEqual({ marked: 3, kept: 0, dropped: 0 });
      await settle();
      await sync.syncNow();

      expect(marks(plans.store.get('annual'))).toEqual([[true, true], [true, false], [false]]);
      expect(plans.store.get('annual')!.lastUsedAt).toBe(AT + 2);
      expect(Object.keys(folder.files)).toEqual([`${AT + 3}-2-1.tmp`]);
      expect(marks(remote.server.get('annual'))).toEqual([[true, false], [false, false], [false]]);
      expect(sync.unsyncedPlanIds()).toEqual(['annual']);

      // Meanwhile another device heard day 3. Internet is back: both sides end with everything.
      remote.server.set('annual', heard(fresh(), [1, 0], [3, 0]));
      remote.loseQueue();
      remote.goOnline();
      reconnect.forEach(fn => fn());
      await new Promise(r => setTimeout(r, 600));
      await sync.syncNow();
      await settle();
      const all = [[true, true], [true, false], [true]];
      expect(marks(plans.store.get('annual'))).toEqual(all);
      expect(marks(remote.server.get('annual'))).toEqual(all);
      expect(sync.unsyncedPlanIds()).toEqual([]);
    });

    it('an older cloud copy never undoes what was heard in the car', async () => {
      const folder = folderOf({ [`${AT}-2-0.json`]: carFile(2, 3, AT), [`${AT + 1}-2-1.json`]: carFile(2, 4, AT + 1) });
      const sync = openApp();
      await settle();
      await collect(folder);
      await settle();
      // The cloud still has only day 1 ch. 1 (as before the trip).
      remote.server.set('annual', heard(fresh(), [1, 0]));
      await sync.syncNow();
      await settle();
      const expected = [[true, false], [true, true], [false]];
      expect(marks(plans.store.get('annual'))).toEqual(expected);
      expect(marks(remote.server.get('annual'))).toEqual(expected);
    });

    it('a plan started in the car (not under way on the phone) is started and goes to the cloud', async () => {
      plans.store.clear();
      remote.server.clear();
      const folder = folderOf({ [`${AT}-1-0.json`]: carFile(1, 1, AT) });
      const sync = openApp();
      await settle();
      await collect(folder);
      await settle();
      await sync.syncNow();
      await settle();
      expect(plans.store.get('annual')!.status).toBe('started');
      expect(plans.store.get('annual')!.startedAt).toBe(new Date(AT).toISOString());
      expect(marks(remote.server.get('annual'))).toEqual([[true, false], [false, false], [false]]);
    });

    it('a save that fails keeps the car file; the next collect marks it', async () => {
      const folder = folderOf({ [`${AT}-1-1.json`]: carFile(1, 2, AT) });
      openApp();
      await settle();
      const save = plans.save.bind(plans);
      plans.save = async () => { throw new Error('IndexedDB busy'); };
      expect(await collect(folder)).toEqual({ marked: 0, kept: 1, dropped: 0 });
      expect(Object.keys(folder.files).length).toBe(1);
      plans.save = save;
      expect(await collect(folder)).toEqual({ marked: 1, kept: 0, dropped: 0 });
      expect(marks(plans.store.get('annual'))![0]).toEqual([true, true]);
      expect(folder.files).toEqual({});
    });
  });

  describe('a day unmarked by the user (signed in)', () => {
    /** Unticking a day on the Plans page. */
    const unmark = async (day: number) => {
      const p = (await plans.get('annual'))!;
      const goal = p.goals.find(g => g.day === day)!;
      goal.completed = false;
      goal.portions.forEach(x => (x.completed = false));
      await TestBed.inject(PlanProgressService).saveProgress(p, { resetDays: [day] });
      await settle();
    };
    const full = () => heard(fresh(), [1, 0], [1, 1], [2, 0]);
    const unmarked = [[false, false], [true, false], [false]];

    beforeEach(() => {
      plans.store.set('annual', full());
      remote.server.set('annual', full());
    });

    it('stays unmarked here and in the cloud', async () => {
      const sync = openApp();
      await settle();
      await unmark(1);
      expect(marks(plans.store.get('annual'))).toEqual(unmarked);
      expect(marks(remote.server.get('annual'))).toEqual(unmarked);
      await sync.syncNow();
      await settle();
      expect(marks(plans.store.get('annual'))).toEqual(unmarked);
      expect(marks(remote.server.get('annual'))).toEqual(unmarked);
      expect(sync.unsyncedPlanIds()).toEqual([]);
    });

    it('unmarked offline, it is still unmarked after reconnecting', async () => {
      openApp();
      await settle();
      remote.goOffline();
      await unmark(1);
      remote.loseQueue();
      remote.goOnline();
      const sync = openApp();
      await sync.syncNow();
      await settle();
      expect(marks(plans.store.get('annual'))).toEqual(unmarked);
      expect(marks(remote.server.get('annual'))).toEqual(unmarked);
    });

    it('reaches another device, and a chapter heard after it counts', async () => {
      openApp();
      await settle();
      await unmark(1);
      await hear(1, 1);
      const expected = [[false, true], [true, false], [false]];
      expect(marks(remote.server.get('annual'))).toEqual(expected);
      // The other device still has every mark, and something of its own.
      plans.store.set('annual', heard(full(), [3, 0]));
      const other = openApp();
      await other.syncNow();
      await settle();
      expect(marks(plans.store.get('annual'))).toEqual([[false, true], [true, false], [true]]);
      expect(marks(remote.server.get('annual'))).toEqual([[false, true], [true, false], [true]]);
    });

    it('a chapter heard in the car before the day was unmarked does not come back', async () => {
      openApp();
      await settle();
      const at = Date.now() - 60_000;
      await unmark(1);
      await TestBed.inject(PlanProgressService).heardInCar({ planId: 'annual', day: 1, bookIdx: MK, chapter: 1, at });
      expect(marks(plans.store.get('annual'))![0]).toEqual([false, false]);
    });
  });

  describe('a plan started over on another device', () => {
    const NEW = '2026-12-22T09:00:00.000Z';
    // With `replaces` (4.0.3 on) and without it (older versions).
    for (const replaces of [[Date.parse(START)], undefined]) {
      const restarted = () => heard(fresh({ startedAt: NEW, ...(replaces ? { replaces } : {}) }), [1, 0]);
      const only = [[true, false], [false, false], [false]];

      it(`the old marks here neither stay nor go back up (${replaces ? 'known' : 'older app'})`, async () => {
        plans.store.set('annual', heard(fresh(), [1, 0], [1, 1], [2, 0]));
        remote.server.set('annual', restarted());
        const sync = openApp();
        await settle();
        await sync.syncNow();
        await settle();
        expect(plans.store.get('annual')!.startedAt).toBe(NEW);
        expect(marks(plans.store.get('annual'))).toEqual(only);
        expect(marks(remote.server.get('annual'))).toEqual(only);
      });

      it(`saving the old copy here before syncing doesn't bring them back (${replaces ? 'known' : 'older app'})`, async () => {
        openApp();
        await settle();
        remote.server.set('annual', restarted());
        await hear(2, 1); // pushPlan, with this device still in the old run
        expect(marks(plans.store.get('annual'))).toEqual(only);
        expect(marks(remote.server.get('annual'))).toEqual(only);
        // A page still holding the old copy saves it.
        await plans.save(heard(fresh(), [1, 0], [1, 1], [2, 0]));
        await settle();
        expect(marks(plans.store.get('annual'))).toEqual(only);
        expect(marks(remote.server.get('annual'))).toEqual(only);
      });
    }
  });

  describe('a plan started before signing in, with progress already in the cloud', () => {
    const NEW = '2026-12-22T09:00:00.000Z';
    const joined = [[true, true], [true, false], [true]];
    beforeEach(() => {
      plans.store.clear();
      user$.next(null);
      remote.server.set('annual', heard(fresh(), [1, 0], [1, 1], [2, 0]));
    });

    it('the progress in the cloud is kept, with what was heard on the new phone', async () => {
      const sync = openApp();
      const page = fresh({ startedAt: NEW }); // the object the Plans page keeps
      await plans.save(page, { restart: true });
      await hear(3, 0);
      user$.next({ uid: UID });
      await settle();
      await sync.syncNow();
      await settle();
      expect(plans.store.get('annual')!.startedAt).toBe(START);
      expect(marks(plans.store.get('annual'))).toEqual(joined);
      expect(marks(remote.server.get('annual'))).toEqual(joined);
      await plans.save(page);
      await settle();
      expect(plans.store.get('annual')!.startedAt).toBe(START);
      expect(marks(remote.server.get('annual'))).toEqual(joined);
    });

    it('the same when it was started in the car', async () => {
      const sync = openApp();
      await TestBed.inject(PlanProgressService).heardInCar(
        { planId: 'annual', day: 3, bookIdx: MK, chapter: 5, at: Date.parse(NEW) });
      user$.next({ uid: UID });
      await settle();
      await sync.syncNow();
      await settle();
      expect(marks(plans.store.get('annual'))).toEqual(joined);
      expect(marks(remote.server.get('annual'))).toEqual(joined);
    });

    it('a finished plan in the cloud is a run that ended: the new one starts from nothing', async () => {
      remote.server.set('annual', heard(fresh({ status: 'completed' }), [1, 0], [1, 1], [2, 0], [2, 1], [3, 0]));
      const sync = openApp();
      await plans.save(fresh({ startedAt: NEW }), { restart: true });
      user$.next({ uid: UID });
      await settle();
      await sync.syncNow();
      expect(marks(plans.store.get('annual'))).toEqual([[false, false], [false, false], [false]]);
    });
  });

  it('removed and started again offline: the run left in the cloud does not come back', async () => {
    remote.server.set('annual', heard(fresh(), [1, 0], [1, 1], [2, 0]));
    openApp();
    await settle();
    remote.goOffline();
    await plans.delete('annual');
    await plans.save(fresh({ startedAt: '2026-12-22T09:00:00.000Z' }), { restart: true });
    remote.loseQueue();
    remote.goOnline();
    const sync = openApp();
    await sync.syncNow();
    await settle();
    const nothing = [[false, false], [false, false], [false]];
    expect(marks(plans.store.get('annual'))).toEqual(nothing);
    expect(marks(remote.server.get('annual'))).toEqual(nothing);
  });

  it('signed out: nothing is sent and nothing is marked pending', async () => {
    user$.next(null);
    const sync = openApp();
    await hear(1, 1);
    await sync.syncNow();
    expect(marks(remote.server.get('annual'))![0]).toEqual([true, false]);
    expect(sync.unsyncedPlanIds()).toEqual([]);
  });

  it('completion counts take the larger side', async () => {
    plans.counts = { annual: 1 };
    remote.completions = { annual: { count: 3 } };
    const sync = openApp();
    await settle();
    await sync.syncNow();
    expect(plans.counts['annual']).toBe(3);
    plans.counts = { annual: 5 };
    await sync.syncNow();
    await settle();
    expect(remote.completions['annual'].count).toBe(5);
  });
});
