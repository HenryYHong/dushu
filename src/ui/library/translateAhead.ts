// "Save translations" (a book's menu): translates chapters ahead of time and keeps every paragraph on the device
// (core/savedTranslations.ts), so sentences and paragraphs have a translation with no connection: on an iPad on a plane there is
// no other way, since iPadOS has no on-device translator.
//
// The paragraphs are the reader's own (chapter.ts paragraphsOf), so what is saved here is what its Translate button looks for, and
// their sentences are split as the word card splits them (core/text.ts splitSentences), so "Translate sentence" finds its own. A
// request holds the sentences of several short paragraphs, numbered (translate/meanings.ts numbered), which costs a third as much
// as one at a time; a paragraph whose answer did not keep its sentences apart is asked again whole. One book at a time, in the
// background: the dialog can be closed and opened again, and what is done is kept if it stops halfway. With "Keep going as I read"
// the app runs the same job by itself, saying nothing (keepAhead.ts).
import type { AppContext, BookMeta, Dictionary, Lexicon, Settings, Translator, TranslatorId } from '../../types';
import { saveTranslations, savedAmong, translationKey, type SavedTranslation } from '../../core/savedTranslations';
import { keepAwake } from '../../core/keepAwake';
import { isDetecting, loadLexicon } from '../../core/lexicon';
import { splitSentences } from '../../core/text';
import { isChinese, lang as language, langId } from '../../lang/active';
import type { LangId } from '../../lang/types';
import { resetReach } from '../../core/cloud';
import { getTranslator, pickTranslator, translateTarget } from '../../translate';
import { aheadUsedUp, createAccountTranslator } from '../../translate/account';
import { fetchClaudeStatus, resetClaudeStatus } from '../../translate/claude';
import { batches, numbered, unnumbered } from '../../translate/meanings';
import { QUOTA_MESSAGE } from '../../translate/mymemory';
import { checkTranslation, cutOff, unverifiedDetail, type CheckIssue } from '../../translate/prompt';
import { DEFAULT_TARGET } from '../../translate/targets';
import { num, tt, ttm, ttn } from '../../i18n';
import { h } from '../dom';
import { icon } from '../icons';
import { translationTerms } from '../popup/translation';
import { paragraphsOf } from '../reader/chapter';
import { inScript } from '../reader/shown';
import { showModal } from './dialogs';
import { endedAhead, forgetAhead, JOB_LOCK, keptAhead, lookSoon, pressedSave, setAhead, stoppedAhead } from './keepAhead';

/** A paragraph, and its sentences when it has more than one: `sent` is what is asked, with a lone "……" kept to the sentence before it. */
export interface Unit { text: string; key: string; sentences: { sent: string; key: string }[] }

/** A paragraph as a unit of work. `keyOf` gives a text's key. */
export function unitOf(text: string, keyOf: (text: string) => string): Unit {
  const sentences: Unit['sentences'] = [];
  for (const { text: s } of splitSentences(text)) {
    if (/\p{L}/u.test(s) || !sentences.length) sentences.push({ sent: s, key: keyOf(s) });
    else sentences[sentences.length - 1].sent += s;
  }
  return { text, key: keyOf(text), sentences: sentences.length > 1 ? sentences : [] };
}
const linesOf = (u: Unit): string[] => (u.sentences.length ? u.sentences.map((s) => s.sent) : [u.text]);

/** How much goes in one request, and how many at once. An account's answer is cut off at about 450 English words, so a request holds
 * less Chinese than it could; Chrome's own model and MyMemory translate one text at a time. */
const GROUP: Record<TranslatorId, { chars: number; atOnce: number }> = {
  claude: { chars: 1500, atOnce: 3 },
  account: { chars: 420, atOnce: 2 },
  local: { chars: 420, atOnce: 1 },
  chrome: { chars: 0, atOnce: 1 },
  mymemory: { chars: 0, atOnce: 1 },
  gloss: { chars: 0, atOnce: 1 },
};
/** So many runs one after another with nothing to keep means that the service refuses all of it, not one odd paragraph. */
const GIVE_UP = 3;
/**
 * How long to wait before asking again when no answer came, in order: about eight minutes with no word from the translator, then
 * the job ends. The connection coming back, or the page being looked at again, ends a wait early and starts the count over.
 */
