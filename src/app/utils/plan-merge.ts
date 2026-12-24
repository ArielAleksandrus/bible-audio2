import { Plan } from '../models/plan';

/**
 * Reconciles two copies of the same reading plan (this device's and the
 * cloud's), so the most advanced progress is the one that stays on both.
 *
 * - Same run of the plan (same `startedAt`, or one side without it): every
 *   chapter marked as heard on either side stays heard. A chapter is the same
 *   one when it is in the same day, in the same position, with the same book
 *   and chapter. Progress made offline on one device and progress made on
 *   another one both survive; neither side ever goes back.
 * - Different runs (the plan was restarted on one side): the newer run wins
 *   whole. Restarting is an explicit choice, and joining the marks of the old
 *   run into the new one would undo it.
 *
 * Pure function: neither argument is changed.
 */
export interface PlanMerge {
  plan: Plan;
  /** The merged plan has progress this device's copy didn't have. */
  localChanged: boolean;
  /** The merged plan has progress the cloud's copy didn't have. */
  remoteChanged: boolean;
}

/** How many chapters are marked as heard. */
export function progressScore(plan: Plan): number {
  let score = 0;
  for (const goal of plan.goals ?? [])
    for (const portion of goal.portions ?? [])
      if (portion.completed) score++;
  return score;
}

/** Where the listener stopped: first day not completed and its first chapter not heard. */
export function planStoppedAt(plan: Plan): { day: number; portionIdx: number } {
  const res = { day: -1, portionIdx: 0 };
  for (let i = 0; i < plan.goals.length; i++) {
    const goal = plan.goals[i];
    if (goal.completed) continue;
    res.day = i + 1;
    for (let j = 0; j < goal.portions.length; j++) {
      if (goal.portions[j].completed) continue;
      res.portionIdx = j;
      return res;
    }
  }
  return res;
}

function startedMs(plan: Plan): number | null {
  if (!plan.startedAt) return null;
  const ms = Date.parse(plan.startedAt);
  return isNaN(ms) ? null : ms;
}

/** Both copies belong to the same run of the plan (it wasn't restarted on one side). */
export function sameRun(a: Plan, b: Plan): boolean {
  const sa = startedMs(a);
  const sb = startedMs(b);
  return sa == null || sb == null || sa === sb;
}

/** The marks, status and position: what "progress" means for comparing two copies. */
function progressKey(plan: Plan): string {
  return JSON.stringify({
    startedAt: plan.startedAt ?? null,
    status: plan.status ?? null,
    goals: (plan.goals ?? []).map(g => [g.day, !!g.completed, (g.portions ?? []).map(p => !!p.completed)]),
  });
}

/** Copies onto `target` the chapters `source` has heard. Returns whether any was added. */
export function unionCompleted(target: Plan, source: Plan): boolean {
  let added = false;
  for (const goal of target.goals) {
    const other = source.goals?.find(g => g.day === goal.day);
    if (!other) continue;
    goal.portions.forEach((portion, i) => {
      const theirs = other.portions?.[i];
      if (portion.completed || !theirs?.completed) return;
      if (theirs.bookIdx !== portion.bookIdx || theirs.chapter !== portion.chapter) return;
      portion.completed = true;
      added = true;
    });
    goal.completed = goal.portions.every(p => p.completed);
  }
  return added;
}

export function mergePlans(local: Plan, remote: Plan): PlanMerge {
  let merged: Plan;

  if (!sameRun(local, remote)) {
    // A restart on one side: the newer run, whole.
    const newer = (startedMs(remote) ?? 0) > (startedMs(local) ?? 0) ? remote : local;
    merged = structuredClone(newer);
  } else {
    // The more advanced copy is the base (title, days, status); the other one's marks join it.
    const ls = progressScore(local);
    const rs = progressScore(remote);
    const remoteBase = rs !== ls ? rs > ls : (remote.updatedAt ?? 0) > (local.updatedAt ?? 0);
    const base = remoteBase ? remote : local;
    const other = remoteBase ? local : remote;
    merged = structuredClone(base);
    unionCompleted(merged, other);
    merged.startedAt ??= other.startedAt;
    // Finished on either side stays finished.
    if (other.status === 'completed' && merged.goals.every(g => g.completed)) merged.status = 'completed';
  }

  const lastUsed = Math.max(local.lastUsedAt ?? 0, remote.lastUsedAt ?? 0);
  if (lastUsed) merged.lastUsedAt = lastUsed;
  const updated = Math.max(local.updatedAt ?? 0, remote.updatedAt ?? 0);
  if (updated) merged.updatedAt = updated;
  merged.stoppedAt = planStoppedAt(merged);
  merged.daysRemaining = merged.days + 1 - merged.stoppedAt.day;

  const key = progressKey(merged);
  return { plan: merged, localChanged: key !== progressKey(local), remoteChanged: key !== progressKey(remote) };
}
