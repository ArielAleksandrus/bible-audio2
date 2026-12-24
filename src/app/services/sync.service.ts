import { Injectable, InjectionToken, inject } from '@angular/core';
import { Subject } from 'rxjs';

import { firebaseEnabled } from '../storage/firebase';
import { PLAN_REMOTE, SYNC_TRIGGERS } from '../storage/plan-remote';
import { AuthService } from './auth.service';
import { PlanService } from './plan.service';
import { Plan } from '../models/plan';
import { mergePlans } from '../utils/plan-merge';
import { PlanSyncPending } from '../utils/plan-sync-pending';

/** Whether cloud sync runs at all (no Firebase project configured: never). Tests swap it. */
export const SYNC_ENABLED = new InjectionToken<boolean>('SYNC_ENABLED', {
  providedIn: 'root',
  factory: () => firebaseEnabled,
});

/** Several triggers close together (reconnect + resume) make one sync. */
const SYNC_DEBOUNCE_MS = 500;

// Mirrors plan progress + completion counts to Firestore (when signed in) so
// they follow the user across devices.
//
// Progress is always saved on the device first (IndexedDB, PlanService), so
// listening offline never depends on the network. What the cloud hasn't
// confirmed yet is remembered (PlanSyncPending) and sent again by the next
// sync. A full sync runs on sign-in / app start, whenever the connection
// comes back, and whenever the app returns to the screen: a trip spent
// offline is sent as soon as there is internet, without reopening the app.
//
// Merge policy (utils/plan-merge.ts): per plan, every chapter heard on either
// side stays heard, so the most advanced progress is the one kept on both the
// device and the cloud; a day unmarked by the user stays unmarked; a plan
// restarted on one side is the newer run and wins whole, unless it was started
// on a device that didn't know the cloud's run (then both are joined). What is
// saved here goes through PlanService.save, which applies the same rules
// against the copy stored by then. Before each write the cloud copy is read and merged too, so a
// device that was left with an old copy can't put the cloud back. Completion
// counts only ever increase, so those take max(local, remote).
@Injectable({ providedIn: 'root' })
export class SyncService {
  readonly enabled = inject(SYNC_ENABLED);

  // Emits whenever a remote pull merges new data into local storage, so
  // pages showing plans know to reload.
  syncCompleted$ = new Subject<void>();

  private readonly authServ = inject(AuthService);
  private readonly planServ = inject(PlanService);
  private readonly remote = inject(PLAN_REMOTE);
  private readonly pending = new PlanSyncPending();

  private running: Promise<void> | null = null;
  private runAgain = false;
  private debounce: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (!this.enabled) return;

    this.authServ.user$.subscribe(user => {
      if (user) void this.syncNow();
    });

    const triggers = inject(SYNC_TRIGGERS);
    triggers.onReconnect(() => this.scheduleSync());
    triggers.onResume(() => this.scheduleSync());