const WAITS = [5, 30, 60, 60, 60, 60, 60, 60, 60].map((s) => s * 1000);
/** A text asked again so often, by a translator that is there (it says it is busy, or answers the others), is passed over. */
const TRIES = 3;

export interface AheadProgress {
  state: 'running' | 'done' | 'stopped' | 'failed';
  done: number;
  total: number;
  /** Paragraphs no answer could be had for. */
  missed: number;
  /** No answer comes now: it waits to ask again. */
  waiting?: boolean;
  /** Why it failed, in words for the reader. */
  reason?: string;
}

/**
 * The paragraphs of chapters `from` to `to` (not included) that have no translation kept, and how many have. `into`: the language
 * their keys are for, so the job translates into that one whatever is chosen in Settings meanwhile.
 */
export async function planAhead(ctx: AppContext, book: BookMeta, from: number, to: number, dict: Dictionary): Promise<{ todo: Unit[]; saved: number; into: string }> {
  const s = ctx.settings.get();
  const target = translateTarget(s);
  const simplify = isChinese() ? (t: string) => dict.toSimplified(t) : undefined;
  const units = new Map<string, Unit>();
  for (let i = from; i < to; i++) {
    const chapter = await ctx.store.books.chapter(book.id, i);
    if (!chapter) continue;
    for (const text of paragraphsOf(chapter, (t) => inScript(t, s.script, dict, book.script))) {
      const unit = unitOf(text, (t) => translationKey(langId(), target, t, simplify));
      if (!units.has(unit.key)) units.set(unit.key, unit);
    }
  }
  const have = await savedAmong([...units.keys()]);
  return { todo: [...units.values()].filter((u) => !have.has(u.key)), saved: have.size, into: target };
}

/** Runs of paragraphs that go in one request: a run's sentences, numbered, stay under `chars`; a longer paragraph goes alone. */
export function groupUnits(units: readonly Unit[], chars: number): Unit[][] {
  if (!chars) return units.map((u) => [u]);
  const out: Unit[][] = [];
  let run: Unit[] = [];
  let lines: string[] = [];
  for (const u of units) {
    const more = [...lines, ...linesOf(u)];
    if (run.length && numbered(more).length > chars) { out.push(run); run = [u]; lines = linesOf(u); } else { run.push(u); lines = more; }
  }
  if (run.length) out.push(run);
  return out;
}
/** The languages written without spaces between sentences, for putting a paragraph's sentences back together. */
const UNSPACED = /^(zh|ja|th|lo|km|my|yue)\b/;

/** The translators whose answers are checked against the text (translate/prompt.ts), as they are for a tapped sentence. */
const CHECKED: ReadonlySet<TranslatorId> = new Set(['account', 'local']);

/** What Claude calls a moment's trouble (translate/claudeServer.ts describeError, scripts/claude-bridge.ts). */
const BUSY = new Set(['busy', 'rate_limit', 'upstream_timeout', 'upstream_connection', 'upstream_unavailable', 'upstream_error']);
/** The same as the server's own words, which stay in English: a request that was refused at once has no code on its error. */
const BUSY_SAID = /^(Your Mac is already translating|Claude is rate limiting|Claude took too long|Claude is having trouble|(Your Mac|The sync server) could not reach Claude)/;
/** What Claude and MyMemory say when no answer came, or one broke off: their errors have only the words for it. */
const NO_ANSWER = [
  ttm('Could not reach the sync server. Check this device’s internet connection.'), ttm('Could not reach your Mac. Keep it awake and connected to Tailscale.'),
  ttm('The connection to your Mac ended before Claude finished. Try again.'), ttm('Could not reach MyMemory. Check your connection.'),
];
const reasonOf = (e: unknown): string => (e instanceof Error && e.message) || tt('Translation failed.');

/**
 * What a failed request means for the job. 'silent': no answer came, so the connection is waited for. 'busy': the translator is
 * there but cannot answer now. 'final': nothing more can be had from it (used up, signed out). 'odd': it is about this text.
 */
