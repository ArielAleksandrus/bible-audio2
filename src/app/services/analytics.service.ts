import { Injectable, InjectionToken, inject } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { Subject } from 'rxjs';
import { distinctUntilChanged, filter, skip } from 'rxjs/operators';

import { dbPromise } from '../storage/my-db';
import { environment } from '../../environments/environment';
import { Track } from '../models/track';
import { nativePlatform } from '../utils/platform.util';
import { baseLang, catalogEntry } from '../data/bible-catalog';
import { PreferencesService } from './preferences.service';

declare global {
  interface Window {
    dataLayer?: any[];
    gtag?: (...args: any[]) => void;
  }
}

/** Where events go. Tests turn both off (src/testing/test-providers.ts). */
export interface AnalyticsConfig {
  /** GA4 measurement id; empty = no Google Analytics. */
  gaMeasurementId: string;
  /** Our own statistics server (repo analytics-bible-audio2); empty = nothing sent there. */
  url: string;
}
export const ANALYTICS_CONFIG = new InjectionToken<AnalyticsConfig>('ANALYTICS_CONFIG', {
  providedIn: 'root',
  factory: () => ({ gaMeasurementId: environment.gaMeasurementId, url: environment.analyticsUrl }),
});

/** The names and fields our server keeps (EVENTOS in analytics-bible-audio2/servidor/server.js). */
export type UsageEvent =
  | 'app_open' | 'page_view' | 'chapter_start' | 'chapter_complete' | 'listen'
  | 'plan_start' | 'plan_complete' | 'download_start' | 'download_complete' | 'bible_select'
  | 'sign_in' | 'sign_out' | 'notifications' | 'setting' | 'rating' | 'share';

/** What identifies a chapter in an event: catalog language, version, narrator, book 0–65, chapter. */
export function trackProps(track: Track): Record<string, unknown> {
  // A version with a single voice leaves it off the track; the statistics still name it.
  const narrator = track.narrator
    ?? (track.lang && track.version ? catalogEntry(track.lang, track.version)?.narrators?.[0]?.id : undefined);
  return { lang: track.lang, version: track.version, narrator, book: track.bookIdx, chapter: track.chapter };
}

/** The Bible this device has chosen (language, version, narrator in use), or {} before the first choice. */
export function currentBible(prefs: PreferencesService): { lang?: string; version?: string; narrator?: string } {
  let selected: string | null = null;
  try { selected = localStorage.getItem('selectedBible'); } catch { /* none */ }
  if (!selected) return {};
  const [lang, version] = selected.split('-');
  if (!lang || !version) return {};
  const entry = catalogEntry(lang, version);
  return {
    lang: baseLang(lang),
    version: version.toLowerCase(),
    narrator: prefs.narratorFor(entry) ?? entry?.narrators?.[0]?.id,
  };
}

const INSTALL_KEY = 'analytics.install';
const BATCH = 200;
/** Events are sent together, at most this long after the first one is recorded. */
const SEND_DELAY_MS = 20_000;
/** Kept on the device while offline; past this the oldest are dropped. */
const QUEUE_MAX = 5000;
/** Coming back to the app after this long in the background counts as opening it again. */
const RESUME_AS_OPEN_MS = 30 * 60 * 1000;

/**
 * Usage events, to two places:
 *
 * - Google Analytics 4 (page views, chapters heard to the end, plans), as
 *   before. Events wait in IndexedDB (analytics_queue) until gtag takes them.
 * - Our own statistics server (admin.biblia.nlabs.live): every event below,
 *   with an anonymous id this install makes for itself the first time — not
 *   the device id, no name or email. Events wait in IndexedDB (events_queue)
 *   and go in batches; a batch leaves the queue only once the server has
 *   taken it, so nothing recorded offline is lost. Each event carries its own
 *   id, so a batch sent twice is counted once.
 */
@Injectable({ providedIn: 'root' })
export class AnalyticsService {
  private readonly config = inject(ANALYTICS_CONFIG);
  private readonly router = inject(Router);
  private readonly prefs = inject(PreferencesService);

  private readonly gaEnabled = !!this.config.gaMeasurementId;
  private readonly ownEnabled = !!this.config.url;
  private scriptLoaded = false;
  private flushing = false;
  private sending = false;
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private hiddenAt = 0;

  /** Each time the app is opened, or brought back after a while away. */
  readonly opened$ = new Subject<{ cold: boolean }>();
  /** Each chapter heard through to its end. */
  readonly chapterCompleted$ = new Subject<Track>();

  constructor() {
    if (this.gaEnabled) {
      this.initGtag();
      this.loadScript();
      window.addEventListener('online', () => this.flush());
      void this.flush();
    }

    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe(e => {
        const path = e.urlAfterRedirects.split(/[?#]/)[0];
        void this.gaEvent('page_view', { page_path: e.urlAfterRedirects });
        this.event('page_view', { path });
      });

    if (this.ownEnabled) {
      window.addEventListener('online', () => void this.send());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.hiddenAt = Date.now();
          void this.send();
        } else if (this.hiddenAt && Date.now() - this.hiddenAt >= RESUME_AS_OPEN_MS) {
          this.open(false);
        }
      });
      void this.send();
    }

    this.prefs.playbackRate$.pipe(skip(1), distinctUntilChanged())
      .subscribe(rate => this.event('setting', { key: 'rate', value: String(rate) }));
    this.prefs.autoplay$.pipe(skip(1), distinctUntilChanged())
      .subscribe(on => this.event('setting', { key: 'autoplay', value: String(on) }));

