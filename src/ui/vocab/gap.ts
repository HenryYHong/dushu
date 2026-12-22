// "Fill the gap" in Practice: questions made from the reader's own words and the sentences they were met in. The word is taken
// out of its sentence, its meaning is the hint, and it is one of four choices. No DOM here so it can be tested in Node.
import type { Dictionary, LookupRow, Script } from '../../types';
import { detectScript } from '../../core/text';
import { activeEngine, isChinese, lang } from '../../lang/active';
import { hasLetters, safeLookup } from '../../lang/words';
import { splitContext, type ContextParts } from './model';

/** Choices in a question. A run with fewer words than this to ask about has no "Fill the gap". */
export const GAP_CHOICES = 4;

export const shuffle = <T>(list: readonly T[], rand: () => number = Math.random): T[] => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

/** What makes two words look like the same kind of thing, as far as the dictionary says; '' where it does not. */
interface Kind {
  /** Part of speech: "noun". Chinese has no such column, so its verbs, names and grammar words are told by their meanings. */
  pos: string;
  /** The form it stands in: "plural", "past tense". */
  form: string;
  gender: string;
  /** The form as it is written inside a sentence: "la" for the La a sentence starts with, but Haus stays Haus. */
  plain: string;
}

/** One of the reader's words, ready to be asked about or to be a wrong choice. */
export interface GapWord {
  row: LookupRow;
  /** Its sentence around it, in the reader's script; null when it has none, or the word is not in it. */
  parts: ContextParts | null;
  /** The word as it stands in its sentence (fuimos, not ir), else as it was saved. */
  form: string;
  /** Its meaning, with the word itself taken out of it. */
  hint: string;
  /** Worked out when first asked for: a run may have hundreds of words. */
  kind?: Kind;
}

export interface GapQuestion {
  word: GapWord;
  parts: ContextParts;
  hint: string;
  choices: string[];
  /** Which of `choices` is the word. */
  answer: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The meaning with the word itself taken out, so "hotel" is no hint for hotel, nor "abbr. for 北京" for 北京. */
export function hintOf(gloss: string, words: readonly string[]): string {
  const low = gloss.toLowerCase();
  const own = [...new Set(words)].filter((w) => w && low.includes(w.toLowerCase())).sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  if (!own) return gloss;
  return gloss.replace(lang().spaced ? new RegExp(`(?<![\\p{L}\\p{M}])(?:${own})(?![\\p{L}\\p{M}])`, 'giu') : new RegExp(own, 'g'), '…');
}

/** A looked-up or saved word as this mode uses it. `text` puts it in the reader's script (render.ts scriptView), as `word` is. */
export function gapWord(row: LookupRow, text: (s: string) => string, dict: Dictionary | null, word = text(row.word)): GapWord {
  const sentence = row.context?.sentence ? text(row.context.sentence) : '';
  const place = { at: row.context?.at, reading: row.pinyin, dict };
  // The key last and alone: folded, it can be another word of the same sentence.
  const parts = sentence ? splitContext(sentence, [word, row.word], row.id, place) ?? splitContext(sentence, [row.id], undefined, place) : null;
  const form = parts?.match ?? word;
  return { row, parts, form, hint: hintOf(row.gloss, [form, word, row.word, row.id]) };
}

/** Is there something to ask: a sentence with the word and more in it, and a meaning to go by? */
export const canAsk = (w: GapWord): w is GapWord & { parts: ContextParts } =>
  !!w.parts && hasLetters(w.parts.before + w.parts.after) && hasLetters(w.hint);

/** The single meanings of a gloss, folded so "to look at" and "a look" are the same one. */
function meanings(gloss: string): string[] {
  const own = gloss.toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[;,/；，、。]/)
    .map((m) => m.replace(/…/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:(?:to|be|an?|the)\s)+/, '').replace(/(?:\s(?:at|to|for|of|with|on|upon|about|into))+$/, ''))
    .filter(Boolean);
  return own.length ? own : [gloss.toLowerCase().trim()];
}

/** One word that begins the other is nearly the same meaning: often, oftentimes. */
const alike = (a: string, b: string): boolean =>
  a === b || (Math.min(a.length, b.length) >= 4 && !/\s/.test(a + b) && (a.startsWith(b) || b.startsWith(a)));

/** Would `b` be right in the gap `a` left, as the same word or as another word for the same thing? */
export function sameWord(a: GapWord, b: GapWord, dict: Dictionary | null): boolean {
  const names = (w: GapWord) => [w.row.id, w.row.word, w.form].map((x) => (isChinese() ? dict?.toSimplified(x) ?? x : x.toLowerCase()));
  const own = new Set(names(a));
  if (names(b).some((n) => own.has(n))) return true;
  const means = meanings(a.row.gloss);
  return meanings(b.row.gloss).some((m) => means.some((x) => alike(x, m)));
}

const isUpper = (s: string) => !!s && s[0] !== s[0].toLocaleLowerCase(lang().tag);
const allUpper = (s: string) => [...s].length > 1 && s === s.toLocaleUpperCase(lang().tag) && s !== s.toLocaleLowerCase(lang().tag);
const first = (s: string, up: boolean) => {
  const [c = ''] = s;
  return (up ? c.toLocaleUpperCase(lang().tag) : c.toLocaleLowerCase(lang().tag)) + s.slice(c.length);
};

