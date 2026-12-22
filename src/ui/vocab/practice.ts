// A quick flashcard run over words looked up while reading (a day, or the last week). It does not touch the spaced-repetition
// schedule of saved words: Again puts the word back at the end of this run, Got it moves on, and the star saves the word to
// the flashcards for real review. Keys: Space or Enter shows the answer (then means Got it), 1 Again, 2 Got it, S save, P say it.
// "Fill the gap" is the other way to practice the same words (gap.ts makes its questions): the word is missing from its sentence
// and is one of four choices. A wrong one comes back at the end of this run. Keys: 1 to 4 choose, then Space or Enter goes on.
// "Listen" (listen.ts) reads the word aloud and asks which of four meanings it has, with the same keys, and P or Space says it again.
// "Write" (write.ts, Chinese) gives the reading and the meaning, and the word is written by hand; one that needed help comes back.
import '../../styles/practice.css';
import type { AppContext, LookupRow, VocabItem } from '../../types';
import { clear, h } from '../dom';
import { icon } from '../icons';
import { itemFromLookupRow } from '../popup/saveWord';
import { canSpeak, listChineseVoices, listVoicesFor, primeSpeech, speak, stopSpeaking } from '../../speech/tts';
import { goalMessage, startReadingClock } from '../../core/readingClock';
import { isChinese, lang, langId } from '../../lang/active';
import { detectScript } from '../../core/text';
import { withNodes } from '../popup/defs';
import { contextEl, keptTranslation, pinyinEl, placeOf, scriptView, textAttrs } from './render';
import { popIcon } from './motion';
import { excerpt } from './model';
import { GAP_CHOICES, canAsk, gapQuestion, gapWord, otherWords, shuffle, type GapQuestion, type GapWord } from './gap';
import { canHear, hearQuestion, spokenForm, type HearQuestion } from './listen';
import { canWrite, createPad, strokesReady, type Pad } from './write';
import { practiceRows, type PracticeRow } from '../review/learning';
import { langName, tt, ttn, ttx, uiLocale } from '../../i18n';

const nodes = (...list: (HTMLElement | null)[]): HTMLElement[] => list.filter((n): n is HTMLElement => n !== null);

/** The ways to practice. The one used last opens next time, when this run's words allow it. */
const MODES = ['cards', 'gap', 'listen', 'write'] as const;
type Mode = typeof MODES[number];
const MODE_KEY = 'dushu.practice.mode';
const savedMode = (): Mode => {
  try { return MODES.find((m) => m === localStorage.getItem(MODE_KEY)) ?? 'cards'; } catch { return 'cards'; }
};

/** The side of the square a character is written in: as large as the window leaves room for. */
const padSize = (): number => Math.round(Math.max(168, Math.min(280, window.innerWidth - 84, window.innerHeight * 0.36)));

/** How long "Fill the gap" waits for a dictionary that is still loading: it can ask without it, only with choices less alike. */
const DICT_WAIT_MS = 3000;

