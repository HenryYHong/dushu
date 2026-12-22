// Translations kept on this device: every sentence and paragraph translated, and the chapters translated ahead for a trip
// (ui/library/translateAhead.ts), so they are there with no connection. iPadOS has no on-device translator, so on a plane this
// is the only way a whole sentence has a translation.
//
// A database of its own, not a table of the library's: the library's version stays as it is (a page from before this one would
// refuse a newer database), and losing these loses nothing that cannot be made again. Nothing here is synced or backed up. Rows
// are found by the text itself, so a sentence met in two books finds its translation. Deleting a book deletes the ones made in it.
import type { LangId } from '../lang/types';
import type { TranslatorId } from '../types';

export interface SavedTranslation {
  key: string;
  text: string;
  /** Which translator wrote it. */
  by: TranslatorId;
  at: number;
  /** The book it was read in: deleting the book deletes its translations. */
  book?: string;
  /** What the checks could not confirm, as the panel says it. */
  unverified?: string;
}

const DB = 'dushu-translations';
const TABLE = 'saved';

/** Two 53-bit hashes (cyrb53): among a million texts, the chance that any two share one is about one in 10^19. */
function hash(text: string): string {
  const one = (seed: number): string => {
    let a = 0xdeadbeef ^ seed;
    let b = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  };
  return `${one(0)}.${one(7)}`;
}

/**
 * The key a text with 著 in it had until December 2026, by the one it has now: a translation saved under the old one is still
 * found (savedTranslation, savedAmong). A key is a hash, so the old one can only be made here, where the text is.
 */
const keyBefore = new Map<string, string>();

/**
 * A text's key: the book's language, the language translated into, and the text with its spacing evened out (a line break or an
 * indent never makes it another text). `simplify`: Chinese is found in either script, so a page switched to traditional keeps
 * the translations saved in simplified. That page writes 着 for the book's 著 (ui/reader/shown.ts), which the tables behind
 * `simplify` leave alone, so the key takes every 著 as 着.
 */
export function translationKey(lang: LangId, to: string, text: string, simplify?: (text: string) => string): string {
  const spaced = lang !== 'zh' && lang !== 'ja';
  const plain = text.normalize('NFC').replace(/\s+/g, spaced ? ' ' : '').trim();
  const keyOf = (t: string) => `${lang}|${to}|${hash(t)}`;
  if (!simplify) return keyOf(plain);
  const simple = simplify(plain);
  if (!simple.includes('著')) return keyOf(simple);
  const key = keyOf(simple.replace(/著/g, '着'));
  keyBefore.set(key, keyOf(simple));
  return key;
}

let opening: Promise<IDBDatabase | null> | null = null;

/** The database, or null where the browser has none or will not open it (private browsing): nothing is kept then. */
function open(): Promise<IDBDatabase | null> {
  return opening ??= new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(TABLE, { keyPath: 'key' }).createIndex('book', 'book'); };
      req.onsuccess = () => {
        const db = req.result;
        // Another tab deleting or upgrading it, or the browser closing it: opened again the next time.
        db.onversionchange = () => { db.close(); opening = null; };
        db.onclose = () => { opening = null; };
        resolve(db);
      };
      req.onerror = () => { opening = null; resolve(null); };
      req.onblocked = () => { opening = null; resolve(null); };
    } catch { opening = null; resolve(null); }
  });
}

async function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T> | void, none: T): Promise<T> {
  const db = await open();
  if (!db) return none;
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(TABLE, mode);
    const req = work(tx.objectStore(TABLE));
    tx.oncomplete = () => resolve(req ? req.result : none);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('The browser could not keep the translation.'));
  });
}

/** Whether this browser keeps translations at all. */
export const keepsTranslations = async (): Promise<boolean> => !!await open();

/** The translation kept for a key, or null (none, or the browser would not say). */
export async function savedTranslation(key: string): Promise<SavedTranslation | null> {
  const at = (k: string) => run<SavedTranslation | undefined>('readonly', (t) => t.get(k) as IDBRequest<SavedTranslation | undefined>, undefined).then((v) => v ?? null, () => null);
  const before = keyBefore.get(key);
  return await at(key) ?? (before ? at(before) : null);
}

/** Which of `keys` have a translation kept. */
export async function savedAmong(keys: readonly string[]): Promise<Set<string>> {
  const db = await open();
  const found = new Set<string>();
  if (!db || !keys.length) return found;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(TABLE, 'readonly');
    const table = tx.objectStore(TABLE);
    const look = (key: string, as: string, missing?: () => void) => {
      const req = table.getKey(as);
      req.onsuccess = () => { if (req.result !== undefined) found.add(key); else missing?.(); };
    };
    for (const key of new Set(keys)) {
      const before = keyBefore.get(key);
      look(key, key, before ? () => look(key, before) : undefined);
    }
    tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
  });
  return found;
}

/** Keeps translations. Rejects when the browser is out of room, or keeps none (any longer), so translating ahead can stop and say so. */
export async function saveTranslations(rows: readonly SavedTranslation[]): Promise<void> {
  if (!rows.length) return;
  const last = await run<IDBValidKey | null>('readwrite', (t) => rows.map((r) => t.put(r))[rows.length - 1] as IDBRequest<IDBValidKey | null>, null);
  if (last === null) throw new Error('The browser could not keep the translation.');
}

/** How many translations are kept of a library's texts, and in how many of its books. */
export async function savedCounts(lang: LangId): Promise<{ texts: number; books: number }> {
  const books = new Set<string>();
  let texts = 0;
  const db = await open();
  if (!db) return { texts, books: 0 };
  await new Promise<void>((resolve) => {
    const tx = db.transaction(TABLE, 'readonly');
    const req = tx.objectStore(TABLE).openCursor(ofLang(lang));
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      texts++;
      const book = (c.value as SavedTranslation).book;
      if (book) books.add(book);
      c.continue();
    };
    tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
  });
  return { texts, books: books.size };
}

const ofLang = (lang: LangId) => IDBKeyRange.bound(`${lang}|`, `${lang}|\uffff`);

/** Whether any translation is filed under a book: deleting the book deletes them. */
export function hasBookTranslations(bookId: string): Promise<boolean> {
  return run<number>('readonly', (t) => t.index('book').count(IDBKeyRange.only(bookId)), 0).then((n) => n > 0, () => false);
}

/** Forgets a deleted book's translations. */
export function forgetBookTranslations(bookId: string): Promise<void> {
  return run<void>('readwrite', (t) => {
    const req = t.index('book').openKeyCursor(IDBKeyRange.only(bookId));
    req.onsuccess = () => { const c = req.result; if (c) { t.delete(c.primaryKey); c.continue(); } };
  }, undefined).catch(() => {});
}

/** Forgets every translation of a library ("Delete all data"). */
export function forgetTranslations(lang: LangId): Promise<void> {
  return run<void>('readwrite', (t) => { t.delete(ofLang(lang)); }, undefined).catch(() => {});
}
