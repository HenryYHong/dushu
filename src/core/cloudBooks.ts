// Books kept in the sync account, so a device signed in has the owner's books without the Mac or Tailscale. What is kept is
// the book as this app stored it (its chapters and images, packed in a zip), not the file it came from: a device that
// downloads it adds exactly the same book, with the same sync key, so reading places and bookmarks land in it. Each book is
// uploaded by the first device signed in that has it, and downloaded by every other. The classics are not kept (any device
// adds them from the public site). Deleting a book in the Library removes it from the account too; a book from the Mac has no
// Delete, so it stays.
//
// Each language's library has its own books there. Chinese asks as it did before languages synced (its books keep their keys,
// and a request that names no language is Chinese). Another language names itself (?lang=ja) and keeps its books under its
// prefix ('@ja:b1x2y3', syncKeys.ts): a Worker from before languages refuses such a key and lists only its Chinese books. The
// Worker keeps another language's books where that one never looks (cloud/src/sqlStore.ts), so even rolled back to it, it
// cannot hand a Japanese book to a Chinese library; and this Chinese library passes over any book with a prefix all the same.
// The marks below are the library's own (langKey).
import { strFromU8, strToU8, zipSync } from 'fflate';
import type { Block, BookMeta, Chapter, ImportedBook, Store } from '../types';
import { Archive } from '../import/zip';
import { bytesOf } from '../store';
import { accountMark, cloudBase, cloudFetch, cloudSession } from './cloud';
import { timeLimit } from './timeLimit';
import { bookKey, langPrefix, olderKeys } from './syncKeys';
import { syncEnabled } from './sync';
import { withBookLock } from './bookLock';
import { lang, langId, langKey } from '../lang/active';
import { langName, tt } from '../i18n';

/** The server's piece size (cloud/src/account.ts BOOK_CHUNK). */
export const BOOK_CHUNK = 1024 * 1024;
const UP_KEY = 'dushu.cloud.books-up.v1';
const REMOVED_KEY = 'dushu.cloud.books-removed.v1';
/** Books in the account that did not download whole, by 'key|sha', with when: not tried again for a day. */
const BAD_KEY = 'dushu.cloud.books-bad.v1';
const BAD_RETRY_MS = 86_400_000;
/** Every entry of a package carries this date, so two devices make the very same bytes of one book. */
const ZIP_TIME = new Date('2000-01-01T00:00:00Z');
const FORMATS = new Set(['epub', 'txt', 'pdf', 'html', 'md', 'mobi', 'azw3', 'paste', 'sample']);
const SCRIPTS = new Set(['simplified', 'traditional', 'mixed', 'unknown']);
/** A book's key in the account: as it is for Chinese, '@ja:' in front for Japanese. */
const keyThere = (key: string): string => langPrefix(langId()) + key;

export interface AccountBook { key: string; title: string; author: string; size: number; sha: string; chunks: number; addedAt: number }

