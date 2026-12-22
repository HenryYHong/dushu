// The owner's books on the Mac. The Mac's bridge lists them with a SHA-256 digest of each file; a device that reaches the
// Mac (the private site, or the public copy once connected) adds any it is missing, in the background, and keeps them.
// They are always there: the library offers no Delete for them, and one that went missing anyway (storage cleared by the
// browser, Delete all data) is added again the next time the device reaches the Mac.
import type { BookMeta } from '../../types';
import { bridgeFetch, hasMacBridge, isCrossOriginBridge } from '../../core/macBridge';
import { withBookLock } from '../../core/bookLock';
import { bookKey } from '../../core/syncKeys';
import { timeLimit } from '../../core/timeLimit';
import { tt, ttn } from '../../i18n';

export interface MacBook { id: string; name: string; size?: number; sha256?: string }

/** none: no Mac to ask. ready: the Mac answered. asleep: connected but no answer. refused: the Mac answered and said no. */
export type MacState = 'none' | 'ready' | 'asleep' | 'refused';
export interface MacListing { state: MacState; books: MacBook[] }

/** Marks a book that came from the Mac: `note` holds this prefix and the file's digest. */
export const MAC_NOTE = 'mac-book:';
const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** Reads the Mac's book list. Never throws: a Mac that is off is a state, not an error. */
export async function fetchMacBooks(): Promise<MacListing> {
  if (!hasMacBridge()) return { state: 'none', books: [] };
  let response: Response;
  try { response = await bridgeFetch('/api/local-books', { signal: AbortSignal.timeout(6000) }); }
  catch { return { state: isCrossOriginBridge() ? 'asleep' : 'none', books: [] }; }
  if (response.status === 403) return { state: 'refused', books: [] };
  const json: unknown = response.ok && response.headers.get('content-type')?.includes('application/json')
    ? await response.json().catch(() => null) : null;
  if (!Array.isArray(json)) return { state: isCrossOriginBridge() ? 'asleep' : 'none', books: [] };
  const books = json.filter((b): b is Record<string, unknown> => !!b && typeof b === 'object' && !!text((b as Record<string, unknown>).id) && !!text((b as Record<string, unknown>).name))
    .map((b) => ({ id: text(b.id), name: text(b.name), size: typeof b.size === 'number' ? b.size : undefined, sha256: text(b.sha256) || undefined }));
  return { state: 'ready', books };
}

/** The EPUB itself, as a File named like the original so the importer reads its title and author as usual. */
export async function fetchMacBookFile(item: MacBook): Promise<File> {
  const response = await bridgeFetch(`/api/local-books/${encodeURIComponent(item.id)}`, { signal: timeLimit(180_000) });
  if (!response.ok) throw new Error(tt('Could not read {name} from your Mac.', { name: item.name }));
  return new File([await response.blob()], item.name, { type: 'application/epub+zip' });
}

/** Earlier versions kept a list of the Mac's books deleted on this device and left them out. */
const REMOVED_KEY = 'dushu.mac-books.removed.v1';
export function forgetRemovedList(): void {
  try { globalThis.localStorage?.removeItem(REMOVED_KEY); } catch { /* storage blocked */ }
}

export const isMacBook = (b: Pick<BookMeta, 'note'>) => !!b.note?.startsWith(MAC_NOTE);
const digestOf = (b: Pick<BookMeta, 'note'>) => (isMacBook(b) ? b.note!.slice(MAC_NOTE.length) : '');

/** The Mac's copy of a book here, by digest or (a copy added by hand, a file the Mac has since changed) by file name. */
export function macItemFor(b: Pick<BookMeta, 'note' | 'sourceName'>, items: MacBook[]): MacBook | undefined {
  const digest = digestOf(b);
  return (digest ? items.find((m) => m.sha256 === digest) : undefined) ?? items.find((m) => m.name === b.sourceName);
}

// -------------------------------------------------------------------- sync ---

