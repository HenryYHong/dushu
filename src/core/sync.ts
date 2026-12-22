// Keeps saved words, known words, reading places, looked-up words, bookmarks and settings the same on every device the owner connects
// to their Mac, or signs in to their sync account online (core/cloud.ts) with. A device signed in syncs with the account;
// the account and the Mac merge the same way (core/syncExchange.ts), so the rest of this file does not tell them apart.
// The Mac holds the shared copy (scripts/sync-bridge.ts). Each device keeps one row per record in the store's sync table
// saying what it last agreed on with the Mac, so it can tell its own changes (sent with the time they happened) from the
// Mac's (applied when newer). Those rows live in the same database as the data: a wipe or an eviction clears both, so a
// device that lost its data looks new and only receives; it never tells the Mac its words were deleted.
//
// Each language's library syncs on its own (lang/active.ts). Chinese sends and takes its records as it did before languages
// synced, byte for byte. Another language sends its records with '@<id>:' in front of the same keys ('@ja:v:食べる') and
// `lang: 'ja'` in the request, takes only records that start so, and keeps the rest of this file's names without the prefix
// (its rows are in its own database). It sends nothing to a hub until the hub has named its language: a hub from before
// languages drops those records and answers without naming it, and the library then keeps them unsent and says the hub needs
// updating ('outdated').
import { timeLimit } from './timeLimit';
import type { Bookmark, BookMeta, Fix, LookupRow, Progress, Settings, SettingsStore, Store, SyncRow, VocabItem } from '../types';
import type { LangId } from '../lang/types';
import { langId } from '../lang/active';
import { LANGS } from '../lang/registry';
import { langName, tt, uiLang } from '../i18n';
import { cleanBookmark, cleanLookup, cleanProgress, cleanVocab } from '../store';
import { defaultsFor, sanitizePatch } from '../store/settings';
import { moveByPercent } from './place';
import { BRIDGE_EVENT, bridgeBase, bridgeFetch, hasMacBridge } from './macBridge';
import { CLOUD_EVENT, accountInfo, accountMark, cloudFetch, cloudSession, forgetSession, isAccountOwner } from './cloud';
import { FIX_KEY, GOAL_KEY, SYNCED_SETTINGS, bookKey, canonical, fixKey, hash, isFixKey, isSyncedSetting, langPrefix, librarySettings, lookupKey, mergeLookups, olderKeys, parseLookupKey, progressWire } from './syncKeys';
import { cleanFix, fixWire } from './fixRecord';
import { isGoal, SYNC_DAYS, actKey, addDays, cleanDay, dayOf, isActKey, mergeRecord, parseActKey, syncRecords } from './activity';
import { GOAL_EVENT, getPlan, setPlan } from './plan';

export { bookKey, canonical, hash };

/** Fired on window when the sync status changes (Settings shows it). */
export const SYNC_EVENT = 'dushu:sync';
/**
 * Fired on window with `{ bookId, progress }` when another device's reading place was saved here, and `unsent: true` when it
 * took the place of one read here that the other devices had not heard of.
 */
export const REMOTE_PROGRESS_EVENT = 'dushu:remote-progress';

const OFF_KEY = 'dushu.sync.off.v1';
/**
 * A library's own Sync switch. Chinese keeps OFF_KEY ('1' when off). Another language has dushu.<id>.sync.off.v1, '1' off and
 * '0' on. Until it has one it follows the Chinese switch, and its syncer's start writes that down (createSyncer): a reader who
 * turned sync off before languages synced (or a QA run that turns it off before the app starts) has not turned it on for
 * Japanese by opening Japanese, and from then on each switch is its own. Deleting the Japanese library's data turns off only
 * its switch, and deleting the Chinese library's (which turns the Chinese one off) leaves a Japanese library that has synced.
 */
const offKey = (lang: LangId): string => (lang === 'zh' ? OFF_KEY : `dushu.${lang}.sync.off.v1`);
/** The accounts each Mac's records were copied into (copyMacIntoAccount), as 'email|mac origin'. Per library: Chinese keeps
 * this key, another language dushu.<id>.cloud.mac-copied.v1, since each copies its own records. */
const COPIED_KEY = 'dushu.cloud.mac-copied.v1';
const copiedKey = (lang: LangId): string => (lang === 'zh' ? COPIED_KEY : `dushu.${lang}.cloud.mac-copied.v1`);
/** A copy that failed (the Mac asleep, Tailscale off) is tried again after this long, never on every sync. */
const COPY_RETRY_MS = 5 * 60_000;
const META = '#meta';

/**
 * What the account is told about the person with each sync (`about` in the request): their time zone and the app's language.
 * The sync server sends its review reminders and welcome email at 6 PM where they are, in their language (cloud/). The Mac
 * and a Worker from before reminders ignore it, and an app from before them never sends it (the server then takes UTC and
 * English).
 */
export function aboutHere(): { tz: string; locale: string } {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''; } catch { /* no time zone data */ }
  return { tz: tz && tz.length <= 64 ? tz : 'UTC', locale: uiLang() };
}

// The settings that sync (SYNCED_SETTINGS, librarySettings) are listed in syncKeys.ts, where the hubs check them too.
export { SYNCED_SETTINGS };
// Every name there is a setting.
const _settingNames: readonly (keyof Settings)[] = SYNCED_SETTINGS;
void _settingNames;
/** A synced goal's minutes, when it is one (any whole number of minutes from 1 to GOAL_MAX). */
function goalOf(data: unknown): number | null {
  const g = data && typeof data === 'object' ? (data as { g?: unknown }).g : undefined;
  return isGoal(g) ? g : null;
}
/** A setting's value as it travels, checked; undefined when it is not one Dushu can use, or not one this library syncs. */
function settingHere(name: string, data: unknown, lang: LangId): { v: unknown } | undefined {
  if (!isSyncedSetting(name, lang) || !data || typeof data !== 'object') return undefined;
  const patch = sanitizePatch({ [name]: (data as { v?: unknown }).v }) as Record<string, unknown>;
  return name in patch ? { v: patch[name] } : undefined;
}
/** Records per request; a new device's first sync sends its words in pieces. */
const CHUNK = 1000;
const MAX_KEY = 160;

/** 'outdated': the hub is from before this library's language synced (or does not know it yet); its records wait here. */
export type SyncState = 'off' | 'none' | 'idle' | 'syncing' | 'asleep' | 'refused' | 'signedout' | 'error' | 'memory' | 'outdated';
export interface SyncStatus {
  state: SyncState;
  /** What this device syncs with: the sync account online, or the Mac. */
  hub?: 'cloud' | 'mac';
  /** When this device last finished a sync with the Mac. */
  lastOk?: number;
  /** Changes made here that the Mac has not received yet. */
  pending: number;
  /** What the Mac holds, from its last answer. */
  counts?: { words: number; known: number; places: number; lookups?: number; bookmarks?: number };
  message?: string;
}

interface WireRecord { key: string; at: number; data: unknown }
interface Reply { epoch: string; version: number; records: WireRecord[]; counts?: SyncStatus['counts']; lang?: unknown }

/**
 * A library's records as the hub has them, in the library's own names: Chinese as they come (take() reads only keys like
 * 'v:…', so another language's are passed over); another language only those with its prefix, without it.
 */
