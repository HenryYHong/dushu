// "Listen" in Practice: the word is read aloud, and its meaning is one of four choices. No DOM here so it can be tested in Node.
import type { Dictionary, LookupRow } from '../../types';
import { isChinese, lang } from '../../lang/active';
import { hasLetters } from '../../lang/words';
import { GAP_CHOICES, OUTSIDE, kindOf, sameWord, shuffle, type GapWord } from './gap';

export interface HearQuestion {
  word: GapWord;
  /** Four meanings. */
  choices: string[];
  /** Which of `choices` is the word's. */
  answer: number;
}

/** A choice this long still fits its button on a phone. */
const MEANING_MAX = 46;

/** A sense that is a note on grammar, not a meaning: "used to express the comparative", "The most common adverb of negation". */
const NOTE = /^(?:used\b|(?:the )?most common\b|(?:indicat|express|denot|introduc|mark|form)(?:e?s|ing)\b)|\b(?:nominali[sz]ation|plural|inflection|participle|diminutive|feminine|comparative|superlative|form|spelling) of\b/i;

/**
 * The start of a meaning: its first two senses when they are short, without what is explained in parentheses after a word ("to hear
 * (to perceive sounds through the ear)"). What stands before one stays: "(small) chair".
 */
export function shortMeaning(hint: string): string {
  let plain = hint;
  // Inner parentheses first; one a cut meaning never closed goes to the end.
  for (let was = ''; was !== plain;) { was = plain; plain = plain.replace(/(?<=\S)\s*[(（][^()（）]*[)）]/g, ''); }
  plain = plain.replace(/(?<=\S)\s*[(（][^)）]*$/, '');
  const parts = plain.split(/\s*[;；/]\s*/).map((s) => s.trim()).filter((s) => hasLetters(s) && !NOTE.test(s));
  let out = parts[0] ?? '';
  if (parts[1] && `${out}; ${parts[1]}`.length <= MEANING_MAX) out = `${out}; ${parts[1]}`;
  if (out.length <= MEANING_MAX) return out;
  const cut = out.slice(0, MEANING_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), MEANING_MAX - 14)).replace(/[\s,(]+$/, '')}…`;
}

const readingKey = (w: GapWord): string => w.row.pinyin.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Can the word be asked about by its sound? It needs a meaning to choose. A single character with more than one reading is left
 * out: a voice given 行 alone may well say háng where the reader met xíng.
 */
export function canHear(w: GapWord, dict: Dictionary | null): boolean {
  if (!hasLetters(shortMeaning(w.hint))) return false;
  if (!isChinese() || [...w.row.word].length > 1) return true;
  return new Set((dict?.lookup(w.row.word) ?? []).map((e) => e.pinyin.toLowerCase())).size <= 1;
}

/** What the voice is given: the word, but the reading of a lone kanji, which a voice may read another way (上 ue or kami). */
export const spokenForm = (r: LookupRow): string => (lang().id === 'ja' && r.pinyin && /^\p{Script=Han}$/u.test(r.word) ? r.pinyin : r.word);

/** Do the two sound the same, so that hearing one does not rule out the other? (他 and 她.) */
function sameSound(a: GapWord, b: GapWord): boolean {
  if (a.form.toLowerCase() === b.form.toLowerCase()) return true;
  const k = readingKey(a);
  return !!k && k === readingKey(b);
}

/**
 * The question for a word: four meanings in no order. The wrong ones are of the words most like it in kind and length, this run's
 * (`run`) before the reader's other words (`others`), and never one that would be right too. Null when there are too few.
 */
export function hearQuestion(w: GapWord, run: readonly GapWord[], others: readonly GapWord[], dict: Dictionary | null, rand: () => number = Math.random): HearQuestion | null {
  const right = shortMeaning(w.hint);
  if (!hasLetters(right)) return null;
  const kind = kindOf(w, dict).pos;
  const far = (x: GapWord): number => {
    const pos = kindOf(x, dict).pos;
    const by = Math.abs([...w.form].length - [...x.form].length);
    return (kind && pos && kind !== pos ? 4 : 0) + (lang().spaced ? Math.min(3, Math.floor(by / 3)) : Math.min(6, by * 3));
  };
  const near = [...shuffle(run, rand).map((x) => ({ x, from: 0 })), ...shuffle(others, rand).map((x) => ({ x, from: OUTSIDE }))]
    .filter(({ x }) => x.row.gloss && !sameWord(w, x, dict) && !sameSound(w, x))
    .map(({ x, from }) => ({ meaning: shortMeaning(x.hint), far: from + far(x) }))
    .sort((a, b) => a.far - b.far);
  const taken = new Set([right.toLowerCase()]);
  const wrong: string[] = [];
  for (const { meaning } of near) {
    if (!hasLetters(meaning) || taken.has(meaning.toLowerCase())) continue;
    taken.add(meaning.toLowerCase());
    wrong.push(meaning);
    if (wrong.length === GAP_CHOICES - 1) break;
  }
  if (wrong.length < GAP_CHOICES - 1) return null;
  const choices = shuffle([right, ...wrong], rand);
  return { word: w, choices, answer: choices.indexOf(right) };
}
