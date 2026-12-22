// "Save for offline use" (Settings › Data): everything this library can use, stored on the device at once, so it works with no
// connection at all (an iPad on a plane), not only the parts already opened. The service worker (public/sw.js) does the storing:
// each file is fetched through it, and it keeps what it fetches (cache first), in the caches an app update carries over. This
// module only lists the files and fetches them, a few at a time, skipping what is already stored.
//
// For the library's language: every dictionary file (data/sizes.json lists them, the rare words and the own-language meanings
// included), every bundled classic and its cover, and for Chinese and Japanese the reading fonts (the stylesheet the page loaded
// and each font file it names) and Jigmo, the font for rare characters; for Chinese also the stroke order of every HSK character
// and of every character in the books on the device (from jsDelivr, which the service worker keeps too).
//
// What still needs the internet offline is said where it is used: sentence translation (but Chrome's on-device translator and
// the word-by-word gloss), finding new books, sync and signing in.
import type { LangId } from '../lang/types';
import type { Dictionary, Store } from '../types';
import { quietLimit } from './timeLimit';

export interface PackFile {
  url: string;
  /** Its size when the build wrote it down (data/sizes.json), for the progress line; 0 when unknown. */
  size: number;
}

export interface PackProgress {
  done: number;
  total: number;
  /** Bytes fetched in this run (files already stored count 0). */
  bytes: number;
  failed: number;
}

/** Stroke-order data, one file a character (popup/writer.ts draws it). A fixed version: what it lacks today it always will. */
const STROKES = 'https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/';
const JIGMO = ['fonts/Jigmo.woff2', 'fonts/Jigmo2.woff2', 'fonts/Jigmo3.woff2'];

const at = (path: string, base: string): string => new URL(path, base).href;

/**
 * A list that will not come is an error, never an empty list: with one request dropped the dictionary was left out, and
 * "Everything is saved" was said without it.
 */
async function got(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}
const json = async <T>(url: string): Promise<T> => (await (await got(url)).json()) as T;

export const strokesUrl = (ch: string): string => `${STROKES}${encodeURIComponent(ch)}.json`;

/** The stroke data holds single BMP characters; code points above U+FFFF and the compatibility blocks are not in it. */
export function strokeDataPossible(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp > 0xFFFF || ch.length !== 1) return false;
  return !((cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x3300 && cp <= 0x33FF) || (cp >= 0xFE30 && cp <= 0xFE4F));
}

/**
 * The characters the stroke data turned out not to have (a 404), kept on this device in one string. They are not asked for
 * again, and they do not count as files still to save: with them "Everything is saved" could never be said.
 */
const NO_STROKES_KEY = 'dushu.no-strokes.v1';
const noStrokes = (): string => {
  try { return localStorage.getItem(NO_STROKES_KEY) ?? ''; } catch { return ''; }
};
export const hasNoStrokes = (ch: string): boolean => noStrokes().includes(ch);
export function noteNoStrokes(ch: string): void {
  const known = noStrokes();
  if (known.includes(ch)) return;
  try { localStorage.setItem(NO_STROKES_KEY, known + ch); } catch { /* storage blocked: asked again next time */ }
}
const strokesOf = (url: string): string | null => (url.startsWith(STROKES) ? decodeURIComponent(url.slice(STROKES.length, -'.json'.length)) : null);

/** `files` without the strokes noted as not to be had. */
export function obtainable(files: readonly PackFile[]): PackFile[] {
  const none = new Set(noStrokes());
  return files.filter((f) => !none.has(strokesOf(f.url) ?? ''));
}

/** The font files a stylesheet names (url(...) of each @font-face), as absolute addresses. */
export function fontUrlsOf(css: string, sheetUrl: string): string[] {
  const out = new Set<string>();
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+?\.woff2)\1\s*\)/g)) out.add(new URL(m[2], sheetUrl).href);
  return [...out];
}

/** The characters of the HSK word list (simplified and traditional), each once: what stroke order is saved for. */
export function hskCharacters(hskTsv: string): string[] {
  const out = new Set<string>();
  for (const line of hskTsv.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [simp, trad] = line.split('\t');
    for (const ch of `${simp ?? ''}${trad ?? ''}`) if (/\p{Script=Han}/u.test(ch)) out.add(ch);
  }
  return [...out];
}