function list(key: string): string[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(langKey(key)) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}
function setList(key: string, values: string[]): void {
  try { globalThis.localStorage?.setItem(langKey(key), JSON.stringify([...new Set(values)])); } catch { /* tried again next time */ }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether two sync keys name the same book (one may be the key an older importer gave it). */
function sameBook(a: string, b: string): boolean {
  return a === b || olderKeys(a).includes(b) || olderKeys(b).includes(a);
}

// ------------------------------------------------------------------ packing ---

/** The stored book as a zip: book.json (its text and details) and its images, a/0, a/1, … */
export async function packBook(store: Store, meta: BookMeta): Promise<Uint8Array> {
  const chapters: Chapter[] = [];
  for (let i = 0; i < meta.chapterCount; i++) {
    const ch = await store.books.chapter(meta.id, i);
    if (!ch) throw new Error(tt('Chapter {chapter} of “{title}” is missing on this device.', { chapter: i + 1, title: meta.title }));
    chapters.push(ch);
  }
  const names = new Set<string>();
  if (meta.cover) names.add(meta.cover);
  for (const ch of chapters) for (const b of ch.blocks) if (b.t === 'img') names.add(b.asset);
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  const assets: string[] = [];
  for (const name of names) {
    const blob = await store.books.asset(meta.id, name);
    if (!blob) continue;
    files[`a/${assets.length}`] = [new Uint8Array(await bytesOf(blob)), { level: 0 }]; // images are compressed already
    assets.push(name);
  }
  const book = {
    v: 1, title: meta.title, author: meta.author, format: meta.format, script: meta.script, cover: meta.cover,
    sourceName: meta.sourceName, note: meta.note, importVersion: meta.importVersion, assets, chapters,
  };
  files['book.json'] = strToU8(JSON.stringify(book));
  return zipSync(files, { level: 6, mtime: ZIP_TIME });
}

function cleanBlock(v: unknown): Block | null {
  if (!v || typeof v !== 'object') return null;
  const b = v as Record<string, unknown>;
  if (b.t === 'hr') return { t: 'hr' };
  if (b.t === 'img') return typeof b.asset === 'string' ? { t: 'img', asset: b.asset, ...(typeof b.alt === 'string' ? { alt: b.alt } : {}) } : null;
  if (typeof b.text !== 'string') return null;
  if (b.t === 'p' || b.t === 'quote') return { t: b.t, text: b.text };
  if (b.t === 'h') {
    const level = typeof b.level === 'number' && b.level >= 1 && b.level <= 6 ? Math.round(b.level) as 1 | 2 | 3 | 4 | 5 | 6 : 2;
    return { t: 'h', level, text: b.text };
  }
  return null;
}

/** The book in a package from the account, checked, ready for store.books.add. */
export function unpackBook(bytes: Uint8Array): ImportedBook {
  const zip = new Archive(bytes);
  zip.inflate(['book.json'], { maxBytes: 64 * 1024 * 1024 });
  const raw = zip.get('book.json');
  if (!raw) throw new Error(tt('A book in your account is damaged.'));
  const b = JSON.parse(strFromU8(raw)) as Record<string, unknown>;
  if (b.v !== 1 || typeof b.title !== 'string' || !Array.isArray(b.chapters) || !b.chapters.length) throw new Error(tt('A book in your account is damaged.'));
  const chapters: Chapter[] = b.chapters.map((c) => {
    const ch = c as Record<string, unknown>;
    const blocks = Array.isArray(ch.blocks) ? ch.blocks.map(cleanBlock).filter((x): x is Block => !!x) : [];
    return { title: typeof ch.title === 'string' ? ch.title : '', blocks, ...(ch.cont === true ? { cont: true as const } : {}) };
  });
  const names = Array.isArray(b.assets) ? b.assets.filter((x): x is string => typeof x === 'string') : [];
  const paths = names.map((_, i) => `a/${i}`);
  zip.inflate(paths, { maxBytes: 32 * 1024 * 1024, skipLarge: true });
  const assets = new Map<string, Blob>();
  names.forEach((name, i) => {
    const data = zip.get(paths[i]);
    if (data) assets.set(name, new Blob([data as Uint8Array<ArrayBuffer>]));
  });
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return {
    title: b.title, author: str(b.author) ?? '', chapters, assets,
    format: (FORMATS.has(String(b.format)) ? b.format : 'txt') as ImportedBook['format'],
    script: (SCRIPTS.has(String(b.script)) ? b.script : 'unknown') as ImportedBook['script'],
    ...(str(b.cover) ? { cover: str(b.cover) } : {}),
    ...(str(b.sourceName) ? { sourceName: str(b.sourceName) } : {}),
    ...(str(b.note) ? { note: str(b.note) } : {}),
    ...(typeof b.importVersion === 'number' ? { importVersion: b.importVersion } : {}),
  };
}

// ---------------------------------------------------------------- the account ---

/**
 * The sync server could not be reached: no connection, one that dropped, or no answer in time. Not the book's fault, so it is
 * not marked bad, and not told as an error: the next run tries again, and Settings → Sync says the server cannot be reached.
 */
class Unreachable extends Error {}

/** A request to the sync server, or the reading of its answer, with a failure of the network turned into Unreachable. */
async function reach<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    if (e instanceof TypeError || name === 'TimeoutError' || name === 'AbortError') throw new Unreachable('Could not reach the sync server.');
    throw e;
  }
}

async function ok(res: Promise<Response> | null): Promise<Response> {
  if (!res) throw new Error(tt('This device is not signed in.'));
  const r = await reach(res);
  if (!r.ok) {
    const why = await r.json().then((x: { error?: unknown }) => x?.error, () => undefined);
    throw new Error(typeof why === 'string' ? why : tt('The sync server answered {status}.', { status: r.status }));
  }
  return r;
}