function ownRecords(records: WireRecord[], prefix: string): WireRecord[] {
  if (!prefix) return records;
  return records.filter((r) => typeof r?.key === 'string' && r.key.startsWith(prefix)).map((r) => ({ ...r, key: r.key.slice(prefix.length) }));
}
/**
 * What a library last agreed on with a hub: its copy (`epoch`) and how far it has taken (`cursor`). `asked`: where a hub
 * that did not name this library's language last answered from (another language only). It is kept apart from the cursor:
 * such a hub can hold the language's records all the same (a Worker rolled back to a version from before languages keeps
 * and lists the '@ja:' records the newer one stored), and a cursor moved past them would never ask for them again.
 */
interface Meta { epoch?: string; cursor: number; asked?: { epoch: string; version: number } }

// ------------------------------------------------------------------ keys ---

const sigOf = (data: unknown) => (data === null ? '-' : hash(canonical(data)));
/** A saved or looked-up word as it travels: its book, if any, is in its context. */
type BookNamed = { context?: { bookId?: string } };
/**
 * A saved or looked-up word's signature without its book. Deleting the book here, or importing it again under a new key (a
 * newer importer, IMPORT_VERSION), changes only the book the word names, which is not a change to the word: compared with
 * the row's `bare`, it is never sent stamped now (stamped now, it would undo a deletion made meanwhile on another device).
 */
const bareOf = (wire: BookNamed) => sigOf(wire.context?.bookId === undefined ? wire : { ...wire, context: { ...wire.context, bookId: undefined } });
/**
 * The signatures the word had while its book went by an older importer's key (olderKeys): a row written before it kept
 * `bare` (a looked-up word synced by an earlier version) still recognizes an upgrade of the book as no change to the word.
 */
function olderSigsOf(wire: BookNamed): string[] | undefined {
  const key = wire.context?.bookId;
  const older = key ? olderKeys(key) : [];
  return older.length ? older.map((k) => sigOf({ ...wire, context: { ...wire.context, bookId: k } })) : undefined;
}

// ------------------------------------------------------------- records ---

interface Books {
  keyOf: Map<string, string>;
  idOf: Map<string, string>;
  /** An older importer's key for a book here, to that book's id (olderKeys). */
  newer: Map<string, string>;
}

/** A saved word as it travels: its book is named by book key, so another device can find its own copy. */
function vocabWire(item: VocabItem, books: Books): VocabItem {
  if (!item.context?.bookId) return item;
  return { ...item, context: { ...item.context, bookId: books.keyOf.get(item.context.bookId) ?? item.context.bookId } };
}
function vocabLocal(item: VocabItem, books: Books): VocabItem {
  if (!item.context?.bookId) return item;
  return { ...item, context: { ...item.context, bookId: books.idOf.get(item.context.bookId) ?? item.context.bookId } };
}

/** A looked-up word as it travels: its day and word are in its key, its book is named by book key. */
function lookupWire(r: LookupRow, books: Books): Omit<LookupRow, 'day' | 'id'> {
  const { day: _d, id: _i, ...rest } = r;
  void _d; void _i;
  if (!rest.context?.bookId) return rest;
  return { ...rest, context: { ...rest.context, bookId: books.keyOf.get(rest.context.bookId) ?? rest.context.bookId } };
}
function lookupLocal(key: string, data: unknown, books: Books): LookupRow | null {
  const at = parseLookupKey(key);
  const r = at && cleanLookup({ ...(data as object), ...at });
  if (!r) return null;
  if (r.context?.bookId) r.context = { ...r.context, bookId: books.idOf.get(r.context.bookId) ?? r.context.bookId };
  return r;
}

/** A bookmark as it travels: its id is in its key, its book is named by book key (kept on the bookmark, so deleting the
 * book here changes nothing). */
function bookmarkWire(b: Bookmark, books: Books): { book: string; chapter: number; block: number; offset: number; label: string; createdAt: number } {
  return { book: b.bookKey ?? books.keyOf.get(b.bookId) ?? b.bookId, chapter: b.chapter, block: b.block, offset: b.offset, label: b.label, createdAt: b.createdAt };
}
function bookmarkLocal(id: string, data: unknown, books: Books): Bookmark | null {
  const book = (data as { book?: unknown }).book;
  if (typeof book !== 'string' || !book) return null;
  return cleanBookmark({ ...(data as object), id, bookKey: book, bookId: books.idOf.get(book) ?? books.newer.get(book) ?? book });
}

/** A fix from another device, on the book here that has its key (or held under the key until that book is here). */
function fixLocal(id: string, data: unknown, books: Books): Fix | null {
  const book = (data as { book?: unknown }).book;
  if (typeof book !== 'string' || !book) return null;
  return cleanFix({ ...(data as object), id, bookId: book === '*' ? '*' : books.idOf.get(book) ?? books.newer.get(book) ?? book });
}

/** Everything this device would send, by record key, with the time each record says it last changed. */
type Snapshot = Map<string, { data: unknown; sig: string; at: number; bare?: string; older?: string[] }>;
async function snapshot(store: Store, books: Books, rows: Map<string, SyncRow>, settings: SettingsStore | undefined, lang: LangId): Promise<Snapshot> {
  const out: Snapshot = new Map();
  const put = (key: string, data: unknown, at: number, bare?: string, older?: string[]) => {
    if (key.length <= MAX_KEY) out.set(key, { data, sig: sigOf(data), at, ...(bare ? { bare } : {}), ...(older ? { older } : {}) });
  };
  /** A saved or looked-up word, with its signature without the book (bareOf, olderSigsOf). */
  const putNamed = (key: string, wire: BookNamed, at: number) => put(key, wire, at, bareOf(wire), olderSigsOf(wire));
  for (const item of await store.vocab.list()) {
    const wire = vocabWire(item, books);
    putNamed(`v:${item.id}`, wire, Math.max(item.srs?.last ?? 0, item.addedAt ?? 0));
  }
  for (const word of store.known.all()) put(`k:${word}`, store.known.isAuto(word) ? { a: 1 } : {}, 0);
  for (const r of await store.lookups.list()) putNamed(lookupKey(r.day, r.id), lookupWire(r, books), r.last);
  for (const b of await store.bookmarks.list()) put(`b:${b.id}`, bookmarkWire(b, books), b.createdAt);
  for (const f of await store.fixes.list()) put(fixKey(f.id), fixWire(f), f.t);
  // Time read each day, this device's and the others' (core/activity.ts), whichever library is open: one streak for them all.
  // Sent under this library's prefix like the rest; a hub keeps one record of each whichever library sends it, and gives it to
  // every library (isReaderKey, core/syncExchange.ts), so a Japanese library hears of the Spanish read on another device.
  for (const r of syncRecords()) put(actKey(r.day, r.device), r.rec, r.rec.t);
  // The daily goal, the reader's in every library, with the time it was chosen (one record on a hub too). A device that never
  // chose one sends nothing (it takes the account's), so what an untouched library sends is what it always sent.
  const plan = getPlan();
  if (plan.goalAt > 0) put(GOAL_KEY, { g: plan.goal }, plan.goalAt);
  for (const [id, key] of books.keyOf) {
    const p = await store.progress.get(id);
    if (p) put(`p:${key}`, progressWire(p), p.updatedAt);
  }
  if (settings) {
    // Before a device first syncs a setting, one it left at the default goes as time 0 (it lands only where the account has
    // none) and one it changed as time 1 (it beats a default, never a change made since). After that, a change is stamped
    // when it is made, like any other. The default is the library's own: Spanish text starts at 21 px, Chinese at 22.
    const s = settings.get();
    const defaults = defaultsFor(lang);
    for (const name of librarySettings(lang)) put(`o:${name}`, { v: s[name] }, s[name] === defaults[name] ? 0 : 1);
  }
  // A place kept for a book that is not here (deleted here, or sent before the book arrived) is still sent: a place read
  // here and deleted before the Mac heard of it reaches the Mac all the same.
  for (const row of rows.values()) {
    if (!row.key.startsWith('p:') || row.held === undefined || out.has(row.key)) continue;
    const at = (row.held as { updatedAt?: unknown }).updatedAt;
    put(row.key, row.held, typeof at === 'number' && Number.isFinite(at) ? at : row.at);
  }
  return out;
}

