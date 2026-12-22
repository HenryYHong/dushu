// Writing a word by hand, stroke by stroke, in Practice ("Write") and on the word card. hanzi-writer checks each stroke against the
// same stroke data the word card animates (popup/writer.ts), so a word whose characters were saved for offline use can be written
// with no connection. Chinese only: the data draws characters as they are written in China.
import { h } from '../dom';
import { tt } from '../../i18n';
import { hasNoStrokes, strokeDataPossible } from '../../core/offlinePack';
import { loadStrokes } from '../popup/writer';

/** A longer word is not written: a whole saying in one go is a task, not a card. */
const MAX_CHARS = 6;
/** Tries at one stroke before it is shown. */
export const TRIES = 3;
/** How long a word's strokes are waited for while another word could be written instead. Saved ones are there at once. */
const LATE_MS = 2500;
/** How long a finished character stays before the next one is written. */
const REST_MS = 550;

/** Whether every character of the word is one the stroke data can have. */
export function canWrite(word: string): boolean {
  const chars = [...word];
  return chars.length > 0 && chars.length <= MAX_CHARS && chars.every((c) => /\p{Script=Han}/u.test(c) && strokeDataPossible(c) && !hasNoStrokes(c));
}

/** Fetches a word's strokes ahead of its turn; whether they came. */
export const strokesReady = (word: string): Promise<boolean> => Promise.all([...word].map(loadStrokes)).then(() => true, () => false);

export interface Pad {
  el: HTMLElement;
  /** Draws the character that is being written, then lets the reader write it. */
  showMe(): void;
  /** Nothing of it is called any more. */
  stop(): void;
}

/**
 * The square a word is written in, one character after another. Null when the strokes of one of them cannot be had; 'late' when they
 * are slow to come (Wi-Fi with no internet says nothing at all) and `wait` is not set. `written` is told of each finished
 * character, `done` of the last one: `alone` is false when a stroke had to be shown.
 */
export async function createPad(word: string, opts: { size: number; wait: boolean; written: (index: number) => void; done: (alone: boolean) => void }): Promise<Pad | null | 'late'> {
  const chars = [...word];
  const all = Promise.all([import('hanzi-writer'), ...chars.map(loadStrokes)]).catch(() => null);
  const got = await (opts.wait ? all : Promise.race([all, new Promise<'late'>((r) => { setTimeout(() => r('late'), LATE_MS); })]));
  if (!got || got === 'late') return got;
  const [mod, ...data] = got;
  const style = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const el = h('div.wr-pad', { role: 'img', 'aria-label': tt('Write the word here, stroke by stroke.'), style: `width:${opts.size}px;height:${opts.size}px` });
  let over = false;
  let alone = true;
  let showing = false;
  // Between two characters: "Show me" pressed then is for the one to come.
  let resting = false;
  let asked = false;
  let writer: InstanceType<typeof mod.default> | null = null;

  const quiz = (i: number) => {
    void writer?.quiz({
      showHintAfterMisses: TRIES,
      leniency: 1.2,
      onMistake: (s) => { if (s.mistakesOnStroke >= TRIES) alone = false; },
      onComplete: () => {
        if (over) return;
        opts.written(i);
        if (i === chars.length - 1) { opts.done(alone); return; }
        resting = true;
        setTimeout(() => { if (!over) next(i + 1); }, REST_MS);
      },
    });
  };
  const next = (i: number) => {
    // A writer cannot be given another size or character without a flash of the old one, so each character has its own.
    el.replaceChildren();
    writer = mod.default.create(el, chars[i], {
      width: opts.size,
      height: opts.size,
      padding: Math.round(opts.size / 14),
      showCharacter: false,
      showOutline: false,
      strokeColor: color('--text', '#222'),
      radicalColor: color('--text', '#222'),
      drawingColor: color('--text', '#222'),
      highlightColor: color('--accent', '#b8402e'),
      highlightCompleteColor: color('--ok', '#2f7a4b'),
      drawingWidth: Math.max(5, Math.round(opts.size / 40)),
      strokeAnimationSpeed: 1.2,
      delayBetweenStrokes: 180,
      charDataLoader: (_c: string, onComplete: (d: never) => void) => onComplete(data[i] as never),
    });
    at = i;
    resting = false;
    quiz(i);
    if (asked) { asked = false; showMe(); }
  };
  const showMe = () => {
    const w = writer;
    if (resting) { asked = true; return; }
    if (over || showing || !w) return;
    showing = true;
    alone = false;
    w.cancelQuiz();
    void Promise.resolve(w.animateCharacter()).then(() => new Promise((r) => { setTimeout(r, REST_MS); })).then(() => {
      showing = false;
      // It starts empty again: a character is learned by writing it, not by watching it.
      if (!over && w === writer) { void w.hideCharacter({ duration: 200 }); quiz(at); }
    });
  };
  let at = 0;
  next(0);

  return {
    el,
    showMe,
    stop() {
      over = true;
      writer?.cancelQuiz();
    },
  };
}
