import { InjectionToken } from '@angular/core';
import type { Firestore } from 'firebase/firestore';

import { Plan } from '../models/plan';
import { getFirestoreDb } from './firebase';
import { isNativeApp } from '../utils/platform.util';

export interface RemoteCompletion {
  count: number;
  lastCompletedAt?: number;
}

/**
 * The cloud copy of the user's plans (Firestore, under users/{uid}). Kept
 * behind an interface so SyncService can be tested without Firebase.
 *
 * Reads answer from Firestore's local cache when the device is offline.
 * Writes are queued by Firestore while offline and their promises resolve
 * only when the server has them: never wait on one before doing local work.
 */
export interface PlanRemote {
  listPlans(uid: string): Promise<Plan[]>;
  /** undefined when the cloud has no such plan (or, offline, the cache doesn't). */
  getPlan(uid: string, planId: string): Promise<Plan | undefined>;
  putPlan(uid: string, plan: Plan): Promise<void>;
  deletePlan(uid: string, planId: string): Promise<void>;
  listCompletions(uid: string): Promise<Record<string, RemoteCompletion>>;
  putCompletion(uid: string, planId: string, count: number, lastCompletedAt?: number): Promise<void>;
  /** Account deletion: everything this app keeps under users/{uid}. */
  deleteAll(uid: string): Promise<void>;
}

/**
 * When to try to sync again: the connection came back, or the app came back
 * to the screen. Kept behind an interface so tests can fire them by hand.
 */
export interface SyncTriggers {
  onReconnect(fn: () => void): void;
  onResume(fn: () => void): void;
}

let fsModule: Promise<typeof import('firebase/firestore')> | null = null;
const fs = () => (fsModule ??= import('firebase/firestore'));
const db = (): Promise<Firestore> => getFirestoreDb();

export class FirestorePlanRemote implements PlanRemote {
  async listPlans(uid: string): Promise<Plan[]> {
    const [d, { collection, getDocs }] = await Promise.all([db(), fs()]);
    const snap = await getDocs(collection(d, 'users', uid, 'plans'));
    return snap.docs.map(doc => ({ ...(doc.data() as Plan), id: doc.id }));
  }

  async getPlan(uid: string, planId: string): Promise<Plan | undefined> {
    const [d, { doc, getDoc }] = await Promise.all([db(), fs()]);
    const snap = await getDoc(doc(d, 'users', uid, 'plans', planId));
    return snap.exists() ? ({ ...(snap.data() as Plan), id: snap.id }) : undefined;
  }

  async putPlan(uid: string, plan: Plan): Promise<void> {
    const [d, { doc, setDoc }] = await Promise.all([db(), fs()]);
    await setDoc(doc(d, 'users', uid, 'plans', plan.id), plan);
  }

  async deletePlan(uid: string, planId: string): Promise<void> {
    const [d, { doc, deleteDoc }] = await Promise.all([db(), fs()]);
    await deleteDoc(doc(d, 'users', uid, 'plans', planId));
  }

  async listCompletions(uid: string): Promise<Record<string, RemoteCompletion>> {
    const [d, { collection, getDocs }] = await Promise.all([db(), fs()]);
    const snap = await getDocs(collection(d, 'users', uid, 'planCompletions'));
    const res: Record<string, RemoteCompletion> = {};
    for (const doc of snap.docs) {
      const data = doc.data() as RemoteCompletion;
      res[doc.id] = { count: data.count || 0, ...(data.lastCompletedAt ? { lastCompletedAt: data.lastCompletedAt } : {}) };
    }
    return res;
  }

  async putCompletion(uid: string, planId: string, count: number, lastCompletedAt?: number): Promise<void> {
    const [d, { doc, setDoc }] = await Promise.all([db(), fs()]);
    // Firestore refuses undefined fields: the date goes only when known.
    await setDoc(doc(d, 'users', uid, 'planCompletions', planId), lastCompletedAt ? { count, lastCompletedAt } : { count });
  }

  async deleteAll(uid: string): Promise<void> {
    const [d, { collection, getDocs, writeBatch }] = await Promise.all([db(), fs()]);
    const snaps = await Promise.all([
      getDocs(collection(d, 'users', uid, 'plans')),
      getDocs(collection(d, 'users', uid, 'planCompletions')),
    ]);
    const batch = writeBatch(d);
    for (const snap of snaps) for (const doc of snap.docs) batch.delete(doc.ref);
    await batch.commit();
  }
}

/** The browser's 'online' event, plus Capacitor's Network and App plugins in the store apps. */
export const browserSyncTriggers: SyncTriggers = {
  onReconnect(fn) {
    if (typeof window !== 'undefined') window.addEventListener('online', () => fn());
    if (isNativeApp()) {
      void import('@capacitor/network')
        .then(({ Network }) => Network.addListener('networkStatusChange', status => { if (status.connected) fn(); }))
        .catch(() => { /* older shell without the plugin: the 'online' event above still fires */ });
    }
  },
  onResume(fn) {
    if (isNativeApp()) {
      void import('@capacitor/app').then(({ App }) => App.addListener('resume', () => fn())).catch(() => {});
    } else if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') fn(); });
    }
  },
};

export const PLAN_REMOTE = new InjectionToken<PlanRemote>('PLAN_REMOTE', {
  providedIn: 'root',
  factory: () => new FirestorePlanRemote(),
});

export const SYNC_TRIGGERS = new InjectionToken<SyncTriggers>('SYNC_TRIGGERS', {
  providedIn: 'root',
  factory: () => browserSyncTriggers,
});