const isEntry = (b: unknown): b is AccountBook => !!b && typeof b === 'object' && typeof (b as AccountBook).key === 'string';

/** This library's books in the account, under their keys here (without a language's prefix). */
export async function accountBooks(): Promise<AccountBook[]> {
  const prefix = langPrefix(langId());
  const data = await reach((await ok(cloudFetch(prefix ? `/books?covers&lang=${langId()}` : '/books?covers', { signal: AbortSignal.timeout(20_000) }))).json()) as unknown;
  if (!prefix) return Array.isArray(data) ? data.filter((b) => isEntry(b) && b.key[0] !== '@') : [];
  // A Worker that keeps each language's books answers a language with { lang, books }. One from before languages answers with
  // a bare list (its Chinese books), and nothing in it is this library's: nothing goes up or comes down until it is updated.
  const named = data && typeof data === 'object' && (data as { lang?: unknown }).lang === langId() ? (data as { books?: unknown }).books : undefined;
  if (!Array.isArray(named)) throw new Error(tt('The sync server is older than this version of LinguPengu and does not keep {language} books yet. They stay on this device until it is updated.', { language: langName(langId(), lang().name) }));
  return named.filter((b): b is AccountBook => isEntry(b) && b.key.startsWith(prefix)).map((b) => ({ ...b, key: b.key.slice(prefix.length) }));
}

/**
 * Puts a book in the account. Resolves false when another device is putting a newer copy of it there (this one stops; the
 * next run finds it in the account).
 */
