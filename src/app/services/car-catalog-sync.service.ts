import { Injectable, inject } from '@angular/core';
import type { Bible } from '@arielaleksandrus/bible-picker';

import { AudioService } from './audio.service';
import {
  BIBLE_ABBREV_ISO,
  BIBLE_CDN_URL,
  BibleService,
  trackId,
} from './bible.service';
import { PreferencesService } from './preferences.service';
import {
  AUDIO_FORMATS,
  audioFormatFor,
  baseLang,
  catalogEntry,
  defaultNarrator,
  voiceHasBook,
} from '../data/bible-catalog';
import { bookDisplayName } from '../utils/bible-text.util';
import { isNativeApp, nativePlatform } from '../utils/platform.util';
import type { Track } from '../models/track';

export const CAR_CATALOG_FILE = 'car-catalog.json';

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
  books: CarBookEntry[];
}

/**
 * Pure builder for the native car catalog JSON consumed by Android Auto
 * (`BibleCarMediaService`) and CarPlay (`CarPlaySceneDelegate`).
 */
export function buildCarCatalogSnapshot(
  bible: Bible,
  narrator: string | undefined,
  lastPlayed?: CarLastPlayed,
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

  return {
    schemaVersion: 1,
    lang,
    version,
    versionLabel: entry?.label ?? version.toUpperCase(),
    ...(narrator ? { narrator } : {}),
    ...(defNarrator ? { defaultNarrator: defNarrator } : {}),
    ext,
    cdnBase: `${BIBLE_CDN_URL}/audios/${lang}/${version.toUpperCase()}/${ownFolder}`,
    ...(lastPlayed ? { lastPlayed } : {}),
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

  private currentBible: Bible | null = null;
  private lastPlayed: CarLastPlayed | undefined;

  constructor() {
    if (!isNativeApp()) return;

    void this.loadInitialBible();

    this.bibleService.bibleChanged$.subscribe(bible => {
      this.currentBible = bible;
      void this.persist();
    });

    this.prefs.narratorChanged$.subscribe(() => {
      void this.persist();
    });

    this.audio.currentTrack$.subscribe(track => {
      const next = this.toLastPlayed(track);
      if (!next) return;
      if (this.lastPlayed?.trackId === next.trackId) return;
      this.lastPlayed = next;
      void this.persist();
    });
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
      if (bible) {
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

  private async persist(): Promise<void> {
    const bible = this.currentBible;
    if (!bible) return;
    try {
      const narrator = this.bibleService.narratorOf(bible);
      const snapshot = buildCarCatalogSnapshot(bible, narrator, this.lastPlayed);
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const directory = nativePlatform() === 'ios' ? Directory.LibraryNoCloud : Directory.Data;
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