    // Mirror local writes to Firestore as they happen (no-ops while signed out).
    this.planServ.planSaved$.subscribe(plan => {
      const uid = this.authServ.currentUser?.uid;
      if (!uid) return;
      this.pending.markSaved(uid, plan.id, plan.updatedAt ?? Date.now());
      void this.pushPlan(uid, plan);
    });
    this.planServ.planDeleted$.subscribe(id => {
      const uid = this.authServ.currentUser?.uid;
      if (!uid) return;
      this.pending.markDeleted(uid, id);
      void this.deleteRemote(uid, id);
    });
    this.planServ.completionCountChanged$.subscribe(({ planId, count, lastCompletedAt }) =>
      void this.pushCompletionCount(planId, count, lastCompletedAt));
  }

  /** Plans changed on this device that the cloud hasn't confirmed yet. */
  unsyncedPlanIds(): string[] {
    const uid = this.authServ.currentUser?.uid;
    return uid ? this.pending.saves(uid) : [];
  }

  private scheduleSync(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.syncNow();
    }, SYNC_DEBOUNCE_MS);
  }

  /**
   * Pulls the cloud copy, merges it with this device's, and sends back what
   * the cloud lacks. One at a time: asked while running, it runs once more
   * right after. Never throws (offline it simply finishes with the cache).
   */
  syncNow(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    if (this.running) {
      this.runAgain = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.runAgain = false;
        const uid = this.authServ.currentUser?.uid;
        if (!uid) break;
        try {
          await this.pullAndMerge(uid);
        } catch (err) {
          console.warn('SyncService: merge failed', err);
        }
      } while (this.runAgain);
    })().finally(() => (this.running = null));
    return this.running;
  }

  /**
   * Sends one plan, merged first with the cloud's copy when it can be read,
   * so an older copy on this device never overwrites more progress made on
   * another one. Progress that only the cloud had comes back to the device.
   */
  private async pushPlan(uid: string, plan: Plan): Promise<void> {
    let toPush = plan;
    try {
      const remote = await this.remote.getPlan(uid, plan.id);
      if (remote) {
        const merge = mergePlans(plan, remote);
        if (merge.localChanged) {
          await this.planServ.save(merge.plan, { silent: true });
          this.syncCompleted$.next();
        }
        if (!merge.remoteChanged && !this.pending.hasSave(uid, plan.id)) return;
        toPush = merge.plan;
      }
    } catch {
      // Offline with nothing cached: send it as it is; Firestore queues it.
    }
    await this.writeRemote(uid, toPush);
  }

  /** Resolves when the server has it (which, offline, is only after reconnecting). */
  private async writeRemote(uid: string, plan: Plan): Promise<void> {
    try {
      await this.remote.putPlan(uid, this.sanitize(plan));
      this.pending.ackSaved(uid, plan.id, plan.updatedAt ?? 0);
    } catch (err) {
      console.warn('SyncService: failed to push plan', plan.id, err);
    }
  }

  private async deleteRemote(uid: string, planId: string): Promise<void> {
    try {
      await this.remote.deletePlan(uid, planId);
      this.pending.ackDeleted(uid, planId);
    } catch (err) {
      console.warn('SyncService: failed to delete remote plan', planId, err);
    }
  }

  private async pushCompletionCount(planId: string, count: number, lastCompletedAt?: number): Promise<void> {
    const uid = this.authServ.currentUser?.uid;
    if (!uid) return;
    try {
      await this.remote.putCompletion(uid, planId, count, lastCompletedAt);
    } catch (err) {
      console.warn('SyncService: failed to push completion count', planId, err);
    }
  }

  // Account deletion: removes everything this app keeps under users/{uid}.
  // Plans on the device stay (they never needed an account).
  async deleteRemoteData(uid: string): Promise<void> {
    await this.remote.deleteAll(uid);
  }

  /**
   * Local changes are saved before anything is sent, and sends are not
   * awaited here: offline a write only resolves after reconnecting, and
   * waiting on it would stop the merge at its first plan.
   */
  private async pullAndMerge(uid: string): Promise<void> {
    const [remotePlans, localPlans] = await Promise.all([
      this.remote.listPlans(uid),
      this.planServ.getAll(),
    ]);

    const localById = new Map(localPlans.map(p => [p.id, p]));
    const remoteById = new Map(remotePlans.map(p => [p.id, p]));
    const deleted = new Set(this.pending.deletes(uid));
    const allIds = new Set([...localById.keys(), ...remoteById.keys(), ...deleted]);
    const sends: Promise<void>[] = [];

    for (const id of allIds) {
      const local = localById.get(id);
      const remote = remoteById.get(id);

      if (deleted.has(id) && !local) {
        // Deleted here while offline: the cloud copy must not bring it back.
        sends.push(remote ? this.deleteRemote(uid, id) : Promise.resolve(this.pending.ackDeleted(uid, id)));
      } else if (local && remote) {
        const merge = mergePlans(local, remote);
        if (merge.localChanged) await this.planServ.save(merge.plan, { silent: true });
        if (merge.remoteChanged || merge.localChanged || this.pending.hasSave(uid, id))
          sends.push(this.writeRemote(uid, merge.plan));
      } else if (remote) {
        await this.planServ.save(remote, { silent: true });
      } else if (local) {
        sends.push(this.writeRemote(uid, local));
      }
    }

    const [remoteCounts, localCounts, localDates] = await Promise.all([
      this.remote.listCompletions(uid),
      this.planServ.getAllCompletionCounts(),
      this.planServ.getAllCompletionDates(),
    ]);

    // Both only ever grow: the count and the date of the last completion take the larger side.
    const allCountIds = new Set([...Object.keys(localCounts), ...Object.keys(remoteCounts)]);
    for (const id of allCountIds) {
      const remoteCount = remoteCounts[id]?.count || 0;
      const remoteDate = remoteCounts[id]?.lastCompletedAt || 0;
      const max = Math.max(localCounts[id] || 0, remoteCount);
      const last = Math.max(localDates[id] || 0, remoteDate) || undefined;
      if (max !== (localCounts[id] || 0) || (last || 0) !== (localDates[id] || 0))
        await this.planServ.setCompletionCount(id, max, last);
      else if (max !== remoteCount || (last || 0) !== remoteDate)
        sends.push(this.pushCompletionCount(id, max, last));
    }

    this.syncCompleted$.next();
    void Promise.allSettled(sends);
  }

  private sanitize<T>(value: T): T {
    return JSON.parse(JSON.stringify(value));
  }
}