export interface MacPlan {
  /** Books on the Mac this device does not have. */
  missing: MacBook[];
  /** Books already here without the Mac mark (an earlier manual add): mark them, so they count as the Mac's. */
  mark: { id: string; note: string }[];
}

/** A book is the same as a Mac book when its digest matches, or (for a copy added by hand) its file name does. */
export function planMacBooks(items: MacBook[], books: BookMeta[]): MacPlan {
  const plan: MacPlan = { missing: [], mark: [] };
  for (const item of items) {
    const have = books.find((b) => (!!item.sha256 && digestOf(b) === item.sha256) || b.sourceName === item.name);
    if (have) {
      if (item.sha256 && !have.note) plan.mark.push({ id: have.id, note: MAC_NOTE + item.sha256 });
    } else plan.missing.push(item);
  }
  return plan;
}

export interface SyncDeps {
  list(): Promise<BookMeta[]>;
  fetchFile(item: MacBook): Promise<File>;
  /** Imports without a toast per book; resolves to the books that were added. */
  add(files: File[]): Promise<BookMeta[]>;
  update(id: string, patch: Partial<BookMeta>): Promise<void>;
}

export interface SyncResult { added: BookMeta[]; failed: number }

/** Asks the browser to keep this site's data. Quiet: the answer only matters for how long the books last. */
export function requestPersistence(): void {
  try { void navigator.storage?.persist?.().catch(() => {}); } catch { /* not supported */ }
}

/**
 * Adds every book the Mac has that this device lacks. In the book lock (core/bookLock.ts): two tabs opening the library
 * together, or the same book coming down from the account meanwhile, never add a book twice.
 */
export function syncMacBooks(items: MacBook[], deps: SyncDeps): Promise<SyncResult> {
  return withBookLock(() => runSync(items, deps));
}

/**
 * The Mac's books that are here twice (added from the Mac and from the account at once, before the book lock): every copy
 * but one, to remove. The copy kept is the one read in most recently, else opened most recently, else added first.
 */
export function duplicateMacBooks(books: BookMeta[], readAt: (id: string) => number): string[] {
  const groups = new Map<string, BookMeta[]>();
  for (const b of books) {
    if (!b.note?.startsWith(MAC_NOTE)) continue;
    const key = bookKey(b);
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  const extra: string[] = [];
  for (const copies of groups.values()) {
    if (copies.length < 2) continue;
    copies.sort((a, b) => readAt(b.id) - readAt(a.id) || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) || a.addedAt - b.addedAt);
    extra.push(...copies.slice(1).map((b) => b.id));
  }
  return extra;
}

async function runSync(items: MacBook[], deps: SyncDeps): Promise<SyncResult> {
  const result: SyncResult = { added: [], failed: 0 };
  // Read the library inside the lock: another tab may have just added the same book.
  const plan = planMacBooks(items, await deps.list());
  for (const m of plan.mark) await deps.update(m.id, { note: m.note }).catch(() => {});
  if (plan.missing.length) requestPersistence();
  for (const item of plan.missing) {
    try {
      const [meta] = await deps.add([await deps.fetchFile(item)]);
      if (!meta) { result.failed++; continue; }
      if (item.sha256) await deps.update(meta.id, { note: MAC_NOTE + item.sha256 }).catch(() => {});
      result.added.push(meta);
    } catch { result.failed++; }
  }
  return result;
}

/** "Added 围城 and 天龙八部 from your Mac." */
export function addedMessage(added: BookMeta[], shown: (title: string) => string = (t) => t): string {
  if (added.length === 1) return tt('Added “{title}” from your Mac.', { title: shown(added[0].title) });
  if (added.length === 2) return tt('Added “{first}” and “{second}” from your Mac.', { first: shown(added[0].title), second: shown(added[1].title) });
  const n = added.length;
  return ttn(n, 'Added {n} book from your Mac.', 'Added {n} books from your Mac.');
}
