// An app update keeps what the device stored, offline included (public/sw.js): a file whose content did not change is copied
// from the old cache with no download (content-hashes.json against the copy the last install kept), one that changed is
// fetched, one that cannot be fetched keeps its old copy; stroke-order data from jsDelivr is kept for good.
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadWorker, type WorkerOptions } from './swHarness';

const OLD = 'dushu-static-old';
const url = (p: string) => `https://app.test/${p}`;
/** A file's fingerprint in content-hashes.json (vite.config.ts serviceWorker). */
const sha = (body: string) => createHash('sha1').update(body).digest('hex').slice(0, 12);
const old = (entries: Record<string, string>) => new Map(Object.entries(entries).map(([k, v]) => [k.startsWith('http') ? k : url(k), new Response(v)]));

describe('an update', () => {
  it('copies an unchanged file, fetches a changed one, and keeps the old copy of one it cannot fetch', async () => {
    const sw = loadWorker({
      online: true, realAdd: true, precache: ['assets/index-AbCd1234.js'],
      files: {
        '/content-hashes.json': { type: 'application/json', body: JSON.stringify({ 'fonts/Jigmo.woff2': sha('jigmo'), 'data/meta.json': sha('new meta'), 'data/names.tsv.gz': 'n2' }) },
        '/assets/index-AbCd1234.js': { type: 'text/javascript', body: 'app' },
        '/fonts/Jigmo.woff2': { type: 'font/woff2', body: 'jigmo' },
        '/data/meta.json': { type: 'application/json', body: 'new meta' },
      },
    });
    sw.stores.set(OLD, old({
      'fonts/Jigmo.woff2': 'jigmo', 'data/meta.json': 'old meta', 'data/names.tsv.gz': 'old names',
      'content-hashes.json': JSON.stringify({ 'fonts/Jigmo.woff2': sha('jigmo'), 'data/meta.json': sha('old meta'), 'data/names.tsv.gz': 'n1' }),
    }));
    await sw.install();
    const now = sw.stores.get('dushu-static-d')!;
    expect(await now.get(url('fonts/Jigmo.woff2'))!.clone().text()).toBe('jigmo');
    expect(sw.requests.some((u) => u.endsWith('/fonts/Jigmo.woff2'))).toBe(false);
    expect(await now.get(url('data/meta.json'))!.clone().text()).toBe('new meta');
    // Gone from the server for now (a weak connection would do the same): the old copy stays, so the app still works offline.
    expect(await now.get(url('data/names.tsv.gz'))!.clone().text()).toBe('old names');
    // The fingerprints are kept for the next update, the kept file's as unknown: it is not this build's.
    const noted = JSON.parse(await now.get(url('content-hashes.json'))!.clone().text());
    expect(noted).toMatchObject({ 'fonts/Jigmo.woff2': sha('jigmo'), 'data/meta.json': sha('new meta') });
    expect(noted['data/names.tsv.gz']).toBeUndefined();
  });

  it('keeps an older language cache’s files in the new one', async () => {
    const sw = loadWorker({
      online: true, realAdd: true, langs: { es: 'v2' },
      files: { '/content-hashes.json': { type: 'application/json', body: JSON.stringify({ 'data/es/native.tsv.gz': 'x' }) } },
    });
    sw.stores.set('dushu-lang-es-v1', old({ 'data/es/native.tsv.gz': 'significados' }));
    sw.stores.set(OLD, old({ 'content-hashes.json': JSON.stringify({ 'data/es/native.tsv.gz': 'x' }) }));
    await sw.install();
    expect(await sw.stores.get('dushu-lang-es-v2')!.get(url('data/es/native.tsv.gz'))!.clone().text()).toBe('significados');
  });
});

