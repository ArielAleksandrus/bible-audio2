import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { TranslateService } from '@ngx-translate/core';

import { environment } from '../../environments/environment';
import { FeedbackDialog, FeedbackDraft } from '../components/feedback-dialog/feedback-dialog';
import { isNativeApp, nativePlatform } from '../utils/platform.util';
import { ANALYTICS_CONFIG, currentBible, installId } from './analytics.service';
import { AudioService } from './audio.service';
import { PreferencesService } from './preferences.service';
import { UiService } from './ui.service';

/** Where the report was opened from. */
export interface FeedbackOrigin {
  from: 'player' | 'text';
  /** The text viewer: the chapter(s) on screen, e.g. "Salmos 1". */
  textLabel?: string;
}

interface PendingReport {
  kind: string;
  about: string;
  text: string;
  context: Record<string, unknown>;
}

const PENDING_KEY = 'feedback.pending';
const PENDING_MAX = 10;

/**
 * "Report a problem / send feedback" (the warning button in the player and in
 * the text viewer). The person picks a problem or feedback, whether it is
 * about this chapter or the app in general, and writes it. With it goes what
 * helps to understand it: the device (platform, system and model as the
 * browser engine tells them, screen size), the screen they are on, the
 * chapter and the player's position, and the Bible in use (language, version,
 * narrator). No name or email. Goes to the statistics server
 * (admin.biblia.nlabs.live, "Relatos" tab). Offline, it waits on the device
 * and goes when the connection is back.
 */
@Injectable({ providedIn: 'root' })
export class FeedbackService {
  private readonly config = inject(ANALYTICS_CONFIG);
  private readonly audio = inject(AudioService);
  private readonly prefs = inject(PreferencesService);
  private readonly router = inject(Router);
  private readonly modals = inject(ModalController);
  private readonly translate = inject(TranslateService);
  private readonly ui = inject(UiService);
  private readonly url = this.config.url ? new URL('/api/feedback', this.config.url).href : '';
  private sendingPending = false;

  constructor() {
    if (!this.url) return;
    window.addEventListener('online', () => void this.sendPending());
    setTimeout(() => void this.sendPending(), 5000);
  }

  async open(origin: FeedbackOrigin): Promise<void> {
    const track = this.audio.currentTrack$.value;
    // "This chapter": the one on screen in the text viewer, or the one in the player.
    const chapterLabel = origin.from === 'text' ? origin.textLabel : track?.title;
    // Read before the dialog, so it is where the player was when the person decided to write.
    const context = await this.context(origin, chapterLabel);

    const modal = await this.modals.create({
      component: FeedbackDialog,
      componentProps: { chapterLabel },
      cssClass: 'app-dialog',
    });
    await modal.present();
    const { data } = await modal.onDidDismiss<FeedbackDraft>();
    if (!data?.text.trim()) return;

    const report: PendingReport = { kind: data.kind, about: data.about, text: data.text.trim(), context };
    const sent = await this.send(report);
    if (sent === 'sent') {
      await this.ui.toast(this.translate.instant('feedback.sent'));
    } else if (sent === 'later') {
      this.keep(report);
      await this.ui.toast(this.translate.instant('feedback.sent_later'), 4000);
    } else {
      await this.ui.alert(this.translate.instant('feedback.failed'));
    }
  }

  private async context(origin: FeedbackOrigin, chapterLabel: string | undefined): Promise<Record<string, unknown>> {
    const track = this.audio.currentTrack$.value;
    const time = this.audio.timeUpdate$.value;
    const bible = currentBible(this.prefs);
    let nativeVersion: string | undefined;
    if (isNativeApp()) {
      try {
        const { App } = await import('@capacitor/app');
        nativeVersion = (await App.getInfo()).version;
      } catch { /* unknown */ }
    }
    return {
      screen: this.router.url.split(/[?#]/)[0],
      view: origin.from,
      chapter: chapterLabel,
      platform: nativePlatform(),
      app_version: environment.appVersion,
      native_version: nativeVersion,
      // The browser engine's description: system version and, on Android, the model.
      user_agent: navigator.userAgent,
      screen_size: `${screen.width}x${screen.height}@${Math.round((window.devicePixelRatio || 1) * 100) / 100}`,
      language: navigator.language,
      ui_lang: this.translate.currentLang,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      online: navigator.onLine,
      install: installId(),
      bible_lang: bible.lang,
      bible_version: bible.version,
      narrator: track?.narrator ?? bible.narrator,
      player: track ? {
        title: track.title,
        book: track.book,
        book_idx: track.bookIdx,
        chapter_n: track.chapter,
        lang: track.lang,
        version: track.version,
        narrator: track.narrator,
        position: Math.round(time.currentTime),
        duration: Math.round(time.duration),
        playing: this.audio.isPlaying$.value,
        rate: this.prefs.playbackRate,
        downloaded: track.status === 'done',
      } : undefined,
      text_open: origin.from === 'text' ? origin.textLabel : undefined,
    };
  }

  /** 'sent'; 'later' = no connection, keep it; 'failed' = the server refused it. */
  private async send(report: PendingReport): Promise<'sent' | 'later' | 'failed'> {
    if (!this.url) return 'failed';
    if (!navigator.onLine) return 'later';
    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ install: installId(), ...report }),
      });
      if (res.ok) return 'sent';
      return res.status >= 500 || res.status === 429 ? 'later' : 'failed';
    } catch {
      return 'later';
    }
  }

  private keep(report: PendingReport) {
    const list = this.pending();
    list.push(report);
    this.savePending(list.slice(-PENDING_MAX));
  }

  private async sendPending() {
    if (this.sendingPending || !navigator.onLine) return;
    const list = this.pending();
    if (!list.length) return;
    this.sendingPending = true;
    try {
      const left: PendingReport[] = [];
      for (const report of list) {
        if ((await this.send(report)) === 'later') left.push(report);
      }
      this.savePending(left);
    } finally {
      this.sendingPending = false;
    }
  }

  private pending(): PendingReport[] {
    try {
      const list = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  private savePending(list: PendingReport[]) {
    try {
      if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list));
      else localStorage.removeItem(PENDING_KEY);
    } catch { /* lost */ }
  }
}