/** `after`: the words after these, once they are through; the end of a run offers them. */
export function openPractice(ctx: AppContext, words: LookupRow[], title: string, after?: (done: readonly LookupRow[]) => LookupRow[]): void {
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
  // Listen: its question. Write: the square, and how the word went (null while it is being written).
  let heard: HearQuestion | null = null;
  let pad: Pad | null = null;
  let wrote: 'alone' | 'helped' | null = null;
  // Write: words whose strokes are here, those put off because theirs were slow to come, and how many in a row were.
  const ready = new Set<string>();
  const putOff = new Set<string>();
  let late = 0;
  /** How many words of this run could not be written because their strokes did not come. */
  let unwritten = 0;

  const progress = h('span.prc-progress.muted');
  const body = h('div.prc-body');
  const foot = h('div.prc-foot');
  const modeBtn = (m: Mode, label: string) => h('button.rd-seg-btn', { type: 'button', onclick: () => setMode(m, true) }, label);
  const modeBtns: Record<Mode, HTMLElement> = { cards: modeBtn('cards', tt('Cards')), gap: modeBtn('gap', tt('Fill the gap')),
    listen: modeBtn('listen', ttx('Listen', 'practice')), write: modeBtn('write', ttx('Write', 'practice')) };
  const modes = h('div.prc-modes', null, h('div.rd-seg', { role: 'group', 'aria-label': tt('Practice') }, MODES.map((m) => modeBtns[m])));
  const closeBtn = h('button.icon-btn.prc-close', { type: 'button', 'aria-label': tt('Close practice'), onclick: () => close() }, icon('close'));
  const card = h('div.prc-card', { role: 'dialog', 'aria-modal': 'true', 'aria-label': tt('Practice: {title}', { title }) },
    h('div.prc-head', null, h('span.prc-title', null, title), progress, closeBtn), modes, body, foot);
  const overlay = h('div.prc-overlay', null, card);
  // A tap beside the card closes it; a stroke that began on the square and ended out there does not.
  let beside = false;
  overlay.addEventListener('pointerdown', (e) => { beside = e.target === overlay; });
  overlay.addEventListener('click', (e) => { if (beside && e.target === overlay) close(); });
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
    pad?.stop();
    if (mode === 'listen') stopSpeaking();
    stopClock();
    window.removeEventListener('hashchange', onRoute);
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }

  function current(): LookupRow | undefined { return queue[0]; }

  function setMode(m: Mode, picked = false): void {
    if (mode === 'listen' && m !== mode) stopSpeaking();
    mode = m;
    // Fill the gap and Listen are both a question with four choices.
    card.classList.toggle('prc-gap', m === 'gap' || m === 'listen');
    card.classList.toggle('prc-hear', m === 'listen');
    card.classList.toggle('prc-write', m === 'write');
    for (const x of MODES) modeBtns[x].setAttribute('aria-pressed', String(x === m));
    if (picked) primeSpeech();
    if (picked) { try { localStorage.setItem(MODE_KEY, m); } catch { /* it opens as cards next time */ } }
    begin(words);
  }

  /** Can this way of practicing ask about the word? */
  function askable(m: Mode, r: LookupRow): boolean {
    if (m === 'cards') return true;
    const w = gapOf(r);
    return m === 'gap' ? canAsk(w) : m === 'listen' ? canHear(w, ctx.dictSync()) : canWrite(wordHere(r));
  }
  /** The word in the reader's script. */
  function wordHere(r: PracticeRow): string {
    const view = scriptView(ctx.settings.get().script, ctx.dictSync());
    return r.item ? view.word(r.item) : view.text(r.word);
  }
  /** The word in large, a long one smaller so that it stays inside a phone's card, as on Review's. */
  function wordEl(r: PracticeRow): HTMLElement {
    const ta = textAttrs();
    const word = wordHere(r);
    const len = [...word].length;
    const size = len > (isChinese() ? 5 : 12) ? ' prc-word-long' : len > (isChinese() ? 4 : 7) ? ' prc-word-mid' : '';
    return h('div', { class: `prc-word ${ta.cls}${size}`, lang: ta.lang }, word);
  }
  /** The flashcard for the word: its own, else made from the row. */
  const cardOf = async (r: PracticeRow): Promise<VocabItem> => r.item ?? itemFromLookupRow(await ctx.dict(), r, Date.now(), { bookGloss: false });

  /** Starts a run of `list` in the way chosen. The ways with choices first read the reader's other words, and wait a moment for them. */
  function begin(list: LookupRow[]): void {
    run = list;
    queue = [];
    done = 0;
    missed = new Set();
    shown = false;
    question = null;
    chosen = -1;
    heard = null;
    putOff.clear();
    late = 0;
    unwritten = 0;
    clearPad();
    if (mode !== 'cards' && !others) {
      progress.textContent = '';
      clear(body);
      clear(foot);
      body.append(h('p.prc-wait.muted', null, tt('Loading…')));
      const m = mode;
      void readOthers().then(() => { if (!closed && mode === m && run === list) begin(list); });
      return;
    }
    queue = shuffle(list.filter((r) => askable(mode, r)));
    total = queue.length;
    draw();
  }

  const asGap = (r: LookupRow): GapWord => gapWord(r, scriptView(ctx.settings.get().script, ctx.dictSync()).text, ctx.dictSync(), wordHere(r));
  function gapOf(r: LookupRow): GapWord {
    const had = gapWords.get(r.id);
    if (had) return had;
    const w = asGap(r);
    gapWords.set(r.id, w);
    return w;
  }

  /** A way with choices is offered when enough words of this run can be asked about, and Write when there is one to write. */
  function offerModes(): void {
    const enough = (m: Mode, least: number) => { let n = 0; return words.some((r) => askable(m, r) && ++n >= least); };
    modeBtns.gap.hidden = !enough('gap', GAP_CHOICES);
    modeBtns.listen.hidden = !canSpeak() || !enough('listen', GAP_CHOICES);
    modeBtns.write.hidden = !isChinese() || !enough('write', 1);
    onlyCards();
  }
  /** Goes on with other words, in the same way where they allow it. */
  function goOn(list: LookupRow[]): void {
    words = list;
    others = null;
    reading = null;
    offerModes();
    setMode(modeBtns[mode].hidden ? 'cards' : mode);
  }
  /** With cards alone there is nothing to choose. */
  const onlyCards = (): void => { modes.hidden = MODES.every((m) => m === 'cards' || modeBtns[m].hidden); };
  /** A way that turned out to have nothing to ask of these words: back to the cards. */
  function withdraw(m: Mode): void {
    modeBtns[m].hidden = true;
    onlyCards();
    setMode('cards');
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
    if (mode === 'listen') { drawHear(); return; }
    if (mode === 'write') { drawWrite(); return; }
    const r = current();
    if (!r) { drawEnd(); return; }
    progress.textContent = tt('{n} of {total}', { n: done + 1, total });
    if (shown) {
      body.append(...answerEls(r));
      foot.append(
        h('button.btn.prc-again', { type: 'button', onclick: () => answer(false) }, tt('Again')),
        h('button.btn.btn-primary.prc-got', { type: 'button', onclick: () => answer(true) }, tt('Got it')),
      );
    } else {
      const ta = textAttrs();
      body.append(wordEl(r));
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
    if (!total) { withdraw('gap'); return; }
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
    foot.append(choiceFoot(q, ta, q.parts.match));
    // A screen reader reads the sentence of a new question, then whether the choice was right.
    card.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    // Where the whole card scrolls (a phone on its side), the answer and Next come into view, then the next sentence.
    card.scrollTop = answered ? card.scrollHeight : 0;
  }

  type Written = { cls: string; lang?: string };
  /** The four choices and, once one is made, how it went and Next. `as` is how the choices are written: words, or meanings. */
  function choiceFoot(q: { choices: string[]; answer: number }, ta: Written, word: string, as: Written = ta): HTMLElement {
    const answered = chosen >= 0;
    // Marked with a check and a cross, never by color alone. The number is the key that chooses.
    const choice = (text: string, i: number) => {
      const state = !answered ? null : i === q.answer ? 'right' : i === chosen ? 'wrong' : 'other';
      return h('button.btn.prc-choice', { type: 'button', 'data-state': state, disabled: answered, 'aria-pressed': i === chosen ? 'true' : null, onclick: () => choose(i) },
        h('span.prc-mark', { 'aria-hidden': 'true' }, state === 'right' ? icon('check') : state === 'wrong' ? icon('close') : h('span.kbd', null, String(i + 1))),
        h('span', { class: as.cls, lang: as.lang }, text));
    };
    return h('div.prc-gap-foot', null,
      h('div.prc-choices', { role: 'group', 'aria-label': tt('Answer') }, q.choices.map(choice)),
      h('div.prc-after', null, answered
        ? [verdictEl(chosen === q.answer, withNodes(tt('Not quite. It’s {word}.'), { word: h('span', { class: ta.cls, lang: ta.lang }, word) })), nextBtn()]
        : null));
  }

  const verdictEl = (right: boolean, wrong: ReturnType<typeof withNodes> | string): HTMLElement =>
    h('p.prc-verdict', { tabindex: -1, 'data-state': right ? 'right' : 'wrong' }, icon(right ? 'check' : 'close'), h('span', null, right ? ttx('Right', 'answer') : wrong));
  const nextBtn = (): HTMLElement =>
    h('button.btn.btn-primary.prc-next', { type: 'button', onclick: next }, tt('Next'), h('span.kbd', { 'aria-hidden': 'true' }, tt('Space')));

  /** The sentence a word was met in, its translation when one is saved, and the two buttons. */
  function sentenceEls(r: LookupRow): HTMLElement[] {
    const view = scriptView(ctx.settings.get().script, ctx.dictSync());
    const word = wordHere(r);
    const ta = textAttrs();
    return nodes(
      r.context?.sentence ? h('div', { class: `prc-ctx ${ta.cls}`, lang: ta.lang }, contextEl(view.text(r.context.sentence), isChinese() ? [word, r.word, r.id] : [word, r.word], 'b', 120, isChinese() ? undefined : r.id, placeOf(ctx, r))) : null,
      r.context?.sentence ? keptTranslation(ctx, r.context.sentence, 'prc-ctx-tr') : null,
      tools(r, r.word),
    );
  }

  /** All that is shown of a word once it was asked. */
  function answerEls(r: LookupRow): HTMLElement[] {
    const s = ctx.settings.get();
    const ta = textAttrs();
    return [...nodes(
      wordEl(r),
      r.pinyin ? pinyinEl(r.pinyin, s.pinyinStyle, s.toneColors, 'prc-py') : null,
      r.gloss ? h('div.prc-gloss', null, r.gloss) : null,
    ), ...sentenceEls(r)];
  }

  /** Whether this device has a voice for the language, asked once; Listen says so when it has none. */
  let voices: Promise<boolean> | null = null;
  const hasVoice = (): Promise<boolean> => (voices ??= (isChinese() ? listChineseVoices() : listVoicesFor(lang().tag)).then((v) => v.length > 0, () => false));

  /** Listen: the word is read aloud, and only then shown. */
  function drawHear(): void {
    while (queue.length && !heard) {
      heard = hearQuestion(gapOf(queue[0]), words.map(gapOf), others ?? [], ctx.dictSync());
      chosen = -1;
      if (!heard) { queue.shift(); total--; } else ask(heard);
    }
    if (!total) { withdraw('listen'); return; }
    const r = current();
    const q = heard;
    if (!r || !q) { drawEnd(); return; }
    progress.textContent = tt('{n} of {total}', { n: done + 1, total });
    const answered = chosen >= 0;
    const ta = textAttrs();
    if (answered) body.append(...answerEls(r));
    else body.append(h('button.btn.prc-hear-btn', { type: 'button', 'aria-label': tt('Play again'), onclick: () => say(spokenForm(r)) }, icon('speaker')), h('p.muted.prc-hear-line', null, tt('What does it mean?')));
    foot.append(choiceFoot(q, ta, wordHere(r), { cls: 'prc-meaning' }));
    card.querySelector<HTMLElement>(answered ? '.prc-verdict' : '.prc-hear-btn')?.focus({ preventScroll: true });
    card.scrollTop = answered ? card.scrollHeight : 0;
  }

  /** Says a new question's word, or that there is no voice to say it with. */
  function ask(q: HearQuestion): void {
    void hasVoice().then((can) => {
      if (closed || heard !== q || chosen >= 0) return;
      if (can) { say(spokenForm(q.word.row)); return; }
      heard = null;
      clear(body);
      clear(foot);
      progress.textContent = '';
      body.append(h('p.prc-wait.muted', null, tt('No {language} voice is available. Choose or install a {language} voice in Settings.', { language: langName(langId(), lang().name) })));
    });
  }

  function clearPad(): void {
    pad?.stop();
    pad = null;
    wrote = null;
  }

  /** Write: the reading and the meaning are given, and the word is written by hand. */
  function drawWrite(): void {
    clearPad();
    const r = current();
    if (!r) { drawEnd(); return; }
    const word = wordHere(r);
    const s = ctx.settings.get();
    const ta = textAttrs();
    progress.textContent = tt('{n} of {total}', { n: done + 1, total });
    const cells = [...word].map(() => h('span', { class: `prc-cell ${ta.cls}`, lang: ta.lang }));
    const box = h('div.prc-pad.prc-pad-wait');
    const size = padSize();
    setTimeout(() => { if (!box.firstChild) box.append(h('p.muted', null, tt('Loading…'))); }, 800);
    box.style.width = box.style.height = `${size}px`;
    body.append(...nodes(
      r.pinyin ? pinyinEl(r.pinyin, s.pinyinStyle, s.toneColors, 'prc-py') : null,
      h('div.prc-gloss', null, gapOf(r).hint),
      cells.length > 1 ? h('div.prc-cells', { 'aria-hidden': 'true' }, cells) : null,
      box,
    ));
    const show = h('button.btn.prc-show-me', { type: 'button', disabled: true, onclick: () => pad?.showMe() }, icon('refresh'), tt('Show me')) as HTMLButtonElement;
    foot.append(show);
    body.scrollTop = 0;
    const mark = (i: number) => cells.forEach((c, k) => c.classList.toggle('prc-cell-now', k === i));
    mark(0);
    fetchAhead(queue.slice(1, 6));
    void createPad(word, {
      size,
      // Put off once, or the only one left: now it is waited for.
      wait: queue.length < 2 || putOff.has(r.id),
      written: (i) => { cells[i].textContent = [...word][i]; mark(i + 1); },
      done: (alone) => { if (!closed) wroteIt(alone); },
    }).then((p) => {
      // Gone on to another word, or another way of practicing, while the strokes were loading.
      if (closed || mode !== 'write' || current() !== r || !box.isConnected) { if (p && p !== 'late') p.stop(); return; }
      if (p === 'late') { putItOff(r); return; }
      if (!p) { passOver(); return; }
      late = 0;
      ready.add(r.id);
      pad = p;
      box.classList.remove('prc-pad-wait');
      box.replaceChildren(p.el);
      show.disabled = false;
    });
  }

  function fetchAhead(rows: LookupRow[]): void {
    for (const r of rows) if (!ready.has(r.id)) void strokesReady(wordHere(r)).then((ok) => { if (ok) ready.add(r.id); });
  }

  /**
   * This word's strokes are slow to come: one that is ready goes first, and it is written later. With a second in a row and none
   * ready, nothing answers (Wi-Fi with no internet) and nothing was saved.
   */
  function putItOff(r: LookupRow): void {
    putOff.add(r.id);
    queue.push(queue.shift()!);
    const at = queue.findIndex((x) => ready.has(x.id));
    if (at > 0) queue.unshift(...queue.splice(at, 1));
    else if (at < 0 && ++late > 1) { needInternet(); return; }
    fetchAhead(queue);
    draw();
  }

  /** The strokes of this word cannot be had now: the next one is written instead. With none to write, that is said. */
  function passOver(): void {
    // One with no strokes at all is only found out now, and the internet would not help it.
    const r = queue.shift()!;
    if (canWrite(wordHere(r))) unwritten++;
    total--;
    // Waited for in vain, and what is left was slow to come before: that is not waited for one by one.
    const hopeless = putOff.has(r.id) && queue.every((x) => putOff.has(x.id) && !ready.has(x.id));
    if (total && !(queue.length && hopeless)) draw(); else needInternet();
  }

  function needInternet(): void {
    clear(body);
    clear(foot);
    progress.textContent = '';
    if (done) {
      unwritten += queue.length;
      total = done;
      queue = [];
      drawEnd();
      return;
    }
    body.append(h('p.prc-wait.muted', null, tt('Stroke order for this character needs the internet.')));
  }

  function wroteIt(alone: boolean): void {
    const r = current();
    if (!r) return;
    wrote = alone ? 'alone' : 'helped';
    if (!alone) missed.add(r.id);
    clear(foot);
    // The word stays as it was written; under it come the sentence it was met in and the two buttons.
    body.append(...sentenceEls(r));
    foot.append(h('div.prc-gap-foot', null, h('div.prc-after', null, verdictEl(alone, tt('You will see this one again.')), nextBtn())));
    card.querySelector<HTMLElement>('.prc-verdict')?.focus({ preventScroll: true });
    // On a phone the sentence comes up from under the square, which has done its work.
    body.scrollTop = body.scrollHeight;
    card.scrollTop = card.scrollHeight;
  }

  function choose(i: number): void {
    const q = mode === 'listen' ? heard : question;
    if (!q || chosen >= 0) return;
    chosen = i;
    if (i !== q.answer) missed.add(q.word.row.id);
    clear(body);
    clear(foot);
    if (mode === 'listen') drawHear(); else drawGap('.prc-verdict');
  }

  function next(): void {
    const right = mode === 'write' ? wrote === 'alone' : chosen === (mode === 'listen' ? heard : question)?.answer;
    if (mode === 'write' ? !wrote : chosen < 0) return;
    const r = queue.shift();
    if (!r) return;
    if (right) done++; else queue.push(r);
    question = null;
    heard = null;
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
      await ctx.store.vocab.put(await cardOf(r));
      ctx.toast(tt('Saved {word} to your flashcards.', { word: r.id }));
      // Drawn again with the star filled, which gives one small pop as it turns on. A word written by hand stays on its square.
      if (overlay.isConnected && current()) {
        if (mode === 'write') body.querySelector('.prc-save')?.replaceWith(saveButton(r)); else draw();
        popIcon(body.querySelector('.prc-save'));
      }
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
    const more = after?.(words) ?? [];
    body.append(
      h('div.prc-end', null,
        h('h2.prc-end-title', null, tt('Done')),
        h('p.muted', null, endLine()),
        unwritten ? h('p.muted', null, ttn(unwritten, 'One word was left out: its strokes need the internet.', '{n} words were left out: their strokes need the internet.')) : null,
        saveRows(missedRows, (n) => ttn(n, 'Save the missed word to flashcards', 'Save the {n} missed words to flashcards')),
        // A chapter's new words can all be kept, though they went well once.
        after && unsaved(run).length > unsaved(missedRows).length ? saveRows(run, (n) => ttn(n, 'Save this word to flashcards', 'Save all {n} words to flashcards')) : null),
    );
    foot.append(h('div.prc-end-btns', null, nodes(
      missedRows.length ? h('button.btn', { type: 'button', onclick: () => begin(missedRows) }, tt('Practice the missed ones')) : null,
      more.length ? h('button.btn', { type: 'button', onclick: () => goOn(more) }, ttn(more.length, 'Next word', 'Next {n} words')) : null,
      h('button.btn.btn-primary', { type: 'button', onclick: () => close() }, tt('Finish')),
    )));
    (foot.querySelector('.btn-primary') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  const unsaved = (rows: LookupRow[]): LookupRow[] => rows.filter((r) => !ctx.store.vocab.has(r.id));

  /** Those of `rows` not saved yet go to the flashcards together, so Review brings them back. */
  function saveRows(rows: LookupRow[], label: (n: number) => string): HTMLElement | null {
    const left = unsaved(rows);
    if (!left.length) return null;
    const btn = h('button.btn.btn-sm.prc-save-missed', { type: 'button', onclick: async () => {
      btn.disabled = true;
      try {
        for (const r of left) if (!ctx.store.vocab.has(r.id)) await ctx.store.vocab.put(await cardOf(r));
        btn.replaceChildren(icon('starFill'), tt('In your flashcards'));
        popIcon(btn);
      } catch (e) {
        btn.disabled = false;
        ctx.toast(e instanceof Error ? e.message : tt('Could not save the word.'));
      }
    } }, icon('star'), label(left.length)) as HTMLButtonElement;
    return btn;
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
    // The page behind hears no key: inside a book an arrow would turn its page.
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); step(e.shiftKey ? -1 : 1); return; }
    const r = current();
    if (!r || e.metaKey || e.ctrlKey || e.altKey) return;
    // One press is one step: a key held down does not run through the words, or say one over and over.
    if (e.repeat && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); return; }
    if (mode === 'write') { writeKey(e, r); return; }
    if (mode !== 'cards') { gapKey(e, r); return; }
    if (e.key === ' ' || e.key === 'Enter') {
      if ((e.target as HTMLElement)?.tagName === 'BUTTON') return; // the focused button (Show or Got it) handles it
      e.preventDefault();
      if (shown) answer(true); else { shown = true; draw(); }
    } else if (shown && e.key === '1') { e.preventDefault(); answer(false); }
    else if (shown && e.key === '2') { e.preventDefault(); answer(true); }
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); void save(r); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); say(r.word); }
  }

  /** While a word is written nothing gives it away; after it, Space or Enter goes on, S saves the word and P says it. */
  function writeKey(e: KeyboardEvent, r: LookupRow): void {
    if (!wrote) return;
    if (e.key === ' ' || e.key === 'Enter') {
      if ((e.target as HTMLElement)?.tagName !== 'BUTTON') { e.preventDefault(); next(); }
    } else if (e.key === 's' || e.key === 'S') { e.preventDefault(); void save(r); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); say(r.word); }
  }

  /** Before a choice only 1 to 4 do anything: saving the word or saying it would give it away. Listen can be heard again. */
  function gapKey(e: KeyboardEvent, r: LookupRow): void {
    if (chosen < 0) {
      if (/^[1-4]$/.test(e.key)) { e.preventDefault(); choose(Number(e.key) - 1); }
      else if (mode === 'listen' && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); say(spokenForm(r)); }
    } else if (e.key === ' ' || e.key === 'Enter') {
      // The focused button (Next, Say it) handles its own.
      if ((e.target as HTMLElement)?.tagName !== 'BUTTON') { e.preventDefault(); next(); }
    } else if (e.key === 's' || e.key === 'S') { e.preventDefault(); void save(r); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); say(question?.word.form ?? r.word); }
  }
  document.addEventListener('keydown', onKey, true);
  offerModes();
  // Asked now, so the first word of Listen does not wait: on Wi-Fi with no internet the answer takes a moment.
  if (!modeBtns.listen.hidden) {
    primeSpeech();
    void hasVoice();
  }
  const kept = savedMode();
  setMode(modeBtns[kept].hidden ? 'cards' : kept);
  // Another language finds a word's other forms with its engine, which may still be loading.
  if (modeBtns.gap.hidden && !isChinese() && !ctx.dictSync()) {
    void ctx.dict().then(() => { if (!closed) { gapWords.clear(); offerModes(); } }, () => {});
  }
}
