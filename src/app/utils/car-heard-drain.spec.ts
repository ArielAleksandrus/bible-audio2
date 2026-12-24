import { describe, expect, it, vi } from 'vitest';

import { CarHeardFolder, drainCarHeard, parseCarHeard } from './car-heard-drain';
import type { CarHeardChapter } from '../services/plan-progress.service';

/** The car-heard/ folder in memory, as the native side leaves it. */
export function memoryFolder(files: Record<string, string>) {
  const removed: string[] = [];
  const folder: CarHeardFolder & { files: Record<string, string>; removed: string[] } = {
    files, removed,
    list: async () => Object.keys(files),
    read: async name => {
      if (!(name in files)) throw new Error('gone');
      return files[name];
    },
    remove: async name => { delete files[name]; removed.push(name); },
  };
  return folder;
}

const chapter = (chapter: number, at: number, day = 1): CarHeardChapter =>
  ({ planId: 'annual', day, bookIdx: 40, chapter, at });
const file = (h: CarHeardChapter) => JSON.stringify(h);

describe('parseCarHeard', () => {
  it('reads what Android (BibleCarCatalog.writeHeard) and iOS (CarPlayBibleCatalog.writeHeard) write', () => {
    expect(parseCarHeard('{"planId":"a-7","day":2,"bookIdx":18,"chapter":24,"at":1000}'))
      .toEqual({ planId: 'a-7', day: 2, bookIdx: 18, chapter: 24, at: 1000 });
  });

  it('refuses what is not a chapter', () => {
    for (const text of ['', '{', 'null', '{"planId":"","day":1,"bookIdx":1,"chapter":1,"at":1}',
      '{"planId":"a","day":"1","bookIdx":1,"chapter":1,"at":1}', '{"planId":"a","day":1,"bookIdx":1,"chapter":1.5,"at":1}',
      '{"planId":"a","day":1,"bookIdx":-1,"chapter":1,"at":1}']) {
      expect(parseCarHeard(text)).toBeNull();
    }
  });
});

describe('drainCarHeard', () => {
  it('marks in the order heard, then deletes, only after the car catalog is rewritten', async () => {
    const folder = memoryFolder({
      '3000-1-1.json': file(chapter(7, 3000)),
      '1000-1-0.json': file(chapter(6, 1000)),
    });
    const order: string[] = [];
    const mark = vi.fn(async (h: CarHeardChapter) => { order.push(`mark ${h.chapter}`); return true; });
    const result = await drainCarHeard(folder, mark, async () => {
      order.push('catalog');
      expect(Object.keys(folder.files).length).toBe(2); // nothing deleted yet
    });
    expect(order).toEqual(['mark 6', 'mark 7', 'catalog']);
    expect(result).toEqual({ marked: 2, kept: 0, dropped: 0 });
    expect(folder.files).toEqual({});
  });

  it('keeps, for the next time, a chapter that could not be marked (nothing heard in the car is lost)', async () => {
    const folder = memoryFolder({ '1000-1-0.json': file(chapter(6, 1000)), '2000-1-1.json': file(chapter(7, 2000)) });
    const failing = vi.fn(async (h: CarHeardChapter) => {
      if (h.chapter === 6) throw new Error('IndexedDB busy');
      return true;
    });
    expect(await drainCarHeard(folder, failing)).toEqual({ marked: 1, kept: 1, dropped: 0 });
    expect(Object.keys(folder.files)).toEqual(['1000-1-0.json']);

    // The plan could not be loaded: also kept.
    expect(await drainCarHeard(folder, async () => false)).toEqual({ marked: 0, kept: 1, dropped: 0 });
    expect(Object.keys(folder.files)).toEqual(['1000-1-0.json']);

    expect(await drainCarHeard(folder, async () => true)).toEqual({ marked: 1, kept: 0, dropped: 0 });
    expect(folder.files).toEqual({});
  });

  it('leaves files still being written (.tmp) and drops broken ones', async () => {
    const folder = memoryFolder({
      '1000-1-0.tmp': '{"planId":"ann',
      '2000-1-0.json': 'not json',
      '3000-1-1.json': file(chapter(7, 3000)),
    });
    const mark = vi.fn(async () => true);
    expect(await drainCarHeard(folder, mark)).toEqual({ marked: 1, kept: 0, dropped: 1 });
    expect(mark).toHaveBeenCalledTimes(1);
    expect(Object.keys(folder.files)).toEqual(['1000-1-0.tmp']);
  });

  it('a file collected meanwhile (unreadable now) is just skipped', async () => {
    const folder = memoryFolder({ '1000-1-0.json': file(chapter(6, 1000)) });
    folder.read = async () => { throw new Error('gone'); };
    const mark = vi.fn(async () => true);
    expect(await drainCarHeard(folder, mark)).toEqual({ marked: 0, kept: 1, dropped: 0 });
    expect(mark).not.toHaveBeenCalled();
  });

  it('with nothing to collect it does not rewrite the car catalog', async () => {
    const beforeDelete = vi.fn(async () => {});
    expect(await drainCarHeard(memoryFolder({}), async () => true, beforeDelete)).toEqual({ marked: 0, kept: 0, dropped: 0 });
    expect(beforeDelete).not.toHaveBeenCalled();
  });
});
