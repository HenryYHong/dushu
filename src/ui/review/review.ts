// Flashcard review: due cards one at a time, reveal, grade with buttons or keys 1-4. The cards are the saved words that are
// due and the words looked up while reading that are not saved or known yet (learning.ts): grading one of those saves it.
// Under the main buttons, two quiet ones: Undo (U) takes the last answer back, and "I know this word" (K) marks the word known.
import '../../styles/review.css';
import { dueIn, isDue, isLearning, nextIntervals } from '../../core/srs';
import { canSpeak, speak, stopSpeaking } from '../../speech/tts';
import type { Grade, MountFn, VocabItem } from '../../types';
import { clear, h } from '../dom';
import { icon } from '../icons';
import { contextEl, keptTranslation, pinyinEl, placeOf, scriptView, textAttrs } from '../vocab/render';
import { hasLetters } from '../../lang/words';
import { isChinese } from '../../lang/active';
import { pageTitle } from '../pageHead';
import { celebrate } from './celebrate';
import { animatePengu, penguEl } from '../pengu';
import { describeNextDue, ReviewSession } from './queue';
import { practiceRow, practiceRows, reviewCards, reviewParts } from './learning';
import { canAsk, gapWord } from '../vocab/gap';
import { excerpt } from '../vocab/model';
import { openPractice } from '../vocab/practice';
import { num, tt, ttm, ttn, ttx, uiLocale } from '../../i18n';
import { EASE, EASE_IN, EASE_OUT, canMove, countUp, play } from './motion';
import { attachSwipe } from './swipe';

const GRADES: { grade: Grade; key: 'again' | 'hard' | 'good' | 'easy'; label: string }[] = [
  { grade: 0, key: 'again', label: ttm('Again') },
  { grade: 1, key: 'hard', label: ttm('Hard') },
  { grade: 2, key: 'good', label: ttm('Good') },
  { grade: 3, key: 'easy', label: ttm('Easy') },
];

/** The simple buttons (Settings › Flashcard buttons): Forgot is Again, Got it is Good. No times, keys 1 and 2. */
const SIMPLE: { grade: Grade; key: 'again' | 'good'; label: () => string }[] = [
  { grade: 0, key: 'again', label: () => tt('Forgot') },
  // "Got it" as in "I remembered it", not the button that puts a tip away.
  { grade: 2, key: 'good', label: () => ttx('Got it', 'remembered') },
];

const pct = (x: number) => tt('{n}%', { n: num(Math.round(x * 100)) });
/** "Your next card is due in 3 hours." */
const nextDueLine = (next: number) => tt('Your next card is due {when}.', { when: describeNextDue(next, Date.now()) });

