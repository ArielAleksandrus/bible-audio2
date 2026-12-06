import { Injectable, InjectionToken, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { InAppReview } from '@capacitor-community/in-app-review';
import { AlertController } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';

import { isNativeApp, nativePlatform } from '../utils/platform.util';
import { AnalyticsService } from './analytics.service';
import { AudioService } from './audio.service';

const KEY = 'ratingPrompt';
/** "Not now" asks again after this long. */
const LATER_MS = 30 * 24 * 60 * 60 * 1000;
/** iOS: the system sheet shows at most 3 times a year, so ask it again only after ~4 months. */
const IOS_AGAIN_MS = 120 * 24 * 60 * 60 * 1000;
/** Lets the app settle (splash, first screen, notices) before asking. */
const DELAY_MS = 4000;

/**
 * The store's page, open on the review form where the store allows it. Plain
 * links, so this works over the air with no native plugin: the App Store
 * opens its "write a review" sheet; Google Play opens the app's page, where
 * the stars are.
 */
const REVIEW_URLS = {
  android: 'market://details?id=live.nlabs.biblia',
  ios: 'https://apps.apple.com/app/id6832831597?action=write-review',
} as const;
const STORE_NAMES = { android: 'Google Play', ios: 'App Store' } as const;

interface RatingState {
  /** When the first chapter was heard through to its end. */
  heardAt?: number;
  /** The user went to the store, or asked never to be asked again. */
  done?: 'rated' | 'never';
  /** Last "not now". */
  laterAt?: number;
}

/**
 * Whether to ask at all; tests swap it. Android: our own dialog leading to
 * the store page (Google Play allows it). iOS: only in builds that carry the
 * in-app review plugin (3.4.0 on), because App Store guideline 5.6.1 accepts
 * only the system review sheet (SKStoreReviewController); older iOS builds
 * that get this code over the air never ask. The web app has no store.
 */
export const RATING_PROMPT_ENABLED = new InjectionToken<boolean>('RATING_PROMPT_ENABLED', {
  providedIn: 'root',
  factory: () => isNativeApp() && (nativePlatform() === 'android'
    || (nativePlatform() === 'ios' && Capacitor.isPluginAvailable('InAppReview'))),
});

/**
 * Asks for a store review in the apps (see RATING_PROMPT_ENABLED).
 * Once someone has heard a whole chapter, the next time they open the app
 * (or come back to it after a while) a dialog asks them to rate it:
 * "Rate now" opens the store, "Not now" asks again a month later, "Don't ask
 * again" is final. On iOS there is no dialog of ours: the system sheet is
 * requested directly (Apple decides whether it shows) and again ~4 months
 * later. Never while something is playing, never over another dialog. Every answer goes to the statistics (`rating` event).
 */
@Injectable({ providedIn: 'root' })
export class RatingPromptService {
  private readonly enabled = inject(RATING_PROMPT_ENABLED);
  private readonly analytics = inject(AnalyticsService);
  private readonly audio = inject(AudioService);
  private readonly alerts = inject(AlertController);
  private readonly translate = inject(TranslateService);
  private showing = false;

  /** Store opener and platform; tests swap them. */
  openStore = (url: string) => { window.location.href = url; };
  systemReview = () => InAppReview.requestReview();
  platform = nativePlatform();

  listen(): void {
    if (!this.enabled) return;
    this.analytics.chapterCompleted$.subscribe(() => {
      const state = this.read();
      if (state.heardAt) return;
      this.write({ ...state, heardAt: Date.now() });
    });
    this.analytics.opened$.subscribe(() => {
      // Decide now, at the opening: a chapter heard after it waits for the next one.
      if (!this.due(Date.now())) return;
      setTimeout(() => void this.ask(), DELAY_MS);
    });
  }

  /** Whether an opening at `now` should ask. */
  due(now: number): boolean {
    const state = this.read();
    if (state.done || !state.heardAt || state.heardAt >= now) return false;
    const wait = this.platform === 'ios' ? IOS_AGAIN_MS : LATER_MS;
    return !state.laterAt || now - state.laterAt >= wait;
  }

  async ask(): Promise<void> {
    const platform = this.platform;
    if (this.showing || platform === 'web') return;
    if (this.audio.isPlaying$.value) return;
    if (document.querySelector('ion-alert, ion-modal, ion-action-sheet, ion-picker')) return;
    this.showing = true;
    try {
      if (platform === 'ios') {
        // App Store 5.6.1: the system sheet only, with no question of ours before it.
        this.write({ ...this.read(), laterAt: Date.now() });
        await this.systemReview();
        this.analytics.event('rating', { action: 'system' });
        return;
      }
      const store = STORE_NAMES[platform];
      const alert = await this.alerts.create({
        header: this.translate.instant('rating_prompt.header'),
        message: this.translate.instant('rating_prompt.message', { store }),
        backdropDismiss: false,
        buttons: [
          { text: this.translate.instant('rating_prompt.rate', { store }), role: 'rate' },
          { text: this.translate.instant('rating_prompt.later'), role: 'later' },
          { text: this.translate.instant('rating_prompt.never'), role: 'never' },
        ],
        cssClass: 'rating-prompt',
      });
      await alert.present();
      this.analytics.event('rating', { action: 'shown' });
      const { role } = await alert.onDidDismiss();
      const state = this.read();
      if (role === 'rate') {
        this.write({ ...state, done: 'rated' });
        this.analytics.event('rating', { action: 'rate' });
        this.openStore(REVIEW_URLS[platform]);
      } else if (role === 'never') {
        this.write({ ...state, done: 'never' });
        this.analytics.event('rating', { action: 'never' });
      } else {
        this.write({ ...state, laterAt: Date.now() });
        this.analytics.event('rating', { action: 'later' });
      }
    } finally {
      this.showing = false;
    }
  }

  private read(): RatingState {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; }
  }
  private write(state: RatingState): void {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* asks again next time */ }
  }
}
