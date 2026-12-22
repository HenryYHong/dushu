// "Keep going as I read", the switch in the Save translations dialog (translateAhead.ts): a book it is on for always has the chosen
// number of chapters from the reading place saved, without anyone pressing Save again. The app looks a little after it opens, when
// it comes back to the front or online, and when the reader moves into another chapter, and runs the same job as the button for
// what is missing, the book read last first. Nothing is said on screen. This part is small and loads with the library; the job
// itself is loaded only when a book is switched on.
//
// The queue is here too: the books Save was pressed for, in the order they are done. A book leaves it when it is done, when the
// reader stops it or takes it out, or when it is deleted. So one that the day's free translations ran out on, or that the app was
// closed on, goes on by itself, and the next book starts when the one before it is done. It comes before the switched-on books.
//
// Never a surprise on somebody's bill: Claude is paid for by use, so it goes on with Claude only for a reader who saw Claude in the
// dialog when they turned the switch on. Every other translator is free.
import type { AppContext, BookMeta, Progress, TranslatorId } from '../../types';
import { dayOf } from '../../core/activity';
import { CLOUD_EVENT } from '../../core/cloud';
import { keepsTranslations } from '../../core/savedTranslations';
import { langKey } from '../../lang/active';
import { FINISHED_AT } from '../reader/bookEnd';

/** The books it is on for, on this device. One key a library, so a library's Delete all data takes its own. */
const KEY = 'dushu.ahead.v1';
/** The Web Lock a job holds, for all of this browser's tabs. */
export const JOB_LOCK = 'dushu-ahead';
/** And the one for its book, so that another window's queue passes over a book that is being translated here. */
export const bookLock = (bookId: string): string => `${JOB_LOCK}:${bookId}`;
const START_MS = 15_000;
const BACK_MS = 5_000;
/** After a job that failed, or no translator in reach. */
const AGAIN_MS = 10 * 60_000;
/** After Stop: for now, not for good. */
const STOPPED_MS = 60 * 60_000;
/** A paragraph refused on so many days is left until the reader presses Save. */
const REFUSED = 3;
const DAY_MS = 86_400_000;

export interface Kept {
  /** How many chapters from the reading place, its own counted; 0: to the end of the book. */
  n: number;
  /** The translator the reader saw when they turned it on. */
  by?: TranslatorId;
  /** Paragraphs that no translation could be had for: on how many days, and the last of them. */
  missed?: Record<string, [days: number, last: string]>;
}
/** A book Save was pressed for: its chapters `from` to `to` (not included; 0: the end of the book), until they are done. */
export interface Queued {
  id: string; from: number; to: number;
  /** The translator the reader saw. */
  by?: TranslatorId;
  /** Paragraphs that were refused: they are not asked for again before Save is, or they would hold up every book after this one. */
  missed?: string[];
}
interface State {
  books: Record<string, Kept>;
  queue: Queued[];
  /** Nothing is asked for by itself before this time. */
  until?: number;
  /** After Stop, the same for the switched-on books alone: the queue is what the reader asked for. */
  hold?: number;
}

function read(): State {
  try {
    const v = JSON.parse(localStorage.getItem(langKey(KEY)) ?? 'null') as Partial<State> | null;
    const books = Object.entries(v?.books ?? {}).filter(([, k]) => typeof k?.n === 'number');
    // No rest is longer than a day and a minute: one that ends later was written while the device's clock was wrong.
    const time = (t: unknown) => (typeof t === 'number' && t < Date.now() + 2 * DAY_MS ? t : undefined);
    const [until, hold] = [time(v?.until), time(v?.hold)];
    const queue = (Array.isArray(v?.queue) ? v.queue : []).filter((q) => typeof q?.id === 'string' && q.from >= 0 && q.to >= 0);
    return { books: Object.fromEntries(books), queue, ...(until ? { until } : {}), ...(hold ? { hold } : {}) };
  } catch { return { books: {}, queue: [] }; }
}
function write(s: State): void {
  try {
    if (Object.keys(s.books).length || s.queue.length) localStorage.setItem(langKey(KEY), JSON.stringify(s)); else localStorage.removeItem(langKey(KEY));
  } catch { /* storage blocked or full: it stays as it was, and the switch shows that */ }
}

/** What was found saved, per book: the chapters, language, text and day. While that stands there is nothing to look for. */
const whole = new Map<string, string>();

/** A book's entry, or undefined where the switch is off. */
export const keptAhead = (bookId: string): Kept | undefined => read().books[bookId];