// ------------------------------------------------------- Mac to account ---

let copying: Promise<boolean> | null = null;
let copyFailedAt = 0;
/**
 * Where a Mac from before languages last answered a library's copy, by Mac and language ('<origin>|ja'). The next try asks
 * from there, so that Mac sends only what changed since rather than every Chinese record it holds, every five minutes for as
 * long as the page syncs. The whole read (`since: 0`) waits until the Mac names the language.
 */
const macAsked = new Map<string, { epoch: string; version: number }>();

/**
 * Once per account and Mac: everything the Mac holds (the words, places, lookups and bookmarks of every device that synced
 * through it) goes into the account, each record with the time it changed. The account's merge keeps whichever copy is newer,
 * so this never undoes a change made since. Resolves true when it copied (the caller syncs again to take the records).
 * Each library copies its own records: the Japanese one asks the Mac for '@ja:' records and sends them as Japanese. A Mac or
 * account from before languages synced (the reply does not name the language) is tried again later, never marked copied; the
 * syncer starts the copy only once the account has named its library's language. The Mac's records are its owner's: an account
 * someone else made (signed in on the owner's iPad to try an invite) never gets them.
 */
export function copyMacIntoAccount(now = Date.now(), lang: LangId = langId()): Promise<boolean> {
  const s = cloudSession();
  const base = bridgeBase();
  if (!s || base === null || copying || now - copyFailedAt < COPY_RETRY_MS) return copying ?? Promise.resolve(false);
  const mac = base || globalThis.location?.origin || '';
  const mark = accountMark(s, mac);
  const prefix = langPrefix(lang);
  const where = `${mac}|${lang}`;
  const named = prefix ? { lang } : {};
  const served = (reply: Partial<Reply> | null) => !prefix || reply?.lang === lang;
  let done: string[] = [];
  try { done = JSON.parse(globalThis.localStorage?.getItem(copiedKey(lang)) ?? '[]') as string[]; } catch { /* none yet */ }
  if (!Array.isArray(done)) done = [];
  if (done.includes(mark)) return Promise.resolve(false);
  const json = { 'Content-Type': 'application/json' };
  copying = (async () => {
    try {
      // Whose the account is, as the server last said (GET /me, asked here when this device has not heard yet).
      if (!isAccountOwner() && (await accountInfo())?.owner !== true) throw new Error('Not the owner’s account');
      /** The Mac's records of this library from `from` (all of them without it); null when the Mac has no sync folder. */
      const ask = async (from?: { epoch: string; version: number }): Promise<Partial<Reply> | null> => {
        const since = from ? { epoch: from.epoch, since: from.version } : { since: 0 };
        const res = await bridgeFetch('/api/sync', { method: 'POST', headers: json, body: JSON.stringify({ ...since, changes: [], ...named }), signal: AbortSignal.timeout(20_000) });
        if (res.status === 503) return null; // a Mac without its sync folder holds nothing to copy
        if (!res.ok) throw new Error(`The Mac answered ${res.status}`);
        const reply = await res.json() as Partial<Reply>;
        if (served(reply)) { macAsked.delete(where); return reply; }
        if (typeof reply.epoch === 'string' && Number.isInteger(reply.version)) macAsked.set(where, { epoch: reply.epoch, version: reply.version as number });
        throw new Error('The Mac does not keep this language yet');
      };
      const was = macAsked.get(where);
      if (was && (await ask(was)) === null) return false;
      const reply = await ask();
      if (!reply) return false;
      const records = ownRecords(Array.isArray(reply.records) ? reply.records : [], prefix).map((r) => ({ ...r, key: prefix + r.key }));
      for (let i = 0; i < records.length; i += CHUNK) {
        const r = await cloudFetch('/sync', { method: 'POST', headers: json, body: JSON.stringify({ changes: records.slice(i, i + CHUNK), ...named }), signal: AbortSignal.timeout(20_000) });
        if (!r?.ok) throw new Error(`The sync server answered ${r?.status}`);
        if (prefix && !served(await r.json().catch(() => null) as Partial<Reply> | null)) throw new Error('The sync server does not keep this language yet');
      }
      try { globalThis.localStorage?.setItem(copiedKey(lang), JSON.stringify([...done, mark])); } catch { /* copied again next time: harmless */ }
      return records.length > 0;
    } catch {
      copyFailedAt = now;
      return false;
    } finally { copying = null; }
  })();
  return copying;
}

// ----------------------------------------------------------------- sync ---

export interface Syncer {
  /** Sync now (or right after the sync that is running). Resolves when done; never rejects. */
  run(): Promise<void>;
  /** Sync soon: several changes in a row make one sync. */
  soon(ms?: number): void;
  status(): SyncStatus;
  /**
   * Stops syncing. Resolves once a sync under way has ended: its request is cancelled and nothing it brings back is applied,
   * so a wipe that waits for it (Delete all data) is not filled again from the hub.
   */
  stop(): Promise<void>;
}

/** Whether the library `lang` syncs on this device (offKey). */
export function syncEnabled(lang: LangId = langId()): boolean {
  try {
    const own = lang === 'zh' ? null : globalThis.localStorage?.getItem(offKey(lang));
    if (own === '1' || own === '0') return own === '0';
    return globalThis.localStorage?.getItem(OFF_KEY) !== '1';
  } catch { return true; }
}
export function setSyncEnabled(on: boolean, lang: LangId = langId()): void {
  try {
    if (lang !== 'zh') globalThis.localStorage?.setItem(offKey(lang), on ? '0' : '1');
    else if (on) globalThis.localStorage?.removeItem(OFF_KEY);
    else globalThis.localStorage?.setItem(OFF_KEY, '1');
  } catch { /* storage blocked: stays as it was */ }
  if (on) void active?.run();
  else active?.soon(0);
}

let active: Syncer | null = null;

/** The running syncer (main.ts starts it), or null. */
export function currentSyncer(): Syncer | null { return active; }

/** Whether this device has anything to sync with: signed in, or connected to the Mac. */
export function hasSyncHub(): boolean {
  return !!cloudSession() || hasMacBridge();
}

