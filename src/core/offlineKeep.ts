// Keeps what "Save for offline use" (Settings › Data) saved complete, by itself. An update can bring new files, and a new book has
// characters of its own whose stroke order is wanted, so a device that was whole last week can lack a few files on the plane.
// Once the reader has pressed the button, the app looks a little after it opens, and when it comes back to the front or online,
// whether anything is missing, and fetches only that, two files at a time. Nothing is said: Settings has the count. A reader who
// never pressed it downloads nothing here, and one whose device asks for less data (Save-Data) is left alone.
import type { AppContext } from '../types';
import type { LangId } from '../lang/types';
import { lang } from '../lang/active';
import { isLangId } from '../lang/registry';
import { dayOf } from './activity';
import { fetchDataText } from './dataFetch';
import { bookCharacters, notStored, obtainable, packFiles, savePack, storedCount, type PackFile } from './offlinePack';
import { getPlan } from './plan';
import { hash } from './syncKeys';
import { booksIn } from '../store/otherBooks';

/** '1' once the button was pressed on this device; '0' when the look below found that it never was. */
const ASKED_KEY = 'dushu.offline.asked.v1';
/** What was found whole: this build, day, languages and books. While that stands, there is nothing to look for. */
const WHOLE_KEY = 'dushu.offline.whole.v1';
/** Before the press was written down: a device that holds this much of everything pressed it. Reading alone stores far less. */
const MOSTLY = 0.9;
const START_MS = 15_000;
const BACK_MS = 5_000;
/** After a look that could not fetch everything, the next one waits this long. */
const AGAIN_MS = 10 * 60_000;

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* storage blocked: looked at again next time */ } };

/** Whether this page's files are kept by the service worker at all. */
export const canKeepOffline = (): boolean => typeof caches !== 'undefined' && !!navigator.serviceWorker?.controller;

/** The languages one press saves: this library's first, then every other the reader is learning (the welcome's plan). */
export function offlineLangs(): LangId[] {
  const here = lang().id;
  return [here, ...getPlan().langs.filter((l): l is LangId => isLangId(l) && l !== here)];
}

/** The characters of the Chinese books on this device. Read from another language's library, they come as the books have them: that
 * library does not load the Chinese dictionary, which would add the other script's. */
async function chineseCharacters(ctx: Pick<AppContext, 'store' | 'dict'>): Promise<Set<string>> {
  if (lang().id === 'zh') return bookCharacters(ctx.store.books, await ctx.dict().catch(() => undefined));
  const books = await booksIn('dushu').catch(() => null);
  return books ? bookCharacters(books) : new Set();
}

/** Every file those languages can use; `books`: with the stroke order of the characters in this library's books. */
export async function offlineFiles(ctx: Pick<AppContext, 'store' | 'dict'>, books = true): Promise<PackFile[]> {
  const langs = offlineLangs();
  // Chinese and Japanese read with the reading fonts: their stylesheet is linked first (as those libraries do), so its font files
  // are listed too.
  if (langs.some((l) => l === 'zh' || l === 'ja')) await import('../fonts');
  const chars = books && langs.includes('zh') ? await chineseCharacters(ctx) : undefined;
  const all = new Map<string, PackFile>();
  for (const l of langs) {
    for (const f of await packFiles(l, document.baseURI, { readText: (u) => fetchDataText(u), doc: document, chars })) {
      if (!all.has(f.url)) all.set(f.url, f);
    }
  }
  return [...all.values()];
}

/** The reader pressed "Save for offline use": from now on this device is kept whole. */
export const noteOfflineAsked = (): void => write(ASKED_KEY, '1');

async function wanted(ctx: Pick<AppContext, 'store' | 'dict'>): Promise<boolean> {
  const said = read(ASKED_KEY);
  if (said !== null) return said === '1';
  const files = await offlineFiles(ctx, false);
  const asked = files.length > 0 && await storedCount(files) >= files.length * MOSTLY;
  write(ASKED_KEY, asked ? '1' : '0');
  return asked;
}

async function signature(ctx: Pick<AppContext, 'store'>): Promise<string> {
  // The entry script's name is made from its contents, so it is another one in every build.
  const build = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';
  const chinese = lang().id !== 'zh' && offlineLangs().includes('zh') ? await booksIn('dushu').then((b) => b?.list() ?? [], () => []) : [];
  const books = [...await ctx.store.books.list(), ...chinese].map((b) => `${b.id}|${b.importVersion ?? 1}`).sort();
  return hash([build, dayOf(Date.now()), offlineLangs().join(), ...books].join('\n'));
}

let busy = false;
let triedAt = 0;

/** One look, and the files it finds missing. 'off': not asked for, or not possible now. */
export async function keepOffline(ctx: Pick<AppContext, 'store' | 'dict'>): Promise<'off' | 'whole' | 'partly'> {
  const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
  if (busy || saveData || !canKeepOffline() || navigator.onLine === false) return 'off';
  busy = true;
  try {
    if (!await wanted(ctx)) return 'off';
    const now = await signature(ctx);
    if (read(WHOLE_KEY) === now) return 'whole';
    if (Date.now() - triedAt < AGAIN_MS) return 'partly';
    let missing = await notStored(await offlineFiles(ctx));
    if (missing.length) {
      triedAt = Date.now();
      await savePack(missing, () => {}, { parallel: 2 });
      missing = await notStored(obtainable(missing), 3000);
    }
    if (missing.length) return 'partly';
    write(WHOLE_KEY, now);
    return 'whole';
  } catch {
    // A list did not come: the next look makes it again.
    return 'partly';
  } finally {
    busy = false;
  }
}

/** Looks a little after the app opened, and each time it comes back to the front or online. */
export function startKeepingOffline(ctx: Pick<AppContext, 'store' | 'dict'>): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (document.visibilityState === 'visible') void keepOffline(ctx); }, ms);
  };
  soon(START_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') soon(BACK_MS); });
  window.addEventListener('online', () => soon(BACK_MS));
}

/** For tests. */
export function resetOfflineKeep(): void { busy = false; triedAt = 0; }