async function upload(key: string, meta: BookMeta, bytes: Uint8Array): Promise<boolean> {
  const sha = await sha256(bytes);
  const json = { 'Content-Type': 'application/json' };
  const start = await reach((await ok(cloudFetch('/books', { method: 'POST', headers: json, body: JSON.stringify({ key: keyThere(key), title: meta.title, author: meta.author, size: bytes.byteLength, sha }), signal: AbortSignal.timeout(20_000) }))).json()) as { upload?: unknown; complete?: unknown };
  // The account has this very package already (another device put it there).
  if (start.complete === true) return true;
  const u = typeof start.upload === 'string' ? `&u=${encodeURIComponent(start.upload)}` : '';
  for (let i = 0; i * BOOK_CHUNK < bytes.byteLength; i++) {
    const piece = bytes.slice(i * BOOK_CHUNK, (i + 1) * BOOK_CHUNK);
    const res = cloudFetch(`/books/chunk?key=${encodeURIComponent(keyThere(key))}&i=${i}${u}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: piece, signal: AbortSignal.timeout(60_000),
    });
    if ((res && await reach(res))?.status === 409) return false;
    await ok(res);
  }
  return true;
}

function badBooks(): Record<string, number> {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(langKey(BAD_KEY)) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, number> : {};
  } catch { return {}; }
}
function setBad(id: string, at: number | null): void {
  const all = badBooks();
  if (at === null) delete all[id]; else all[id] = at;
  try { globalThis.localStorage?.setItem(langKey(BAD_KEY), JSON.stringify(all)); } catch { /* tried again next time */ }
}

async function download(book: AccountBook): Promise<ImportedBook> {
  const out = await downloadBytes(book);
  return isPackage(out) ? unpackBook(out) : importMacFile(out, book);
}

/** An entry's bytes, whole and checked against its digest. */
async function downloadBytes(book: AccountBook): Promise<Uint8Array> {
  const out = new Uint8Array(book.size);
  let at = 0;
  for (let i = 0; i < book.chunks; i++) {
    const r = await ok(cloudFetch(`/books/chunk?key=${encodeURIComponent(keyThere(book.key))}&i=${i}`, { signal: AbortSignal.timeout(60_000) }));
    const piece = new Uint8Array(await reach(r.arrayBuffer()));
    if (at + piece.byteLength > out.byteLength) throw new Error(tt('“{title}” in your account is damaged.', { title: book.title }));
    out.set(piece, at);
    at += piece.byteLength;
  }
  if (at !== book.size || await sha256(out) !== book.sha) throw new Error(tt('“{title}” did not download whole. LinguPengu will try again.', { title: book.title }));
  return out;
}

/** A cover the owner's Mac put in the account for one of its books: key c + the book's key (scripts/account-books.ts). */
const COVER = /^c([A-Za-z0-9._-]+)$/;

/**
 * The file of one of the owner's Mac books as the Mac put it in the account (scripts/account-books.ts: the file itself, so its
 * digest is the one in the book's mark), or null when this device is not signed in, the account does not have it, or it did
 * not come down whole in the last day (like any book in the account, it is not downloaded again before then). A device that
 * cannot reach the Mac imports the book again from it when the importer changes (ui/library/upgrade.ts). `listing` gives the
 * account's list, asked once by the caller for all its books, and only when one needs it.
 */
export async function accountFileOf(meta: Pick<BookMeta, 'note'>, listing: () => Promise<AccountBook[]> = accountBooks): Promise<File | null> {
  const sha = /^mac-book:([a-f0-9]{64})$/.exec(meta.note ?? '')?.[1];
  if (!sha || !accountBooksHere() || !cloudBase()) return null;
  const entry = (await listing()).find((b) => b.sha === sha && !COVER.test(b.key));
  if (!entry) return null;
  const id = `${entry.key}|${entry.sha}`;
  const now = Date.now();
  if (now - (badBooks()[id] ?? 0) < BAD_RETRY_MS) return null;
  try {
    return new File([await downloadBytes(entry) as Uint8Array<ArrayBuffer>], entry.title);
  } catch (e) {
    if (!(e instanceof Unreachable)) setBad(id, now);
    throw e;
  }
}

/** The app's own package of a book (packBook) holds book.json. Anything else is a file the owner's Mac put there itself. */
function isPackage(bytes: Uint8Array): boolean {
  try { return new Archive(bytes).names().includes('book.json'); } catch { return false; }
}

/**
 * A book the owner's Mac put in the account as the file itself (scripts/account-books.ts; its title is the file's name), read
 * here as an import. It is marked as the Mac's book by the file's digest, so its key is the one the Mac gave it, and a device
 * that also reaches the Mac sees the same book.
 */
async function importMacFile(bytes: Uint8Array, book: AccountBook): Promise<ImportedBook> {
  const { importFile } = await import('../import');
  const imported = await importFile(new File([bytes as Uint8Array<ArrayBuffer>], book.title));
  return { ...imported, note: `mac-book:${book.sha}` };
}

/**
 * Whether this library's books go to and come from the account: signed in, and its Sync switch on, so a library whose data was
 * deleted (Settings → Delete all data turns its sync off) stays empty.
 */
export function accountBooksHere(): boolean {
  return !!cloudSession() && syncEnabled();
}

/**
 * Deleted here on purpose: removed from the account too (now, or on the next try), and never downloaded again here. Only this
 * library's copy: the same book in another language's library has another key there ('@ja:…'), and stays.
 */
export function forgetBookInAccount(meta: BookMeta): void {
  // A library whose sync is off leaves the account alone, as it leaves its words (accountBooksHere).
  if (!syncEnabled()) return;
  const key = bookKey(meta);
  if (key.startsWith('s')) return;
  setList(REMOVED_KEY, [...list(REMOVED_KEY), key]);
  void cloudFetch(`/books?key=${encodeURIComponent(keyThere(key))}`, { method: 'DELETE' })?.catch(() => {});
}

/** Fired on window after each run that did something or failed: `{ added: titles, uploaded: titles, error? }` (main.ts says so). */
export const BOOKS_EVENT = 'dushu:account-books';
export interface BooksReport { added: string[]; uploaded: string[]; error?: string }

let running: Promise<{ added: BookMeta[]; uploaded: number }> | null = null;

/**
 * Puts this device's books in the account and the account's books on this device. One at a time; never throws (a failure
 * is tried again on the next call). Resolves with the books it added here and how many it uploaded.
 */
export function syncBooks(store: Store): Promise<{ added: BookMeta[]; uploaded: number }> {
  // A library with its sync off neither sends its books up nor takes the account's in (accountBooksHere).
  if (!syncEnabled()) return Promise.resolve({ added: [], uploaded: 0 });
  running ??= (async () => {
    const added: BookMeta[] = [];
    const up: string[] = [];
    let uploaded = 0;
    let error: string | undefined;
    const s = cloudSession();
    if (!s || !cloudBase()) return { added, uploaded };
    try {
      const removed = list(REMOVED_KEY);
      // Removals that did not reach the account before.
      for (const key of removed) await cloudFetch(`/books?key=${encodeURIComponent(keyThere(key))}`, { method: 'DELETE', signal: timeLimit(20_000) })?.catch(() => {});
      const inAccount = await accountBooks();
      // Read in the book lock: a book being added from the Mac this moment is seen whole, with its mark.
      const local = await withBookLock(() => store.books.list());
      const localKeys = local.map((b) => bookKey(b));
      // Up: books here that the account does not have and this device has not put there before (one it did, now missing,
      // was deleted from the account on another device, and stays deleted).
      const marks = list(UP_KEY);
      for (const meta of local) {
        const key = bookKey(meta);
        const mark = accountMark(s, key);
        if (key.startsWith('s') || marks.includes(mark) || inAccount.some((b) => sameBook(b.key, key))) continue;
        if (!await upload(key, meta, await packBook(store, meta))) continue;
        marks.push(mark);
        setList(UP_KEY, marks);
        up.push(meta.title);
        uploaded++;
      }
      // Down: books in the account that are not here and were not deleted here. One that does not come down whole is left for
      // a day and the rest still come down.
      const bad = badBooks();
      const now = Date.now();
      for (const book of inAccount) {
        if (COVER.test(book.key)) continue; // covers are shown below, once their books are here
        if (localKeys.some((k) => sameBook(k, book.key)) || removed.some((k) => sameBook(k, book.key))) continue;
        const id = `${book.key}|${book.sha}`;
        if (now - (bad[id] ?? 0) < BAD_RETRY_MS) continue;
        let meta: BookMeta | null;
        try {
          const imported = await download(book);
          // Added in the book lock, after one more look: the same book may have just come from the Mac (this tab or another).
          meta = await withBookLock(async () => {
            const here = await store.books.list();
            if (here.some((b) => sameBook(bookKey(b), book.key))) return null;
            // A pasted text an older app sent up under another key: the same paste is already here.
            if (imported.sourceName?.startsWith('paste:') && here.some((b) => b.sourceName === imported.sourceName)) return null;
            return store.books.add(imported);
          });
        } catch (e) {
          // The connection went: the run stops here, and the book is tried again next time.
          if (e instanceof Unreachable) throw e;
          setBad(id, now);
          error ??= e instanceof Error ? e.message : String(e);
          continue;
        }
        if (!meta) { localKeys.push(book.key); continue; }
        setBad(id, null);
        setList(UP_KEY, [...list(UP_KEY), accountMark(s, bookKey(meta))]);
        localKeys.push(bookKey(meta));
        added.push(meta);
      }
      // Covers the owner's Mac picked for its books: shown on the book here, each picture once. A book's cover may be kept
      // under its key from an older importer and under its own: the one put there last is the one picked.
      const here = await store.books.list();
      const picked = new Map<string, AccountBook>();
      for (const cover of inAccount) {
        const m = COVER.exec(cover.key);
        const book = m && here.find((b) => sameBook(bookKey(b), m[1]));
        const before = book && picked.get(book.id);
        if (book && (!before || cover.addedAt > before.addedAt)) picked.set(book.id, cover);
      }
      for (const [bookId, cover] of picked) {
        const book = here.find((b) => b.id === bookId);
        if (!book || book.coverFrom === cover.sha) continue;
        const id = `${cover.key}|${cover.sha}`;
        if (now - (bad[id] ?? 0) < BAD_RETRY_MS) continue;
        try {
          await store.books.setCover(book.id, new Blob([await downloadBytes(cover) as Uint8Array<ArrayBuffer>]), cover.sha);
          setBad(id, null);
        } catch (e) {
          if (e instanceof Unreachable) throw e;
          setBad(id, now);
          error ??= e instanceof Error ? e.message : String(e);
        }
      }
    } catch (e) {
      console.warn('LinguPengu: books in your account', e);
      if (!(e instanceof Unreachable)) error = e instanceof Error ? e.message : String(e);
    }
    if (added.length || up.length || error) {
      const detail: BooksReport = { added: added.map((m) => m.title), uploaded: up, ...(error ? { error } : {}) };
      try { globalThis.dispatchEvent?.(new CustomEvent(BOOKS_EVENT, { detail })); } catch { /* no window */ }
    }
    return { added, uploaded };
  })().finally(() => { running = null; });
  return running;
}
