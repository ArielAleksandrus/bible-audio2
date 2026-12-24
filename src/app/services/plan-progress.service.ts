import { Injectable, inject } from '@angular/core';
import { Subject } from 'rxjs';

import { AudioService } from './audio.service';
import { AnalyticsService } from './analytics.service';
import { PlanService, SaveOptions } from './plan.service';
import { PlanStatsService } from './plan-stats.service';
import { PlanCelebrationService } from './plan-celebration.service';
import { Plan } from '../models/plan';
import { Track } from '../models/track';

/** A plan's chapter heard to its end in the car, written by the native side (the app may be closed). */
export interface CarHeardChapter {
  planId: string;
  day: number;
  bookIdx: number;
  chapter: number;
  /** ms since epoch. */
  at: number;
}

/**
 * Marks a plan's chapter as heard when it plays to its end, wherever the
 * user is in the app: the Plans page doesn't need to be open, nor the plan
 * shown on it. Chapters played from a plan carry its id and day (see
 * BibleService.genDailyPlanTracks); other chapters change no plan.
 */
@Injectable({ providedIn: 'root' })
export class PlanProgressService {
  private planServ = inject(PlanService);
  private analytics = inject(AnalyticsService);
  private planStats = inject(PlanStatsService);
  private celebration = inject(PlanCelebrationService);

  /** A plan whose progress was saved here; the Plans page shows it. */
  readonly planUpdated$ = new Subject<Plan>();
  /** Personal "completed Nx" count after a plan was finished. */
  readonly completionCounted$ = new Subject<{ planId: string; count: number }>();

  /** One chapter at a time: two that end close together must not overwrite each other's save. */
  private queue: Promise<void> = Promise.resolve();
  private lastEnded: Track | null = null;

  constructor() {
    inject(AudioService).trackEnded$.subscribe(track => {
      // trackEnded$ is a BehaviorSubject: don't count the same end twice.
      if (!track || track === this.lastEnded) return;
      this.lastEnded = track;
      this.queue = this.queue.then(() => this.chapterHeard(track)).catch(err =>
        console.error('PlanProgressService: could not mark the chapter', err));
    });
  }

  private async chapterHeard(track: Track): Promise<void> {
    if (!track.planId || track.bookIdx == null) return;
    const plan = await this.planServ.get(track.planId);
    if (!plan || (plan.status !== 'started' && plan.status !== 'late')) return;
    if (!this.markChapter(plan, track.bookIdx, track.chapter, track.planDay)) return;
    await this.saveProgress(plan);
  }

  /**
   * Marks what was heard in the car, starting the plan when it wasn't under way.
   * Resolves true when it is done with (marked, or nothing to mark), false when
   * it could not be marked now and must be tried again later (the car's file is kept).
   */
  heardInCar(heard: CarHeardChapter): Promise<boolean> {
    const run = this.queue.then(() => this.markHeardInCar(heard)).catch(err => {
      console.error('PlanProgressService: could not mark the chapter heard in the car', err);
      return false;
    });
    this.queue = run.then(() => undefined);
    return run;
  }

  private async markHeardInCar({ planId, day, bookIdx, chapter, at }: CarHeardChapter): Promise<boolean> {
    let plan = await this.planServ.get(planId);
    if (plan?.status === 'started' || plan?.status === 'late') {
      // Heard before the plan was started over: belongs to the earlier run.
      if (plan.startedAt && at < Date.parse(plan.startedAt)) return true;
      // Heard before the user unmarked that day.
      if (at < (plan.goals.find(goal => goal.day === day)?.resetAt ?? 0)) return true;
    } else {
      // The very chapter that finished the plan, already marked by chapterHeard().
      if (plan?.status === 'completed' && at <= (plan.updatedAt ?? 0) + 60_000) return true;
      plan = (await this.planServ.catalogPlans()).find(p => p.id === planId);
      // Not offered (any more), or the plans could not all be loaded: then try again later.
      if (!plan) return this.planServ.catalogHasAll();
      plan.status = 'started';
      plan.startedAt = new Date(at).toISOString();
      await this.planServ.save(plan, { restart: true });
      this.analytics.planStarted(plan.id);
      this.planStats.countStart(plan.id);
    }
    if (!this.markChapter(plan, bookIdx, chapter, day)) return true;
    plan.lastUsedAt = Math.max(plan.lastUsedAt ?? 0, at);
    await this.saveProgress(plan);
    return true;
  }

  /**
   * Marks the chapter in the plan's day it was played from (in every day
   * that has it, for chapters without a day). Returns whether anything changed.
   */
  markChapter(plan: Plan, bookIdx: number, chapter: number, day?: number): boolean {
    let changed = false;
    for (const goal of plan.goals) {
      if (day != null && goal.day !== day) continue;
      for (const portion of goal.portions) {
        if (portion.bookIdx !== bookIdx || portion.chapter !== chapter || portion.completed) continue;
        portion.completed = true;
        changed = true;
      }
      goal.completed = goal.portions.every(p => p.completed);
    }
    return changed;
  }

  /** Saves the plan's progress, and celebrates when its last day was just completed. */
  async saveProgress(plan: Plan, opts: SaveOptions = {}): Promise<void> {
    plan.stoppedAt = this.planServ.stoppedAt(plan);
    plan.daysRemaining = plan.days + 1 - plan.stoppedAt.day;
    await this.planServ.save(plan, opts);
    // After the save: it may have brought back chapters an older copy lacked.
    if (this.checkCompleted(plan)) await this.planServ.save(plan, opts);
    this.planUpdated$.next(plan);
  }

  /** Marks the plan completed when its last chapter was just heard; returns whether it did. */
  private checkCompleted(plan: Plan): boolean {
    if (plan.status === 'completed' || !plan.goals.every(goal => goal.completed)) return false;
    plan.status = 'completed';
    this.analytics.planCompleted(plan.id);
    // Personal count (the "completed Nx" badge) and, separately, the global one.
    void this.planServ.incrementCompletionCount(plan.id).then(count => {
      this.completionCounted$.next({ planId: plan.id, count });
      void this.celebration.show(plan, count);
    });
    this.planStats.countComplete(plan.id);
    return true;
  }
}