/** Each book's characters, once read: Settings may be opened again and again, and a long novel has a hundred chapters. */
const bookChars = new Map<string, string>();

/**
 * The Chinese characters of the books on this device: as each book has them, and in both scripts, since the page may show
 * either.
 */
export async function bookCharacters(books: Pick<Store['books'], 'list' | 'chapter'>, dict?: Pick<Dictionary, 'toSimplified' | 'toTraditional'>): Promise<Set<string>> {
  const all = new Set<string>();
  for (const b of await books.list()) {
    const key = `${b.id}|${b.importVersion ?? 1}|${b.chapterCount}|${b.charCount}`;
    let chars = bookChars.get(key);
    if (chars === undefined) {
      const found = new Set<string>();
      for (let i = 0; i < b.chapterCount; i++) {
        // A pause now and then, so Settings answers to a touch while long novels are read.
        if (i % 10 === 9) await new Promise((r) => setTimeout(r));
        const c = await books.chapter(b.id, i).catch(() => undefined);
        for (const block of c?.blocks ?? []) if ('text' in block) for (const ch of block.text) found.add(ch);
      }
      bookChars.set(key, (chars = [...found].filter((ch) => /\p{Script=Han}/u.test(ch)).join('')));
    }
    for (const ch of chars) all.add(ch);
  }
  // One character at a time (a line each), so no word decides how it is written.
  const lines = [...all].join('\n');
  for (const text of dict ? [dict.toSimplified(lines), dict.toTraditional(lines)] : []) for (const ch of text) if (ch !== '\n') all.add(ch);
  return all;
}

/**
 * Every file the `lang` library can use, for the app at `base` (document.baseURI). `readText` reads a data file as text, gzip
 * undone (core/dataFetch.ts fetchDataText: the HSK list, for stroke order). `doc` is where the reading fonts' stylesheet is
 * linked, when the page loaded it. `chars` are the characters of the reader's books (bookCharacters), for their stroke order.
 * Throws when a list it is made from does not come.
 */