async function meaningOf(e: unknown, t: Translator): Promise<'silent' | 'busy' | 'final' | 'odd'> {
  const { final, wait, code } = e as { final?: boolean; wait?: 'silent' | 'busy'; code?: string };
  if (final) return 'final';
  if (wait) return wait;
  if ((code && BUSY.has(code)) || BUSY_SAID.test(reasonOf(e))) return 'busy';
  if (NO_ANSWER.some((m) => tt(m) === reasonOf(e))) return 'silent';
  if (await t.availability().catch(() => 'no') === 'yes') return 'odd';
  // Claude also counts as unavailable when its status could not be asked just now.
  return t.id === 'claude' && !(await fetchClaudeStatus({ force: true }).catch(() => null))?.reachable ? 'silent' : 'final';
}

/** Waits `ms`, or until `signal` stops it. True when it ended early because something changed: back online, or back on screen. */
function waitFor(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const page = typeof document === 'undefined' ? null : document;
    const end = (changed: boolean) => {
      clearTimeout(timer);
      globalThis.removeEventListener?.('online', onLine);
      page?.removeEventListener('visibilitychange', onShow);
      signal.removeEventListener('abort', onStop);
      resolve(changed);
    };
    const onLine = () => end(true);
    const onShow = () => { if (page?.visibilityState === 'visible') end(true); };
    const onStop = () => end(false);
    const timer = setTimeout(end, ms, false);
    globalThis.addEventListener?.('online', onLine);
    page?.addEventListener('visibilitychange', onShow);
    signal.addEventListener('abort', onStop);
    if (signal.aborted) onStop();
  });
}

/**
 * Translates `todo` and keeps each paragraph as it comes. When no answer comes, or the translator is busy, it waits and asks for
 * the same again. It ends at `signal`, when the translator is used up or signed out, when the device is out of room, after
 * `waits` with no answer at all, or after three runs in a row that were refused; what was done stays.
 */