export function kindOf(w: GapWord, dict: Dictionary | null): Kind {
  return (w.kind ??= readKind(w, dict));
}
function readKind(w: GapWord, dict: Dictionary | null): Kind {
  const engine = activeEngine();
  if (engine) {
    const lu = safeLookup(engine, w.form, undefined, w.parts ? w.parts.before + w.parts.match + w.parts.after : undefined);
    const e = lu.entries.find((x) => engine.normalize(x.head) === w.row.id) ?? lu.entries[0];
    const lower = allUpper(w.form) ? w.form.toLocaleLowerCase(lang().tag) : w.form;
    const plain = e && lang().spaced && isUpper(w.form) ? first(lower, isUpper(e.head)) : w.form;
    return { pos: e?.senses[0]?.pos?.replace(/\s*\(.*$/, '') ?? '', form: lu.form ?? '', gender: e?.gender ?? '', plain };
  }
  // The meaning kept may be in Chinese (lang/ownDictionary.ts); the dictionary's own is in English.
  const def = (/[a-z]/i.test(w.row.gloss) ? w.row.gloss : dict?.lookup(w.row.word)[0]?.defs[0] ?? '').replace(/^(?:\([^)]*\)\s*)+/, '');
  const pos = !def ? '' : /^to\s/.test(def) ? 'verb' : /^surname\b|^name$|\bname\b.*\d{3}/.test(def) ? 'name'
    : /\b(?:particle|classifier|conjunction|preposition|prefix|suffix)\b/.test(def) ? 'grammar' : 'other';
  return { pos, form: '', gender: '', plain: w.form };
}

/** How far a wrong choice is from the word: 0 is just like it. Length weighs more where a word is one or two characters. */
function distance(w: GapWord & { parts: ContextParts }, other: GapWord, dict: Dictionary | null): number {
  const a = kindOf(w, dict);
  const b = kindOf(other, dict);
  const by = Math.abs([...w.form].length - [...other.form].length);
  let far = lang().spaced ? Math.min(3, Math.floor(by / 3)) : Math.min(6, by * 3);
  if (a.pos && b.pos) far += a.pos !== b.pos ? 4 : (a.form !== b.form ? 1 : 0) + (a.gender !== b.gender ? 1 : 0);
  // A capital in the middle of a sentence is a noun (German) or a name, and "l’" or "an" wants a vowel after it.
  if (lang().spaced && !isUpper(w.form) && isUpper(b.plain)) far += 3;
  const vowel = (s: string) => /^[aeiouhy]/i.test(s.normalize('NFD'));
  if (/(?:['’]|\ban?\s)$/i.test(w.parts.before) && vowel(w.form) !== vowel(other.form)) far += 2;
  return far;
}

/** `other` as it would be written in the gap `w` left: its capitals (La, casa) and its script never tell it from the word. */
function dressed(other: GapWord, w: GapWord, script: Script, dict: Dictionary | null): string {
  if (lang().spaced) {
    const { plain } = kindOf(other, dict);
    return allUpper(w.form) ? plain.toLocaleUpperCase(lang().tag) : isUpper(w.form) ? first(plain, true) : plain;
  }
  if (!isChinese() || !dict) return other.form;
  if (script === 'simplified') return dict.toSimplified(other.form);
  // Already traditional: converting it again could change it (后, an empress, to 後).
  return script === 'traditional' && dict.toSimplified(other.form) === other.form ? dict.toTraditional(other.form) : other.form;
}

/** What another word is worth less for coming from outside this run: enough to stay behind one as alike, not one unlike the word. */
export const OUTSIDE = 2;

/**
 * The question for a word: its sentence with a gap, its meaning, and four choices in no order. The wrong ones are the words most
 * like it in length and kind, this run's (`run`) before the reader's other words (`others`), and never one that would be right
 * too. Null when there is nothing to ask, or fewer than three such words.
 */
export function gapQuestion(w: GapWord, run: readonly GapWord[], others: readonly GapWord[], dict: Dictionary | null, rand: () => number = Math.random): GapQuestion | null {
  if (!canAsk(w)) return null;
  // A book is in one script, but a reader who sees each book as it is written can have words of both.
  let script = detectScript(w.parts.before + w.form + w.parts.after);
  if (script === 'unknown') script = detectScript(run.map((x) => (x.parts ? x.parts.before + x.form + x.parts.after : x.form)).join(''));
  const wrong: string[] = [];
  const taken = new Set([w.form.toLowerCase()]);
  const byDistance = [...shuffle(run, rand).map((x) => ({ x, from: 0 })), ...shuffle(others, rand).map((x) => ({ x, from: OUTSIDE }))]
    .filter(({ x }) => x.row.gloss && !sameWord(w, x, dict))
    .map(({ x, from }) => ({ x, far: from + distance(w, x, dict) }))
    .sort((a, b) => a.far - b.far);
  for (const { x } of byDistance) {
    const form = dressed(x, w, script, dict);
    if (taken.has(form.toLowerCase())) continue;
    taken.add(form.toLowerCase());
    wrong.push(form);
    if (wrong.length === GAP_CHOICES - 1) break;
  }
  if (wrong.length < GAP_CHOICES - 1) return null;
  const choices = shuffle([w.form, ...wrong], rand);
  return { word: w, parts: w.parts, hint: w.hint, choices, answer: choices.indexOf(w.form) };
}

/**
 * The reader's words outside this run that wrong choices can come from, newest first, one row per word. A word both looked up and
 * saved is taken as it was looked up: that row has the form that was on the page.
 */
export function otherWords(run: readonly LookupRow[], looked: readonly LookupRow[], saved: readonly LookupRow[], max = 150): LookupRow[] {
  const newest = (a: LookupRow, b: LookupRow) => b.last - a.last;
  const had = new Set(run.map((r) => r.id));
  return [...[...looked].sort(newest), ...saved].filter((r) => !had.has(r.id) && !!had.add(r.id)).sort(newest).slice(0, max);
}