/** The reader turned the switch on, or chose another distance while it was on. */
export function setAhead(bookId: string, patch: Pick<Kept, 'n'> & Partial<Kept>): void {
  const s = read();
  s.books[bookId] = { ...s.books[bookId], ...patch };
  delete s.until;
  delete s.hold;
  write(s);
  whole.delete(bookId);
}
/** The switch turned off. */
export function switchOff(bookId: string): void {
  const s = read();
  delete s.books[bookId];
  write(s);
}
/** The book deleted, or (with no book) everything deleted. */
export function forgetAhead(bookId?: string): void {
  const s = read();
  if (bookId === undefined) s.books = {}; else delete s.books[bookId];
  s.queue = bookId === undefined ? [] : s.queue.filter((q) => q.id !== bookId);
  write(s);
  told();
}

let told = (): void => {};
/** `then` runs each time the queue changes. */
export const onQueue = (then: () => void): void => { told = then; };
/** The queue, the book that is done now or next first. */
export const queued = (): Queued[] => read().queue;
export const inQueue = (bookId: string): Queued | undefined => read().queue.find((q) => q.id === bookId);
/** Save was pressed, and the book's job starts now: nothing is waited for. */
export function queueFirst(q: Queued): void {
  const s = read();
  s.queue = [q, ...s.queue.filter(({ id }) => id !== q.id)];
  delete s.until;
  write(s);
  told();
}
/** Puts a book at the end of the queue; one that is in it keeps its turn, with the chapters chosen now. */
export function queueLast(q: Queued): void {
  const s = read();
  const at = s.queue.findIndex(({ id }) => id === q.id);
  if (at < 0) s.queue.push(q); else s.queue[at] = q;
  write(s);
  told();
}
export function unqueue(bookId: string): void {
  const s = read();
  if (!s.queue.some((q) => q.id === bookId)) return;
  s.queue = s.queue.filter((q) => q.id !== bookId);
  write(s);
  told();
}

/** Asks for nothing by itself before `until`; 0 ends such a rest. */
function rest(until: number): void {
  const s = read();
  if (until) s.until = until; else { delete s.until; delete s.hold; }
  write(s);
}
/** When the rest there is now ends. */
const restOver = ({ until = 0, hold = 0, queue }: State = read()): number => (queue.length ? until : Math.max(until, hold));
const resting = (): boolean => Date.now() < restOver();
/** Stop was pressed. */
export function stoppedAhead(): void {
  const s = read();
  s.hold = Date.now() + STOPPED_MS;
  write(s);
}
/**
 * Save was pressed: what was refused is asked for again, and nothing is waited for. It is leave for these chapters only, so the
 * translator the switch was turned on with stays: Claude named above Save is not Claude for whatever is read next.
 */
export function pressedSave(bookId: string): void {
  const kept = keptAhead(bookId);
  if (kept) setAhead(bookId, { n: kept.n, missed: undefined });
}

/**
 * How a job ended, the reader's own or one of these. `full`: there was no room to keep an answer, and asking again soon would spend
 * another for nothing. `usedUp`: the day's free translations are; they come back at midnight UTC by
 * the server's clock, so a minute is left for a device whose clock is ahead of it: asked too soon, it would rest for another day.
 */
