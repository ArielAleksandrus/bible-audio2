import { TranslateService } from '@ngx-translate/core';
import { Plan } from '../models/plan';

/**
 * Plan title/author/description come from the plan JSON in a single base
 * language. Translations (when available) live in the i18n files under
 * plan_content.<planId>.<field>; without one, the plan's own text is used.
 */
export function planText(translate: TranslateService, plan: Plan | undefined,
                         field: 'title' | 'author' | 'description'): string {
  if (!plan) return '';
  const original = plan[field] as string | undefined;
  const key = `plan_content.${plan.id}.${field}`;
  const translated = translate.instant(key);
  return (translated && translated !== key) ? translated : (original || '');
}

/** Cuts a long text at a word boundary and adds an ellipsis. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:–-]+$/, '') + '…';
}

/**
 * The web app's (PWA's) address of a plan: opens the Plans page showing it.
 * Carries the sharer's Bible (e.g. "pt-otb"), so someone opening the app for
 * the first time starts in that language instead of being asked.
 */
export const SITE_URL = 'https://bible-audio2.vercel.app';
export function planLink(planId: string, bible?: string | null): string {
  const query = new URLSearchParams({ plan: planId });
  if (bible) query.set('bible', bible);
  return `${SITE_URL}/plans?${query}`;
}

/** localStorage key: a shared plan link opened before a language was chosen. */
export const PENDING_PLAN_LINK = 'pendingPlanLink';
/** localStorage key: the Bible ("pt-otb") that link came with. */
export const PENDING_BIBLE_LINK = 'pendingBibleLink';
