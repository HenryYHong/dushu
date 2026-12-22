// @vitest-environment jsdom
// What "Save for offline use" saved stays whole by itself: a file that is new since the press is fetched, and a reader who never
// pressed it downloads nothing.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { bookCharacters } from '../../src/core/offlinePack';
import { booksIn } from '../../src/store/otherBooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepOffline, noteOfflineAsked, resetOfflineKeep, startKeepingOffline } from '../../src/core/offlineKeep';
import { setLangForTests } from '../../src/lang/active';
import { openStore } from '../../src/store';
import type { AppContext } from '../../src/types';

const files: Record<string, unknown> = {
  'samples/es/index.json': Array.from({ length: 17 }, (_, i) => ({ file: `${i}.md` })),
  'data/es/entries.tsv.gz': 'words', 'data/es/forms.tsv.gz': 'forms',
};
for (let i = 0; i < 17; i++) files[`samples/es/${i}.md`] = 'text';
const pathOf = (url: string) => new URL(url, document.baseURI).pathname.slice(1);
const pack = () => [...Object.keys(files).filter((f) => f !== 'data/es/sizes.json')];
let kept: Set<string>;
let asked: string[];
let up: boolean;
let ctx: Pick<AppContext, 'store' | 'dict'>;

beforeEach(async () => {
  localStorage.clear();
  resetOfflineKeep();
  setLangForTests('es');
  files['data/es/sizes.json'] = { 'entries.tsv.gz': 5, 'forms.tsv.gz': 5 };
  kept = new Set();
  asked = [];
  up = true;
  vi.stubGlobal('caches', { match: async (url: string) => (kept.has(pathOf(url)) ? new Response('x') : undefined) });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  vi.stubGlobal('fetch', async (url: string) => {
    const p = pathOf(url);
    const list = p.endsWith('sizes.json') || p.endsWith('index.json');
    if (!list) asked.push(p);
    if (!up && !list) throw new TypeError('Failed to fetch');
    if (!(p in files)) return new Response('', { status: 404 });
    kept.add(p);
    return new Response(typeof files[p] === 'string' ? files[p] as string : JSON.stringify(files[p]));
  });
  ctx = { dict: () => new Promise(() => {}), store: await openStore(`keep-${Math.random()}`) };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  setLangForTests(null);
});

describe('keeping the offline copy whole', () => {
  it('fetches nothing for a reader who never pressed the button', async () => {
    kept = new Set(pack().slice(0, 12));
    expect(await keepOffline(ctx)).toBe('off');
    expect(asked).toEqual([]);
  });

  it('fetches only what is missing after the press, and then looks no more that day', async () => {
    noteOfflineAsked();
    kept = new Set(pack().filter((f) => f !== 'data/es/forms.tsv.gz'));
    expect(await keepOffline(ctx)).toBe('whole');
    expect(asked).toEqual(['data/es/forms.tsv.gz']);
    // A file that went later the same day is not looked for: the next day, or the next build, is.
    kept.delete('data/es/forms.tsv.gz');
    expect(await keepOffline(ctx)).toBe('whole');
    expect(asked).toHaveLength(1);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 3_600_000 });
    expect(await keepOffline(ctx)).toBe('whole');
    expect(asked).toHaveLength(2);
  });

  it('knows a device that was saved before the press was written down by what it holds', async () => {
    kept = new Set(pack().filter((f) => f !== 'samples/es/3.md'));
    expect(await keepOffline(ctx)).toBe('whole');
    expect(asked).toEqual(['samples/es/3.md']);
  });

  it('looks again when the languages change', async () => {
    noteOfflineAsked();
    kept = new Set(pack());
    expect(await keepOffline(ctx)).toBe('whole');
    localStorage.setItem('dushu.plan.v1', JSON.stringify({ langs: ['es', 'it'], goal: 15, goalAt: 0, welcomed: 1 }));
    files['data/it/sizes.json'] = { 'entries.tsv.gz': 5 };
    files['samples/it/index.json'] = [];
    files['data/it/entries.tsv.gz'] = 'parole';
    expect(await keepOffline(ctx)).toBe('whole');
    expect(asked).toEqual(['data/it/entries.tsv.gz']);
    for (const f of ['data/it/sizes.json', 'samples/it/index.json', 'data/it/entries.tsv.gz']) delete files[f];
  });

  it('does not claim to be whole when a file would not come, and waits before asking for it again', async () => {
    noteOfflineAsked();
    kept = new Set(pack().filter((f) => f !== 'samples/es/3.md'));
    up = false;
    expect(await keepOffline(ctx)).toBe('partly');
    expect(await keepOffline(ctx)).toBe('partly');
    expect(asked).toHaveLength(1);
    up = true;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    expect(await keepOffline(ctx)).toBe('whole');
  }, 10_000);

  it('leaves a device that asks for less data, or is offline, alone', async () => {
    noteOfflineAsked();
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    expect(await keepOffline(ctx)).toBe('off');
    delete (navigator as { connection?: unknown }).connection;
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await keepOffline(ctx)).toBe('off');
    onLine.mockRestore();
    expect(asked).toEqual([]);
  });

  it('looks by itself a little after the app opens', async () => {
    noteOfflineAsked();
    kept = new Set(pack().filter((f) => f !== 'samples/es/3.md'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    startKeepingOffline(ctx);
    vi.advanceTimersByTime(14_000);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(2_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(asked).toEqual(['samples/es/3.md']), { timeout: 4000 });
  });

  it('wants the stroke order of the Chinese books from another language’s library too', async () => {
    (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    expect(await booksIn('dushu')).toBeNull();
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('dushu');
    const zh = await openStore('dushu');
    await zh.books.add({ title: '甲', author: '', format: 'txt', assets: new Map(), script: 'simplified', chapters: [{ title: '', blocks: [{ t: 'p', text: '茴香' }] }] } as never);
    const books = await booksIn('dushu');
    expect([...await bookCharacters(books!)].sort()).toEqual(['茴', '香'].sort());
  });
});
