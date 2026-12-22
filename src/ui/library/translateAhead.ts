// "Save translations" (a book's menu): translates chapters ahead of time and keeps every paragraph on the device
// (core/savedTranslations.ts), so sentences and paragraphs have a translation with no connection: on an iPad on a plane there is
// no other way, since iPadOS has no on-device translator.
//
// The paragraphs are the reader's own (chapter.ts paragraphsOf), so what is saved here is what its Translate button looks for, and
// their sentences are split as the word card splits them (core/text.ts splitSentences), so "Translate sentence" finds its own. A
// request holds the sentences of several short paragraphs, numbered (translate/meanings.ts numbered), which costs a third as much
// as one at a time; a paragraph whose answer did not keep its sentences apart is asked again whole. One book at a time, in the
// background: the dialog can be closed and opened again, and what is done is kept if it stops halfway.
import type { AppContext, BookMeta, Dictionary, Lexicon, Translator, TranslatorId } from '../../types';
import { saveTranslations, savedAmong, translationKey, type SavedTranslation } from '../../core/savedTranslations';
import { keepAwake } from '../../core/keepAwake';
import { isDetecting, loadLexicon } from '../../core/lexicon';
import { splitSentences } from '../../core/text';
import { isChinese, langId } from '../../lang/active';
import type { LangId } from '../../lang/types';
import { pickTranslator, translateTarget } from '../../translate';
import { batches, numbered, unnumbered } from '../../translate/meanings';
import { ACCOUNT_TEXT, type TranslationNote } from '../../translate/prompt';
import { DEFAULT_TARGET } from '../../translate/targets';
import { num, tt, ttn } from '../../i18n';
import { h } from '../dom';
import { icon } from '../icons';
import { translationTerms } from '../popup/translation';
import { paragraphsOf } from '../reader/chapter';
import { inScript } from '../reader/shown';
import { showModal } from './dialogs';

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
/** So many requests failing one after another means the connection or the service is gone, not one odd paragraph. */
const GIVE_UP = 3;

export interface AheadProgress {
  state: 'running' | 'done' | 'stopped' | 'failed';
  done: number;
  total: number;
  /** Paragraphs no answer could be had for. */
  missed: number;
  /** Why it failed, in words for the reader. */
  reason?: string;
}

