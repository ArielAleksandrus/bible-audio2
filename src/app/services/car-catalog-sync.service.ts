import { Injectable, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { combineLatest, debounceTime, merge } from 'rxjs';
import type { Bible } from '@arielaleksandrus/bible-picker';

import { AudioService } from './audio.service';
import {
  BIBLE_ABBREV_ISO,
  BIBLE_CDN_URL,
  BibleService,
  trackId,
} from './bible.service';
import { PlanProgressService } from './plan-progress.service';
import { PlanService } from './plan.service';
import { PreferencesService } from './preferences.service';
import {
  AUDIO_FORMATS,
  audioFormatFor,
  baseLang,
  catalogEntry,
  defaultNarrator,
  voiceHasBook,
} from '../data/bible-catalog';
import { CarLabels, carLabels } from '../data/car-labels';
import { bookDisplayName } from '../utils/bible-text.util';
import { planText } from '../utils/plan-text';
import { drainCarHeard, type CarHeardFolder } from '../utils/car-heard-drain';
import { CarLast, CarLastTracker } from '../utils/car-last';
import { isNativeApp, nativePlatform } from '../utils/platform.util';
import type { Plan } from '../models/plan';
import type { CarQueue } from './audio-engine';
import type { Track } from '../models/track';

export const CAR_CATALOG_FILE = 'car-catalog.json';
/** One file per plan chapter heard in the car; the app marks it in the plan and deletes the file. */
export const CAR_HEARD_DIR = 'car-heard';
/** The last chapter heard in the app, with its place in the plan (src/app/utils/car-last.ts). */
export const CAR_LAST_APP_FILE = 'car-last-app.json';
/** Days queued after the chosen one, as on the Plans page (same number in BibleCarCatalog.java and CarPlayBibleCatalog.swift). */
const PLAN_QUEUE_DAYS = 7;
/** The last chapter heard, so "Continue" is still in the car after the app is reopened. */
const LAST_PLAYED_KEY = 'carLastPlayed';

export interface CarBookEntry {
  index: number;
  iso: string;
  abbrev: string;
  name: string;
  chapters: number;
  testament: 'OT' | 'NT';
}

export interface CarLastPlayed {
  bookIdx: number;
  chapter: number;
  title: string;
  trackId: string;
}

export interface CarPlan {
  id: string;
  title: string;
  started: boolean;
  /** portions: [book, chapter, heard (1) or not (0)]. */
  days: { day: number; portions: [number, number, 0 | 1][] }[];
}

export interface CarCatalogSnapshot {
  schemaVersion: 1;
  lang: string;
  version: string;
  versionLabel: string;
  narrator?: string;
  defaultNarrator?: string;
  ext: string;
  cdnBase: string;
  lastPlayed?: CarLastPlayed;
  labels: CarLabels;
  /** In the order shown: the ones under way first. */
  plans: CarPlan[];
  books: CarBookEntry[];
}

/** The plans under way, most recently used first, then the others the app offers. */
export function buildCarPlans(saved: Plan[], catalog: Plan[], title: (plan: Plan) => string): CarPlan[] {
  const lastUse = (p: Plan) => p.lastUsedAt ?? p.updatedAt ?? (p.startedAt ? Date.parse(p.startedAt) || 0 : 0);
  const started = saved
    .filter(p => p.status === 'started' || p.status === 'late')
    .sort((a, b) => lastUse(b) - lastUse(a));
  const others = catalog.filter(p => !started.some(s => s.id === p.id));
  return [...started, ...others].map((plan, i) => ({
    id: plan.id,
    title: title(plan),
    started: i < started.length,
    days: plan.goals.map(goal => ({
      day: goal.day,
      portions: goal.portions.map((p): [number, number, 0 | 1] =>
        [p.bookIdx, p.chapter, i < started.length && p.completed ? 1 : 0]),
    })),
  }));
}

/**
 * Pure builder for the native car catalog JSON consumed by Android Auto
 * (`BibleCarMediaService`) and CarPlay (`CarPlaySceneDelegate`).
 */
export function buildCarCatalogSnapshot(
  bible: Bible,
  narrator: string | undefined,
  lastPlayed?: CarLastPlayed,
  plans: CarPlan[] = [],
): CarCatalogSnapshot {
  const lang = baseLang(bible.language);
  const version = bible.version;
  const entry = catalogEntry(lang, version);
  const defNarrator = defaultNarrator(entry);
  const ownFolder = narrator && narrator !== defNarrator ? `${narrator}/` : '';
  const { ext } = AUDIO_FORMATS[audioFormatFor(entry)];

  const books: CarBookEntry[] = [];
  for (let i = 0; i < bible.books.length && i < BIBLE_ABBREV_ISO.length; i++) {
    const iso = BIBLE_ABBREV_ISO[i];
    if (!voiceHasBook(entry, narrator, iso)) continue;
    const b = bible.books[i];
    books.push({
      index: i,
      iso,
      abbrev: b.abbrev,
      name: bookDisplayName(b),
      chapters: b.chapters?.length ?? 0,
      testament: i < 39 ? 'OT' : 'NT',
    });
  }

  // Named again in this Bible: it may have been heard in another language or voice.
  const lastBook = books.find(b => b.index === lastPlayed?.bookIdx);
  const last = lastPlayed && lastBook && lastPlayed.chapter <= lastBook.chapters
    ? {
      bookIdx: lastPlayed.bookIdx,
      chapter: lastPlayed.chapter,
      title: `${lastBook.name} ${lastPlayed.chapter}`,
      trackId: trackId(version, lastBook.abbrev, lastPlayed.chapter, narrator),
    }
    : undefined;

  return {
    schemaVersion: 1,
    lang,
    version,
    versionLabel: entry?.label ?? version.toUpperCase(),
    ...(narrator ? { narrator } : {}),
    ...(defNarrator ? { defaultNarrator: defNarrator } : {}),
    ext,
    cdnBase: `${BIBLE_CDN_URL}/audios/${lang}/${version.toUpperCase()}/${ownFolder}`,
    ...(last ? { lastPlayed: last } : {}),
    labels: carLabels(lang),
    plans,
    books,
  };
}

/**
 * Mirrors the active Bible catalog (version, narrator, localized book names,
 * audio format and last-played chapter) into native app storage so Android Auto
 * and CarPlay can browse and play chapters even when the WebView is not open.
 *
 * A no-op on the web.
 */
@Injectable({ providedIn: 'root' })
export class CarCatalogSyncService {
  private readonly bibleService = inject(BibleService);
  private readonly prefs = inject(PreferencesService);
  private readonly audio = inject(AudioService);
  private readonly planServ = inject(PlanService);
  private readonly planProgress = inject(PlanProgressService);
  private readonly translate = inject(TranslateService);

  private currentBible: Bible | null = null;
  private lastPlayed: CarLastPlayed | undefined = savedLastPlayed();
  /** One write at a time, so the car never reads a file with two mixed in it. */
  private writing: Promise<void> = Promise.resolve();

  constructor() {
    if (!isNativeApp()) return;

    this.audio.connectCar(queue => this.tracksOf(queue));

    merge(this.planServ.planSaved$, this.planServ.planDeleted$, this.translate.onLangChange)
      .pipe(debounceTime(300))
      .subscribe(() => void this.persist());

    // Chapters of a plan heard in the car: when the app opens or comes back,
    // and, with it open, soon after each one ends.
    void this.collectHeard();
    void import('@capacitor/app').then(({ App }) => App.addListener('resume', () => void this.collectHeard()));
    this.audio.trackEnded$.subscribe(track => {
      if (track?.planId) setTimeout(() => void this.collectHeard(), 1000);
    });

    void this.loadInitialBible();

    this.bibleService.bibleChanged$.subscribe(bible => {
      this.currentBible = bible;
      void this.persist();
    });

    this.prefs.narratorChanged$.subscribe(() => {
      void this.persist();
    });

    const last = new CarLastTracker();
    combineLatest([this.audio.currentTrack$, this.audio.timeUpdate$, this.audio.isPlaying$])
      .subscribe(([track, { currentTime }, playing]) => {
        const heard = last.next(track, currentTime, playing, Date.now());
        if (heard) void this.writeLast(heard);
      });

    this.audio.currentTrack$.subscribe(track => {
      const next = this.toLastPlayed(track);
      if (!next) return;
      if (this.lastPlayed?.trackId === next.trackId) return;
      this.lastPlayed = next;
      try {
        localStorage.setItem(LAST_PLAYED_KEY, JSON.stringify(next));
      } catch {
        // No storage: "Continue" holds until the app is closed.
      }
      void this.persist();
    });
  }

  private async tracksOf(queue: CarQueue): Promise<Track[] | undefined> {
    const bible = this.currentBible;
    if (!bible) return undefined;
    if ('bookIdx' in queue) {
      const book = bible.books[queue.bookIdx];
      return book ? this.bibleService.genTracks(bible, book.abbrev) : undefined;
    }
    const plan = await this.planServ.get(queue.planId)
      ?? (await this.planServ.catalogPlans()).find(p => p.id === queue.planId);
    if (!plan) return undefined;
    const from = plan.goals.findIndex(goal => goal.day === queue.startDay);
    if (from < 0) return undefined;
    const days = plan.goals.slice(from, from + 1 + PLAN_QUEUE_DAYS);
    return (await Promise.all(days.map(goal => this.bibleService.genDailyPlanTracks(bible, plan, goal.day)))).flat();
  }

  private collecting: Promise<void> | null = null;
  private collectAgain = false;
  /**
   * Marks in the plans the chapters heard in the car (drainCarHeard). Asked
   * while running, it runs once more right after: a chapter the car wrote
   * meanwhile is not left for the next time the app opens.
   */
  private collectHeard(): Promise<void> {
    if (this.collecting) {
      this.collectAgain = true;
      return this.collecting;
    }
    this.collecting = (async () => {
      do {
        this.collectAgain = false;
        try {
          const result = await drainCarHeard(await this.heardFolder(),
            heard => this.planProgress.heardInCar(heard),
            // The car adds these files to the catalog's marks: they only go once the catalog has them.
            () => this.persist());
          if (result.kept) console.warn('CarCatalogSyncService: chapters heard in the car kept for later', result.kept);
        } catch (err) {
          console.warn('CarCatalogSyncService: could not read what was heard in the car', err);
        }
      } while (this.collectAgain);
    })().finally(() => (this.collecting = null));
    return this.collecting;
  }

  private async heardFolder(): Promise<CarHeardFolder> {
    const { Filesystem, Encoding } = await import('@capacitor/filesystem');
    const directory = await this.directory();
    const path = (name: string) => `${CAR_HEARD_DIR}/${name}`;
    return {
      // No folder: nothing was ever heard in a plan in the car.
      list: async () => (await Filesystem.readdir({ path: CAR_HEARD_DIR, directory }).catch(() => ({ files: [] })))
        .files.map(f => f.name),
      read: async name => String((await Filesystem.readFile({ path: path(name), directory, encoding: Encoding.UTF8 })).data),
      remove: async name => { await Filesystem.deleteFile({ path: path(name), directory }); },
    };
  }

  private async directory() {
    const { Directory } = await import('@capacitor/filesystem');
    return nativePlatform() === 'ios' ? Directory.LibraryNoCloud : Directory.Data;
  }

  private async loadInitialBible(): Promise<void> {
    try {
      const selected = localStorage.getItem('selectedBible');
      if (!selected) return;
      const dash = selected.indexOf('-');
      if (dash <= 0) return;
      const lang = selected.slice(0, dash);
      const version = selected.slice(dash + 1);
      const bible = await this.bibleService.loadBibleVersion(lang, version);
      if (bible && !this.currentBible) {
        this.currentBible = bible;
        await this.persist();
      }
    } catch (err) {
      console.warn('CarCatalogSyncService: initial load failed', err);
    }
  }

  private toLastPlayed(track: Track | null): CarLastPlayed | undefined {
    if (!track || track.bookIdx == null || !track.chapter) return undefined;
    const id = track.id || (
      track.version && track.abbrev
        ? trackId(track.version, track.abbrev, track.chapter, track.narrator)
        : ''
    );
    if (!id) return undefined;
    return {
      bookIdx: track.bookIdx,
      chapter: track.chapter,
      title: track.title,
      trackId: id,
    };
  }

  /** In the same line of writes as the catalog: an older position never lands over a newer one. */
  private writeLast(last: CarLast): Promise<void> {
    return (this.writing = this.writing.then(async () => {
      try {
        const { Filesystem, Encoding } = await import('@capacitor/filesystem');
        await Filesystem.writeFile({
          path: CAR_LAST_APP_FILE,
          data: JSON.stringify(last),
          directory: await this.directory(),
          encoding: Encoding.UTF8,
        });
      } catch (err) {
        console.warn('CarCatalogSyncService: failed to write the last chapter heard', err);
      }
    }));
  }

  private persist(): Promise<void> {
    return (this.writing = this.writing.then(() => this.write()));
  }

  private async write(): Promise<void> {
    const bible = this.currentBible;
    if (!bible) return;
    try {
      const narrator = this.bibleService.narratorOf(bible);
      const plans = buildCarPlans(await this.planServ.getAll(), await this.planServ.catalogPlans(),
        plan => planText(this.translate, plan, 'title'));
      const snapshot = buildCarCatalogSnapshot(bible, narrator, this.lastPlayed, plans);
      const { Filesystem, Encoding } = await import('@capacitor/filesystem');
      const directory = await this.directory();
      await Filesystem.writeFile({
        path: CAR_CATALOG_FILE,
        data: JSON.stringify(snapshot),
        directory,
        encoding: Encoding.UTF8,
      });
    } catch (err) {
      console.warn('CarCatalogSyncService: failed to write car catalog', err);
    }
  }
}

function savedLastPlayed(): CarLastPlayed | undefined {
  try {
    const last = JSON.parse(localStorage.getItem(LAST_PLAYED_KEY) ?? 'null') as CarLastPlayed | null;
    return last && Number.isInteger(last.bookIdx) && Number.isInteger(last.chapter) ? last : undefined;
  } catch {
    return undefined;
  }
}