// One device through several releases: a dictionary file whose request was dropped during an update used to stay old for good,
// with the new release's fingerprint beside it, and nothing asked for it again until a release changed that same file.
describe('a file an update had to keep old', () => {
  const GZ = '\u001f\u008b';
  const DICT = 'data/words.json';
  interface Release { build: string; data: string; dict: string; other?: string; langs?: Record<string, string> }
  const device = () => new Map<string, Map<string, Response>>();
  function release(stores: Map<string, Map<string, Response>>, r: Release, net: Pick<WorkerOptions, 'drop' | 'hang'> = {}) {
    const files = { [DICT]: r.dict, 'data/other.json': r.other ?? 'other', 'data/es/entries.json': r.dict };
    const code = `assets/index-${r.build}.js`;
    return loadWorker({
      online: true, realAdd: true, stores, build: r.build, data: r.data, langs: r.langs ?? { es: `es-${r.data}` }, precache: [code, DICT, 'data/other.json'], ...net,
      files: {
        '/': { type: 'text/html', body: `<script src="./${code}"></script>` },
        [`/${code}`]: { type: 'text/javascript', body: r.build },
        '/fonts/newsreader-roman.woff2': { type: 'font/woff2', body: 'roman' }, '/fonts/newsreader-italic.woff2': { type: 'font/woff2', body: 'italic' },
        '/content-hashes.json': { type: 'application/json', body: JSON.stringify(Object.fromEntries(Object.entries(files).map(([p, b]) => [p, sha(b)]))) },
        ...Object.fromEntries(Object.entries(files).map(([p, body]) => [`/${p}`, { type: 'application/json', body }])),
      },
    });
  }
  /** What the installed app reads offline: the copy in the cache the worker looks in. */
  const stored = async (sw: ReturnType<typeof release>, p = DICT) => (await sw.request(p))!.text();
  const askedFor = (sw: ReturnType<typeof release>, p = DICT) => sw.requests.filter((u) => u === url(p)).length;
  async function firstVisit() {
    const stores = device();
    stores.set('dushu-first-visit', old({ [DICT]: 'dictionary 1', 'data/es/entries.json': 'dictionary 1' }));
    const sw = release(stores, { build: 'AAAAAAA1', data: 'd1', dict: 'dictionary 1' });
    await sw.install();
    await sw.activate();
    return stores;
  }
  async function droppedInRelease2() {
    const stores = await firstVisit();
    const sw = release(stores, { build: 'BBBBBBB2', data: 'd2', dict: 'dictionary 2' }, { drop: new Set([`/${DICT}`, '/data/es/entries.json']) });
    await sw.install();
    await sw.activate();
    // The new code over the old dictionary, which still works offline. It was asked for more than once.
    expect(await stored(sw, 'assets/index-BBBBBBB2.js')).toBe('BBBBBBB2');
    expect(await stored(sw)).toBe('dictionary 1');
    expect(askedFor(sw)).toBeGreaterThanOrEqual(3);
    return stores;
  }

  it('is fetched by the next release, whatever that one changed', async () => {
    const sw = release(await droppedInRelease2(), { build: 'CCCCCCC3', data: 'd3', dict: 'dictionary 2', other: 'changed' });
    await sw.install();
    await sw.activate();
    expect(await stored(sw)).toBe('dictionary 2');
    expect(await stored(sw, 'data/es/entries.json')).toBe('dictionary 2');
  });

  it('is fetched by a release that changed only code, whose data caches keep their names', async () => {
    const stores = await droppedInRelease2();
    const three = release(stores, { build: 'CCCCCCC3', data: 'd2', dict: 'dictionary 2' });
    await three.install();
    await three.activate();
    expect(await stored(three)).toBe('dictionary 2');
    expect(await stored(three, 'data/es/entries.json')).toBe('dictionary 2');
    expect(askedFor(three, 'data/other.json')).toBe(0);
    // And from then on it is known to be the new one: nothing is asked for again.
    const four = release(stores, { build: 'DDDDDDD4', data: 'd2', dict: 'dictionary 2' });
    await four.install();
    expect(askedFor(four)).toBe(0);
  });

  it('is found by its bytes when the worker before this one had noted it as the new one', async () => {
    const stores = await firstVisit();
    // What the older worker left: every file of the build before, and the list of release 2 as the server sent it.
    const list = { [DICT]: sha('dictionary 2'), 'data/other.json': sha('other'), 'data/es/entries.json': sha('dictionary 2') };
    stores.set('dushu-static-d2', old({ [DICT]: 'dictionary 1', 'data/other.json': 'other', 'content-hashes.json': JSON.stringify(list) }));
    stores.set('dushu-lang-es-es-d2', old({ 'data/es/entries.json': 'dictionary 2' }));
    stores.delete('dushu-static-d1');
    stores.delete('dushu-lang-es-es-d1');
    const sw = release(stores, { build: 'CCCCCCC3', data: 'd2', dict: 'dictionary 2' });
    await sw.install();
    await sw.activate();
    expect(await stored(sw)).toBe('dictionary 2');
    // Files that are what the list says are not downloaded again.
    expect(askedFor(sw, 'data/other.json') + askedFor(sw, 'data/es/entries.json')).toBe(0);
  });

  it('is not left behind by an install that was stopped while it was downloading', async () => {
    const stores = await firstVisit();
    const stopped = release(stores, { build: 'BBBBBBB2', data: 'd2', dict: 'dictionary 2', other: 'changed' }, { hang: new Set([`/${DICT}`]) });
    void stopped.install(); // never ends: the browser closes it
    await new Promise((r) => setTimeout(r, 200));
    const again = release(stores, { build: 'BBBBBBB2', data: 'd2', dict: 'dictionary 2', other: 'changed' });
    await again.install();
    await again.activate();
    expect(await stored(again)).toBe('dictionary 2');
    // What had come before it stopped is not downloaded again.
    expect(askedFor(again, 'data/other.json')).toBe(0);
  });

  it('a server that unpacks .gz files on the way: the list alone says what changed', async () => {
    const stores = device();
    const names = { 'data/a.tsv.gz': sha(`${GZ}a`), 'data/b.tsv.gz': sha(`${GZ}b1`) };
    stores.set('dushu-static-d1', old({ 'data/a.tsv.gz': 'a unpacked', 'data/b.tsv.gz': 'b1 unpacked', 'content-hashes.json': JSON.stringify(names) }));
    const sw = loadWorker({ online: true, realAdd: true, stores, data: 'd2', files: {
      '/content-hashes.json': { type: 'application/json', body: JSON.stringify({ ...names, 'data/b.tsv.gz': sha(`${GZ}b2`) }) },
      '/data/a.tsv.gz': { type: 'text/plain', body: 'a unpacked' }, '/data/b.tsv.gz': { type: 'text/plain', body: 'b2 unpacked' },
    } });
    await sw.install();
    const now = stores.get('dushu-static-d2')!;
    expect(await now.get(url('data/a.tsv.gz'))!.clone().text()).toBe('a unpacked');
    expect(sw.requests.some((u) => u.endsWith('/data/a.tsv.gz'))).toBe(false);
    expect(await now.get(url('data/b.tsv.gz'))!.clone().text()).toBe('b2 unpacked');
  });
});

