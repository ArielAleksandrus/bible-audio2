import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { dbPromise } from '../storage/my-db';
import { Plan } from '../models/plan';
import { progressScore } from '../utils/plan-merge';
import { HttpClient } from '@angular/common/http';
import { SamplePlan } from '../data/my-plans';

export interface SaveOptions {
  /** Days the user reset: their chapters may go back to unheard. */
  resetDays?: number[];
  /** The plan is being (re)started from scratch: no earlier mark is kept. */
  restart?: boolean;
  /**
   * Saved by SyncService itself (a merge with the cloud copy): planSaved$ is
   * not emitted, so the save doesn't echo back to the cloud as a new change.
   */
  silent?: boolean;
}

const AVAILABLE_PLANS = ['first-steps', 'new-testament', 'christmas', 'easter', 'valley-of-shadow'];

@Injectable({ providedIn: 'root' })
export class PlanService {
  // SyncService listens on these to mirror local writes to Firestore,
  // without PlanService needing to know sync exists (avoids a DI cycle,
  // since SyncService itself depends on PlanService for local reads/writes).
  planSaved$ = new Subject<Plan>();
  planDeleted$ = new Subject<string>();
  completionCountChanged$ = new Subject<{ planId: string; count: number; lastCompletedAt?: number }>();

  constructor(private http: HttpClient) {}

  async fetchPlans(): Promise<Plan[]> {
    let res: Plan[] = [];
    for(let str of AVAILABLE_PLANS) {
      const url = `/assets/plans/${str}.json`;
      try {
        const plan = await this.http.get<Plan>(url).toPromise();
        if(plan) res.push(plan);
      } catch(error) {
        console.error("PlanService::fetchPlans -> Erro ao carregar plano " + str, error);
      }
    }
    return res;
  }

  private catalog?: Promise<Plan[]>;
  private catalogComplete = false;
  /** Every plan the app offers, with nothing heard. Copies: the caller may change them. */
  async catalogPlans(): Promise<Plan[]> {
    this.catalog ??= this.fetchPlans();
    const plans = await this.catalog;
    this.catalogComplete = plans.length >= AVAILABLE_PLANS.length;
    if (!this.catalogComplete) this.catalog = undefined; // one failed: try again next time
    return [...plans, SamplePlan as Plan].map(plan => ({
      id: plan.id, title: plan.title, author: plan.author, description: plan.description, days: plan.days,
      goals: plan.goals.map(goal => ({
        ...(goal.title ? { title: goal.title } : {}),
        day: goal.day,
        completed: false,
        portions: goal.portions.map(p => ({ bookIdx: p.bookIdx, chapter: p.chapter, completed: false })),
      })),
    }));
  }

  /** Whether the last catalogPlans() had every plan: a plan missing from it then really isn't offered. */
  catalogHasAll(): boolean {
    return this.catalogComplete;
  }

  stoppedAt(plan: Plan): {day: number, portionIdx: number} {
    let res = {day: -1, portionIdx: 0};
    for(let i = 0; i < plan.goals.length; i++) {
      let goal = plan.goals[i];

      if(goal.completed)
        continue;
      else {
        res.day = i + 1;
      }

      for(let j = 0; j < goal.portions.length; j++) {
        let portion = goal.portions[j];
        if(portion.completed)
          continue;
        else {
          res.portionIdx = j;
          return res;
        }
      }
    }
    return res;
  }

  // How many portions have been marked completed — used as the source of
  // truth when merging two devices' copies of the same plan, since it's
  // immune to clock skew (unlike comparing save timestamps).
  progressScore(plan: Plan): number {
    return progressScore(plan);
  }

