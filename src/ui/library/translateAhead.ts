// "Save translations" (a book's menu): translates chapters ahead of time and keeps every paragraph on the device
// (core/savedTranslations.ts), so sentences and paragraphs have a translation with no connection: on an iPad on a plane there is
// no other way, since iPadOS has no on-device translator.
//
// The paragraphs are the reader's own (chapter.ts paragraphsOf), so what is saved here is what its Translate button looks for, and
// their sentences are split as the word card splits them (core/text.ts splitSentences), so "Translate sentence" finds its own. A
// request holds the sentences of several short paragraphs, numbered (translate/meanings.ts numbered), which costs a third as much
// as one at a time; a paragraph whose answer did not keep its sentences apart is asked again whole. One book at a time, in the
// background: the dialog can be closed and opened again, and what is done is kept if it stops halfway. The books Save was pressed
// for wait in a queue (keepAhead.ts), so what is left goes on by itself the next day, and the next book after it. With "Keep going
// as I read" the app runs the same job by itself, saying nothing.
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
import { bookLock, endedAhead, inQueue, JOB_LOCK, keptAhead, lookSoon, onQueue, pressedSave, queued, queueFirst, queueLast, setAhead, stoppedAhead, switchOff, unqueue } from './keepAhead';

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
  /** It failed because the device has no room for more. */
  full?: boolean;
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
      p.full = true;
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
  /** Nobody pressed Save for it just now: "Keep going as I read", or a book whose turn in the queue has come. */
  own: boolean;
  /** The translator that does it. */
  by: TranslatorId;
  /** Paragraphs that were refused before, and are not asked for again. */
  passed: number;
}
let job: Job | null = null;
const watchers = new Set<() => void>();
const tell = () => { for (const w of [...watchers]) w(); };
onQueue(tell);
/** The last failure told with no dialog open: one that comes back every ten minutes is told once. */
let toldFailure = '';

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
const missedOf = (n: number): string => ttn(n, 'Done, but {n} paragraph could not be translated.', 'Done, but {n} paragraphs could not be translated.');
const ending = ({ progress: p, passed }: Job): string => (p.state === 'failed' ? tt('It stopped: {reason}', { reason: p.reason ?? '' })
  : p.state === 'stopped' ? tt('Stopped. What was done is kept.')
  : p.missed + passed ? missedOf(p.missed + passed) : '');
/** The same anywhere else, where the book has to be named. */
const endingOf = (j: Job): string => {
  const { title, progress: p } = j;
  if (p.state === 'failed') return tt('Saving translations of “{title}” stopped: {reason}', { title, reason: p.reason ?? '' });
  return p.state === 'done' && !p.missed && !j.passed ? tt('The translations of “{title}” are saved on this device.', { title })
    : tt('“{title}”: {reason}', { title, reason: ending(j) });
};
/** A book leaves the queue with nothing left but paragraphs that were refused. */
export const tellMissed = (ctx: AppContext, book: BookMeta, n: number): void => {
  if (!watchers.size) ctx.toast(tt('“{title}”: {reason}', { title: titleOf(ctx, book), reason: missedOf(n) }), { ms: 9000 });
};

/** What is said of a book in the queue. */
const LATER = ttm('It goes on by itself later, while LinguPengu is open and online.');

/** What a plan made in the dialog comes to: the paragraphs, the language they are to be in, and the translator. */
interface Plan { todo: Unit[]; into: string; t: Translator; dict: Dictionary; /** See Job. */ passed?: number }

function startJob(ctx: AppContext, book: BookMeta, title: string, plan: Plan, { quiet = false, own = quiet }: { quiet?: boolean; own?: boolean } = {}): Job {
  const ctl = new AbortController();
  const mine: Job = { bookId: book.id, title, progress: { state: 'running', done: 0, total: plan.todo.length, missed: 0 }, stop: () => ctl.abort(), ended: Promise.resolve(), told: false, quiet, own, by: plan.t.id, passed: plan.passed ?? 0 };
  job = mine;
  tell();
  const work = () => runJob(ctx, mine, plan, ctl.signal);
  const run = () => (navigator.locks ? navigator.locks.request(bookLock(book.id), { ifAvailable: true }, work).then(() => {}) : work());
  // Held while the reader's own job runs, so that another tab does not start on the same book by itself (keepAhead.ts, which
  // holds it for the app's own). It is never waited for: the reader asked.
  mine.ended = own || !navigator.locks ? run() : navigator.locks.request(JOB_LOCK, { mode: 'shared', ifAvailable: true }, run).then(() => {});
  return mine;
}