export async function translateAhead(todo: readonly Unit[], t: Translator, opts: {
  bookId: string; to: string; signal: AbortSignal; onProgress: (p: AheadProgress) => void; terms?: (text: string) => ReturnType<typeof translationTerms>;
  /** Told of each paragraph that was refused. One passed over because the translator was busy, or out of reach, is not: it may well come the next time. */
  onMissed?: (unit: Unit) => void;
  /** For tests: shorter waits. */
  waits?: readonly number[];
}): Promise<AheadProgress> {
  const { chars, atOnce } = GROUP[t.id];
  const waits = opts.waits ?? WAITS;
  const groups = groupUnits(todo, chars);
  const between = UNSPACED.test(opts.to) ? '' : ' ';
  const p: AheadProgress = { state: 'running', done: 0, total: todo.length, missed: 0 };
  let failures = 0;
  let next = 0;
  const lang = isChinese() ? {} : { lang: langId() as Exclude<LangId, 'zh'> };
  const target = opts.to === DEFAULT_TARGET ? {} : { to: opts.to };
  /** Aborted when the job ends, by the reader or by itself: nothing waits any longer. */
  const over = new AbortController();
  const stop = (state: 'failed' | 'stopped', reason?: string) => {
    if (p.state === 'running') { p.state = state; p.reason = reason; }
    over.abort();
  };
  const onStop = () => stop('stopped');
  if (opts.signal.aborted) onStop(); else opts.signal.addEventListener('abort', onStop);

  /** Answers so far, and waits in a row since the last one. The requests that are out at one time wait together. */
  let answers = 0;
  let silence = 0;
  let pause: Promise<void> | null = null;
  const waitTogether = (): Promise<void> => pause ??= (async () => {
    p.waiting = true;
    opts.onProgress({ ...p });
    const changed = await waitFor(waits[Math.min(silence, waits.length - 1)], over.signal);
    silence = changed ? 0 : silence + 1;
    // What was learned of the connection is old now, or the translator would still count as out of reach.
    resetReach();
    resetClaudeStatus();
    pause = null;
  })();

  type Terms = ReturnType<typeof translationTerms> | undefined;
  const askOnce = async (text: string, terms: Terms): Promise<string> => {
    let other = false;
    const answer = await t.translate({ text, context: text, mode: 'translate', terms, ...lang, ...target },
      { signal: opts.signal, onInto: (code) => { other = code !== opts.to; } });
    // A server from before the choice of language answers in English: nothing worth keeping, and it will not change its mind.
    if (other) throw Object.assign(new Error(tt('The server that translates needs an update to translate into your language.')), { final: true });
    if (!answer.trim() || cutOff(answer, text)) throw new Error(tt('Translation failed.'));
    return answer.trim();
  };
  /** One text's answer, waited for as long as it may still come. `again`: it failed with others before, so a busy translator is not waited for. */
  const ask = async (text: string, terms: Terms, again: boolean): Promise<string> => {
    const before = answers;
    for (let tries = 0; ; tries++) {
      if (pause) await pause;
      if (over.signal.aborted) throw new DOMException('Translation canceled', 'AbortError');
      try {
        const answer = await askOnce(text, terms);
        answers++;
        silence = 0;
        p.waiting = false;
        return answer;
      } catch (e) {
        if (opts.signal.aborted) throw e;
        const means = await meaningOf(e, t);
        if (means === 'odd') throw e;
        if (means !== 'final' && (means === 'busy' || answers > before) && tries >= (means === 'busy' && again ? 0 : TRIES)) throw Object.assign(new Error(reasonOf(e)), { trouble: true });
        if (means === 'final' || silence >= waits.length) throw Object.assign(new Error(reasonOf(e)), { final: true });
        await waitTogether();
      }
    }
  };

  /** A text's translation, with what the checks could not confirm of it: its own, whatever it was sent together with. */
  interface Part { text: string; issues: CheckIssue[] }
  const checked = (source: string, text: string, terms: Terms): Part =>
    ({ text, issues: CHECKED.has(t.id) ? checkTranslation({ text: source, terms, ...lang, ...target }, text) : [] });
  /** Keeps each paragraph (`parts`: its sentences' translations, or its one whole) and, when there are several, each sentence. */
  const keep = async (rows: { unit: Unit; parts: Part[] }[]) => {
    const at = Date.now();
    const row = (key: string, parts: Part[]): SavedTranslation => {
      const issues = parts.flatMap((x) => x.issues);
      return { key, text: parts.map((x) => x.text).join(between), by: t.id, at, book: opts.bookId, ...(issues.length ? { unverified: unverifiedDetail(issues, lang.lang) } : {}) };
    };
    try {
      await saveTranslations(rows.flatMap(({ unit, parts }) => [row(unit.key, parts), ...(parts.length > 1 ? parts.map((x, i) => row(unit.sentences[i].key, [x])) : [])]));
    } catch {
      throw Object.assign(new Error(tt('Not enough storage space on this device to save that. Free up space or delete a book, then try again.')), { final: true });
    }
    p.done += rows.length;
    opts.onProgress({ ...p });
  };
  /** Sentences translated apart, in as many requests as they need; null when an answer ran them together. */
  const askLines = async (lines: string[], again: boolean): Promise<Part[] | null> => {
    const parts: Part[] = [];
    for (const run of batches(lines, chars)) {
      const text = run.length > 1 ? numbered(run) : run[0];
      const terms = opts.terms?.(text);
      const answer = await ask(text, terms, again);
      const apart = run.length > 1 ? unnumbered(answer, run.length) : [answer];
      if (!apart) return null;
      parts.push(...apart.map((x, i) => checked(run[i], x, terms)));
    }
    return parts;
  };
  let refusal = '';
  /** One run of paragraphs; false when nothing of it could be kept. `whole`: a paragraph asked as it stands, its sentences not told apart. */
  const one = async (group: Unit[], again = false, whole = !chars): Promise<boolean> => {
    try {
      let parts: Part[] | null;
      if (whole) {
        const { text } = group[0];
        const terms = opts.terms?.(text);
        parts = [checked(text, await ask(text, terms, again), terms)];
      } else parts = await askLines(group.flatMap(linesOf), again);
      if (parts) {
        const all = parts;
        let from = 0;
        await keep(group.map((unit) => ({ unit, parts: whole ? all : all.slice(from, from += linesOf(unit).length) })));
        return true;
      }
    } catch (e) {
      if (over.signal.aborted) return false;
      refusal = reasonOf(e);
      if ((e as { final?: boolean }).final) { stop('failed', refusal); return false; }
      if (group.length === 1 && (whole || !group[0].sentences.length)) {
        p.missed++;
        if (!(e as { trouble?: boolean }).trouble) opts.onMissed?.(group[0]);
        opts.onProgress({ ...p });
        return false;
      }
    }
    // The run came back mixed up (or was too long to answer): each paragraph by itself, then whole.
    let kept = false;
    for (const unit of group) {
      if (over.signal.aborted) break;
      if (await one([unit], true, group.length === 1)) kept = true;
    }
    return kept;
  };
  const work = async () => {
    while (next < groups.length && !over.signal.aborted) {
      if (await one(groups[next++])) failures = 0;
      else if (!over.signal.aborted && ++failures >= GIVE_UP) stop('failed', refusal);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, work));
  opts.signal.removeEventListener('abort', onStop);
  if (p.state === 'running') p.state = 'done';
  p.waiting = false;
  opts.onProgress({ ...p });
  return p;
}