describe('the manifest and the icon', () => {
  it('come from the stored copy when no answer comes, so the page finishes loading', async () => {
    vi.useFakeTimers();
    try {
      const sw = loadWorker({ online: true, hang: new Set(['/manifest.webmanifest']) });
      sw.stores.set('dushu-app-t', new Map([[url('manifest.webmanifest'), new Response('{"name":"LinguPengu"}')]]));
      const answer = sw.request('manifest.webmanifest');
      await vi.advanceTimersByTimeAsync(5000);
      expect(await (await answer)!.text()).toContain('LinguPengu');
    } finally { vi.useRealTimers(); }
  });
});

describe('stroke order', () => {
  const STROKE = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/%E5%AD%A6.json';
  it('is kept when fetched, and answers offline from then on; an update does not clear it', async () => {
    const sw = loadWorker({ online: true, files: { '/npm/hanzi-writer-data@2.0.1/%E5%AD%A6.json': { type: 'application/json', body: '{"strokes":[]}' } } });
    expect(await (await sw.request(STROKE))!.text()).toBe('{"strokes":[]}');
    await new Promise((r) => setTimeout(r, 0));
    const kept = sw.stores.get('dushu-strokes-v1')!;
    expect(kept.has(STROKE)).toBe(true);
    const off = loadWorker({ online: false });
    off.stores.set('dushu-strokes-v1', new Map(kept));
    expect(await (await off.request(STROKE))!.text()).toBe('{"strokes":[]}');
    await off.activate();
    expect(off.stores.has('dushu-strokes-v1')).toBe(true);
  });
});