/** The job that runs now. */
const runs = (): Job | null => (job?.progress.state === 'running' ? job : null);
export const aheadRuns = (): boolean => runs() !== null;
/** Whether the app may start a job nobody pressed Save for: none runs, and no dialog is open, where the reader is choosing. */
export const freeForAhead = (): boolean => !aheadRuns() && !watchers.size;

/** Ends a job the app started: the translator it was started with is not the reader's any more. */
export const stopOwn = (): void => { if (job?.own) job.stop(); };

/** A book's title in the script the reader chose. */
function titleOf(ctx: AppContext, book: BookMeta): string {
  const dict = ctx.dictSync();
  return dict ? inScript(book.title, ctx.settings.get().script, dict, book.script) : book.title;
}

/** The app's own job ("Keep going as I read"), and how it ended. */
export async function saveQuietly(ctx: AppContext, { book, plan }: { book: BookMeta; plan: Plan }): Promise<AheadProgress> {
  const mine = startJob(ctx, book, titleOf(ctx, book), plan, { quiet: true });
  await mine.ended;
  return mine.progress;
}
/** A book whose turn in the queue has come: like one Save was just pressed for. */
export async function saveQueued(ctx: AppContext, { book, plan }: { book: BookMeta; plan: Plan }): Promise<AheadProgress> {
  const mine = startJob(ctx, book, titleOf(ctx, book), plan, { own: true });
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
    endedAhead(mine.bookId, { failed: mine.progress.state === 'failed', full: mine.progress.full, usedUp: mine.progress.state === 'failed' && usedUp(t, mine.progress.reason), missed });
    if (!mine.quiet && mine.progress.state === 'done') unqueue(mine.bookId);
    if (!mine.quiet) lookSoon();
    // With the dialog closed, the end is said in a line at the foot of the page: for a minute when it stopped early, and again
    // in the book's dialog, so nobody boards a plane thinking that it is done.
    const { state } = mine.progress;
    if (!mine.quiet && !watchers.size && state !== 'stopped') {
      const text = state === 'failed' && inQueue(mine.bookId) ? `${endingOf(mine)} ${tt(LATER)}` : endingOf(mine);
      if (!mine.own || state !== 'failed' || text !== toldFailure) ctx.toast(text, { ms: state === 'failed' ? 60_000 : 9000 });
      toldFailure = state === 'failed' ? text : '';
    }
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
    const has = inQueue(book.id);
    // What the book is in the queue for; else what is kept ahead; else a few chapters.
    select.value = String((choices.find((c) => (has ? has.to > 0 && c.count >= has.to - at : kept ? c.count === kept.n : c.count >= 5)))?.count ?? last);
    const keep = h('input.set-switch-input', { type: 'checkbox', role: 'switch', 'aria-label': tt('Keep going as I read'), 'aria-describedby': 'lib-ahead-help' }) as HTMLInputElement;
    const help = h('span.lib-ahead-help', { id: 'lib-ahead-help' });
    const line = h('p.lib-ahead-line', { role: 'status', 'aria-live': 'polite' });
    const fill = h('div.lib-bar-fill');
    const bar = h('div.lib-bar.lib-ahead-bar', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': tt('Progress'), hidden: true }, fill);
    const go = h('button.btn.btn-primary', { type: 'button', disabled: true }) as HTMLButtonElement;
    const stop = h('button.btn', { type: 'button', hidden: true, onclick: () => takeOut(book.id) }, icon('stop'), tt('Stop')) as HTMLButtonElement;
    const list = h('ol.lib-ahead-queue', { 'aria-label': tt('Queue') });
    const queue = h('div', { hidden: true }, h('h3.lib-ahead-head', { 'aria-hidden': 'true' }, tt('Queue')), list);
    /** What Save would do now. `can`: a translator is in reach, so that it can start at once. */
    let ready: (Plan & { can: boolean }) | null = null;
    let asked = 0;
    let planning = false;
    /** The book has a turn that will come: not one that was put in the queue without Claude, where Claude would do it now. */
    const waits = (by?: TranslatorId): boolean => { const q = inQueue(book.id); return !!q && (by !== 'claude' || q.by === 'claude'); };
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
      planning = true;
      ready = null;
      go.disabled = true;
      line.textContent = tt('Checking…');
      try {
        const dict = await ctx.dict();
        const [{ todo, saved, into }, t] = await Promise.all([planAhead(ctx, book, at, at + Number(select.value), dict), pickAhead(ctx.settings.get(), dict)]);
        const can = await canSave(t);
        // Its turn may have come meanwhile: then the line says how far it is.
        if (!alive || mine !== asked || runs()?.bookId === book.id) return;
        now = can ? t.id : undefined;
        showKeep();
        const say = (...parts: string[]) => {
          line.textContent = [said, ...parts, ...(todo.length && waits(t.id) ? [tt('In the queue.'), tt(LATER)] : [])].filter(Boolean).join(' ');
        };
        const have = saved ? ttn(saved, '{n} is saved already.', '{n} are saved already.') : '';
        if (!todo.length) { say(saved ? tt('Everything here is saved on this device.') : tt('There is nothing to translate here.')); return; }
        const cost = t.id === 'claude' ? tt('Claude is paid for by use, on the key it runs on.') : '';
        if (can) {
          const covers = t.id === 'account' ? aDayCovers(todo, language().spaced) : null;
          say(ttn(todo.length, '{n} paragraph to translate, with {provider}.', '{n} paragraphs to translate, with {provider}.', { provider: t.label }), have,
            cost || (t.id !== 'account' || inQueue(book.id) ? ''
              : covers ? tt('A day’s free allowance covers about {n} of these paragraphs. What is done is kept, and the rest goes on by itself the next day, while LinguPengu is open.', { n: num(covers) })
              : tt('It has a free allowance each day: if that runs out, what is done is kept, and the rest goes on by itself the next day, while LinguPengu is open.')));
        } else {
          // A job that has just failed has said why. Used up for today is not a matter of connecting or signing in.
          say(said && job?.progress.state === 'failed' ? '' : aheadUsedUp() ?? tt('No sentence translator can be reached now. Connect to the internet and sign in, then try again.'), have, cost);
        }
        ready = { todo, into, t, dict, can };
        told = t.id;
        update();
      } catch (e) {
        if (alive && mine === asked) line.textContent = e instanceof Error ? e.message : tt('Translation failed.');
      } finally { if (mine === asked) planning = false; }
    };

    /** Takes a book out of the queue, and ends its job if it is the one that runs. */
    const takeOut = (id: string) => {
      const running = runs()?.bookId === id;
      if (running) stoppedAhead();
      unqueue(id);
      if (running) job?.stop();
    };
    let drawn = '';
    /** The books in the queue, the one that runs first; not when that is this one, alone: the bar and Stop say it. */
    const drawQueue = async () => {
      const running = runs();
      const ids = [...new Set([...(running ? [running.bookId] : []), ...queued().map((q) => q.id)])];
      queue.hidden = !ids.length || (running?.bookId === book.id && ids.length === 1);
      const count = () => {
        const at = runs();
        const el = at && list.querySelector('.lib-ahead-count');
        if (el) el.textContent = tt('{done} of {total} paragraphs', { done: num(at.progress.done), total: num(at.progress.total) });
      };
      const sign = [running?.bookId, ...ids].join('|');
      if (sign === drawn) { count(); return; }
      drawn = sign;
      const books = await Promise.all(ids.map((id) => ctx.store.books.get(id)));
      if (!alive || sign !== drawn) return;
      const focused = [...list.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement);
      list.replaceChildren(...books.flatMap((b, i) => {
        if (!b) return [];
        const name = b.id === book.id ? title : titleOf(ctx, b);
        return [h('li', b.id === book.id ? { 'aria-current': 'true' } : null,
          h('span.lib-ahead-title', { lang: isChinese() && ctx.settings.get().script === 'traditional' ? 'zh-Hant' : language().tag }, name),
          ids[i] === running?.bookId ? h('span.lib-ahead-count') : null,
          h('button.icon-btn', { type: 'button', 'aria-label': tt('Take “{title}” out of the queue', { title: name }), onclick: () => takeOut(b.id) }, icon('close')))];
      }));
      count();
      // The row under the finger went: the next one, or the choice above.
      if (focused >= 0) ([...list.querySelectorAll('button')][focused] ?? select).focus();
    };

    update = () => {
      const other = runs();
      const running = other?.bookId === book.id ? other : null;
      void drawQueue();
      select.disabled = !!running;
      stop.hidden = !running;
      // With another book at work, or nothing to translate with now, it takes its turn; and there is nothing to press once it has one.
      const later = !!other || ready?.can === false;
      go.hidden = !!running || (later && waits(ready?.t.id));
      go.disabled = !ready;
      const label = later ? tt('Add to queue') : tt('Save');
      if (go.textContent !== label) go.replaceChildren(icon(later ? 'plus' : 'download'), label);
      bar.hidden = !running;
      if (!running) return;
      const p = running.progress;
      const share = p.total ? Math.round(((p.done + p.missed) / p.total) * 100) : 0;
      fill.style.width = `${share}%`;
      bar.setAttribute('aria-valuenow', String(share));
      const counts = { done: num(p.done), total: num(p.total) };
      line.textContent = p.waiting ? tt('Waiting for the connection. {done} of {total} paragraphs are saved, and it goes on by itself.', counts)
        : tt('Saved {done} of {total} paragraphs. You can close this and go on reading, but keep LinguPengu open.', counts);
    };
    let was = job?.progress.state;
    /** What happened, then what is left to do. */
    const conclude = (j: Job) => {
      j.told = true;
      void plan(j.bookId === book.id ? ending(j) : endingOf(j));
    };
    let turn = JSON.stringify(inQueue(book.id));
    const watch = () => {
      const now = JSON.stringify(inQueue(book.id));
      const other = now !== turn;
      turn = now;
      if (runs()?.bookId === book.id) { asked++; planning = false; }
      update();
      if (was === 'running' && job && job.progress.state !== 'running') conclude(job);
      // Its place in the queue is part of what the line says.
      else if (other && !planning && runs()?.bookId !== book.id) void plan();
      was = job?.progress.state;
    };
    watchers.add(watch);
    offWatch = () => { watchers.delete(watch); };
    const chosen = () => (Number(select.value) === last ? 0 : Number(select.value));
    const entry = (by?: TranslatorId) => ({ id: book.id, from: at, to: chosen() && at + chosen(), by });
    select.addEventListener('change', () => {
      if (keep.checked) setAhead(book.id, { n: chosen() });
      const q = inQueue(book.id);
      planning = false;
      if (q) queueLast(entry(q.by));
      if (!planning) void plan();
    });
    keep.addEventListener('change', () => {
      if (keep.checked) setAhead(book.id, { n: chosen(), by: told });
      else {
        switchOff(book.id);
        if (job?.quiet && job.bookId === book.id) job.stop();
      }
      showKeep();
    });
    showKeep();
    go.addEventListener('click', () => {
      if (!ready || runs()?.bookId === book.id) return;
      if (aheadRuns() || !ready.can) {
        queueLast(entry(ready.t.id));
        if (!planning) void plan();
        select.focus();
        return;
      }
      const { t } = ready;
      pressedSave(book.id);
      showKeep();
      startJob(ctx, book, title, ready);
      queueFirst(entry(t.id));
    });
    update();
    if (runs()?.bookId === book.id) {
      // Nothing is planned while it runs, so the translator there is now is the one that runs: turned on, the switch says of Claude
      // what it says of it at any other time.
      now = job!.by;
      showKeep();
    } else if (job?.progress.state === 'failed' && job.bookId === book.id && !job.told) conclude(job);
    else void plan();
    return {
      body: h('div.lib-ahead', null,
        h('p.lib-dlg-text', null, tt('Translates “{title}” ahead of time and keeps it on this device, so you can read whole paragraphs and sentences in translation with no connection, on a plane for example.', { title })),
        h('label.lib-dlg-field', null, h('span', null, tt('How far ahead')), select),
        h('label.lib-ahead-keep', null, h('span', null, h('b', null, tt('Keep going as I read')), help),
          h('span.set-switch', null, keep, h('span.set-switch-track', null, h('span.set-switch-thumb')))),
        line, bar, queue),
      footer: [stop, go],
    };
  });
  alive = false;
  offWatch();
  lookSoon();
}
