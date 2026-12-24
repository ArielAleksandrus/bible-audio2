import { Plan } from '../models/plan';

/**
 * Reconciles two copies of the same reading plan (this device's and the
 * cloud's), so the most advanced progress is the one that stays on both.
 *
 * - Same run of the plan (same `startedAt`, or one side without it): every
 *   chapter marked as heard on either side stays heard. A chapter is the same
 *   one when it is in the same day, in the same position, with the same book
 *   and chapter. Progress made offline on one device and progress made on
 *   another one both survive.
 * - A day the user unmarked (`resetAt`): the side with the latest reset has
 *   that day's marks; the other one's are from before it.
 * - Different runs (the plan was restarted on one side): the newer run wins
 *   whole. Restarting is an explicit choice, and joining the marks of the old
 *   run into the new one would undo it.
 * - Different runs, but the newer one was started without knowing the older
 *   (`replaces`: a new phone, before signing in): nobody chose to start over,
 *   so it joins the older run, which goes on.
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

/**
 * What two copies of a plan are to each other: the same run, two runs of which
 * one replaces the other, or two runs to be joined into the older one.
 */
export function compareRuns(a: Plan, b: Plan): 'same' | 'join' | 'a' | 'b' {
  if (sameRun(a, b)) return 'same';
  const aIsNewer = startedMs(a)! > startedMs(b)!;
  const [newer, older] = aIsNewer ? [a, b] : [b, a];
  const unaware = !!newer.replaces && !newer.replaces.includes(startedMs(older)!);
  // A finished run has nothing left to go on with: starting again is a new run.
  if (unaware && older.status !== 'completed') return 'join';
  return aIsNewer ? 'a' : 'b';
}

/** The runs a plan started now takes the place of, given the copy this device had of it. */
export function replacedRuns(previous: Plan | undefined): number[] {
  const started = previous ? startedMs(previous) : null;
  const runs = [...(previous?.replaces ?? []), ...(started == null ? [] : [started])];
  return [...new Set(runs)].slice(-20);
}

/** The marks, status and position: what "progress" means for comparing two copies. */
function progressKey(plan: Plan): string {
  return JSON.stringify({
    startedAt: plan.startedAt ?? null,
    status: plan.status ?? null,
    goals: (plan.goals ?? []).map(g => [g.day, !!g.completed, g.resetAt ?? 0, (g.portions ?? []).map(p => !!p.completed)]),
  });
}

/**
 * Brings onto `target` the marks of `source`, day by day: joined, or taken as
 * they are from the side with the latest reset of that day. `joinRuns`: two
 * runs being joined, where a reset in one says nothing about the other's marks.
 * Returns whether any mark changed.
 */
export function joinMarks(target: Plan, source: Plan, opts: { joinRuns?: boolean; skipDays?: number[] } = {}): boolean {
  let changed = false;
  for (const goal of target.goals) {
    if (opts.skipDays?.includes(goal.day)) continue;
    const other = source.goals?.find(g => g.day === goal.day);
    if (!other) continue;
    const mine = goal.resetAt ?? 0;
    const theirs = other.resetAt ?? 0;
    if (theirs > mine) goal.resetAt = theirs;
    if (!opts.joinRuns && mine > theirs) continue;
    const replace = !opts.joinRuns && theirs > mine;
    goal.portions.forEach((portion, i) => {
      const from = other.portions?.[i];
      if (!from || from.bookIdx !== portion.bookIdx || from.chapter !== portion.chapter) return;
      const completed = !!from.completed || (!replace && !!portion.completed);
      if (completed === !!portion.completed) return;
      portion.completed = completed;
      changed = true;
    });
    goal.completed = goal.portions.every(p => p.completed);
  }
  return changed;
}

export function mergePlans(local: Plan, remote: Plan): PlanMerge {
  const runs = compareRuns(local, remote);
  let merged: Plan;

  if (runs === 'a' || runs === 'b') {
    // A restart on one side: the newer run, whole.
    merged = structuredClone(runs === 'a' ? local : remote);
  } else {
    // The more advanced copy is the base (title, days, status); the other one's marks join it.
    const ls = progressScore(local);
    const rs = progressScore(remote);
    const remoteBase = rs !== ls ? rs > ls : (remote.updatedAt ?? 0) > (local.updatedAt ?? 0);
    const base = remoteBase ? remote : local;
    const other = remoteBase ? local : remote;
    merged = structuredClone(base);
    joinMarks(merged, other, { joinRuns: runs === 'join' });
    if (runs === 'join') {
      const older = startedMs(local)! < startedMs(remote)! ? local : remote;
      merged.startedAt = older.startedAt;
      merged.replaces = older.replaces;
    } else {
      merged.startedAt ??= other.startedAt;
      merged.replaces ??= other.replaces;
    }
    if (!merged.replaces) delete merged.replaces;
    const finished = merged.goals.every(g => g.completed);
    // Finished on either side stays finished; not when a day of it was unmarked meanwhile.
    if (other.status === 'completed' && finished) merged.status = 'completed';
    else if (merged.status === 'completed' && !finished && other.status) merged.status = other.status;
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
