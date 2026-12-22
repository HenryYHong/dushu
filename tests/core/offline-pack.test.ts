// "Save for offline use" (core/offlinePack.ts): the files a library can use, listed from what the build wrote down, and fetched
// through the service worker a few at a time, skipping what is stored.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bookCharacters, fontUrlsOf, hskCharacters, notStored, obtainable, packFiles, savePack, storedCount, strokesUrl } from '../../src/core/offlinePack';
import type { BookMeta, Chapter } from '../../src/types';

const BASE = 'https://example.org/dushu/';
afterEach(() => { vi.unstubAllGlobals(); });

function serve(files: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url).replace(BASE, '');
    if (!(path in files)) return new Response('', { status: 404 });
    const v = files[path];
    return new Response(typeof v === 'string' ? v : JSON.stringify(v), { status: 200 });
  }));
}

describe('the list', () => {
  it('reads the fonts a stylesheet names, once each, relative to it', () => {
    const css = '@font-face{src:url(./noto-a.woff2) format("woff2")}@font-face{src:url("noto-b.woff2")}@font-face{src:url(./noto-a.woff2)}';
    expect(fontUrlsOf(css, `${BASE}assets/fonts-x.css`)).toEqual([`${BASE}assets/noto-a.woff2`, `${BASE}assets/noto-b.woff2`]);
  });

  it('takes the HSK words’ characters, simplified and traditional, each once', () => {
    expect(hskCharacters('# head\n学习\t學習\t1\n习惯\t習慣\t2\n')).toEqual(['学', '习', '學', '習', '惯', '慣']);
  });

  it('a Spanish library: every dictionary file and every classic with its cover, nothing for fonts', async () => {
    serve({
      'data/es/sizes.json': { 'entries.tsv.gz': 100, 'native.tsv.gz': 50 },
      'samples/es/index.json': [{ file: 'platero.md', cover: 'covers/platero.jpg' }, { file: 'quijote.md' }],
    });
    const files = await packFiles('es', BASE);
    expect(files.map((f) => f.url.replace(BASE, ''))).toEqual([
      'data/es/entries.tsv.gz', 'data/es/native.tsv.gz', 'samples/es/index.json', 'samples/es/platero.md', 'samples/es/covers/platero.jpg', 'samples/es/quijote.md',
    ]);
    expect(files[0].size).toBe(100);
  });

  it('the Chinese library: the top-level data, the classics, Jigmo, the reading fonts and HSK stroke order', async () => {
    serve({
      'data/sizes.json': { 'cedict.tsv.gz': 10, 'names.tsv.gz': 5 },
      'samples/index.json': [{ file: 'tang-poems.txt', cover: 'covers/tang-poems.jpg' }],
      'assets/fonts-1.css': '@font-face{src:url(./slice-1.woff2)}',
    });
    const doc = { querySelectorAll: () => [{ href: `${BASE}assets/fonts-1.css` }, { href: `${BASE}assets/index-2.css` }] } as unknown as Document;
    const files = await packFiles('zh', BASE, { doc, readText: async () => '学\t學\t1\n' });
    const paths = files.map((f) => f.url.replace(BASE, ''));
    expect(paths).toEqual(expect.arrayContaining(['data/cedict.tsv.gz', 'data/names.tsv.gz', 'samples/tang-poems.txt', 'samples/covers/tang-poems.jpg',
      'fonts/Jigmo.woff2', 'assets/fonts-1.css', 'assets/slice-1.woff2']));
    expect(paths).not.toContain('assets/index-2.css');
    expect(paths.filter((p) => p.includes('hanzi-writer-data'))).toEqual([
      'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/%E5%AD%A6.json', 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/%E5%AD%B8.json']);
  });

  it('has the stroke order of the characters in the reader’s books too, each once, and none the data cannot have', async () => {
    serve({ 'data/sizes.json': {}, 'samples/index.json': [] });
    const files = await packFiles('zh', BASE, { readText: async () => '学\t學\t1\n', chars: ['学', '茴', '𠀀'] });
    expect(files.map((f) => f.url).filter((u) => u.includes('hanzi-writer-data'))).toEqual(['学', '學', '茴'].map(strokesUrl));
  });

  it.each([
    ['the dictionary’s files', 'data/es/sizes.json', 'es'],
    ['the classics', 'samples/es/index.json', 'es'],
    ['the reading fonts', 'assets/fonts-1.css', 'zh'],
    ['the HSK words', 'data/hsk.tsv.gz', 'zh'],
  ] as const)('is never short: when the list of %s does not come, there is none', async (_name, dropped, lang) => {
    const all: Record<string, unknown> = { 'data/es/sizes.json': { 'entries.tsv.gz': 1 }, 'samples/es/index.json': [], 'data/sizes.json': {}, 'samples/index.json': [], 'assets/fonts-1.css': '', 'data/hsk.tsv.gz': '学\t學\t1\n' };
    const doc = { querySelectorAll: () => [{ href: `${BASE}assets/fonts-1.css` }] } as unknown as Document;
    const readText = async (url: string) => { const r = await fetch(url); if (!r.ok) throw new Error('no'); return r.text(); };
    serve(all);
    await expect(packFiles(lang, BASE, { doc, readText })).resolves.toBeDefined();
    delete all[dropped];
    await expect(packFiles(lang, BASE, { doc, readText })).rejects.toThrow();
  });

  it('reads the characters of every chapter of every book, in both scripts', async () => {
    const chapters: Record<string, Chapter[]> = {
      a: [{ title: '', blocks: [{ t: 'p', text: '茴香豆，ok' }] }, { title: '', blocks: [{ t: 'hr' }, { t: 'quote', text: '学' }] }],
      b: [{ title: '', blocks: [{ t: 'h', level: 1, text: '豆' }] }],
    };
    const chapter = vi.fn(async (id: string, i: number) => chapters[id][i]);
    const books = { list: async () => ['a', 'b'].map((id) => ({ id, chapterCount: chapters[id].length, charCount: 9 }) as BookMeta), chapter };
    const dict = { toSimplified: (t: string) => t, toTraditional: (t: string) => t.replace('学', '學') };
    expect([...await bookCharacters(books, dict)]).toEqual(['茴', '香', '豆', '学', '學']);
    // Settings opened again: the books are not read again.
    await bookCharacters(books, dict);
    expect(chapter).toHaveBeenCalledTimes(3);
  });
});

describe('saving', () => {
  it('a character without stroke order (a 404) is no failure, and never counts again', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } });
    const kept = new Set<string>();
    vi.stubGlobal('caches', { match: async (url: string) => (kept.has(url) ? new Response('x') : undefined) });
    serve({ 'data/sizes.json': {}, 'samples/index.json': [] });
    const list = () => packFiles('zh', BASE, { readText: async () => '学\t㝡\t1\n' });
    const files = await list();
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === strokesUrl('㝡')) return new Response('', { status: 404 });
      kept.add(url);
      return new Response('x');
    });
    expect((await savePack(files, () => {})).failed).toBe(0);
    expect(await notStored(obtainable(files))).toEqual([]);
    // Settings opened again.
    serve({ 'data/sizes.json': {}, 'samples/index.json': [] });
    const again = await list();
    expect(again.map((f) => f.url)).not.toContain(strokesUrl('㝡'));
    expect(await storedCount(again)).toBe(again.length);
  });

  it('counts what the device kept, not what came, with a moment for the last file to be stored', async () => {
    const kept = new Set(['a', 'b']);
    vi.stubGlobal('caches', { match: async (url: string) => (kept.has(url) ? new Response('x') : undefined) });
    const files = ['a', 'b', 'late', 'no-room'].map((url) => ({ url, size: 0 }));
    setTimeout(() => kept.add('late'), 250);
    expect((await notStored(files)).map((f) => f.url)).toEqual(['late', 'no-room']);
    expect((await notStored(files, 700)).map((f) => f.url)).toEqual(['no-room']);
  });

  it('fetches only what is not stored, and counts the bytes and the failures', async () => {
    const asked: string[] = [];
    vi.stubGlobal('caches', { match: async (url: string) => (url.endsWith('stored.gz') ? new Response('x') : undefined) });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      if (url.endsWith('missing.json')) return new Response('', { status: 404 });
      if (url.endsWith('broken.gz')) return new Response('', { status: 500 });
      return new Response('12345', { status: 200 });
    }));
    const seen: number[] = [];
    const r = await savePack(['a/stored.gz', 'a/new.gz', 'a/missing.json', 'a/broken.gz'].map((url) => ({ url, size: 0 })), (p) => seen.push(p.done), { parallel: 2 });
    expect(asked.sort()).toEqual(['a/broken.gz', 'a/missing.json', 'a/new.gz']);
    // One of the app's own files that is not on the server is missing, as much as one that broke.
    expect(r).toEqual({ done: 4, total: 4, bytes: 5, failed: 2 });
    // Each file finished is said once, and bytes may be said while one downloads (the count of files then stays as it was).
    expect([...new Set(seen)].sort()).toEqual([1, 2, 3, 4]);
  });

  it('says the bytes of a large file while it downloads, not only when it is done', async () => {
    vi.stubGlobal('caches', { match: async () => undefined });
    // A file that arrives in pieces, 300 ms apart: the progress line moves between them.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      async start(c) {
        for (let i = 0; i < 3; i++) { c.enqueue(new Uint8Array(1000)); await new Promise((r) => setTimeout(r, 300)); }
        c.close();
      },
    }), { status: 200 })));
    const during: number[] = [];
    const r = await savePack([{ url: 'fonts/Jigmo2.woff2', size: 0 }], (p) => { if (p.done === 0) during.push(p.bytes); });
    expect(r).toEqual({ done: 1, total: 1, bytes: 3000, failed: 0 });
    expect(during.length).toBeGreaterThan(0);
    expect(during.every((b) => b > 0 && b <= 3000)).toBe(true);
    expect(during.some((b) => b < 3000)).toBe(true);
  });

  it('does not wait for each of a thousand files of a site that never answers, and still gets the others', async () => {
    vi.stubGlobal('caches', { match: async () => undefined });
    let asked = 0;
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      if (!url.startsWith('https://silent.test')) return Promise.resolve(new Response('12345', { status: 200 }));
      asked++;
      return new Promise((_, reject) => { init.signal!.addEventListener('abort', () => reject(init.signal!.reason)); });
    }));
    const far = Array.from({ length: 1000 }, (_, i) => ({ url: `https://silent.test/${i}.json`, size: 0 }));
    const own = Array.from({ length: 5 }, (_, i) => ({ url: `https://app.test/${i}.gz`, size: 0 }));
    const t = Date.now();
    const r = await savePack([...far, ...own], () => {}, { quiet: 40 });
    expect(r).toEqual({ done: 1005, total: 1005, bytes: 25, failed: 1000 });
    expect(asked).toBeLessThan(20);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
