export interface ReadingPortion {
  bookIdx: number;
  chapter: number;
  completed?: boolean;
}
export interface DailyGoal {
  title?: string;
  day: number;
  portions: ReadingPortion[];
  completed?: boolean;
  // Last time the user unmarked this day (ms since epoch). Marks from a copy
  // that doesn't know this reset are older than it, and don't come back.
  resetAt?: number;
}
export interface Plan {
  id: string;
  title: string;
  author?: string;
  description?: string;
  days: number; // redundant to goals.length
  goals: DailyGoal[];
  startedAt?: string;
  // The startedAt (ms) of the earlier runs this one was started over from, on
  // a device that knew them. Empty: started where no earlier run was known (a
  // new phone, before signing in), so it must not erase one found in the
  // cloud. Absent: a run from before 4.0.3, where that can't be told.
  replaces?: number[];
  status?: "not started"|"started"|"late"|"completed";
  // Bumped on every local save; used to resolve conflicts when merging
  // this plan's progress against another device's copy during cloud sync.
  updatedAt?: number;
  // Last time the user opened, resumed or listened to this plan (ms since
  // epoch). Orders the "started plans" list, most recently used first.
  lastUsedAt?: number;

  // helper variables
  daysRemaining?: number;
  stoppedAt?: {day: number, portionIdx: number};
}
