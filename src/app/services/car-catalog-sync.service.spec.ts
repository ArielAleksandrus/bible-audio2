import { describe, expect, it } from 'vitest';
import type { Bible } from '@arielaleksandrus/bible-picker';

import { UI_LANGUAGES } from '../data/bible-catalog';
import { carLabels } from '../data/car-labels';
import { buildCarCatalogSnapshot } from './car-catalog-sync.service';

describe('buildCarCatalogSnapshot', () => {
  const sampleBible: Bible = {
    language: 'pt-BR',
    version: 'ara',
    books: [
      { abbrev: 'gn', name: 'Gênesis', chapters: [['v1'], ['v2'], ['v3']] },
      { abbrev: 'ex', name: 'Êxodo', chapters: [['v1'], ['v2']] },
    ],
  };

  it('builds localized books, CDN base, and testament classification', () => {
    const snap = buildCarCatalogSnapshot(sampleBible, undefined, {
      bookIdx: 0,
      chapter: 2,
      title: 'Gênesis 2',
      trackId: 'ara-gn-2',
    });

    expect(snap.schemaVersion).toBe(1);
    expect(snap.lang).toBe('pt');
    expect(snap.version).toBe('ara');
    expect(snap.cdnBase).toContain('/audios/pt/ARA/');
    expect(snap.books).toHaveLength(2);
    expect(snap.books[0]).toEqual({
      index: 0,
      iso: 'GEN',
      abbrev: 'gn',
      name: 'Gênesis',
      chapters: 3,
      testament: 'OT',
    });
    expect(snap.lastPlayed?.trackId).toBe('ara-gn-2');
  });

  it('keeps "Continue" across versions, renamed in the Bible in use', () => {
    const last = { bookIdx: 1, chapter: 2, title: 'Exodus 2', trackId: 'otb-Ex-2' };
    expect(buildCarCatalogSnapshot(sampleBible, undefined, last).lastPlayed)
      .toEqual({ bookIdx: 1, chapter: 2, title: 'Êxodo 2', trackId: 'ara-ex-2' });
    expect(buildCarCatalogSnapshot(sampleBible, undefined, { ...last, chapter: 9 }).lastPlayed).toBeUndefined();
  });

  it('sends the car texts in the language of the Bible', () => {
    expect(buildCarCatalogSnapshot(sampleBible, undefined).labels.oldTestament).toBe('Antigo Testamento');
    expect(buildCarCatalogSnapshot({ ...sampleBible, language: 'en' }, undefined).labels.oldTestament).toBe('Old Testament');
    for (const lang of UI_LANGUAGES) expect(carLabels(lang).chapters).toContain('{n}');
    expect(new Set(UI_LANGUAGES.map(l => carLabels(l).newTestament)).size).toBe(UI_LANGUAGES.length);
  });

  it('marks books at index >= 39 as NT', () => {
    const fullBooks = Array.from({ length: 40 }, (_, i) => ({
      abbrev: `b${i}`,
      name: `Book ${i}`,
      chapters: [['v1']],
    }));
    const snap = buildCarCatalogSnapshot(
      { language: 'pt', version: 'ara', books: fullBooks },
      undefined,
    );
    expect(snap.books[38].testament).toBe('OT');
    expect(snap.books[39].testament).toBe('NT');
    expect(snap.books[39].iso).toBe('MAT');
  });
});
