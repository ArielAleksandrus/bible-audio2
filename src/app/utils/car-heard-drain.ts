import type { CarHeardChapter } from '../services/plan-progress.service';

/** The folder the native side writes to (car-heard/), one JSON file per chapter heard in the car. */
export interface CarHeardFolder {
  /** File names in the folder; [] when it doesn't exist. */
  list(): Promise<string[]>;
  read(name: string): Promise<string>;
  remove(name: string): Promise<void>;
}

export interface CarHeardDrainResult {
  /** Marked in the plans (or nothing left to mark), and deleted. */
  marked: number;
  /** Could not be marked now (storage error, plan not loaded): kept for the next time. */
  kept: number;
  /** Not a chapter (broken file): deleted, it would never be marked. */
  dropped: number;
}

/** Parses one file the native side wrote; null when it isn't a chapter heard in the car. */
export function parseCarHeard(text: string): CarHeardChapter | null {
  try {
    const o = JSON.parse(text) as Partial<CarHeardChapter> | null;
    if (!o || typeof o.planId !== 'string' || !o.planId) return null;
    const ints = [o.day, o.bookIdx, o.chapter, o.at];
    if (!ints.every(n => Number.isInteger(n) && (n as number) >= 0)) return null;
    return { planId: o.planId, day: o.day!, bookIdx: o.bookIdx!, chapter: o.chapter!, at: o.at! };
  } catch {
    return null;
  }
}

/**
 * Marks in the plans, in the order they were heard (the names start with the
 * time in ms), the chapters the car wrote while the app may have been closed.
 *
 * A file goes only after its chapter is saved in the plan, and after
 * `beforeDelete` (the car catalog rewritten with the new marks): if the app
 * dies halfway, the next run marks them again, which changes nothing
 * (a heard chapter stays heard). A chapter that can't be marked now stays in
 * the folder for the next run, so nothing heard in the car is ever lost.
 */
export async function drainCarHeard(
  folder: CarHeardFolder,
  mark: (heard: CarHeardChapter) => Promise<boolean>,
  beforeDelete: () => Promise<void> = async () => {},
): Promise<CarHeardDrainResult> {
  const result: CarHeardDrainResult = { marked: 0, kept: 0, dropped: 0 };
  // .tmp: still being written by the native side.
  const names = (await folder.list()).filter(name => name.endsWith('.json')).sort();
  const done: string[] = [];
  for (const name of names) {
    let text: string;
    try {
      text = await folder.read(name);
    } catch {
      result.kept++; // Collected meanwhile, or unreadable for now: try again later.
      continue;
    }
    const heard = parseCarHeard(text);
    if (!heard) {
      result.dropped++;
      done.push(name);
      continue;
    }
    let ok = false;
    try {
      ok = await mark(heard);
    } catch {
      ok = false;
    }
    if (ok) {
      result.marked++;
      done.push(name);
    } else {
      result.kept++;
    }
  }
  if (!done.length) return result;
  await beforeDelete();
  for (const name of done) await folder.remove(name).catch(() => undefined);
  return result;
}