/** The paragraphs of chapters `from` to `to` (not included) that have no translation kept, and how many have. */
export async function planAhead(ctx: AppContext, book: BookMeta, from: number, to: number, dict: Dictionary): Promise<{ todo: Unit[]; saved: number }> {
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
  return { todo: [...units.values()].filter((u) => !have.has(u.key)), saved: have.size };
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

/**
 * Translates `todo` and keeps each paragraph as it comes. Stops at `signal`, when the translator says it is used up or out of
 * reach, when the device is out of room, or after three requests in a row with no answer; what was done stays.
 */
export async function translateAhead(todo: readonly Unit[], t: Translator, opts: {
  bookId: string; to: string; signal: AbortSignal; onProgress: (p: AheadProgress) => void; terms?: (text: string) => ReturnType<typeof translationTerms>;
}): Promise<AheadProgress> {
  const { chars, atOnce } = GROUP[t.id];
  const groups = groupUnits(todo, chars);
  const between = UNSPACED.test(opts.to) ? '' : ' ';
  const p: AheadProgress = { state: 'running', done: 0, total: todo.length, missed: 0 };
  let failures = 0;
  let next = 0;
  const lang = isChinese() ? {} : { lang: langId() as Exclude<LangId, 'zh'> };
  const target = opts.to === DEFAULT_TARGET ? {} : { to: opts.to };
  const ask = async (text: string): Promise<{ text: string; note: TranslationNote | null }> => {
    let note: TranslationNote | null = null;
    let other = false;
    const answer = await t.translate({ text, context: text, mode: 'translate', terms: opts.terms?.(text), ...lang, ...target },
      { signal: opts.signal, onNote: (n) => { note = n; }, onInto: (code) => { other = code !== opts.to; } });
    // A server from before the choice of language answers in English: nothing worth keeping, and it will not change its mind.
    if (other) throw Object.assign(new Error(tt('The server that translates needs an update to translate into your language.')), { final: true });
    if (!answer.trim() || / …$/.test(answer)) throw new Error(tt('Translation failed.'));
    return { text: answer.trim(), note };
  };
  /** Keeps each paragraph (`parts`: its sentences' translations, or its one whole) and, when there are several, each sentence. */
  const keep = async (rows: { unit: Unit; parts: string[]; note: TranslationNote | null }[]) => {
    const at = Date.now();
    const row = (key: string, text: string, note: TranslationNote | null): SavedTranslation => ({ key, text, by: t.id, at, book: opts.bookId, ...(note ? { unverified: note.detail } : {}) });
    try {
      await saveTranslations(rows.flatMap(({ unit, parts, note }) => [row(unit.key, parts.join(between), note),
        ...(parts.length > 1 ? parts.map((text, i) => row(unit.sentences[i].key, text, note)) : [])]));
    } catch {
      throw Object.assign(new Error(tt('Not enough storage space on this device to save that. Free up space or delete a book, then try again.')), { final: true });
    }
    p.done += rows.length;
    opts.onProgress({ ...p });
  };
  const stop = (state: 'failed' | 'stopped', reason?: string) => { if (p.state === 'running') { p.state = state; p.reason = reason; } };
  /** Sentences translated apart, in as many requests as they need; null when an answer ran them together. */
  const askLines = async (lines: string[]): Promise<{ parts: string[]; note: TranslationNote | null } | null> => {
    const parts: string[] = [];
    let note: TranslationNote | null = null;
    for (const run of batches(lines, chars)) {
      const got = await ask(run.length > 1 ? numbered(run) : run[0]);
      const apart = run.length > 1 ? unnumbered(got.text, run.length) : [got.text];
      failures = 0;
      if (!apart) return null;
      parts.push(...apart);
      note ??= got.note;
    }
    return { parts, note };
  };
  /** One run of paragraphs. `whole`: a paragraph asked as it stands, its sentences not told apart. */
  const one = async (group: Unit[], whole = !chars): Promise<void> => {
    try {
      const got = whole ? await ask(group[0].text).then((a) => ({ parts: [a.text], note: a.note })) : await askLines(group.flatMap(linesOf));
      failures = 0;
      if (got) {
        let from = 0;
        // A note about the whole run may be about any paragraph of it, so each of them carries it.
        await keep(group.map((unit) => ({ unit, parts: whole ? got.parts : got.parts.slice(from, from += linesOf(unit).length), note: got.note })));
        return;
      }
    } catch (e) {
      if (opts.signal.aborted) { stop('stopped'); return; }
      const reason = e instanceof Error ? e.message : tt('Translation failed.');
      if ((e as { final?: boolean }).final || ++failures >= GIVE_UP || await t.availability().catch(() => 'no') !== 'yes') { stop('failed', reason); return; }
      if (group.length === 1 && (whole || !group[0].sentences.length)) { p.missed++; opts.onProgress({ ...p }); return; }
    }
    // The run came back mixed up (or was too long to answer): each paragraph by itself, then whole.
    for (const unit of group) {
      if (p.state !== 'running' || opts.signal.aborted) return;
      await one([unit], group.length === 1);
    }
  };
  const work = async () => {
    while (next < groups.length && p.state === 'running') {
      if (opts.signal.aborted) { stop('stopped'); break; }
      await one(groups[next++]);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, work));
  if (opts.signal.aborted) stop('stopped');
  if (p.state === 'running') p.state = 'done';
  opts.onProgress({ ...p });
  return p;
}

// ------------------------------------------------------------------ the one job, and its dialog ---

interface Job { bookId: string; title: string; by: string; progress: AheadProgress; stop: () => void }
let job: Job | null = null;
const watchers = new Set<() => void>();
const tell = () => { for (const w of [...watchers]) w(); };

/** The book's names, once they have been found: a name keeps one spelling through the book. Waits for a first scan 20 s at most. */
async function lexiconOf(ctx: AppContext, bookId: string): Promise<Lexicon | undefined> {
  try {
    let ready: (lex: Lexicon) => void = () => {};
    const found = new Promise<Lexicon>((r) => { ready = r; });
    const now = await loadLexicon(ctx, bookId, (lex) => ready(lex));
    if (!isDetecting(bookId)) return now;
    return await Promise.race([found, new Promise<Lexicon>((r) => setTimeout(() => r(now), 20_000))]);
  } catch { return undefined; }
}

async function startJob(ctx: AppContext, book: BookMeta, title: string, todo: Unit[], t: Translator, dict: Dictionary): Promise<void> {
  const ctl = new AbortController();
  const mine: Job = { bookId: book.id, title, by: t.label, progress: { state: 'running', done: 0, total: todo.length, missed: 0 }, stop: () => ctl.abort() };
  job = mine;
  tell();
  const sleep = keepAwake();
  try {
    const lexicon = await lexiconOf(ctx, book.id);
    await translateAhead(todo, t, {
      bookId: book.id, to: translateTarget(ctx.settings.get()), signal: ctl.signal,
      terms: isChinese() ? (text) => translationTerms(text, lexicon, dict, { tagged: true }) : undefined,
      onProgress: (p) => { mine.progress = p; tell(); },
    });
  } catch (e) {
    mine.progress = { ...mine.progress, state: 'failed', reason: e instanceof Error ? e.message : tt('Translation failed.') };
    tell();
  } finally {
    sleep();
    // With the dialog closed, the end is said in a line at the foot of the page.
    if (!watchers.size && mine.progress.state !== 'stopped') {
      const p = mine.progress;
      ctx.toast(p.state === 'done' ? tt('The translations of “{title}” are saved on this device.', { title }) : tt('Saving translations of “{title}” stopped: {reason}', { title, reason: p.reason ?? '' }), { ms: 9000 });
    }
  }
}

/** The choices of how far ahead: the chapters from the reading place, no more than the book has. */
export function spans(chapterCount: number, at: number): { count: number; label: string }[] {
  const left = Math.max(1, chapterCount - at);
  const out = [1, 3, 5, 10, 20, 40].filter((n) => n < left).map((n) => ({ count: n, label: n === 1 ? tt('This chapter') : ttn(n, 'The next {n} chapter', 'The next {n} chapters') }));
  return [...out, { count: left, label: at > 0 ? tt('To the end of the book') : tt('The whole book') }];
}

export async function openTranslateAhead(ctx: AppContext, book: BookMeta, title: string): Promise<void> {
  const place = await ctx.store.progress.get(book.id).catch(() => undefined);
  const at = Math.min(Math.max(place?.chapter ?? 0, 0), Math.max(0, book.chapterCount - 1));
  const choices = spans(book.chapterCount, at);
  let alive = true;
  let update = () => {};
  let offWatch = () => {};
  await showModal<void>(tt('Save translations'), () => {
    const select = h('select.select.lib-ahead-span', { 'aria-label': tt('How far ahead') }, choices.map((c) => h('option', { value: String(c.count) }, c.label))) as HTMLSelectElement;
    select.value = String((choices.find((c) => c.count >= 5) ?? choices[choices.length - 1]).count);
    const line = h('p.lib-ahead-line', { role: 'status', 'aria-live': 'polite' });
    const fill = h('div.lib-bar-fill');
    const bar = h('div.lib-bar.lib-ahead-bar', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': tt('Progress'), hidden: true }, fill);
    const go = h('button.btn.btn-primary', { type: 'button', disabled: true }) as HTMLButtonElement;
    const stop = h('button.btn', { type: 'button', hidden: true, onclick: () => job?.stop() }, icon('stop'), tt('Stop')) as HTMLButtonElement;
    go.append(icon('download'), tt('Save'));
    let ready: { todo: Unit[]; t: Translator; dict: Dictionary } | null = null;
    let asked = 0;

    const plan = async () => {
      const mine = ++asked;
      ready = null;
      go.disabled = true;
      line.textContent = tt('Checking…');
      try {
        const dict = await ctx.dict();
        const [{ todo, saved }, t] = await Promise.all([planAhead(ctx, book, at, at + Number(select.value), dict), pickTranslator(ctx.settings.get(), dict)]);
        if (!alive || mine !== asked) return;
        const have = saved ? ` ${ttn(saved, '{n} is saved already.', '{n} are saved already.')}` : '';
        if (!todo.length) { line.textContent = saved ? tt('Everything here is saved on this device.') : tt('There is nothing to translate here.'); return; }
        if (t.id === 'gloss' || await t.availability().catch(() => 'no') !== 'yes') {
          line.textContent = tt('No sentence translator can be reached now. Connect to the internet and sign in, then try again.') + have;
          return;
        }
        if (!alive || mine !== asked) return;
        line.textContent = `${ttn(todo.length, '{n} paragraph to translate, with {provider}.', '{n} paragraphs to translate, with {provider}.', { provider: t.label })}${have}`
          + (t.id === 'account' ? ` ${tt('It has a free allowance each day: if that runs out, what is done is kept, and you can go on tomorrow.')}`
            : t.id === 'claude' ? ` ${tt('Claude is paid for by use, on the key it runs on.')}` : '');
        ready = { todo, t, dict };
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
      line.textContent = running.bookId === book.id
        ? tt('Saved {done} of {total} paragraphs. You can close this and go on reading, but keep LinguPengu open.', { done: num(p.done), total: num(p.total) })
        : tt('“{title}” is being translated now: {done} of {total} paragraphs. This book can go next.', { title: running.title, done: num(p.done), total: num(p.total) });
    };
    let was = job?.progress.state;
    const watch = () => {
      const p = job?.progress;
      update();
      // It has just ended: what happened, then what is left to do.
      if (was === 'running' && p && p.state !== 'running') {
        void plan().then(() => {
          if (!alive) return;
          const said = p.state === 'failed' ? tt('It stopped: {reason}', { reason: p.reason ?? '' })
            : p.state === 'stopped' ? tt('Stopped. What was done is kept.')
            : p.missed ? ttn(p.missed, 'Done, but {n} paragraph could not be translated.', 'Done, but {n} paragraphs could not be translated.') : '';
          if (said) line.textContent = `${said} ${line.textContent ?? ''}`.trim();
        });
      }
      was = p?.state;
    };
    watchers.add(watch);
    offWatch = () => { watchers.delete(watch); };
    select.addEventListener('change', () => void plan());
    go.addEventListener('click', () => {
      if (!ready || job?.progress.state === 'running') return;
      const { todo, t, dict } = ready;
      was = 'running';
      void startJob(ctx, book, title, todo, t, dict);
    });
    if (job?.progress.state === 'running') update(); else void plan();
    return {
      body: h('div.lib-ahead', null,
        h('p.lib-dlg-text', null, tt('Translates “{title}” ahead of time and keeps it on this device, so you can read whole paragraphs and sentences in translation with no connection, on a plane for example.', { title })),
        h('label.lib-dlg-field', null, h('span', null, tt('How far ahead')), select),
        line, bar),
      footer: [stop, go],
    };
  });
  alive = false;
  offWatch();
}