export const mount: MountFn = (root, _params, ctx) => {
  const { store } = ctx;
  let alive = true;
  let session: ReviewSession | null = null;
  let revealed = false;
  // The flashcard's place, with room over it for the "3 in a row" line, made with the first card: each next card takes the
  // last one's place in it. Pengu stays off the card (it was in the way of studying); it waves and cheers on the empty and
  // summary screens.
  let cardHost: HTMLElement | null = null;
  let heldCard: HTMLElement | null = null;
  let busy = false;
  /** The card on screen, and when the last graded one started to leave (performance.now(); -1 when none is leaving). */
  let cardEl: HTMLElement | null = null;
  let leftAt = -1;
  /** When the card on screen took the last one's place (performance.now()). */
  let cameAt = -Infinity;
  /** The "3 in a row" line over the card, while there is one: kept from card to card, so it eases in only when it first shows. */
  let streakEl: HTMLElement | null = null;
  let settings = ctx.settings.get();
  /** The looked-up words in this session, not saved yet: each is saved when it is first graded. */
  let unsaved = new Map<string, VocabItem>();
  /**
   * How to take the last answer back (undo), and whether the answer showed when it was given. `back` puts the stored word as it
   * was, or resolves false when it has changed since. Null before the first answer and after an Undo: one step back is enough.
   */
  let last: { back: () => Promise<boolean>; shown: boolean } | null = null;

  const screen = h('div.page.rev-page');
  root.appendChild(screen);

  /** The screen's title over the empty state and the summary (a session in progress shows only the card). */
  const head = () => h('div.page-head.rev-head', null, h('div', null, pageTitle('review', tt('Review'))));

  const nextDueAmongAll = async (): Promise<number | undefined> => {
    const now = Date.now();
    const later = (await store.vocab.list()).filter((i) => !isDue(i.srs, now)).map((i) => now + dueIn(i.srs, now));
    return later.length ? Math.min(...later) : undefined;
  };

  /** `focus`: a session started from a button here (Keep going), so focus goes to its first card. */
  async function start(focus = false): Promise<void> {
    clear(screen);
    last = null;
    let due: VocabItem[];
    try {
      const cards = await reviewCards(store, ctx.dict, Date.now());
      unsaved = new Map(cards.fresh.map((v) => [v.id, v]));
      due = [...cards.due, ...cards.fresh];
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message : tt('Could not read your vocabulary.'));
      return;
    }
    if (!alive) return;
    if (!due.length) { await showEmpty(); return; }
    session = new ReviewSession(due);
    revealed = false;
    leftAt = -1;
    showCard(focus);
  }

  // ------------------------------------------------------------ empty ---
  async function showEmpty(): Promise<void> {
    const next = await nextDueAmongAll();
    const words = await store.vocab.list();
    const total = words.length;
    if (!alive) return;
    clear(screen);
    const msg = total === 0
      ? [h('h2.rev-empty-title', null, tt('No cards yet')),
         h('p', null, tt('Words you look up or star while reading turn up here as flashcards.')),
         h('a.btn', { href: '#/' }, icon('book'), tt('Open the library'))]
      : [h('h2.rev-empty-title', null, tt('Nothing due right now')),
         h('p', null, next ? nextDueLine(next) : tt('You are all caught up.')),
         h('div.rev-empty-actions', null, practiceButton(words, true), h('a.btn', { href: '#/vocab' }, icon('list'), tt('See your words'))),
         h('p.rev-practice-note.muted', null, tt('Practice is extra: it doesn’t change when your cards are due.'))];
    // Pengu: waving at someone with no cards yet, jumping for someone who is all caught up.
    cardHost = null;
    const pengu = penguEl(total === 0 ? 'wave' : 'cheer', 'rev-pengu');
    screen.append(head(), h('div.card.rev-empty', null, pengu, ...msg));
    animatePengu(pengu, 'pop', 60);
    animatePengu(pengu, total === 0 ? 'wave' : 'hop', 380);
  }

  /** With nothing due (a long flight), the saved words that need it most can still be practiced, off the schedule. */
  function practiceButton(words: VocabItem[], primary: boolean): HTMLElement {
    return h(primary ? 'button.btn.btn-primary' : 'button.btn', { type: 'button', onclick: () => openPractice(ctx, practiceRows(words), tt('Your words')) }, icon('cards'), tt('Practice anyway'));
  }

  // -------------------------------------------------------------- card ---
  /**
   * Draws the current card. `moveFocus` after a grade (or Keep going): focus goes to the new card, so a screen reader reads it
   * and the keyboard carries on from it, unless focus was somewhere else on the page. A redraw (the dictionary loaded) keeps
   * focus on the card when it was there, and the first card never takes it.
   */
  function showCard(moveFocus = false): void {
    if (!session) return;
    const cur = session.current;
    if (!cur) { void showSummary(); return; }
    const was = document.activeElement;
    const take = moveFocus
      ? !was || was === document.body || screen.contains(was)
      : !!was && !!cardEl?.contains(was);
    clear(screen);

    const view = scriptView(settings.script, ctx.dictSync());
    const word = view.word(cur);
    const ta = textAttrs(word === cur.trad && cur.trad !== cur.simp);
    const lang = ta.lang;
    const len = [...word].length;
    const progress = h('div.rev-progress', {
      role: 'progressbar', 'aria-label': tt('Review progress'), 'aria-valuemin': 0, 'aria-valuemax': session.steps, 'aria-valuenow': session.stepsDone,
      'aria-valuetext': tt('{done} of {total} done', { done: session.done, total: session.total }),
    },
      h('div.rev-progress-fill', { style: `width:${(session.stepsDone / session.steps) * 100}%` }));
    const top = h('div.rev-top', null,
      h('a.rev-exit', { href: '#/vocab' }, icon('arrowLeft'), tt('Words')),
      h('span.rev-counter', null, tt('{done} of {total} done', { done: session.done, total: session.total })),
      // A card answered but not done yet: a new word is asked twice, so without this a first round looks as if nothing counted.
      session.toSeeAgain ? h('span.rev-left.muted', null, ttn(session.toSeeAgain, '{n} to see again', '{n} to see again')) : null,
    );

    // A learned word is asked both ways in turn: by itself, then by its meaning and its sentence with a gap, which is what it takes
    // to say or write it. Without a sentence that has the word, or a meaning in letters, it is asked by itself.
    const size = `${len > (isChinese() ? 4 : 12) ? ' rev-word-long' : len > (isChinese() ? 2 : 7) ? ' rev-word-mid' : ''}`;
    const wordEl = () => h('div', { class: `rev-word ${ta.cls}${size}`, lang }, word);
    const asked = asksMeaning(cur) ? gapWord({ ...practiceRow(cur), word }, view.text, ctx.dictSync(), word) : null;
    const gap = asked && canAsk(asked) && hasLetters(asked.hint) ? asked : null;
    meaningUp = !!gap;
    const blank = gap ? h('span.prc-blank', null, h('span.prc-sr', { lang: uiLocale() }, ` ${ttx('blank', 'the gap in a sentence')} `)) : null;
    const filled = () => h('mark', null, gap!.parts.match);
    const around = gap ? excerpt(gap.parts, 90) : null;
    const front = gap && around ? h('div.rev-front.rev-front-meaning', null,
      h('p.rev-ask', null, gap.hint),
      h('p', { class: `rev-ctx ${ta.cls}`, lang }, around.before, revealed ? filled() : blank, around.after),
    ) : h('div.rev-front', null,
      wordEl(),
      cur.context?.sentence
        ? h('p', { class: `rev-ctx ${ta.cls}`, lang }, contextEl(view.text(cur.context.sentence), [cur.simp, cur.trad], 'mark', 70, cur.id, placeOf(ctx, cur)))
        : null,
    );
    // Focus lands on the answer when it is shown (never on Again: a second Enter would grade the card).
    const back = h('div.rev-back', { hidden: !revealed, tabindex: -1, role: 'group', 'aria-label': tt('Answer') },
      gap ? wordEl() : null,
      h('div.rev-answer', null,
        pinyinEl(cur.pinyin, settings.pinyinStyle, settings.toneColors, 'rev-py'),
        canSpeak() ? h('button.icon-btn.rev-speak', { type: 'button', title: tt('Play audio (P)'), 'aria-label': tt('Play audio'), onclick: (e: Event) => { e.stopPropagation(); speakNow(); } }, icon('speaker')) : null,
      ),
      gap && gap.hint === cur.gloss ? null : h('p.rev-gloss', null, cur.gloss),
      cur.context?.sentence ? keptTranslation(ctx, cur.context.sentence, 'rev-ctx-tr') : null,
      cur.context?.bookTitle ? h('p.rev-source.muted', null, tt('From {title}', { title: view.text(cur.context.bookTitle) })) : null,
    );
    const reveal = h('button.btn.btn-primary.rev-reveal', { type: 'button', hidden: revealed, onclick: (e: Event) => { e.stopPropagation(); reveal_(); } },
      tt('Show answer'), h('span.kbd', null, tt('Space')));

    const iv = nextIntervals(cur.srs, Date.now());
    const simple = settings.reviewButtons !== 'detailed';
    const grades = h(simple ? 'div.rev-grades.rev-grades-simple' : 'div.rev-grades', { hidden: !revealed, role: 'group', 'aria-label': tt('How well did you remember it?') },
      simple
        ? SIMPLE.map((g, i) => h('button', { type: 'button', class: `rev-grade rev-grade-${g.key}`, onclick: (e: Event) => { e.stopPropagation(); void grade(g.grade); } },
          h('span.rev-grade-label', null, g.label()),
          h('span.rev-grade-key.kbd', null, String(i + 1))))
        : GRADES.map((g) => h('button', { type: 'button', class: `rev-grade rev-grade-${g.key}`, onclick: (e: Event) => { e.stopPropagation(); void grade(g.grade); } },
          h('span.rev-grade-label', null, tt(g.label)),
          h('span.rev-grade-iv', null, iv[g.key]),
          h('span.rev-grade-key.kbd', null, String(g.grade + 1)))));

    const card = h(revealed ? 'div.card.rev-card.rev-card-revealed' : 'div.card.rev-card', {
      tabindex: -1, role: 'group', 'aria-label': tt('Card {n} of {total}', { n: session.done + 1, total: session.total }),
      onclick: () => { if (!revealed) reveal_(); },
    }, front, back);
    // The screen's title, for screen readers: a session shows only the card.
    if (!cardHost) { cardHost = h('div.rev-card-host'); heldCard = null; streakEl = null; }
    if (heldCard !== card) { heldCard?.remove(); heldCard = card; cardHost.append(card); }
    cardEl = card;
    screen.append(pageTitle('review', tt('Review'), 'h1', 'rev-sr'), top, progress, cardHost, reveal, grades, tools(true));
    if (take) (revealed ? back : card).focus({ preventScroll: true });
    if (moveFocus) cameAt = performance.now();
    // After a grade the next word settles in as the last card leaves. It is on the card and usable at once: only its look
    // catches up.
    if (leftAt >= 0) {
      const wait = Math.max(0, 110 - (performance.now() - leftAt));
      play(front, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, delay: wait, easing: EASE_OUT, fill: 'backwards' });
      leftAt = -1;
    }
    showStreak(cardHost, session.streak);
    // On a touch screen, a swipe grades once the answer shows: right remembered, left forgotten (swipe.ts).
    attachSwipe(card, {
      ready: () => revealed && !busy && cardEl === card,
      labels: () => simple
        ? { left: SIMPLE[0].label(), right: SIMPLE[1].label() }
        : { left: tt(GRADES[0].label), right: tt(GRADES[2].label) },
      done: (dir, x, deg) => { void grade(dir > 0 ? 2 : 0, { x, deg }); },
    });

    function reveal_(): void {
      if (revealed) return;
      // Show answer hides itself: focus would fall to the page, so it goes to the answer instead (when it was on the card,
      // the button, or nowhere).
      const a = document.activeElement;
      const takeFocus = !a || a === reveal || a === document.body || card.contains(a);
      revealed = true;
      blank?.replaceWith(filled());
      back.hidden = false;
      reveal.hidden = true;
      grades.hidden = false;
      card.classList.add('rev-card-revealed');
      if (takeFocus) back.focus({ preventScroll: true });
      // The answer unfolds from the rule under the word, a small turn toward the reader, and the grades rise in under it.
      play(back, [{ opacity: 0, transform: 'perspective(900px) rotateX(-18deg) translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: EASE });
      play(grades, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, delay: 40, easing: EASE_OUT, fill: 'backwards' });
    }
    // Used by the key handler through the DOM so it always acts on the card on screen.
    screen.dataset.state = revealed ? 'back' : 'front';
    revealCurrent = reveal_;
  }

  let revealCurrent: () => void = () => {};

  /** The card on screen asks by the meaning. */
  let meaningUp = false;
  /** Is this card asked by its meaning this time? Every other review, once the word has left its minute steps. */
  const asksMeaning = (v: VocabItem): boolean => settings.reviewBothWays && !isLearning(v.srs) && v.srs.reps % 2 === 1;

  /** The quiet row under the main buttons, each button always at its own side: Undo once there is an answer to take back, and
   * (under a card) "I know this word". */
  function tools(card: boolean): HTMLElement {
    return h('div.rev-tools', null,
      last ? h('button.btn.btn-ghost.btn-sm.rev-undo', { type: 'button', onclick: () => void undo() }, tt('Undo'), h('span.kbd', null, 'U')) : null,
      card ? h('button.btn.btn-ghost.btn-sm.rev-know', { type: 'button', onclick: () => void know() }, icon('checkCircle'), tt('I know this word'), h('span.kbd', null, 'K')) : null);
  }

  /**
   * Three or more remembered in a row: a quiet line just over the card's top edge, in the room kept over it anyway, so nothing moves to make space for it in any language. It eases in when it first shows
   * and fades at the next forgotten word.
   */
  function showStreak(host: HTMLElement, run: number): void {
    if (run < 3) {
      const el = streakEl;
      streakEl = null;
      if (!el) return;
      el.setAttribute('aria-hidden', 'true');
      const fade = play(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: EASE_OUT, fill: 'forwards' });
      if (!fade) { el.remove(); return; }
      void fade.finished.then(() => el.remove(), () => el.remove());
      window.setTimeout(() => el.remove(), 600);
      return;
    }
    const text = ttn(run, '{n} in a row', '{n} in a row');
    if (streakEl) { streakEl.lastChild!.textContent = text; return; }
    streakEl = h('span.rev-streak', null, icon('check'), h('span', null, text));
    host.prepend(streakEl);
    play(streakEl, [{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE_OUT });
  }

  function speakNow(): void {
    const cur = session?.current;
    // Not before the answer when the card asks for the word.
    if (!cur || (meaningUp && !revealed)) return;
    void speak(cur.simp, { rate: settings.ttsRate, voice: settings.ttsVoice || undefined });
  }

  /**
   * The graded card leaves to the side of its grade (right remembered, left forgotten), a short slide and fade, from `from`
   * when a swipe already moved it. What leaves is a copy, hidden from screen readers and taps; the card itself stays put with
   * its words hidden, under the copy, until the next card takes its place.
   */
  function sendOff(card: HTMLElement | null, dir: 1 | -1, from = { x: 0, deg: 0 }): void {
    const host = card?.parentElement;
    if (!card || !host || !canMove(card)) return;
    const ghost = card.cloneNode(true) as HTMLElement;
    ghost.classList.add('rev-ghost');
    ghost.classList.remove('rev-card-drag');
    for (const a of ['tabindex', 'role', 'aria-label']) ghost.removeAttribute(a);
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    Object.assign(ghost.style, { top: `${card.offsetTop}px`, left: `${card.offsetLeft}px`, width: `${card.offsetWidth}px`, height: `${card.offsetHeight}px` });
    host.append(ghost);
    card.classList.add('rev-card-gone');
    card.style.transform = '';
    const at = `translateX(${from.x}px) rotate(${from.deg}deg)`;
    const to = `translateX(${from.x + dir * 72}px) rotate(${from.deg + dir * 2}deg)`;
    const anim = ghost.animate([{ transform: at }, { transform: to }], { duration: 200, easing: EASE_IN, fill: 'forwards' });
    // It fades sooner than it slides, so its words are nearly gone before the next ones come in under it.
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
    const gone = () => ghost.remove();
    void anim.finished.then(gone, gone);
    window.setTimeout(gone, 700);
    leftAt = performance.now();
  }

  async function grade(g: Grade, from?: { x: number; deg: number }): Promise<void> {
    if (!session || !session.current || busy || !revealed) return;
    busy = true;
    sendOff(cardEl, g === 0 ? -1 : 1, from);
    stopSpeaking();
    const cur = session.current;
    const now = Date.now();
    last = null;
    try {
      // A looked-up word joins the saved words the first time it is graded (unless it was saved meanwhile).
      const fresh = store.vocab.has(cur.id) ? undefined : unsaved.get(cur.id);
      if (fresh) await store.vocab.put({ ...fresh, addedAt: now });
      unsaved.delete(cur.id);
      // The schedule Undo puts back; none for a word this answer saved, which is then a new card again.
      const before = fresh ? null : (await store.vocab.get(cur.id))?.srs ?? null;
      const updated = await store.vocab.review(cur.id, g, now);
      session.answer(g, updated, now);
      last = {
        shown: true,
        back: async () => {
          if (!await store.undoReview(updated, before)) return false;
          if (fresh) unsaved.set(cur.id, fresh);
          return true;
        },
      };
    } catch (e) {
      // The word was probably removed in another tab; skip it rather than get stuck.
      console.error(e);
      ctx.toast(tt('Could not save that review. Skipping this card.'));
      session.skip();
    } finally {
      busy = false;
    }
    if (!alive) return;
    revealed = false;
    showCard(true);
  }

  /**
   * "I know this word": marked known just as the word card's own button marks it. A saved word's flashcard goes too, or it would
   * keep coming due here and on every other device. It is not an answer, so the summary does not count it as one.
   */
  async function know(): Promise<void> {
    // The second tap of a double tap lands on the next card's button, before anyone could have read that word.
    if (!session?.current || busy || performance.now() - cameAt < 350) return;
    busy = true;
    sendOff(cardEl, 1);
    stopSpeaking();
    const { id, simp } = session.current;
    const { known, vocab } = store;
    const shown = revealed;
    last = null;
    try {
      // Undo takes off only the mark made here: a word marked by hand before stays known, one learned from reading stays that.
      const learned = known.isAuto(id);
      const mark = learned || !known.has(id);
      const learnedHere = learned && known.all().includes(id);
      const card = await vocab.get(id);
      if (mark) await known.add([id]);
      if (card) await vocab.remove(id);
      session.skip();
      revealed = false;
      last = {
        shown,
        back: async () => {
          if (card && !await vocab.get(id)) await vocab.put(card);
          if (mark) await known.remove([id]);
          if (learnedHere) await known.add([id], { auto: true });
          return true;
        },
      };
    } catch (e) {
      ctx.toast(tt('Could not update {word}: {error}', { word: simp, error: String(e) }));
    } finally {
      busy = false;
    }
    if (alive) showCard(true);
  }

  /** Takes the last answer (or "I know this word") back: its card is on screen again as it was, with the counts and the run. */
  async function undo(): Promise<void> {
    if (!session || !last || busy) return;
    busy = true;
    stopSpeaking();
    const { back, shown } = last;
    let done = false;
    try {
      done = await back();
      last = null;
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message : String(e));
      return;
    } finally {
      busy = false;
    }
    if (!alive) return;
    // Reviewed again since on another device or in another tab: that later answer stands, and there is nothing to take back.
    if (!done) { screen.querySelector('.rev-undo')?.remove(); return; }
    session.undo();
    revealed = shown;
    leftAt = -1;
    showCard(true);
  }

  // ----------------------------------------------------------- summary ---
  async function showSummary(): Promise<void> {
    if (!session) return;
    const over = session;
    const s = over.summary();
    const next = await nextDueAmongAll();
    const [parts, words] = await Promise.all([reviewParts(store), store.vocab.list()]);
    const dueNow = parts.due + parts.fresh;
    // Undo meanwhile put the last card back.
    if (!alive || session !== over || over.current) return;
    const was = document.activeElement;
    const take = !was || was === document.body || screen.contains(was);
    clear(screen);
    // Each number counts up from 0 as its tile eases in (motion.ts). The count is for the eye: a screen reader reads the
    // number from a hidden copy, so it never hears the numbers on the way.
    const counts: [HTMLElement, number, (n: number) => string][] = [];
    const stat = (to: number, format: (n: number) => string, label: string) => {
      const value = h('div.rev-stat-value', { 'aria-hidden': 'true' }, format(to));
      counts.push([value, to, format]);
      return h('div.rev-stat', null, value, h('span.rev-sr', null, format(to)), h('div.rev-stat-label', null, label));
    };
    const whole = (n: number) => String(Math.round(n));
    const cheering = penguEl('cheer', 'rev-pengu rev-pengu-cheer');
    const title = h('h2.rev-summary-title', { tabindex: -1 }, tt('Session complete'));
    const summary = h('div.card.rev-summary', null,
      cheering,
      title,
      h('p.muted', null, tt('{a}, {b}', { a: ttn(s.cards, '{n} card', '{n} cards'), b: ttn(s.reviews, '{n} answer', '{n} answers') })),
      // Every word known already, none answered: no numbers to show ("0% remembered" would be wrong).
      s.reviews ? h('div.rev-stats', null,
        stat(s.recall, pct, tt('Remembered')),
        ...(settings.reviewButtons !== 'detailed'
          ? [stat(s.grades[0], whole, SIMPLE[0].label()), stat(s.grades[1] + s.grades[2] + s.grades[3], whole, SIMPLE[1].label())]
          : GRADES.map((g) => stat(s.grades[g.grade], whole, tt(g.label)))),
      ) : null,
      // Looked-up words are new cards, not due ones: said apart, as Vocabulary says them.
      h('p.rev-next', null, parts.due && parts.fresh
        ? ttn(parts.due, '{n} more card due now, and {fresh} new from words you looked up.', '{n} more cards due now, and {fresh} new from words you looked up.', { fresh: num(parts.fresh) })
        : parts.due ? ttn(parts.due, '{n} more card due now.', '{n} more cards due now.')
        : parts.fresh ? ttn(parts.fresh, '{n} new card from words you looked up.', '{n} new cards from words you looked up.')
        : next ? nextDueLine(next) : tt('All your cards are scheduled.')),
      h('div.rev-summary-actions', null,
        dueNow ? h('button.btn.btn-primary', { type: 'button', onclick: () => void start(true) }, tt('Keep going')) : words.length ? practiceButton(words, true) : null,
        h('a.btn', { href: '#/vocab' }, icon('list'), tt('Back to words')),
        h('a.btn.btn-ghost', { href: '#/' }, tt('Library')),
      ),
    );
    screen.append(head(), summary, tools(false));
    // The card had the focus and is gone: the title takes it, so a screen reader reads the result and Tab goes on from there.
    if (take) title.focus({ preventScroll: true });
    // A session finished. The paper and Pengu's cheer are for one that cleared everything due, with a few cards in it; any other
    // session ends with a small hop, so the burst still means something on the 50th day (celebrate.ts).
    if (s.reviews > 0) {
      const cleared = dueNow === 0 && s.cards >= 5;
      if (cleared) celebrate(summary);
      animatePengu(cheering, cleared ? 'cheer' : 'hop', 180);
      counts.forEach(([value, to, format], i) => {
        const delay = 120 + i * 50;
        play(value.parentElement, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 280, delay, easing: EASE_OUT, fill: 'backwards' });
        countUp(value, to, format, 600, delay);
      });
    }
    cardHost = null;
    cardEl = null;
  }

  // -------------------------------------------------------------- keys ---
  function onKey(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    // Practice opens over the summary and has keys of its own.
    if (document.querySelector('dialog[open], .prc-overlay')) return;
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    // Undo works over the summary too: the last card's answer is as easy to get wrong as any.
    if (e.key === 'u' || e.key === 'U') { if (!e.repeat) void undo(); return; }
    if (!session?.current) return;
    // A focused button is pressed by Space and Enter, a link only by Enter: after a click on Review in the menu the focus is on
    // that link, and Space still shows the answer.
    const onControl = !!t && (t.tagName === 'BUTTON' || (t.tagName === 'A' && e.key === 'Enter'));
    if ((e.key === ' ' || e.key === 'Enter') && !onControl) {
      e.preventDefault();
      if (revealed) return;
      // The link lets go, so the focus moves on to the answer (reveal_) and the next keys are the card's.
      if (t?.tagName === 'A') t.blur();
      revealCurrent();
      return;
    }
    // Simple: 1 is Forgot, and 2 (or Anki's 3 and 4) Got it.
    const simple = settings.reviewButtons !== 'detailed';
    if (e.key >= '1' && e.key <= '4') {
      if (!revealed) return;
      e.preventDefault();
      void grade(simple ? (e.key === '1' ? SIMPLE[0].grade : SIMPLE[1].grade) : (Number(e.key) - 1) as Grade);
    } else if (e.key === 'p' || e.key === 'P') {
      speakNow();
    } else if (e.key === 'k' || e.key === 'K') {
      // Not while it is held down: it would mark one word after another.
      if (!e.repeat) void know();
    }
  }
  document.addEventListener('keydown', onKey);
  const offSettings = ctx.settings.subscribe((s) => { settings = s; });

  void start();
  // Sentences follow the reader's script, which needs the dictionary: draw the card again once it has loaded.
  // Not while a grade is being saved: the next card is drawn right after, with the dictionary.
  if (settings.script !== 'original' && !ctx.dictSync()) void ctx.dict().then(() => { if (alive && session?.current && !busy) showCard(); }, () => {});
  return () => {
    alive = false;
    document.removeEventListener('keydown', onKey);
    offSettings();
    stopSpeaking();
  };
};