/**
 * Before a book opens: a quick sync so the place read on another device is here. Not when it synced a moment ago (coming back
 * to the app syncs): the book opens at once. Otherwise it waits at most `ms`; a place that arrives later is offered by the
 * reader ("On another device you are …", REMOTE_PROGRESS_EVENT). It used to wait up to 1.5 s on every open.
 */
export async function syncBeforeOpen(ms = 600, recentMs = 20_000): Promise<void> {
  const s = active;
  if (!s || !syncEnabled() || !hasSyncHub() || s.status().state === 'outdated') return;
  const last = s.status().lastOk;
  if (last !== undefined && Date.now() - last < recentMs) return;
  await Promise.race([s.run(), new Promise<void>((r) => setTimeout(r, ms))]);
}

/**
 * How long a page in front waits, after its last sync, before it asks again when nothing has happened on it. Workers Free
 * answers 100,000 requests a day for everyone together (its Durable Objects as many), and every sync is one. At the old 45 s a
 * page left open made 80 polls an hour, and the books 12 more (main.ts): a thousand readers with the app open an hour and a
 * half a day would have asked 138,000 times, the day used up on polls alone. At 3 minutes it is 20 an hour, with the books'
 * 6 (every 10 minutes) about 39,000 for the same thousand, which leaves most of the day for the syncs that carry something.
 * The poll is not what keeps devices in step: a change here goes out 1.5 s after it is made (5 s for a reading place), and a
 * device asks the moment it comes back to the front, gets the focus, comes back online, signs in, or opens another screen. The
 * poll only catches what another device did while this one sat open and untouched, and its wait starts again after every sync,
 * so a page in use hardly polls at all.
 */
export const IDLE_SYNC_MS = 3 * 60_000;

export interface SyncOptions {
  /** How the Mac is asked; tests pass a fake. Returns null when no Mac can be asked. */
  send?: (body: string, keepalive: boolean) => Promise<Response> | null;
  /** While the page is visible, sync this long after the last sync ended (IDLE_SYNC_MS); 0 never. */
  everyMs?: number;
  /** The settings to keep the same on every device (librarySettings); without it, settings are left alone. */
  settings?: SettingsStore;
  now?: () => number;
  /** The library synced: the page's language (lang/active.ts) unless a test runs several on one page. */
  lang?: LangId;
}

/**
 * Runs `fn` while no sync runs in any tab of this site: each sync holds the Web Lock 'dushu-sync' (run), so one under way in
 * another tab ends before `fn` starts, and one asked for meanwhile starts after it. Without locks, `fn` simply runs.
 */
export async function withoutSync<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  return locks?.request ? await locks.request('dushu-sync', async () => await fn()) : await fn();
}

/** Starts the app's syncer (one per page); the one before it stops. */
export function startSync(store: Store, opts: SyncOptions = {}): Syncer {
  void active?.stop();
  active = createSyncer(store, opts);
  return active;
}