export function endedAhead(bookId: string, end: { failed: boolean; usedUp: boolean; full?: boolean; missed: string[] }): void {
  const s = read();
  const kept = s.books[bookId];
  // A day that is used up refuses whatever comes next: it says nothing of the paragraph.
  if (kept && end.missed.length && !end.usedUp) {
    const today = dayOf(Date.now());
    kept.missed ??= {};
    for (const key of end.missed) if (kept.missed[key]?.[1] !== today) kept.missed[key] = [(kept.missed[key]?.[0] ?? 0) + 1, today];
  }
  const q = s.queue.find(({ id }) => id === bookId);
  if (q && end.missed.length && !end.usedUp) q.missed = [...new Set([...q.missed ?? [], ...end.missed])];
  if (end.failed) s.until = end.full ? Date.now() + DAY_MS : end.usedUp ? (Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS + 60_000 : Date.now() + AGAIN_MS;
  write(s);
}

/** The library's books with their places, the one read last first; one never opened comes after, the newest first. */
async function lastRead({ store }: Pick<AppContext, 'store'>, books: BookMeta[]): Promise<{ book: BookMeta; place?: Progress }[]> {
  const all = await Promise.all(books.map(async (book) => ({ book, place: await store.progress.get(book.id) })));
  return all.sort((a, b) => (b.place?.updatedAt ?? 0) - (a.place?.updatedAt ?? 0) || b.book.addedAt - a.book.addedAt);
}
const unfinished = ({ place }: { place?: Progress }): boolean => (place?.percent ?? 0) < FINISHED_AT;

/** The book somebody is most likely to want translations of: the one read last and not finished, else the newest. */
export async function bookToSave(ctx: Pick<AppContext, 'store'>, books: BookMeta[]): Promise<BookMeta | undefined> {
  const all = await lastRead(ctx, books);
  return (all.find(unfinished) ?? all[0])?.book;
}

let looking = false;

/** Whether anything may be asked for now. Without a database of its own the browser keeps no translation, and it would never end. */
const may = (ctx: AppContext): boolean => (Object.keys(read().books).length > 0 || queued().length > 0) && !resting() && ctx.store.backend === 'idb'
  // A computer goes on with the queue in a tab that is not in front, as a job does; nothing else starts there.
  && (document.visibilityState === 'visible' || queued().length > 0) && navigator.onLine !== false;

type Ahead = typeof import('./translateAhead');
/** The job's part, once a look has loaded it. */
let ahead: Ahead | null = null;

type Next = Parameters<Ahead['saveQuietly']>[1];
/**
 * The queue's next book and what it is missing, `stuck` ones left out; null when there is none, or no way to do it now. One that
 * has nothing missing (any more) leaves the queue.
 */
async function nextQueued(ctx: AppContext, m: Ahead, stuck: Set<string>): Promise<Next | null> {
  const locks = (await navigator.locks?.query?.().catch(() => null))?.held ?? [];
  for (const { id } of queued()) {
    if (stuck.has(id) || locks.some(({ name }) => name === bookLock(id))) continue;
    const book = await ctx.store.books.get(id);
    if (!book) { forgetAhead(id); continue; }
    const s = ctx.settings.get();
    const dict = await ctx.dict();
    // Taken out, or given other chapters, meanwhile.
    const q = inQueue(id);
    if (!q) continue;
    const plan = await m.planAhead(ctx, book, q.from, q.to ? Math.min(q.to, book.chapterCount) : book.chapterCount, dict).catch(() => null);
    if (!plan) { stuck.add(id); continue; }
    /** Other chapters were chosen while this was looked at (or the book was taken out): it is looked at again. */
    const other = () => JSON.stringify(inQueue(id)) !== JSON.stringify(q);
    if (other()) return nextQueued(ctx, m, stuck);
    const todo = plan.todo.filter(({ key }) => !q.missed?.includes(key));
    const passed = plan.todo.length - todo.length;
    if (!todo.length) { unqueue(id); if (passed) m.tellMissed(ctx, book, passed); continue; }
    const t = await m.pickAhead(s, dict);
    const can = await m.canSave(t);
    if (other()) return nextQueued(ctx, m, stuck);
    if (!can) { endedAhead(id, { failed: true, usedUp: m.usedUp(t), missed: [] }); return null; }
    if (t.id === 'claude' && q.by !== 'claude') continue;
    return { book, plan: { ...plan, todo, passed, t, dict } };
  }
  return null;
}

/** The next book with something missing, and what, `stuck` ones left out; null when there is nothing to do, or no way to do it now. */
async function next(ctx: AppContext, m: Ahead, stuck: ReadonlySet<string>): Promise<Next | null> {
  const dict = await ctx.dict();
  const books: BookMeta[] = [];
  for (const id of Object.keys(read().books)) {
    const book = await ctx.store.books.get(id);
    if (book) books.push(book); else forgetAhead(id);
  }
  const today = dayOf(Date.now());
  let t: Awaited<ReturnType<Ahead['pickAhead']>> | undefined;
  for (const { book, place } of (await lastRead(ctx, books)).filter(unfinished)) {
    const kept = keptAhead(book.id);
    if (!kept || stuck.has(book.id)) continue;
    const s = ctx.settings.get();
    const from = Math.min(Math.max(place?.chapter ?? 0, 0), Math.max(0, book.chapterCount - 1));
    const to = kept.n ? Math.min(book.chapterCount, from + kept.n) : book.chapterCount;
    const sign = [from, to, s.translateTo, s.script, book.importVersion, today].join('|');
    if (whole.get(book.id) === sign) continue;
    const plan = await m.planAhead(ctx, book, from, to, dict);
    const todo = plan.todo.filter(({ key }) => { const was = kept.missed?.[key]; return !was || (was[0] < REFUSED && was[1] !== today); });
    if (!todo.length) { whole.set(book.id, sign); continue; }
    if (!t) {
      t = await m.pickAhead(s, dict);
      if (!await m.canSave(t)) { endedAhead(book.id, { failed: true, usedUp: m.usedUp(t), missed: [] }); return null; }
    }
    if (t.id === 'claude' && kept.by !== 'claude') continue;
    // Turned off, or the book deleted, while this was looked at.
    return keptAhead(book.id) ? { book, plan: { ...plan, todo, t, dict } } : null;
  }
  return null;
}

/** One look, and the jobs it finds, one after the other. */
export async function keepAhead(ctx: AppContext): Promise<void> {
  if (looking || !may(ctx)) return;
  looking = true;
  const look = async (): Promise<void> => {
    const m = ahead = await import('./translateAhead');
    /** Books whose job kept nothing: they are left for this look, so that one odd paragraph does not hold up another book. */
    const stuck = new Set<string>();
    // The place may have moved on during a job, so each one is planned anew. Where the browser keeps no translation (any longer),
    // the same would be asked for without end.
    while (may(ctx) && !m.aheadRuns() && await keepsTranslations()) {
      const s = ctx.settings.get();
      const mine = await nextQueued(ctx, m, stuck);
      // Of its own accord it starts nothing while the reader is choosing, or for a while after Stop.
      const free = () => m.freeForAhead() && document.visibilityState === 'visible' && Date.now() >= (read().hold ?? 0);
      const job = mine ?? (!resting() && free() ? await next(ctx, m, stuck) : null);
      // The server can take seconds to say that it is there. Local only, another translator or another language may have been chosen
      // by then, and there was no job yet to end: what was planned is not sent, and it is planned again.
      if (ctx.settings.get() !== s) continue;
      if (!job || !may(ctx) || m.aheadRuns() || (!mine && !free())) break;
      if (mine && !inQueue(mine.book.id)) continue;
      const { state, done } = await (mine ? m.saveQueued : m.saveQuietly)(ctx, job);
      // Stopped: the next in the queue has its turn.
      if (state === 'failed' || (state === 'stopped' && !queued().length)) return;
      if (state === 'done' && !done && !mine) stuck.add(job.book.id);
    }
    // Nothing came of it, as with a job that failed.
    if (stuck.size && !resting()) rest(Date.now() + AGAIN_MS);
  };
  try {
    // One tab at a time: two would pay for the same paragraphs twice.
    await (navigator.locks ? navigator.locks.request(JOB_LOCK, { ifAvailable: true }, (lock) => (lock ? look() : undefined)) : look());
  } catch { /* a chapter or the dictionary did not come: the next look tries again */ } finally { looking = false; }
}

/** Set once the app keeps going by itself: looks in `ms`, or when the rest is over. */
let look: ((ms: number) => void) | null = null;
/** The dialog closed, or the reader's own job ended: what is left is looked for in a moment. */
export const lookSoon = (): void => look?.(BACK_MS);

/** Looks a little after the app opened, each time it comes back to the front or online, and at another chapter. */
export function startKeepingAhead(ctx: AppContext): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void keepAhead(ctx).then(() => { if (resting()) soon(0); }), Math.max(ms, restOver() - Date.now()));
  };
  look = soon;
  soon(START_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') soon(BACK_MS); });
  window.addEventListener('online', () => soon(BACK_MS));
  // The store says nothing of a place being saved, so it is seen as it is saved, as sync does (core/sync.ts).
  const { progress } = ctx.store;
  const save = progress.set;
  const at = new Map<string, number>();
  progress.set = async (p) => {
    await save(p);
    if (at.get(p.bookId) === p.chapter) return;
    at.set(p.bookId, p.chapter);
    if (keptAhead(p.bookId)) soon(BACK_MS);
  };
  // Another account or another translator has room of its own: nothing is waited for any longer. A job keeps the settings it was
  // started with, so one that nobody pressed Save for ends when they change (Local only is on from that moment).
  const anew = () => { rest(0); soon(BACK_MS); };
  window.addEventListener(CLOUD_EVENT, anew);
  ctx.settings.subscribe((_s, changed) => {
    const other = changed.includes('translator') || changed.includes('localOnly');
    if (!other && !changed.includes('translateTo')) return;
    ahead?.stopOwn();
    if (other) anew(); else soon(BACK_MS);
  });
}

/** For tests. */
export function resetKeepAhead(): void { whole.clear(); looking = false; look = null; }
