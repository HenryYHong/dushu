// A quick flashcard run over words looked up while reading (a day, or the last week). It does not touch the spaced-repetition
// schedule of saved words: Again puts the word back at the end of this run, Got it moves on, and the star saves the word to
// the flashcards for real review. Keys: Space or Enter shows the answer (then means Got it), 1 Again, 2 Got it, S save, P say it.
// "Fill the gap" is the other way to practice the same words (gap.ts makes its questions): the word is missing from its sentence
// and is one of four choices. A wrong one comes back at the end of this run. Keys: 1 to 4 choose, then Space or Enter goes on.
import '../../styles/practice.css';
import type { AppContext, LookupRow } from '../../types';
import { clear, h } from '../dom';
import { icon } from '../icons';
import { itemFromLookupRow } from '../popup/saveWord';
import { speak } from '../../speech/tts';
import { goalMessage, startReadingClock } from '../../core/readingClock';
import { isChinese, langId } from '../../lang/active';
import { detectScript } from '../../core/text';
import { withNodes } from '../popup/defs';
import { contextEl, keptTranslation, pinyinEl, placeOf, scriptView, textAttrs } from './render';
import { popIcon } from './motion';
import { excerpt } from './model';
import { GAP_CHOICES, canAsk, gapQuestion, gapWord, otherWords, shuffle, type GapQuestion, type GapWord } from './gap';
import { practiceRows } from '../review/learning';
import { tt, ttn, ttx, uiLocale } from '../../i18n';

const nodes = (...list: (HTMLElement | null)[]): HTMLElement[] => list.filter((n): n is HTMLElement => n !== null);

/** The two ways to practice: flashcards, and filling the word into its sentence. The one used last opens next time. */
type Mode = 'cards' | 'gap';
const MODE_KEY = 'dushu.practice.mode';
const savedMode = (): Mode => {
  try { return localStorage.getItem(MODE_KEY) === 'gap' ? 'gap' : 'cards'; } catch { return 'cards'; }
};

/** How long "Fill the gap" waits for a dictionary that is still loading: it can ask without it, only with choices less alike. */
const DICT_WAIT_MS = 3000;