  /**
   * Salvar ou atualizar plano (usuário marcando capítulos).
   *
   * A chapter already marked as heard never goes back to unheard here, even
   * when the plan being saved is an older copy (a page's, or a sync merge
   * that read it before the last chapter ended): its marks are kept. Only
   * resetting a day (`resetDays`) or restarting the plan (`restart`) unmarks.
   *
   * The read of the stored copy and the write happen in one IndexedDB
   * transaction: two saves close together (a chapter ending while a sync
   * merge saves) can't both read the old copy and drop each other's marks.
   */
  async save(plan: Plan, opts: SaveOptions = {}): Promise<void> {
    const db = await dbPromise;
    const tx = db.transaction('plans', 'readwrite');
    if (!opts.restart) {
      const stored: Plan | undefined = await tx.store.get(plan.id);
      if (stored && this.keepCompleted(plan, stored, opts.resetDays ?? [])) {
        plan.stoppedAt = this.stoppedAt(plan);
        plan.daysRemaining = plan.days + 1 - plan.stoppedAt.day;
      }
    }
    plan.updatedAt = Date.now();
    await tx.store.put(plan);
    await tx.done;
    if (!opts.silent) this.planSaved$.next(plan);
  }

  /** Copies onto `plan` the chapters `stored` has marked, except in the days being reset. Returns whether any was restored. */
  keepCompleted(plan: Plan, stored: Plan, resetDays: number[] = []): boolean {
    let restored = false;
    for (const goal of plan.goals) {
      if (resetDays.includes(goal.day)) continue;
      const before = stored.goals.find(g => g.day === goal.day);
      if (!before) continue;
      goal.portions.forEach((portion, i) => {
        const old = before.portions[i];
        if (portion.completed || !old?.completed) return;
        if (old.bookIdx !== portion.bookIdx || old.chapter !== portion.chapter) return;
        portion.completed = true;
        restored = true;
      });
      goal.completed = goal.portions.every(p => p.completed);
    }
    return restored;
  }

  // Carregar um plano específico
  async get(id: string): Promise<Plan | undefined> {
    const db = await dbPromise;
    return db.get('plans', id);
  }

  // Listar todos os planos salvos
  async getAll(): Promise<Plan[]> {
    const db = await dbPromise;
    return db.getAll('plans');
  }

  // Deletar plano
  async delete(id: string): Promise<void> {
    const db = await dbPromise;
    await db.delete('plans', id);
    this.planDeleted$.next(id);
  }

  // Quantas vezes o usuário já terminou este plano (persistido separadamente
  // do progresso, já que o progresso é resetado a cada reinício).
  async incrementCompletionCount(planId: string): Promise<number> {
    const count = (await this.getCompletionCount(planId)) + 1;
    await this.setCompletionCount(planId, count, Date.now());
    return count;
  }

  async getCompletionCount(planId: string): Promise<number> {
    const db = await dbPromise;
    const existing = await db.get('plan_completions', planId);
    return existing?.count || 0;
  }

  // Sets the count directly (used by the increment above, and by
  // SyncService when reconciling with a remote count during merge).
  // Without lastCompletedAt, the date already stored is kept.
  async setCompletionCount(planId: string, count: number, lastCompletedAt?: number): Promise<void> {
    const db = await dbPromise;
    lastCompletedAt ??= (await db.get('plan_completions', planId))?.lastCompletedAt;
    await db.put('plan_completions', { id: planId, count, ...(lastCompletedAt ? { lastCompletedAt } : {}) });
    this.completionCountChanged$.next({ planId, count, lastCompletedAt });
  }

  /** When each plan was last finished, for the plans whose date is known. */
  async getAllCompletionDates(): Promise<Record<string, number>> {
    const db = await dbPromise;
    const map: Record<string, number> = {};
    for(const rec of await db.getAll('plan_completions'))
      if(rec.lastCompletedAt) map[rec.id] = rec.lastCompletedAt;
    return map;
  }

  async getAllCompletionCounts(): Promise<Record<string, number>> {
    const db = await dbPromise;
    const all = await db.getAll('plan_completions');
    const map: Record<string, number> = {};
    for(const rec of all) map[rec.id] = rec.count;
    return map;
  }

  // Baixar plano novo da internet e salvar automaticamente
  async importFromUrl(url: string): Promise<Plan> {
    const response = await fetch(url);
    const plan: Plan = await response.json();

    // garante que não tem dados de progresso antigo
    plan.goals.forEach(goal => {
      goal.completed = false;
      goal.portions.forEach(p => p.completed = false);
    });
    plan.status = 'not started';
    plan.startedAt = new Date().toISOString();

    await this.save(plan, { restart: true });
    return plan;
  }
}