// ------------------------------------------------------------------ the one job, and its dialog ---

interface Job {
  bookId: string; title: string; progress: AheadProgress; stop: () => void;
  /** Resolves once nothing more of it will be stored. */
  ended: Promise<void>;
  /** A dialog has said how it ended. */
  told: boolean;
  /** The app's own ("Keep going as I read"): nothing is said when it ends, and the screen may sleep. */
  quiet: boolean;
  /** The translator that does it. */
  by: TranslatorId;
}
let job: Job | null = null;
const watchers = new Set<() => void>();
const tell = () => { for (const w of [...watchers]) w(); };

/** Ends a book's job (or whichever runs), and resolves once nothing more of it will be stored: the book, or everything, is being deleted. */
export async function stopFor(bookId?: string): Promise<void> {
  if (!job || (bookId !== undefined && job.bookId !== bookId)) return;
  job.stop();
  await job.ended;
}

/**
 * The translator for saving ahead: the one a tapped sentence gets, but the account's requests are marked, since it counts them
 * apart. So today's part for them can be used up while a tapped sentence still has room (then Chrome's own model does it, if it
 * is there), and the other way round.
 */
export async function pickAhead(settings: Settings, dict: Dictionary): Promise<Translator> {
  const t = await pickTranslator(settings, dict);
  const account = createAccountTranslator(settings, undefined, true);
  if (settings.translator !== 'auto') return t.id === 'account' ? account : t;
  if (t.id !== 'account' && t.id !== 'gloss') return t;
  if (await account.availability() === 'yes') return account;
  const chrome = getTranslator('chrome', settings, dict);
  return await chrome.availability() === 'yes' ? chrome : account;
}

/** Whether `t` can translate a book now. */
export const canSave = async (t: Translator): Promise<boolean> => t.id !== 'gloss' && await t.availability().catch(() => 'no') === 'yes';
/** Whether the day's free translations are used up; `reason`: what the job that ended said. */
export const usedUp = (t: Translator, reason?: string): boolean => (t.id === 'account' && aheadUsedUp() !== null) || reason === tt(QUOTA_MESSAGE);

/** The book's names, once they have been found: a name keeps one spelling through the book. Waits for a first scan 20 s at most. */
async function lexiconOf(ctx: AppContext, bookId: string, signal: AbortSignal): Promise<Lexicon | undefined> {
  try {
    let ready: (lex: Lexicon) => void = () => {};
    const found = new Promise<Lexicon>((r) => { ready = r; });
    const now = await loadLexicon(ctx, bookId, (lex) => ready(lex));
    if (!isDetecting(bookId) || signal.aborted) return now;
    return await Promise.race([found, new Promise<Lexicon>((r) => { setTimeout(() => r(now), 20_000); signal.addEventListener('abort', () => r(now)); })]);
  } catch { return undefined; }
}

/** How a job ended, in its own book's dialog. Nothing when all of it was saved or it goes on: what is left to do says that. */
const ending = (p: AheadProgress): string => (p.state === 'failed' ? tt('It stopped: {reason}', { reason: p.reason ?? '' })
  : p.state === 'stopped' ? tt('Stopped. What was done is kept.')
  : p.missed ? ttn(p.missed, 'Done, but {n} paragraph could not be translated.', 'Done, but {n} paragraphs could not be translated.') : '');