/** A syncer for one store. startSync is the app's way in; tests make several, one per device. */
export function createSyncer(store: Store, opts: SyncOptions = {}): Syncer {
  const now = opts.now ?? (() => Date.now());
  const lang = opts.lang ?? langId();
  /** '' for Chinese, '@ja:' for Japanese: in front of every key this library sends, and of every key it takes. */
  const prefix = langPrefix(lang);
  if (prefix) {
    try {
      const ls = globalThis.localStorage;
      if (ls && ls.getItem(offKey(lang)) === null) ls.setItem(offKey(lang), ls.getItem(OFF_KEY) === '1' ? '1' : '0');
    } catch { /* storage blocked: it follows the Chinese switch (syncEnabled) */ }
  }
  /** Cancels the request under way when the syncer stops. */
  const halt = new AbortController();
  const send = opts.send ?? ((body: string, keepalive: boolean) => {
    const signal = timeLimit(20_000, halt.signal);
    const init: RequestInit = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive, signal };
    if (cloudSession()) return cloudFetch('/sync', init);
    return hasMacBridge() ? bridgeFetch('/api/sync', init) : null;
  });
  let status: SyncStatus = { state: store.backend === 'memory' ? 'memory' : 'idle', pending: 0 };
  let running: Promise<void> | null = null;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The idle poll's timer (rest). */
  let idle: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let leaving = false;
  const doc = typeof document !== 'undefined' ? document : null;
  const every = opts.everyMs ?? IDLE_SYNC_MS;

  const setStatus = (patch: Partial<SyncStatus>) => {
    status = { ...status, ...patch };
    if (!('message' in patch)) delete status.message;
    try { globalThis.dispatchEvent?.(new CustomEvent(SYNC_EVENT, { detail: status })); } catch { /* no window */ }
  };

  async function once(): Promise<void> {
    if (stopped) return;
    if (store.backend === 'memory') { setStatus({ state: 'memory' }); return; }
    const list = await store.books.list();
    const books: Books = { keyOf: new Map(), idOf: new Map(), newer: new Map() };
    for (const b of list) {
      const key = bookKey(b);
      books.keyOf.set(b.id, key);
      if (!books.idOf.has(key)) books.idOf.set(key, b.id);
      for (const k of olderKeys(key)) if (!books.newer.has(k)) books.newer.set(k, b.id);
    }
    const rows = new Map((await store.sync.rows()).map((r) => [r.key, r]));
    const meta: Meta = { cursor: 0, ...(rows.get(META)?.held as Meta | undefined) };

    // 0. Bookmarks that name their book by key: on the book here, once it is here (it arrived, or was added again).
    const remapped: Bookmark[] = [];
    for (const b of await store.bookmarks.list()) {
      const key = b.bookKey ?? books.keyOf.get(b.bookId);
      if (!key) continue;
      const id = books.idOf.get(key) ?? books.newer.get(key) ?? b.bookId;
      if (key !== b.bookKey || id !== b.bookId) remapped.push({ ...b, bookKey: key, bookId: id });
    }
    if (remapped.length) await store.sync.apply({ bookmarksPut: remapped });
    // Fixes too: one held under its book's key lands on the book once it is here.
    const refiled: Fix[] = [];
    for (const f of await store.fixes.list()) {
      if (f.book === '*') continue;
      const id = books.idOf.get(f.book) ?? books.newer.get(f.book);
      if (id && id !== f.bookId) refiled.push({ ...f, bookId: id });
    }
    if (refiled.length) await store.sync.apply({ fixesPut: refiled });

    // 1. Places held for books that have arrived since (store.books.add lands most of them as the book arrives).
    const arrived = new Map<string, Progress>();
    const settled: SyncRow[] = [];
    for (const row of rows.values()) {
      if (!row.key.startsWith('p:') || row.held === undefined) continue;
      const p = await placeHere(row.key.slice(2), row.held, books);
      if (p === undefined) continue;
      const { held: _h, ...rest } = row;
      void _h;
      settled.push(rest);
      const here = p && (arrived.get(p.bookId) ?? await store.progress.get(p.bookId));
      if (p && (!here || here.updatedAt < p.updatedAt)) arrived.set(p.bookId, p);
    }
    // Every write of rows below passes `rows` as seen: what this round read, so a place kept by a book deleted or added
    // meanwhile is not overwritten (store.sync.write). `rows` is updated only after each write.
    if (arrived.size || settled.length) {
      await store.sync.apply({ progressPut: [...arrived.values()], rows: settled, seen: rows });
      for (const r of settled) rows.set(r.key, r);
      announceProgress([...arrived.values()]);
    }

    // 2. What changed here since the last agreement, stamped now (or, for a record the Mac has never heard of, with
    //    the time the record itself carries, so an old copy on a new device does not beat a newer one elsewhere).
    const current = await snapshot(store, books, rows, opts.settings, lang);
    const t = now();
    /** When a setting's value was chosen, if the settings know (SettingsStore.chosenAt), and never later than now. */
    const chosenAt = (key: string): number | undefined => {
      const at = key.startsWith('o:') ? opts.settings?.chosenAt?.(key.slice(2) as keyof Settings) : key === GOAL_KEY ? getPlan().goalAt : undefined;
      return at === undefined ? undefined : Math.min(at, t);
    };
    const changed: SyncRow[] = [];
    const bare = (cur: { bare?: string }) => (cur.bare ? { bare: cur.bare } : {});
    for (const [key, cur] of current) {
      const base = rows.get(key);
      if (base && base.sig === cur.sig) {
        // A row written before saved (or looked-up) words kept `bare` gets it now, so a later change of only the book is recognized.
        if (cur.bare && base.bare !== cur.bare) changed.push({ ...base, bare: cur.bare });
        continue;
      }
      if (base && cur.bare && (base.bare === cur.bare || (base.bare === undefined && base.sig !== '-' && cur.older?.includes(base.sig)))) {
        // Only the book the word names changed (deleted here, or imported again under a new key, also before the row kept
        // `bare`): nothing to send. The Mac keeps the book's key, and a newer copy of the word elsewhere, or its deletion
        // there, is not overwritten by this one stamped now.
        changed.push({ ...base, sig: cur.sig, bare: cur.bare });
        continue;
      }
      if (!base && key.startsWith('v:')) {
        // A word this device saved before it ever synced: sent as the oldest possible change, so it only lands where the Mac
        // has no copy. If the Mac has one, take() keeps whichever copy was studied more.
        changed.push({ key, at: 0, sig: cur.sig, dirty: 1, fresh: 1, ...bare(cur) });
        continue;
      }
      // A change after the last agreement is stamped after it (a hybrid clock: the device's time, but never before the time
      // of the copy it changed), so a later change on a device whose clock is behind still wins. A place carries the time it
      // was read, so one read offline before a newer place elsewhere does not win. A known word with no row is time 0 (only
      // where the Mac has none) on a device's first sync, and stamped now once it has synced: it was marked here since. A
      // setting another library chose while this one was closed (translateTo, picked in the Spanish library on Monday and
      // noticed here on Friday) is stamped when it was chosen, so a choice made since on another device still wins.
      const at = !base
        ? (key.startsWith('k:') && meta.epoch ? t : cur.at)
        : key.startsWith('p:') ? Math.max(cur.at, base.at + 1) : Math.max(chosenAt(key) ?? t, base.at + 1);
      changed.push({ key, at, sig: cur.sig, dirty: 1, ...bare(cur), ...(base?.held !== undefined ? { held: base.held } : {}) });
    }
    // A day's reading time leaves the snapshot once it is SYNC_DAYS old on this device's calendar, but another device's date
    // can be up to two days behind (UTC+14 and UTC-12) and still send it, so its deletion waits two days more: by then every
    // device has let the day go, and the record is deleted once instead of going back and forth with each sync.
    const actKept = addDays(dayOf(), -(SYNC_DAYS + 2));
    for (const [key, base] of rows) {
      // Places are never deleted by sync: removing a book here must not lose the place on the other devices. Nor are settings, or the goal.
      if (key === META || key === GOAL_KEY || key.startsWith('p:') || key.startsWith('o:') || base.sig === '-' || current.has(key)) continue;
      if (isActKey(key) && (parseActKey(key)?.day ?? '') >= actKept) continue;
      changed.push({ key, at: Math.max(t, base.at + 1), sig: '-', dirty: 1 });
    }
    if (changed.length) {
      await store.sync.write(changed, [], rows);
      for (const r of changed) rows.set(r.key, r);
    }
    const dirty = () => [...rows.values()].filter((r) => r.dirty);
    /**
     * The changes Settings counts as waiting: every unsent row but a setting still at the library's default that the reader
     * never chose (time 0). Those go all the same (a new device seeds an empty account with them); they are not the reader's.
     */
    const owed = () => dirty().filter((r) => !(r.key.startsWith('o:') && r.at === 0)).length;
    /**
     * Settings sent in this sync that the hub did not keep. A hub keeps only the names it lists (syncKeys.ts) and echoes every
     * one it kept, won or lost; a hub from before a setting existed (translateTo, covers) drops it without a word. Such a row
     * stays dirty, with the time it was chosen, and goes again with the next sync, so the choice arrives once the hub is updated
     * instead of being taken as delivered. Within this sync it is not sent again.
     */
    const unheard = new Set<string>();
    const unsent = () => dirty().filter((r) => !unheard.has(r.key));
    setStatus({ pending: owed() });
    if (!syncEnabled(lang)) { setStatus({ state: 'off' }); return; }
    /** The hub's copy is new (or was reset), or this device moved to another hub: everything here goes to it again. */
    const restart = async (epoch: string) => {
      const all = [...rows.values()]
        .filter((r) => r.key !== META && (r.sig === '-' ? !r.key.startsWith('p:') : current.has(r.key)))
        .map((r) => ({ ...r, dirty: 1 as const }));
      meta.epoch = epoch;
      meta.cursor = 0;
      await store.sync.write([...all, { key: META, at: 0, sig: '', held: meta }], [], rows);
      for (const r of all) rows.set(r.key, r);
    };

    // 3. Send what changed and take what the Mac has that is newer.
    let restarted = false;
    let first = true;
    let copied = false;
    let sentAbout = false;
    for (;;) {
      const hub = cloudSession() ? 'cloud' : 'mac';
      /**
       * Another language's library sends nothing to a hub until the hub has named the language: one from before languages drops
       * the records without a word, and the Worker live before them counts them toward the Chinese library's room, so a nearly
       * full one would answer "full" to Japanese words. Until then it only asks: from the start for a library that never synced,
       * and from where such a hub last answered (meta.asked), so it does not send every Chinese record again each time.
       */
      const asked = prefix ? meta.asked : undefined;
      const outgoing = prefix && (asked || meta.epoch === undefined) ? [] : unsent().slice(0, CHUNK);
      if (!outgoing.length && !first) break;
      first = false;
      const body = JSON.stringify({
        epoch: asked ? asked.epoch : meta.epoch, since: asked ? asked.version : meta.cursor,
        changes: outgoing.map((r) => ({ key: prefix + r.key, at: r.at, data: r.sig === '-' ? null : current.get(r.key)?.data ?? null })),
        ...(prefix ? { lang } : {}),
        // Only to the account, once a sync: the Mac sends no reminders.
        ...(hub === 'cloud' && !sentAbout ? { about: aboutHere() } : {}),
      });
      sentAbout = true;
      const request = send(body, leaving && body.length < 60_000);
      // Signed out by the server: that stays what Settings says until this device signs in again.
      if (!request) { setStatus({ state: status.state === 'signedout' ? 'signedout' : 'none', hub: undefined }); return; }
      let response: Response;
      try { response = await request; } catch { if (!stopped) setStatus({ state: 'asleep', hub }); return; }
      // Stopped meanwhile (Delete all data waits for this sync before it wipes): nothing the hub sent is applied.
      if (stopped) return;
      if (response.status === 401 && hub === 'cloud') {
        // Signed out on the server (from another device, or long unused): signed out here too, so Settings offers to sign in.
        setStatus({ state: 'signedout', hub });
        if (!opts.send) forgetSession();
        return;
      }
      if (response.status === 403) { setStatus({ state: 'refused', hub }); return; }
      if (!response.ok) {
        // The Mac says why when it can: a server started without its sync folder answers that it does not sync.
        const why = await response.json().then((b: { error?: unknown } | null) => b?.error, () => undefined);
        const code = { status: response.status };
        setStatus({ state: 'error', hub, message: typeof why === 'string' && why && why.length <= 300 ? why : hub === 'cloud' ? tt('The sync server answered {status}.', code) : tt('Your Mac answered {status}.', code) });
        return;
      }
      const reply = await response.json().catch(() => null) as Reply | null;
      if (stopped) return;
      if (!reply || typeof reply.epoch !== 'string' || !Number.isInteger(reply.version) || !Array.isArray(reply.records)) {
        setStatus({ state: 'error', hub, message: hub === 'cloud' ? tt('The sync server sent an answer LinguPengu did not understand.') : tt('Your Mac sent an answer LinguPengu did not understand.') });
        return;
      }
      if (prefix && reply.lang !== lang) {
        // A hub from before this language synced: it answered with its Chinese records (and, rolled back from a newer version,
        // with this language's records too, which it keeps). Nothing is taken and nothing is marked sent, and the cursor stays
        // where this library last agreed with a hub that named the language (Meta): once this hub is updated, the next request
        // asks from there and gets every record of this language past it. A hub with another copy is a restart, which sets the
        // cursor to 0, so what this device agreed on with the last hub goes to this one.
        if (meta.epoch && reply.epoch !== meta.epoch) await restart(reply.epoch);
        meta.asked = { epoch: reply.epoch, version: reply.version };
        await store.sync.write([{ key: META, at: 0, sig: '', held: meta }], [], rows);
        const language = { language: langName(lang, LANGS[lang].name) };
        setStatus({
          state: 'outdated', hub, lastOk: undefined, counts: undefined, pending: owed(),
          message: hub === 'cloud'
            ? tt('The sync server is older than this version of LinguPengu and does not keep {language} yet. Your {language} words, places and bookmarks stay on this device and sync once it is updated.', language)
            : tt('LinguPengu on your Mac is older than this page and does not keep {language} yet. Your {language} words, places and bookmarks stay on this device and sync once it is updated.', language),
        });
        return;
      }
      if (asked) {
        // Updated since it last answered without the language: this answer starts where that one ended (meta.asked), past any
        // record of this language the hub kept before. The next request asks from the cursor last agreed, then what waited
        // here goes.
        delete meta.asked;
        await store.sync.write([{ key: META, at: 0, sig: '', held: meta }], [], rows);
        first = true;
        continue;
      }
      if (meta.epoch && reply.epoch !== meta.epoch && !restarted) {
        // The Mac's copy is new (or was reset): everything here goes to it again, then everything it has comes back.
        restarted = true;
        await restart(reply.epoch);
        first = true;
        continue;
      }
      const theirs: Reply = prefix ? { ...reply, records: ownRecords(reply.records, prefix) } : reply;
      const sent = new Set(outgoing.map((r) => r.key));
      const echoed = new Set(theirs.records.map((r) => r?.key));
      for (const key of sent) if (key.startsWith('o:') && !echoed.has(key)) unheard.add(key);
      const kept = await take(theirs, rows, books, sent, current);
      if (stopped) return;
      meta.epoch = reply.epoch;
      meta.cursor = reply.version;
      const cleared = outgoing.map((r) => rows.get(r.key)!).filter((r) => r.dirty && sent.has(r.key) && !kept.has(r.key) && !unheard.has(r.key)).map((r) => {
        const { dirty: _d, ...rest } = r;
        void _d;
        return rest;
      });
      await store.sync.write([...cleared, { key: META, at: 0, sig: '', held: meta }], [], rows);
      for (const r of cleared) rows.set(r.key, r);
      setStatus({ state: 'idle', hub, lastOk: now(), pending: owed(), counts: reply.counts });
      if (!copied && !opts.send && hub === 'cloud' && hasMacBridge()) {
        // Signed in and able to reach the Mac: what the Mac holds goes into the account once, beside this sync (never in its
        // way when the Mac is asleep), and a sync right after takes it. Started once the account has answered for this library,
        // so an account from before languages is never sent another language's records.
        copied = true;
        void copyMacIntoAccount(Date.now(), lang).then((done) => { if (done) soon(0); });
      }
      if (!unsent().length) break;
    }
  }

  /**
   * Applies the Mac's records that are newer than what this device has. Returns the keys whose copy here won over the Mac's
   * after all (a word studied more here than there): they stay unsent, stamped to win, and go with the next request.
   */
  async function take(reply: Reply, rows: Map<string, SyncRow>, books: Books, sent: Set<string>, current: Map<string, { data: unknown }>): Promise<Set<string>> {
    const kept = new Set<string>();
    const keep = (base: SyncRow, at: number) => {
      const { fresh: _f, ...rest } = base;
      void _f;
      const row: SyncRow = { ...rest, at, dirty: 1 };
      rows.set(base.key, row);
      kept.add(base.key);
      return row;
    };
    const vocabPut: VocabItem[] = [];
    const vocabDel: string[] = [];
    const knownPut: { word: string; auto?: true }[] = [];
    const knownDel: string[] = [];
    const progressPut: Progress[] = [];
    const lookupsPut: LookupRow[] = [];
    const lookupsDel: { day: string; id: string }[] = [];
    const bookmarksPut: Bookmark[] = [];
    const bookmarksDel: string[] = [];
    const fixesPut: Fix[] = [];
    const fixesDel: string[] = [];
    const settingsPatch: Partial<Settings> = {};
    let goalHere: { goal: number; goalAt: number } | null = null;
    let resend = false;
    const moved = new Map<string, Progress>();
    const next: SyncRow[] = [];
    /** The signature this device gives the Mac's copy of a record (as in its rows); null when the copy is unusable. */
    const sigHere = (kind: string, id: string, data: unknown): string | null => {
      if (data === null || data === undefined) return '-';
      if (kind === 'v') {
        const item = cleanVocab(vocabLocal(data as VocabItem, books));
        return item && item.id === id ? sigOf(vocabWire(item, books)) : null;
      }
      if (kind === 'k') return sigOf((data as { a?: unknown }).a ? { a: 1 } : {});
      if (kind === 'l' && isFixKey(`l:${id}`)) {
        const f = fixLocal(id.slice(FIX_KEY.length - 2), data, books);
        return f ? sigOf(fixWire(f)) : null;
      }
      if (kind === 'l' && isActKey(`l:${id}`)) {
        const d = cleanDay(data);
        return d ? sigOf(d) : null;
      }
      if (kind === 'l' && `l:${id}` === GOAL_KEY) {
        const g = goalOf(data);
        return g ? sigOf({ g }) : null;
      }
      if (kind === 'l') {
        const r = lookupLocal(`l:${id}`, data, books);
        return r ? sigOf(lookupWire(r, books)) : null;
      }
      if (kind === 'b') {
        const b = bookmarkLocal(id, data, books);
        return b ? sigOf(bookmarkWire(b, books)) : null;
      }
      if (kind === 'o') {
        const v = settingHere(id, data, lang);
        return v ? sigOf(v) : null;
      }
      const wire = cleanProgress({ ...(data as object), bookId: 'held' });
      return wire ? sigOf(progressWire(wire)) : null;
    };
    for (const r of reply.records) {
      if (!r || typeof r.key !== 'string' || r.key.length > MAX_KEY || typeof r.at !== 'number' || !Number.isFinite(r.at)) continue;
      const kind = r.key[0];
      const id = r.key.slice(2);
      if (r.key[1] !== ':' || !id || !'vkplbo'.includes(kind)) continue;
      if (kind === 'o' && !opts.settings) continue;
      const base = rows.get(r.key);
      if (kind === 'l' && isActKey(r.key)) {
        // A day's reading time grows and never shrinks, so the copies merge (the larger time of each language) and the copy
        // there is always taken; one with more here goes back. A day past the window was let go of there: so it is here.
        const at = parseActKey(r.key);
        if (!at) continue;
        if (r.data === null || r.data === undefined) { next.push({ key: r.key, at: r.at, sig: '-' }); continue; }
        const theirs = cleanDay(r.data);
        if (!theirs) continue;
        const sig = sigOf(theirs);
        if (sigOf(mergeRecord(at.day, at.device, theirs)) !== sig) resend = true;
        next.push({ key: r.key, at: r.at, sig });
        continue;
      }
      if (kind === 'l' && r.data !== null && r.data !== undefined && !isFixKey(r.key) && r.key !== GOAL_KEY) {
        // Lookups merge (mergeLookups), so the Mac's copy is always taken: the store merges it with the row here, and what
        // only this device had is sent next time (the row records the Mac's copy, which no longer matches the one here).
        const item = lookupLocal(r.key, r.data, books);
        if (!item) continue;
        const wire = lookupWire(item, books);
        const sig = sigOf(wire);
        const mine = current.get(r.key)?.data as Omit<LookupRow, 'day' | 'id'> | undefined;
        if (mine && sigOf(mergeLookups(mine, wire)) !== sig) resend = true;
        if (base?.sig !== sig) lookupsPut.push(item);
        next.push({ key: r.key, at: r.at, sig, bare: bareOf(wire) });
        continue;
      }
      if (base?.dirty && sent.has(r.key) && r.at < base.at && sigHere(kind, id, r.data ?? null) === base.sig) {
        // Our own change, back with the Mac's time: a device clock ahead of the Mac's is held back to it. That time is the one
        // every device compares, so it is taken; kept ahead, a newer change from elsewhere would look older and be skipped.
        const { dirty: _d, fresh: _f, ...rest } = base;
        void _d; void _f;
        next.push({ ...rest, at: r.at });
        continue;
      }
      // A change of ours that is newer stays ours; it was just sent, or goes with the next sync.
      if (base?.dirty && (base.at > r.at || (base.at === r.at && !sent.has(r.key)))) continue;
      if (base && !base.dirty && base.at > r.at) continue;
      const data = r.data === undefined ? null : r.data;
      if (kind === 'v' && base?.dirty && base.fresh) {
        const mine = current.get(r.key)?.data as VocabItem | undefined;
        const theirs = data as VocabItem | null;
        const studied = (v: VocabItem | null | undefined) => v?.srs?.last ?? 0;
        // Saved here after it was deleted there, or studied more here: this copy stays and is sent again.
        if (mine && (theirs === null ? (mine.addedAt ?? 0) > r.at : studied(mine) > studied(theirs))) {
          next.push(keep(base, r.at + 1));
          continue;
        }
      }
      if (kind === 'v') {
        if (data === null) {
          if (base?.sig !== '-') vocabDel.push(id);
          next.push({ key: r.key, at: r.at, sig: '-' });
          continue;
        }
        const item = cleanVocab(vocabLocal(data as VocabItem, books));
        if (!item || item.id !== id) continue;
        const wire = vocabWire(item, books);
        const sig = sigOf(wire);
        if (base?.sig !== sig) vocabPut.push(item);
        next.push({ key: r.key, at: r.at, sig, bare: bareOf(wire) });
      } else if (kind === 'k') {
        if (data === null) {
          if (base?.sig !== '-') knownDel.push(id);
          next.push({ key: r.key, at: r.at, sig: '-' });
          continue;
        }
        const auto = !!(data as { a?: unknown }).a;
        const wire = auto ? { a: 1 } : {};
        const sig = sigOf(wire);
        if (base?.sig !== sig) knownPut.push(auto ? { word: id, auto: true } : { word: id });
        next.push({ key: r.key, at: r.at, sig });
      } else if (kind === 'l' && r.key === GOAL_KEY) {
        // The goal chosen last, on any device. Never deleted: a copy with no goal is passed over.
        const g = goalOf(data);
        if (!g) continue;
        const sig = sigOf({ g });
        if (base?.sig !== sig && r.at >= getPlan().goalAt) goalHere = { goal: g, goalAt: r.at };
        next.push({ key: r.key, at: r.at, sig });
      } else if (kind === 'l' && isFixKey(r.key)) {
        const fid = r.key.slice(FIX_KEY.length);
        if (data === null) {
          if (base?.sig !== '-') fixesDel.push(fid);
          next.push({ key: r.key, at: r.at, sig: '-' });
          continue;
        }
        const f = fixLocal(fid, data, books);
        if (!f) continue;
        const sig = sigOf(fixWire(f));
        if (base?.sig !== sig) fixesPut.push(f);
        next.push({ key: r.key, at: r.at, sig });
      } else if (kind === 'l') {
        // Deleted there (a copy that is not deleted was taken above).
        const at = parseLookupKey(r.key);
        if (!at) continue;
        if (base?.sig !== '-') lookupsDel.push(at);
        next.push({ key: r.key, at: r.at, sig: '-' });
      } else if (kind === 'o') {
        const v = settingHere(id, data, lang);
        if (!v || !opts.settings) continue;
        // Chosen here while this sync was under way: the choice here is newer and goes with the next sync.
        const sent = (current.get(r.key)?.data as { v?: unknown } | undefined)?.v;
        if (sent !== (opts.settings.get() as unknown as Record<string, unknown>)[id]) continue;
        const sig = sigOf(v);
        if (base?.sig !== sig) (settingsPatch as Record<string, unknown>)[id] = v.v;
        next.push({ key: r.key, at: r.at, sig });
      } else if (kind === 'b') {
        if (data === null) {
          if (base?.sig !== '-') bookmarksDel.push(id);
          next.push({ key: r.key, at: r.at, sig: '-' });
          continue;
        }
        const b = bookmarkLocal(id, data, books);
        if (!b) continue;
        const sig = sigOf(bookmarkWire(b, books));
        if (base?.sig !== sig) bookmarksPut.push(b);
        next.push({ key: r.key, at: r.at, sig });
      } else {
        if (data === null) continue;
        const wire = cleanProgress({ ...(data as object), bookId: 'held' });
        if (!wire) continue;
        const sig = sigOf(progressWire(wire));
        const p = await placeHere(id, data, books);
        if (p === undefined) {
          // A book that is not here (yet): keep the place, and use it when the book arrives.
          next.push({ key: r.key, at: r.at, sig, held: progressWire(wire) });
          continue;
        }
        if (p && books.idOf.has(id)) {
          if (base?.sig !== sig) progressPut.push(p);
        } else if (p) {
          // Read in the book as an older importer cut it: moved into the chapters here, if it is newer than the place here.
          const here = moved.get(p.bookId) ?? await store.progress.get(p.bookId);
          if (!here || here.updatedAt < p.updatedAt) moved.set(p.bookId, p);
        }
        next.push({ key: r.key, at: r.at, sig });
      }
    }
    if (!next.length || stopped) return kept;
    for (const p of moved.values()) if (!progressPut.some((q) => q.bookId === p.bookId && q.updatedAt >= p.updatedAt)) progressPut.push(p);
    // Places read here that these replace before they were sent: waiting for a connection, or read while this sync was under way.
    const unsent = new Set<string>();
    for (const { bookId } of progressPut) {
      const here = await store.progress.get(bookId);
      const row = rows.get(`p:${books.keyOf.get(bookId)}`);
      if (here && (row?.dirty || row?.sig !== sigOf(progressWire(here)))) unsent.add(bookId);
    }
    await store.sync.apply({ vocabPut, vocabDel, knownPut, knownDel, progressPut, lookupsPut, lookupsDel, bookmarksPut, bookmarksDel, fixesPut, fixesDel, rows: next, seen: rows });
    // Settings chosen on another device, after their rows: the sync this change asks for finds nothing new to send.
    if (Object.keys(settingsPatch).length) opts.settings?.set(settingsPatch);
    if (goalHere && goalHere.goal !== getPlan().goal) setPlan(goalHere);
    else if (goalHere) setPlan({ goalAt: goalHere.goalAt });
    // A moved place is this device's to send, under the book's key here; so are lookups only this device had.
    if (moved.size || resend) soon();
    for (const r of next) rows.set(r.key, r);
    announceProgress(progressPut, unsent);
    return kept;
  }

  /**
   * A place saved under `key`, as it lands in this device's copy of that book: as it is, or moved by its percent when the
   * book here was imported again by a newer importer. Undefined when the book is not here; null when the place is unusable.
   */
  async function placeHere(key: string, data: unknown, books: Books): Promise<Progress | null | undefined> {
    const id = books.idOf.get(key) ?? books.newer.get(key);
    if (!id) return undefined;
    const p = cleanProgress({ ...(data as object), bookId: id });
    if (!p || books.idOf.has(key)) return p;
    const meta = await store.books.get(id);
    return meta ? moveByPercent(meta, progressWire(p), (i) => store.books.chapter(id, i)) : null;
  }

  function announceProgress(list: Progress[], unsent?: Set<string>): void {
    for (const p of list) {
      const detail = { bookId: p.bookId, progress: p, ...(unsent?.has(p.bookId) ? { unsent: true } : {}) };
      try { globalThis.dispatchEvent?.(new CustomEvent(REMOTE_PROGRESS_EVENT, { detail })); } catch { /* no window */ }
    }
  }

  function run(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) { again = true; return running; }
    const go = async () => {
      if (syncEnabled(lang) && hasSyncHub()) setStatus({ state: 'syncing' });
      try {
        const locks = (globalThis.navigator as Navigator | undefined)?.locks;
        // One tab at a time: two tabs of the same site share the rows.
        if (locks?.request) await locks.request('dushu-sync', () => once());
        else await once();
      } catch (e) {
        console.warn('LinguPengu sync', e);
        setStatus({ state: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    };
    running = (async () => {
      do { again = false; await go(); } while (again && !stopped);
      running = null;
      rest();
    })();
    return running;
  }

  /**
   * The idle poll: `every` after the sync that just ended (IDLE_SYNC_MS), while the page is in front. A hidden page lets it
   * lapse; coming back to the front syncs at once and starts it again.
   */
  function rest(): void {
    clearTimeout(idle);
    if (stopped || !(every > 0)) return;
    idle = setTimeout(() => { if (!doc || doc.visibilityState === 'visible') void run(); }, every);
  }

  function soon(ms = 1500): void {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  }

  // ---- when to sync
  const offChange = store.onChange((what, info) => {
    // A change that came from another tab or device is already in step; that tab sends its own.
    if (!info?.remote || what === 'books') soon(what === 'books' ? 3000 : 1500);
  });
  const setProgress = store.progress.set;
  store.progress.set = async (p) => { await setProgress(p); soon(5000); };
  const offSettings = opts.settings?.subscribe((_s, changed) => { if (changed.some((name) => isSyncedSetting(name, lang))) soon(3000); });
  const onGoal = () => soon(3000);
  globalThis.addEventListener?.(GOAL_EVENT, onGoal);
  const onVisible = () => {
    leaving = document.visibilityState === 'hidden';
    if (leaving) { clearTimeout(timer); void run(); } else soon(200);
  };
  // Back online, the Mac connected or changed, signed in or out, and the window given the focus (another window was in front:
  // the reader may have saved a word on another device meanwhile, as when the page comes back to the front).
  const onWake = () => soon(200);
  // Opening another screen (Vocabulary, Review, a book) is when fresh words matter: ask the Mac then too.
  const onRoute = () => soon(300);
  doc?.addEventListener('visibilitychange', onVisible);
  globalThis.addEventListener?.('online', onWake);
  globalThis.addEventListener?.('focus', onWake);
  globalThis.addEventListener?.(BRIDGE_EVENT, onWake);
  globalThis.addEventListener?.(CLOUD_EVENT, onWake);
  globalThis.addEventListener?.('hashchange', onRoute);

  const syncer: Syncer = {
    run,
    soon,
    status: () => status,
    stop() {
      stopped = true;
      halt.abort();
      clearTimeout(timer);
      clearTimeout(idle);
      offChange();
      offSettings?.();
      store.progress.set = setProgress;
      doc?.removeEventListener('visibilitychange', onVisible);
      globalThis.removeEventListener?.('online', onWake);
      globalThis.removeEventListener?.('focus', onWake);
      globalThis.removeEventListener?.(BRIDGE_EVENT, onWake);
      globalThis.removeEventListener?.(CLOUD_EVENT, onWake);
      globalThis.removeEventListener?.('hashchange', onRoute);
      globalThis.removeEventListener?.(GOAL_EVENT, onGoal);
      if (active === syncer) active = null;
      return running ?? Promise.resolve();
    },
  };
  void run();
  return syncer;
}