    // After the constructor, so subscribers (rating prompt) built in the same
    // tick still see the first opening.
    queueMicrotask(() => this.open(true));
  }

  private open(cold: boolean) {
    this.event('app_open', { cold });
    this.opened$.next({ cold });
  }

  chapterStarted(track: Track) {
    this.event('chapter_start', trackProps(track));
  }

  chapterCompleted(track: Track) {
    void this.gaEvent('chapter_completed', { book: track.book, chapter: track.chapter });
    this.event('chapter_complete', trackProps(track));
    this.chapterCompleted$.next(track);
  }

  /** Real time spent listening to a chapter (already divided by the speed), in seconds. */
  listened(track: Track, seconds: number, rate: number) {
    if (!(seconds >= 1)) return;
    this.event('listen', { ...trackProps(track), s: Math.round(seconds), rate });
  }

  planStarted(planId: string) {
    void this.gaEvent('plan_started', { plan_id: planId });
    this.event('plan_start', { plan: planId });
  }

  planCompleted(planId: string) {
    void this.gaEvent('plan_completed', { plan_id: planId });
    this.event('plan_complete', { plan: planId });
  }

  /** An event for our own server only. Never throws. */
  event(name: UsageEvent, props: Record<string, unknown> = {}): void {
    if (!this.ownEnabled) return;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null) clean[k] = v;
    void this.enqueue({ eid: randomId(), name, ts: Date.now(), props: clean });
  }

  // ---------- our server ----------

  private async enqueue(item: { eid: string; name: string; ts: number; props: Record<string, unknown> }) {
    try {
      const db = await dbPromise;
      await db.add('events_queue', item);
      if (Math.random() < 0.02) await this.trimQueue();
    } catch (err) {
      console.warn('AnalyticsService: failed to queue event', item.name, err);
    }
    if (!this.sendTimer) this.sendTimer = setTimeout(() => { this.sendTimer = null; void this.send(); }, SEND_DELAY_MS);
  }

  private async trimQueue() {
    const db = await dbPromise;
    const count = await db.count('events_queue');
    if (count <= QUEUE_MAX) return;
    const keys = await db.getAllKeys('events_queue', undefined, count - QUEUE_MAX);
    const tx = db.transaction('events_queue', 'readwrite');
    await Promise.all([...keys.map(k => tx.store.delete(k)), tx.done]);
  }

  private async send(): Promise<void> {
    if (!this.ownEnabled || this.sending || !navigator.onLine) return;
    this.sending = true;
    try {
      const db = await dbPromise;
      for (;;) {
        const batch = await db.getAll('events_queue', undefined, BATCH);
        if (!batch?.length) break;
        const body = JSON.stringify({
          install: installId(),
          platform: nativePlatform(),
          version: environment.appVersion,
          lang: navigator.language,
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          bible: currentBible(this.prefs),
          events: batch.map(e => ({ id: e.eid, name: e.name, ts: e.ts, props: e.props })),
        });
        // text/plain keeps it a "simple" request (no CORS preflight); keepalive
        // lets the last batch finish when the page is being hidden or closed.
        const res = await fetch(this.config.url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body,
          keepalive: body.length < 60_000,
        });
        // A 4xx other than 429 will never be accepted: drop it rather than retry forever.
        const done = res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429);
        if (!done) break;
        const tx = db.transaction('events_queue', 'readwrite');
        await Promise.all([...batch.map(e => tx.store.delete(e.id!)), tx.done]);
        if (!res.ok || batch.length < BATCH) break;
      }
    } catch {
      // Offline or server down: the events stay queued for the next try.
    } finally {
      this.sending = false;
    }
  }

  // ---------- Google Analytics ----------

  private async gaEvent(name: string, params: Record<string, unknown> = {}): Promise<void> {
    if (!this.gaEnabled) return;
    try {
      const db = await dbPromise;
      await db.add('analytics_queue', { name, params, ts: Date.now() });
    } catch (err) {
      console.warn('AnalyticsService: failed to queue event', name, err);
    }
    if (navigator.onLine) void this.flush();
  }

  private initGtag() {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer!.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', this.config.gaMeasurementId);
  }

  private loadScript() {
    if (this.scriptLoaded || !navigator.onLine) return;
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${this.config.gaMeasurementId}`;
    script.onload = () => {
      this.scriptLoaded = true;
      void this.flush();
    };
    document.head.appendChild(script);
  }

  private async flush(): Promise<void> {
    if (!this.gaEnabled || this.flushing) return;
    if (!this.scriptLoaded) {
      this.loadScript();
      return;
    }
    this.flushing = true;
    try {
      const db = await dbPromise;
      const pending = await db.getAll('analytics_queue');
      for (const item of pending) {
        window.gtag!('event', item.name, item.params);
        if (item.id !== undefined) await db.delete('analytics_queue', item.id);
      }
    } catch (err) {
      console.warn('AnalyticsService: failed to flush queue', err);
    } finally {
      this.flushing = false;
    }
  }
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/** A random id for this install, made once and kept in localStorage (not the device id). */
export function installId(): string {
  try {
    let id = localStorage.getItem(INSTALL_KEY);
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) {
      id = uuidV4();
      localStorage.setItem(INSTALL_KEY, id);
    }
    return id;
  } catch {
    return (sessionInstall ??= uuidV4());
  }
}
let sessionInstall: string | undefined;

function uuidV4(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