/** The same anywhere else, where the book has to be named. */
const endingOf = ({ title, progress: p }: Job): string => (p.state === 'failed' ? tt('Saving translations of “{title}” stopped: {reason}', { title, reason: p.reason ?? '' })
  : p.state === 'done' && !p.missed ? tt('The translations of “{title}” are saved on this device.', { title })
  : tt('“{title}”: {reason}', { title, reason: ending(p) }));

/** What a plan made in the dialog comes to: the paragraphs, the language they are to be in, and the translator. */
interface Plan { todo: Unit[]; into: string; t: Translator; dict: Dictionary }

function startJob(ctx: AppContext, book: BookMeta, title: string, plan: Plan, quiet = false): Job {
  const ctl = new AbortController();
  const mine: Job = { bookId: book.id, title, progress: { state: 'running', done: 0, total: plan.todo.length, missed: 0 }, stop: () => ctl.abort(), ended: Promise.resolve(), told: false, quiet, by: plan.t.id };
  job = mine;
  tell();
  const run = () => runJob(ctx, mine, plan, ctl.signal);
  // Held while the reader's own job runs, so that another tab does not start on the same book by itself (keepAhead.ts, which
  // holds it for the app's own). It is never waited for: the reader asked.
  mine.ended = quiet || !navigator.locks ? run() : navigator.locks.request(JOB_LOCK, { mode: 'shared', ifAvailable: true }, run).then(() => {});
  return mine;
}

/** Whether the app may start a job by itself: none runs, and no dialog is open, where the reader is choosing. */
export const freeForAhead = (): boolean => job?.progress.state !== 'running' && !watchers.size;

/** Ends the app's own job, if one runs: the switch went off, or the translator it was started with is not the reader's any more. */
export const stopQuiet = (bookId = job?.bookId): void => { if (job?.quiet && job.bookId === bookId) job.stop(); };

/** A book's title in the script the reader chose. */
function titleOf(ctx: AppContext, book: BookMeta): string {
  const dict = ctx.dictSync();
  return dict ? inScript(book.title, ctx.settings.get().script, dict, book.script) : book.title;
}

/** The app's own job ("Keep going as I read"), and how it ended. */
export async function saveQuietly(ctx: AppContext, { book, plan }: { book: BookMeta; plan: Plan }): Promise<AheadProgress> {
  const mine = startJob(ctx, book, titleOf(ctx, book), plan, true);
  await mine.ended;
  return mine.progress;
}

async function runJob(ctx: AppContext, mine: Job, { todo, into, t, dict }: Plan, signal: AbortSignal): Promise<void> {
  const sleep = mine.quiet ? () => {} : keepAwake();
  const missed: string[] = [];
  try {
    const lexicon = await lexiconOf(ctx, mine.bookId, signal);
    await translateAhead(todo, t, {
      bookId: mine.bookId, to: into, signal,
      terms: isChinese() ? (text) => translationTerms(text, lexicon, dict, { tagged: true }) : undefined,
      onProgress: (p) => { mine.progress = p; tell(); },
      onMissed: ({ key }) => { missed.push(key); },
    });
  } catch (e) {
    mine.progress = { ...mine.progress, state: 'failed', reason: e instanceof Error ? e.message : tt('Translation failed.') };
    tell();
  } finally {
    sleep();
    endedAhead(mine.bookId, { failed: mine.progress.state === 'failed', usedUp: mine.progress.state === 'failed' && usedUp(t, mine.progress.reason), missed });
    if (!mine.quiet) lookSoon();
    // With the dialog closed, the end is said in a line at the foot of the page: for a minute when it stopped early, and again
    // in the book's dialog, so nobody boards a plane thinking that it is done.
    const { state } = mine.progress;
    if (!mine.quiet && !watchers.size && state !== 'stopped') ctx.toast(endingOf(mine), { ms: state === 'failed' ? 60_000 : 9000 });
  }
}

/**
 * How many of `todo` a day's free allowance covers, roughly, or null when it covers them all. A reader's share (cloud/src/worker.ts
 * TRANSLATE_SHARE_NEURONS) was measured at about 17,000 characters of Chinese; a language written with spaces takes about a third
 * as much a character.
 */
