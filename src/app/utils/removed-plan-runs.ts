const KEY = 'removedPlanRuns';

/**
 * The runs (startedAt, ms) of the plans removed on this device, until the plan
 * is started again. Removing a plan under way is the way to start it over, so
 * the next run knowingly takes the place of these (`Plan.replaces`), even if
 * the cloud still has them.
 */
export class RemovedPlanRuns {
  private all: Record<string, number[]> = read();

  runs(planId: string): number[] {
    return this.all[planId] ?? [];
  }

  add(planId: string, runs: number[]): void {
    if (!runs.length) return;
    this.all[planId] = [...new Set([...this.runs(planId), ...runs])];
    this.write();
  }

  forget(planId: string): void {
    if (!this.all[planId]) return;
    delete this.all[planId];
    this.write();
  }

  private write(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.all));
    } catch {
      // No storage: it holds until the app is closed.
    }
  }
}

function read(): Record<string, number[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, number[]] => Array.isArray(e[1])));
  } catch {
    return {};
  }
}
