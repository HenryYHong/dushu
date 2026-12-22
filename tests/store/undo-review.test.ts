import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newSrs } from '../../src/core/srs';
import { openStore } from '../../src/store';
import type { VocabItem } from '../../src/types';

const word: VocabItem = { id: '山', simp: '山', trad: '山', pinyin: 'shan1', gloss: 'mountain', addedAt: 1000, srs: newSrs(1000) };

beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each(['idb', 'memory'] as const)('undoReview (%s)', (kind) => {
  const open = () => {
    if (kind === 'memory') { vi.stubGlobal('indexedDB', undefined); vi.spyOn(console, 'warn').mockImplementation(() => {}); }
    return openStore(`undo-${Math.random()}`);
  };

  it('puts the schedule back and takes only that answer out of the log', async () => {
    const store = await open();
    expect(store.backend).toBe(kind);
    await store.vocab.put(word);
    await store.vocab.put({ ...word, id: '水', simp: '水' });
    const first = await store.vocab.review('山', 2, 2000);
    await store.vocab.review('水', 2, 3000);
    const second = await store.vocab.review('山', 0, 3000);
    const heard: string[] = [];
    store.onChange((what) => heard.push(what));
    expect(await store.undoReview(second, first.srs)).toBe(true);
    expect(await store.vocab.get('山')).toEqual(first);
    expect((await store.vocab.logs()).map((l) => [l.itemId, l.grade, l.at])).toEqual([['山', 2, 2000], ['水', 2, 3000]]);
    expect(heard).toEqual(['vocab']);
  });

  it('takes away a word that answer saved', async () => {
    const store = await open();
    await store.vocab.put(word);
    expect(await store.undoReview(await store.vocab.review('山', 2, 2000), null)).toBe(true);
    expect(await store.vocab.list()).toEqual([]);
    expect(store.vocab.has('山')).toBe(false);
    expect(await store.vocab.logs()).toEqual([]);
  });

  it('changes nothing once the word was reviewed or removed since, and keeps what else changed on it', async () => {
    const store = await open();
    await store.vocab.put(word);
    const first = await store.vocab.review('山', 2, 2000);
    await store.vocab.put({ ...first, gloss: 'hill' });
    expect(await store.undoReview(first, word.srs)).toBe(true);
    expect(await store.vocab.get('山')).toEqual({ ...word, gloss: 'hill' });
    const again = await store.vocab.review('山', 2, 3000);
    const later = await store.vocab.review('山', 2, 4000);
    expect(await store.undoReview(again, word.srs)).toBe(false);
    expect(await store.vocab.get('山')).toEqual(later);
    await store.vocab.remove('山');
    expect(await store.undoReview(later, again.srs)).toBe(false);
    expect(store.vocab.has('山')).toBe(false);
    expect((await store.vocab.logs()).length).toBe(2);
  });
});