export function aDayCovers(todo: readonly Unit[], spaced: boolean): number | null {
  let left = spaced ? 50_000 : 17_000;
  let n = 0;
  while (n < todo.length && todo[n].text.length <= left) left -= todo[n++].text.length;
  if (n === todo.length) return null;
  return n < 20 ? Math.max(1, n) : Math.round(n / 10) * 10;
}

/** The choices of how far ahead: the chapters from the reading place, no more than the book has. */
export function spans(chapterCount: number, at: number): { count: number; label: string }[] {
  const left = Math.max(1, chapterCount - at);
  const out = [1, 3, 5, 10, 20, 40].filter((n) => n < left).map((n) => ({ count: n, label: n === 1 ? tt('This chapter') : ttn(n, 'The next {n} chapter', 'The next {n} chapters') }));
  return [...out, { count: left, label: at > 0 ? tt('To the end of the book') : tt('The whole book') }];
}

export async function openTranslateAhead(ctx: AppContext, book: BookMeta, title = titleOf(ctx, book)): Promise<void> {
  const place = await ctx.store.progress.get(book.id).catch(() => undefined);
  const at = Math.min(Math.max(place?.chapter ?? 0, 0), Math.max(0, book.chapterCount - 1));
  const choices = spans(book.chapterCount, at);
  let alive = true;
  let update = () => {};
  let offWatch = () => {};
  await showModal<void>(tt('Save translations'), () => {
    const select = h('select.select.lib-ahead-span', { 'aria-label': tt('How far ahead') }, choices.map((c) => h('option', { value: String(c.count) }, c.label))) as HTMLSelectElement;
    const last = choices[choices.length - 1].count;
    const kept = keptAhead(book.id);
    select.value = String((choices.find((c) => (kept ? c.count === kept.n : c.count >= 5)))?.count ?? last);
    const keep = h('input.set-switch-input', { type: 'checkbox', role: 'switch', 'aria-label': tt('Keep going as I read'), 'aria-describedby': 'lib-ahead-help' }) as HTMLInputElement;
    const help = h('span.lib-ahead-help', { id: 'lib-ahead-help' });
    const line = h('p.lib-ahead-line', { role: 'status', 'aria-live': 'polite' });
    const fill = h('div.lib-bar-fill');
    const bar = h('div.lib-bar.lib-ahead-bar', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': tt('Progress'), hidden: true }, fill);
    const go = h('button.btn.btn-primary', { type: 'button', disabled: true }) as HTMLButtonElement;
    const stop = h('button.btn', { type: 'button', hidden: true, onclick: () => { stoppedAhead(); job?.stop(); } }, icon('stop'), tt('Stop')) as HTMLButtonElement;
    go.append(icon('download'), tt('Save'));
    let ready: Plan | null = null;
    let asked = 0;
    /** The translator there is now, and the one the reader has been told of: only that one may cost them anything by itself. */
    let now: TranslatorId | undefined;
    let told: TranslatorId | undefined;
    const showKeep = () => {
      const on = keptAhead(book.id);
      keep.checked = !!on;
      const paused = !!on && now === 'claude' && on.by !== 'claude';
      if (paused) told = now;
      help.textContent = paused ? tt('Paused: it would use Claude now, which is paid for by use. To allow that, turn this off and on again.')
        : tt('As you read on, LinguPengu saves the next chapters by itself whenever it has a connection.');
    };

    /** What there is to do, after `said`: how the last job ended. */
    const plan = async (said = '') => {
      const mine = ++asked;
      ready = null;
      go.disabled = true;
      line.textContent = tt('Checking…');
      try {
        const dict = await ctx.dict();
        const [{ todo, saved, into }, t] = await Promise.all([planAhead(ctx, book, at, at + Number(select.value), dict), pickAhead(ctx.settings.get(), dict)]);
        const can = await canSave(t);
        if (!alive || mine !== asked) return;
        now = can ? t.id : undefined;
        showKeep();
        const say = (...parts: string[]) => { line.textContent = [said, ...parts].filter(Boolean).join(' '); };
        const have = saved ? ttn(saved, '{n} is saved already.', '{n} are saved already.') : '';
        if (!todo.length) { say(saved ? tt('Everything here is saved on this device.') : tt('There is nothing to translate here.')); return; }
        if (!can) {
          // A job that has just failed has said why. Used up for today is not a matter of connecting or signing in.
          say(said && job?.progress.state === 'failed' ? '' : aheadUsedUp() ?? tt('No sentence translator can be reached now. Connect to the internet and sign in, then try again.'), have);
          return;
        }
        const covers = t.id === 'account' ? aDayCovers(todo, language().spaced) : null;
        say(ttn(todo.length, '{n} paragraph to translate, with {provider}.', '{n} paragraphs to translate, with {provider}.', { provider: t.label }), have,
          t.id === 'claude' ? tt('Claude is paid for by use, on the key it runs on.')
            : t.id !== 'account' ? ''
            : covers ? tt('A day’s free allowance covers about {n} of these paragraphs. What is done is kept, and you can go on the next day.', { n: num(covers) })
            : tt('It has a free allowance each day: if that runs out, what is done is kept, and you can go on tomorrow.'));
        ready = { todo, into, t, dict };
        told = t.id;
        go.disabled = false;
      } catch (e) {
        if (alive && mine === asked) line.textContent = e instanceof Error ? e.message : tt('Translation failed.');
      }
    };

    update = () => {
      const running = job?.progress.state === 'running' ? job : null;
      select.disabled = !!running;
      stop.hidden = !running;
      go.hidden = !!running;
      bar.hidden = !running;
      if (!running) return;
      const p = running.progress;
      const share = p.total ? Math.round(((p.done + p.missed) / p.total) * 100) : 0;
      fill.style.width = `${share}%`;
      bar.setAttribute('aria-valuenow', String(share));
      const counts = { done: num(p.done), total: num(p.total) };
      line.textContent = running.bookId !== book.id ? tt('“{title}” is being translated now: {done} of {total} paragraphs. This book can go next.', { title: running.title, ...counts })
        : p.waiting ? tt('Waiting for the connection. {done} of {total} paragraphs are saved, and it goes on by itself.', counts)
        : tt('Saved {done} of {total} paragraphs. You can close this and go on reading, but keep LinguPengu open.', counts);
    };
    let was = job?.progress.state;
    /** What happened, then what is left to do. */
    const conclude = (j: Job) => {
      j.told = true;
      void plan(j.bookId === book.id ? ending(j.progress) : endingOf(j));
    };
    const watch = () => {
      update();
      if (was === 'running' && job && job.progress.state !== 'running') conclude(job);
      was = job?.progress.state;
    };
    watchers.add(watch);
    offWatch = () => { watchers.delete(watch); };
    const chosen = () => (Number(select.value) === last ? 0 : Number(select.value));
    select.addEventListener('change', () => { if (keep.checked) setAhead(book.id, { n: chosen() }); void plan(); });
    keep.addEventListener('change', () => {
      if (keep.checked) setAhead(book.id, { n: chosen(), by: told });
      else {
        forgetAhead(book.id);
        stopQuiet(book.id);
      }
      showKeep();
    });
    showKeep();
    go.addEventListener('click', () => {
      if (!ready || job?.progress.state === 'running') return;
      was = 'running';
      pressedSave(book.id);
      showKeep();
      startJob(ctx, book, title, ready);
    });
    if (job?.progress.state === 'running') {
      // Nothing is planned while it runs, so the translator there is now is the one that runs: turned on, the switch says of Claude
      // what it says of it at any other time.
      now = job.by;
      showKeep();
      update();
    } else if (job?.progress.state === 'failed' && job.bookId === book.id && !job.told) conclude(job);
    else void plan();
    return {
      body: h('div.lib-ahead', null,
        h('p.lib-dlg-text', null, tt('Translates “{title}” ahead of time and keeps it on this device, so you can read whole paragraphs and sentences in translation with no connection, on a plane for example.', { title })),
        h('label.lib-dlg-field', null, h('span', null, tt('How far ahead')), select),
        h('label.lib-ahead-keep', null, h('span', null, h('b', null, tt('Keep going as I read')), help),
          h('span.set-switch', null, keep, h('span.set-switch-track', null, h('span.set-switch-thumb')))),
        line, bar),
      footer: [stop, go],
    };
  });
  alive = false;
  offWatch();
  lookSoon();
}