export function openPractice(ctx: AppContext, words: LookupRow[], title: string): void {
  const opener = document.activeElement as HTMLElement | null;
  let mode: Mode = 'cards';
  /** The words this run began with: all of them, or the missed ones of the last. */
  let run = words;
  let queue: LookupRow[] = [];
  let total = 0;
  let done = 0;
  let missed = new Set<string>();
  let shown = false;
  // Fill the gap: this run's words as it uses them, the reader's other words (null until they are read), the question on screen
  // and the choice made in it (-1 before one is).
  const gapWords = new Map<string, GapWord>();
  let others: GapWord[] | null = null;
  let question: GapQuestion | null = null;
  let chosen = -1;

  const progress = h('span.prc-progress.muted');
  const body = h('div.prc-body');
  const foot = h('div.prc-foot');
  const modeBtn = (m: Mode, label: string) => h('button.rd-seg-btn', { type: 'button', onclick: () => setMode(m, true) }, label);
  const modeBtns = { cards: modeBtn('cards', tt('Cards')), gap: modeBtn('gap', tt('Fill the gap')) };
  const modes = h('div.prc-modes', null, h('div.rd-seg', { role: 'group', 'aria-label': tt('Practice') }, modeBtns.cards, modeBtns.gap));
  const closeBtn = h('button.icon-btn.prc-close', { type: 'button', 'aria-label': tt('Close practice'), onclick: () => close() }, icon('close'));
  const card = h('div.prc-card', { role: 'dialog', 'aria-modal': 'true', 'aria-label': tt('Practice: {title}', { title }) },
    h('div.prc-head', null, h('span.prc-title', null, title), progress, closeBtn), modes, body, foot);
  const overlay = h('div.prc-overlay', null, card);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
  let closed = false;
  // Practice is review too: its time counts toward the day's goal while it is open, as Review's does.
  const stopClock = startReadingClock(langId(), (days, goal) => ctx.toast(goalMessage(days, goal), { ms: 6000 }));
  // Leaving the screen (Back, a link) closes it, so its clock never runs beside the next screen's.
  const onRoute = () => close();
  window.addEventListener('hashchange', onRoute);

  function close(): void {
    if (closed) return;
    closed = true;
    stopClock();
    window.removeEventListener('hashchange', onRoute);
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }

  function current(): LookupRow | undefined { return queue[0]; }

  function setMode(m: Mode, picked = false): void {
    mode = m;
    card.classList.toggle('prc-gap', m === 'gap');
    modeBtns.cards.setAttribute('aria-pressed', String(m === 'cards'));
    modeBtns.gap.setAttribute('aria-pressed', String(m === 'gap'));
    if (picked) { try { localStorage.setItem(MODE_KEY, m); } catch { /* it opens as cards next time */ } }
    begin(words);
  }

  /** Starts a run of `list` in the way chosen. "Fill the gap" first reads the reader's other words, and waits a moment for them. */
  function begin(list: LookupRow[]): void {
    run = list;
    queue = [];
    done = 0;
    missed = new Set();
    shown = false;
    question = null;
    chosen = -1;
    if (mode === 'gap' && !others) {
      progress.textContent = '';
      clear(body);
      clear(foot);
      body.append(h('p.prc-wait.muted', null, tt('Loading…')));
      void readOthers().then(() => { if (!closed && mode === 'gap' && run === list) begin(list); });
      return;
    }
    queue = shuffle(mode === 'gap' ? list.filter((r) => canAsk(gapOf(r))) : list);
    total = queue.length;
    draw();
  }

  const asGap = (r: LookupRow): GapWord => gapWord(r, scriptView(ctx.settings.get().script, ctx.dictSync()).text, ctx.dictSync());
  function gapOf(r: LookupRow): GapWord {
    const had = gapWords.get(r.id);
    if (had) return had;
    const w = asGap(r);
    gapWords.set(r.id, w);
    return w;
  }

  /** "Fill the gap" is offered when enough words of this run have a sentence with the word in it. */
  function offerModes(): boolean {
    let n = 0;
    const enough = words.some((r) => canAsk(gapOf(r)) && ++n >= GAP_CHOICES);
    modes.hidden = !enough;
    return enough;
  }

  let reading: Promise<void> | null = null;
  const readOthers = (): Promise<void> => (reading ??= (async () => {
    const [looked, saved] = await Promise.all([ctx.store.lookups.list(), ctx.store.vocab.list()]).catch(() => [[], []]);
    if (!ctx.dictSync()) await Promise.race([ctx.dict().catch(() => null), new Promise((done) => { setTimeout(done, DICT_WAIT_MS); })]);
    gapWords.clear();
    others = otherWords(words, looked, practiceRows(saved, Infinity)).map(asGap);
  })());

  function draw(): void {
    clear(body);
    clear(foot);
    if (mode === 'gap') { drawGap(); return; }
    const r = current();
    if (!r) { drawEnd(); return; }
    const s = ctx.settings.get();
    const view = scriptView(s.script, ctx.dictSync());
    const word = view.text(r.word);
    progress.textContent = tt('{n} of {total}', { n: done + 1, total });
    const ta = textAttrs();
    body.append(h('div', { class: `prc-word ${ta.cls}`, lang: ta.lang }, word));
    if (shown) {
      body.append(...nodes(
        r.pinyin ? pinyinEl(r.pinyin, s.pinyinStyle, s.toneColors, 'prc-py') : null,
        r.gloss ? h('div.prc-gloss', null, r.gloss) : null,
        r.context?.sentence ? h('div', { class: `prc-ctx ${ta.cls}`, lang: ta.lang }, contextEl(view.text(r.context.sentence), [word, r.word, r.id], 'b', 120, undefined, placeOf(ctx, r))) : null,
        r.context?.sentence ? keptTranslation(ctx, r.context.sentence, 'prc-ctx-tr') : null,
        tools(r, r.word),
      ));
      foot.append(
        h('button.btn.prc-again', { type: 'button', onclick: () => answer(false) }, tt('Again')),
        h('button.btn.btn-primary.prc-got', { type: 'button', onclick: () => answer(true) }, tt('Got it')),
      );
    } else {
      foot.append(h('button.btn.btn-primary.prc-show', { type: 'button', onclick: () => { shown = true; draw(); } }, tt('Show')));
    }
    (foot.querySelector('.btn-primary') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  /** The question of the word that is up: made when it comes up, and kept while it is on screen. */
  function drawGap(focus = chosen < 0 ? '.prc-q' : '.prc-next'): void {
    // A word with too few others to choose from (they mean the same) is passed over.
    while (queue.length && !question) {
      question = gapQuestion(gapOf(queue[0]), words.map(gapOf), others ?? [], ctx.dictSync());
      chosen = -1;
      if (!question) { queue.shift(); total--; }
    }
    if (!total) { modes.hidden = true; setMode('cards'); return; }
    const r = current();
    const q = question;
    if (!r || !q) { drawEnd(); return; }
    progress.textContent = tt('{n} of {total}', { n: done + 1, total });
    const s = ctx.settings.get();
    const answered = chosen >= 0;
    const right = chosen === q.answer;
    const ta = textAttrs(detectScript(q.parts.before + q.parts.match + q.parts.after) === 'traditional');
    const p = answered ? q.parts : excerpt(q.parts, 160);
    body.append(...nodes(
      h('p', { class: `prc-q ${ta.cls}`, lang: ta.lang, tabindex: -1 }, p.before,
        answered ? h('b', null, p.match) : h('span.prc-blank', null, h('span.prc-sr', { lang: uiLocale() }, ` ${ttx('blank', 'the gap in a sentence')} `)),
        p.after),
      answered && r.pinyin ? pinyinEl(r.pinyin, s.pinyinStyle, s.toneColors, 'prc-py') : null,
      h('div.prc-gloss', null, answered ? r.gloss : q.hint),
      answered && r.context ? keptTranslation(ctx, r.context.sentence, 'prc-ctx-tr') : null,
      answered ? tools(r, q.parts.match) : null,
    ));
    // Marked with a check and a cross, never by color alone. The number is the key that chooses.
    const choice = (word: string, i: number) => {
      const state = !answered ? null : i === q.answer ? 'right' : i === chosen ? 'wrong' : 'other';
      return h('button.btn.prc-choice', { type: 'button', 'data-state': state, disabled: answered, 'aria-pressed': i === chosen ? 'true' : null, onclick: () => choose(i) },
        h('span.prc-mark', { 'aria-hidden': 'true' }, state === 'right' ? icon('check') : state === 'wrong' ? icon('close') : h('span.kbd', null, String(i + 1))),
        h('span', { class: ta.cls, lang: ta.lang }, word));
    };
    const verdict = h('p.prc-verdict', { tabindex: -1, 'data-state': right ? 'right' : 'wrong' }, icon(right ? 'check' : 'close'),
      h('span', null, right ? ttx('Right', 'answer') : withNodes(tt('Not quite. It’s {word}.'), { word: h('span', { class: ta.cls, lang: ta.lang }, q.parts.match) })));
    foot.append(h('div.prc-gap-foot', null,
      h('div.prc-choices', { role: 'group', 'aria-label': tt('Answer') }, q.choices.map(choice)),
      h('div.prc-after', null, answered
        ? [verdict, h('button.btn.btn-primary.prc-next', { type: 'button', onclick: next }, tt('Next'), h('span.kbd', { 'aria-hidden': 'true' }, tt('Space')))]
        : null)));
    // A screen reader reads the sentence of a new question, then whether the choice was right.
    card.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    // Where the whole card scrolls (a phone on its side), the answer and Next come into view, then the next sentence.
    card.scrollTop = answered ? card.scrollHeight : 0;
  }

  function choose(i: number): void {
    if (!question || chosen >= 0) return;
    chosen = i;
    if (i !== question.answer) missed.add(question.word.row.id);
    clear(body);
    clear(foot);
    drawGap('.prc-verdict');
  }

  function next(): void {
    const r = queue.shift();
    if (!r || !question) return;
    if (chosen === question.answer) done++; else queue.push(r);
    question = null;
    chosen = -1;
    draw();
  }

  function tools(r: LookupRow, word: string): HTMLElement {
    return h('div.prc-tools', null,
      h('button.btn.btn-sm', { type: 'button', onclick: () => say(word) }, icon('speaker'), tt('Say it')),
      saveButton(r));
  }

  function saveButton(r: LookupRow): HTMLElement {
    const saved = ctx.store.vocab.has(r.id);
    return h('button.btn.btn-sm.prc-save', { type: 'button', 'aria-pressed': String(saved), disabled: saved, onclick: () => void save(r) },
      icon('star'), saved ? tt('In your flashcards') : tt('Save to flashcards'));
  }

  async function save(r: LookupRow): Promise<void> {
    if (ctx.store.vocab.has(r.id)) return;
    try {
      const dict = await ctx.dict();
      await ctx.store.vocab.put(itemFromLookupRow(dict, r, Date.now(), { bookGloss: false }));
      ctx.toast(tt('Saved {word} to your flashcards.', { word: r.id }));
      // Drawn again with the star filled, which gives one small pop as it turns on.
      if (overlay.isConnected && current()) { draw(); popIcon(body.querySelector('.prc-save')); }
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message : tt('Could not save the word.'));
    }
  }

  function say(word: string): void {
    const s = ctx.settings.get();
    void speak(word, { rate: s.ttsRate, voice: s.ttsVoice, onError: (m) => ctx.toast(m) });
  }

  function answer(gotIt: boolean): void {
    const r = queue.shift();
    if (!r) return;
    if (gotIt) done++;
    else { missed.add(r.id); queue.push(r); }
    shown = false;
    draw();
  }

  function drawEnd(): void {
    progress.textContent = '';
    const missedRows = run.filter((w) => missed.has(w.id));
    body.append(
      h('div.prc-end', null,
        h('h2.prc-end-title', null, tt('Done')),
        h('p.muted', null, endLine())),
    );
    foot.append(...nodes(
      missedRows.length ? h('button.btn', { type: 'button', onclick: () => begin(missedRows) }, tt('Practice the missed ones')) : null,
      h('button.btn.btn-primary', { type: 'button', onclick: () => close() }, tt('Finish')),
    ));
    (foot.querySelector('.btn-primary') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  /** "3 of 4 on the first try. One word needed another look." */
  function endLine(): string {
    const misses = missed.size;
    const first = total - misses;
    if (!misses) return ttn(total, 'All {n} on the first try.', 'All {n} on the first try.');
    // One is said in words; the count's own forms carry the number in every language.
    if (misses === 1) return tt('{first} of {total} on the first try. One word needed another look.', { first, total });
    return ttn(misses, '{first} of {total} on the first try. {n} word needed another look.', '{first} of {total} on the first try. {n} words needed another look.', { first, total });
  }

  /**
   * Tab goes around the window and never to the page behind it. The next stop is always found here: Safari's own Tab passes over
   * buttons, and the sentence and the verdict take focus without being stops.
   */
  function step(dir: 1 | -1): void {
    const stops = [...card.querySelectorAll<HTMLElement>('button:not([disabled])')].filter((el) => !el.closest('[hidden]'));
    const at = document.activeElement;
    const here = stops.indexOf(at as HTMLElement);
    let to = here + dir;
    if (here < 0) {
      const after = at && card.contains(at) ? stops.findIndex((el) => at.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) : 0;
      to = dir > 0 ? after : (after < 0 ? stops.length : after) - 1;
    }
    stops[(to + stops.length) % stops.length]?.focus();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); step(e.shiftKey ? -1 : 1); return; }
    const r = current();
    if (!r || e.metaKey || e.ctrlKey || e.altKey) return;
    if (mode === 'gap') { gapKey(e, r); return; }
    if (e.key === ' ' || e.key === 'Enter') {
      if ((e.target as HTMLElement)?.tagName === 'BUTTON') return; // the focused button (Show or Got it) handles it
      e.preventDefault();
      if (shown) answer(true); else { shown = true; draw(); }
    } else if (shown && e.key === '1') { e.preventDefault(); answer(false); }
    else if (shown && e.key === '2') { e.preventDefault(); answer(true); }
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); void save(r); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); say(r.word); }
  }

  /** Before a choice only 1 to 4 do anything: saving the word or saying it would give it away. */
  function gapKey(e: KeyboardEvent, r: LookupRow): void {
    if (chosen < 0) {
      if (/^[1-4]$/.test(e.key)) { e.preventDefault(); choose(Number(e.key) - 1); }
    } else if (e.key === ' ' || e.key === 'Enter') {
      // The Enter that chose, still held down, does not go on; the focused button (Next, Say it) handles its own.
      if (e.repeat) e.preventDefault();
      else if ((e.target as HTMLElement)?.tagName !== 'BUTTON') { e.preventDefault(); next(); }
    } else if (e.key === 's' || e.key === 'S') { e.preventDefault(); void save(r); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); say(question?.word.form ?? r.word); }
  }
  document.addEventListener('keydown', onKey, true);
  setMode(offerModes() ? savedMode() : 'cards');
  // Another language finds a word's other forms with its engine, which may still be loading.
  if (modes.hidden && !isChinese() && !ctx.dictSync()) {
    void ctx.dict().then(() => { if (!closed) { gapWords.clear(); offerModes(); } }, () => {});
  }
}
