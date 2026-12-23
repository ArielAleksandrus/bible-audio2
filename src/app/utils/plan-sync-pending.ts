/**
 * What this device changed in the user's plans and the cloud hasn't
 * confirmed yet, kept in localStorage so it survives the app being closed
 * while offline. Firestore queues offline writes too, but its queue is lost
 * if its cache can't be opened (it then falls back to memory); this list is
 * what makes the next sync send them again in that case.
 *
 * One list per account, so signing in with another account doesn't send it
 * the previous one's changes.
 */
interface PendingState {
  /** Plan id → updatedAt of the latest local save not yet confirmed. */
  saves: Record<string, number>;
  /** Plans deleted here whose cloud copy isn't confirmed deleted yet. */
  deletes: string[];
}

export class PlanSyncPending {
  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = safeLocalStorage()) {}

  private key(uid: string) {
    return `planSyncPending:${uid}`;
  }

  private read(uid: string): PendingState {
    try {
      const raw = JSON.parse(this.storage?.getItem(this.key(uid)) ?? 'null');
      return {
        saves: raw && typeof raw.saves === 'object' && raw.saves ? raw.saves : {},
        deletes: Array.isArray(raw?.deletes) ? raw.deletes : [],
      };
    } catch {
      return { saves: {}, deletes: [] };
    }
  }

  private write(uid: string, state: PendingState): void {
    try {
      if (!Object.keys(state.saves).length && !state.deletes.length) this.storage?.removeItem(this.key(uid));
      else this.storage?.setItem(this.key(uid), JSON.stringify(state));
    } catch {
      /* no storage: Firestore's own queue is all there is */
    }
  }

  markSaved(uid: string, planId: string, updatedAt: number): void {
    const s = this.read(uid);
    s.saves[planId] = Math.max(s.saves[planId] ?? 0, updatedAt || 0);
    s.deletes = s.deletes.filter(id => id !== planId);
    this.write(uid, s);
  }

  /** The cloud has the plan as of `updatedAt`: forget the save, unless a newer one came after. */
  ackSaved(uid: string, planId: string, updatedAt: number): void {
    const s = this.read(uid);
    if (s.saves[planId] == null || s.saves[planId] > (updatedAt || 0)) return;
    delete s.saves[planId];
    this.write(uid, s);
  }

  markDeleted(uid: string, planId: string): void {
    const s = this.read(uid);
    delete s.saves[planId];
    if (!s.deletes.includes(planId)) s.deletes.push(planId);
    this.write(uid, s);
  }

  ackDeleted(uid: string, planId: string): void {
    const s = this.read(uid);
    s.deletes = s.deletes.filter(id => id !== planId);
    this.write(uid, s);
  }

  hasSave(uid: string, planId: string): boolean {
    return this.read(uid).saves[planId] != null;
  }

  deletes(uid: string): string[] {
    return this.read(uid).deletes;
  }

  /** Plan ids with local changes the cloud hasn't confirmed. */
  saves(uid: string): string[] {
    return Object.keys(this.read(uid).saves);
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