export async function packFiles(lang: LangId, base: string, opts: {
  readText?: (url: string) => Promise<string>;
  doc?: Pick<Document, 'querySelectorAll'>;
  chars?: Iterable<string>;
} = {}): Promise<PackFile[]> {
  const files = new Map<string, number>();
  const add = (url: string, size = 0) => { if (!files.has(url)) files.set(url, size); };
  const dataDir = lang === 'zh' ? 'data/' : `data/${lang}/`;
  const sizes = await json<Record<string, number>>(at(`${dataDir}sizes.json`, base));
  for (const [name, size] of Object.entries(sizes)) add(at(dataDir + name, base), size);
  const sampleDir = lang === 'zh' ? 'samples/' : `samples/${lang}/`;
  add(at(`${sampleDir}index.json`, base));
  const samples = await json<{ file?: string; cover?: string }[]>(at(`${sampleDir}index.json`, base));
  for (const s of samples) {
    if (s.file) add(at(sampleDir + s.file, base));
    if (s.cover) add(at(sampleDir + s.cover, base));
  }
  if (lang === 'zh' || lang === 'ja') {
    for (const f of JIGMO) add(at(f, base));
    const sheets = [...(opts.doc?.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]') ?? [])].map((l) => l.href).filter((h) => /\/assets\/fonts-[^/]*\.css$/.test(h));
    for (const sheet of sheets) {
      add(sheet);
      for (const u of fontUrlsOf(await (await got(sheet)).text(), sheet)) add(u);
    }
  }
  if (lang === 'zh' && opts.readText) {
    const hsk = hskCharacters(await opts.readText(at('data/hsk.tsv.gz', base)));
    for (const ch of new Set([...hsk, ...(opts.chars ?? [])])) if (strokeDataPossible(ch)) add(strokesUrl(ch));
  }
  return obtainable([...files].map(([url, size]) => ({ url, size })));
}

/** Whether a file is already stored (any of the app's caches). */
async function stored(url: string): Promise<boolean> {
  try {
    return !!(await caches.match(url, { ignoreVary: true }));
  } catch {
    return false;
  }
}

/**
 * Those of `files` that are not stored on this device. The service worker answers before it has finished storing, so after
 * saving, the last ones are given up to `wait` ms.
 */
export async function notStored(files: readonly PackFile[], wait = 0): Promise<PackFile[]> {
  const until = Date.now() + wait;
  for (let left = files; ;) {
    const missing: PackFile[] = [];
    for (let i = 0; i < left.length; i += 50) {
      const some = left.slice(i, i + 50);
      const here = await Promise.all(some.map((f) => stored(f.url)));
      missing.push(...some.filter((_, k) => !here[k]));
    }
    if (!missing.length || Date.now() >= until) return missing;
    await new Promise((r) => setTimeout(r, 200));
    left = missing;
  }
}

/** How many of `files` are stored on this device already. */
export const storedCount = async (files: readonly PackFile[]): Promise<number> => files.length - (await notStored(files)).length;

/** The longest wait with nothing of a file coming, and how many such files in a row mean that their site does not answer. */
const QUIET_MS = 30_000;
const SILENT = 6;

/**
 * Fetches every file not stored yet, `parallel` at a time, through the service worker (which keeps each one). Resolves with
 * the final progress; `signal` stops it (what was stored stays stored, and the next run goes on from there). A file that came
 * may still not have been kept (the device is out of space): notStored says what is really there. A file with nothing heard for
 * `quiet` ms is given up, and after SILENT of them in a row from one site the rest from there are not asked for: where jsDelivr
 * does not answer, five thousand stroke files would each wait their turn.
 */
export async function savePack(files: readonly PackFile[], onProgress: (p: PackProgress) => void,
  opts: { parallel?: number; signal?: AbortSignal; quiet?: number } = {}): Promise<PackProgress> {
  const silent = new Map<string, number>();
  const siteOf = (url: string): string => /^https?:\/\/[^/]+/.exec(url)?.[0] ?? '';
  const progress: PackProgress = { done: 0, total: files.length, bytes: 0, failed: 0 };
  let next = 0;
  // Bytes are counted as they arrive, a few times a second: the large files (Jigmo, 13 MB; the long novels) take minutes on a
  // slow connection, and a count of whole files alone sat still through them as if the saving had stopped.
  let shown = 0;
  const tick = () => {
    const now = Date.now();
    if (now - shown < 250) return;
    shown = now;
    onProgress({ ...progress });
  };
  const work = async () => {
    while (next < files.length && !opts.signal?.aborted) {
      const f = files[next++];
      const site = siteOf(f.url);
      let limit: ReturnType<typeof quietLimit> | undefined;
      try {
        if (await stored(f.url)) { /* here already */ } else if ((silent.get(site) ?? 0) >= SILENT) progress.failed++;
        else {
          limit = quietLimit(opts.quiet ?? QUIET_MS, opts.signal);
          const res = await fetch(f.url, { signal: limit.signal });
          silent.delete(site);
          limit.heard();
          // The bytes are read so the service worker's copy is complete before this counts as done.
          const reader = res.ok ? res.body?.getReader() : undefined;
          if (reader) {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              limit.heard();
              progress.bytes += value.byteLength;
              tick();
            }
          } else {
            const body = await res.arrayBuffer();
            if (res.ok) progress.bytes += body.byteLength;
            else if (res.status === 404 && strokesOf(f.url)) noteNoStrokes(strokesOf(f.url)!);
            else progress.failed++;
          }
        }
      } catch {
        if (opts.signal?.aborted) break;
        if (limit?.signal.aborted) silent.set(site, (silent.get(site) ?? 0) + 1);
        progress.failed++;
      } finally { limit?.end(); }
      progress.done++;
      onProgress({ ...progress });
    }
  };
  await Promise.all(Array.from({ length: opts.parallel ?? 6 }, work));
  // Ask the browser to keep it all (Safari clears a site's storage after weeks unused unless it is kept).
  try { await navigator.storage?.persist?.(); } catch { /* not offered */ }
  return progress;
}
