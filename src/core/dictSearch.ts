// Searching a dictionary by what a learner can type: the word, how it is said, or what it means. Nothing is indexed ahead: a
// search reads the rows once (tens of milliseconds), so it costs no memory and works offline like the dictionary itself.
import type { DictEntry } from '../types';
import { hasHan } from './text';
import { numberedToMarked } from './pinyin';

// ---------------------------------------------------------------- query ---

/** What was typed, without the marks around it ("¿qué tal?", "hello!"), and no longer than any word is. */
export const cleanQuery = (query: string): string => query.slice(0, 200).normalize('NFC').replace(/[’‘ʼ]/g, "'").replace(/\s+/g, ' ')
  .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').slice(0, 100);

// ------------------------------------------------------------- meanings ---

/** A meaning as typed, ready to be looked for in glosses. */
export interface GlossQuery {
  /** Lower case, without a leading "to", "a" or "the". */
  text: string;
  /** Typed with "to": a verb is wanted. */
  verb: boolean;
  /** Finds it as whole words (Chinese meanings have no spaces: anywhere). */
  re: RegExp;
  /** A word that is in half of all glosses (to, of, in), or one letter: only a gloss that is nothing else will do. */
  whole: boolean;
  /** Its longest word as glosses may have it. A gloss with none of them cannot match, and asking that is quick. */
  probes: readonly string[];
}

const bare = (s: string): string => s.replace(/^(?:to be|to|an|a|the)\s+/, '');
const COMMON = new Set('to the a an of in on at for with and or by as be is it one from that not into up out sth sb'.split(' '));
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export function glossQuery(query: string): GlossQuery | null {
  const typed = cleanQuery(query).toLowerCase();
  const text = bare(typed);
  if (!text) return null;
  const esc = escapeRegExp(text);
  const verb = /^to\s/.test(typed);
  if (hasHan(text)) return { text, verb, whole: false, re: new RegExp(esc, 'iu'), probes: [text] };
  // A hyphen is a matter of taste: e-mail, email; X-ray, X ray.
  const loose = esc.replace(/(?<=[\p{L}\p{N}])-(?=[\p{L}\p{N}])/gu, '[- ]?');
  const longest = text.split(/[ -]/).reduce((a, b) => (b.length > a.length ? b : a));
  const whole = COMMON.has(text) || /^[a-z]$/.test(text);
  return {
    text, verb, whole,
    re: whole ? new RegExp(`(?:^|[;,|\\t}] ?)(?:to )?${esc}(?=$|[;,|\\t?!]| \\()`, 'i') : new RegExp(`(?:^|[^\\p{L}\\p{N}])${loose}(?![\\p{L}\\p{N}])`, 'iu'),
    probes: [...new Set([longest, longest.charAt(0).toUpperCase() + longest.slice(1), longest.toUpperCase()])],
  };
}

/** The same query, for a word glosses write in capitals of their own (iPhone, McDonald's): every gloss is read. */
export const anyCapitals = (q: GlossQuery): GlossQuery => ({ ...q, probes: [''] });

/** Whether a gloss, or a line of them, has what was typed. */
export function glossHas(text: string, q: GlossQuery): boolean {
  for (const p of q.probes) if (text.includes(p)) return q.re.test(text);
  return false;
}

/** Without its remarks, one inside another too: "library (in a school)", "dog (Canis (lupus) familiaris)". */
function withoutRemarks(s: string): string {
  if (!s.includes('(')) return s;
  let out = '';
  let depth = 0;
  for (const c of s) {
    if (c === '(') depth++;
    else if (c === ')') { if (depth) depth--; out += ' '; }
    else if (!depth) out += c;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** How well one gloss answers the query: 0 not at all, about 100 when it is exactly what was typed. */
export function glossScore(gloss: string, q: GlossQuery): number {
  if (!glossHas(gloss, q)) return 0;
  const low = gloss.toLowerCase();
  const plain = withoutRemarks(low);
  // Only in a remark: 辣 is "hot (spicy)".
  if (!q.re.test(plain)) return low.includes(`(${q.text})`) ? 60 : 8;
  let best = 20;
  const hyphen = q.text.includes('-') && !low.includes(q.text);
  plain.split(/[;,；，、]/).forEach((part, i) => {
    let p = part.trim().replace(/[?!.…]+$/, '');
    if (hyphen) p = p.replace(q.re, (m) => m.replace(/[\p{L}\p{N}].*/u, q.text));
    const b = bare(p);
    let s = 0;
    // (Chinese meanings mark an adjective or adverb: happy 高兴的.)
    if (b === q.text || p === q.text || p === `${q.text}的` || p === `${q.text}地`) {
      // "station" is the noun before "to station", but "run" may be either.
      s = 100 - (/^to\s/.test(p) === q.verb ? 0 : q.verb ? 12 : 5) - (plain.length < low.length ? 4 : 0);
    } else if (q.re.test(p)) {
      // "train station" is a station; a "station wagon" is not.
      const words = Math.min(b.split(' ').length - q.text.split(' ').length, 6);
      s = b.endsWith(q.text) ? 84 - 6 * words : b.startsWith(q.text) ? 40 - 4 * words : 20;
    }
    best = Math.max(best, s - 3 * Math.min(i, 4));
  });
  return best;
}

/** The best of a word's glosses, the first meanings counting more; `at` is the gloss it was. */
export function bestGloss(glosses: readonly string[], q: GlossQuery): { score: number; at: number } {
  let score = 0;
  let at = -1;
  for (let i = 0; i < glosses.length; i++) {
    const s = glossScore(glosses[i], q);
    if (!s) continue;
    const v = Math.max(1, s - 6 * Math.min(i, 5));
    if (v > score) { score = v; at = i; }
  }
  return { score, at };
}

/** A meaning few speakers use, or only some: after the plain ones. */
export const FRINGE = /archaic|obsolete|dated|rare\b|slang|vulgar|colloquial|informal|dialect|regional|historical|poetic|literary|derogatory/i;
export const PLACE = /^\p{Lu}/u;

/** How well a word's senses answer the query, the first counting more and one marked rare, old or local less. */
export function bestSense(senses: readonly { glosses: readonly string[]; notes?: readonly string[] }[], q: GlossQuery): number {
  let best = 0;
  senses.forEach((s, i) => {
    const { score } = bestGloss(s.glosses, q);
    if (!score) return;
    const fringe = s.notes?.some((n) => FRINGE.test(n) || PLACE.test(n)) ? 25 : 0;
    // What a word means second is seldom what is looked for (次 is "next", then "stage, station").
    best = Math.max(best, score - (i ? 14 + 6 * Math.min(i, 5) : 0) - fringe, 1);
  });
  return best;
}

// -------------------------------------------------------------- Chinese ---

export interface ChineseRows {
  /** Every entry under its simplified spelling (and more keys, which are skipped). */
  rows: ReadonlyMap<string, readonly DictEntry[]>;
  freq(simp: string): number;
  /** HSK level of the word in that reading, 1 to 7 (7 = 7 to 9). */
  level(entry: DictEntry): number | undefined;
  /** The word is on the HSK list in some reading. */
  listed(simp: string): boolean;
  toSimplified(text: string): string;
}

/** Pinyin as typed: letters only, ü as v; with the tones when any were typed (tú, tu2). */
interface PinyinQuery { key: string; toned?: string; marked: boolean; /** Where the typed syllables end, when they were typed apart: xi'an, tu shu guan. */ ends: number[] }

const TONE_MARKS = /[̀́̄̌]/;

function pinyinQuery(query: string): PinyinQuery | null {
  const s = query.toLowerCase().replace(/u:/g, 'ü').replace(/[\s'’‘·-]/g, '').normalize('NFC');
  const marked = TONE_MARKS.test(s.normalize('NFD'));
  const flat = s.normalize('NFD').replace(new RegExp(TONE_MARKS, 'g'), '').normalize('NFC');
  const key = flat.replace(/ü/g, 'v').replace(/[1-5]/g, '');
  if (!/^[a-z]+$/.test(key)) return null;
  const ends: number[] = [];
  let n = 0;
  for (const part of query.normalize('NFD').replace(/u:/gi, 'v').split(/[\s'’‘·-]+/)) { n += part.replace(/[^a-z]/gi, '').length; ends.push(n); }
  return { key, marked, ends: ends.slice(0, -1), toned: marked ? s : /[1-5]/.test(s) ? flat.replace(/v/g, 'ü') : undefined };
}

function pinyinScore(e: DictEntry, q: PinyinQuery): number {
  // Its first letter, capital or not.
  if ((e.pinyin.charCodeAt(0) | 32) !== q.key.charCodeAt(0)) return 0;
  const syllables = e.pinyin.toLowerCase().split(' ');
  const plain = syllables.map((s) => s.replace(/[^a-zü]/g, '').replace(/ü/g, 'v'));
  let whole = plain.join('');
  // A keyboard without ü: lv, or lu.
  let loose = 0;
  if (!whole.startsWith(q.key) && whole.includes('v')) { whole = whole.replace(/v/g, 'u'); loose = 8; }
  if (!whole.startsWith(q.key)) return 0;
  const ends: number[] = [];
  for (const p of plain) ends.push((ends[ends.length - 1] ?? 0) + p.length);
  if (q.ends.some((n) => !ends.includes(n))) return 0;
  if (whole.length > q.key.length) {
    if (q.key.length < 2) return 0;
    return (ends.includes(q.key.length) ? 42 : 26) - 2 * Math.min(whole.length - q.key.length, 8) - loose;
  }
  if (!q.toned) return 92 - loose;
  const toned = q.marked ? syllables.map((s) => numberedToMarked(s)).join('').normalize('NFC') : syllables.join('');
  return toned === q.toned ? 110 : 45;
}

/** An entry's senses with the one that was searched for first (silver: argent "silver", not "money"), for its row, card and flashcard. */
export function searchedSense<S extends { glosses: readonly string[]; notes?: readonly string[] }>(senses: readonly S[], q: GlossQuery): S[] {
  if (senses.length < 2 || !senses.slice(1).some((s) => s.glosses.some((g) => glossHas(g, q)))) return [...senses];
  const scores = senses.map((s) => bestSense([s], q));
  const at = scores.indexOf(Math.max(...scores));
  if (at < 1 || scores[at] < 80 || scores[0] >= 80) return [...senses];
  return [senses[at], ...senses.filter((_, i) => i !== at)];
}

/** An entry that only points elsewhere, or a surname: after the words themselves. */
const POINTER = /^(?:\([^)]*\) ?)?(?:surname |(?:old |archaic |erhua |Japanese |ancient )?variant of |same as |used in )/;
const SEE = /^see /;

/** The most that how common a word is can add to its score (below). */
const COMMON_MOST = 50;

/** The rows worth ranking: those that how common they are could still bring into the first `limit`. */
function contenders<T extends { score: number }>(found: T[], limit: number, most: number): T[] {
  if (found.length <= limit * 2) return found;
  const cut = found.map((f) => f.score).sort((a, b) => b - a)[limit] - most;
  return found.filter((f) => f.score >= cut);
}

export function searchChinese(src: ChineseRows, query: string, limit = 60): DictEntry[] {
  const typed = cleanQuery(query);
  if (!typed) return [];
  let found = hasHan(typed) ? byCharacters(src, typed) : byReadingOrMeaning(src, typed);
  found = contenders(found, limit, COMMON_MOST + 24);
  for (const f of found) {
    f.score += Math.min(36, 6 * Math.log10(1 + src.freq(f.e.simp)));
    const level = src.level(f.e);
    if (level) f.score += 16 - 2 * level;
    // The count is of the spelling: a reading the HSK list does not have of a word it has is a rare one (那 nuó "beautiful").
    else if (src.listed(f.e.simp)) f.score -= 24;
    const first = f.e.defs[0] ?? '';
    if (POINTER.test(first)) f.score -= 30;
    else if (SEE.test(first)) f.score -= 10;
  }
  found.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const out: DictEntry[] = [];
  for (const { e } of found) {
    // One row for a word: 面 "face" and 麵 "noodles" are two, a variant's spelling and a changed tone (请等一下 qǐng, qíng) are not.
    const pinyin = e.pinyin.toLowerCase();
    const ids = [`${e.simp} ${e.trad} ${pinyin}`, `${e.simp} ${e.defs[0]}`];
    const reading = `${e.simp} ${pinyin}`;
    if (ids.some((id) => seen.has(id)) || (seen.has(reading) && POINTER.test(e.defs[0] ?? ''))) continue;
    for (const id of ids) seen.add(id);
    seen.add(reading);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

interface Found { e: DictEntry; score: number }

function byCharacters(src: ChineseRows, query: string): Found[] {
  // T恤 and 卡拉OK, typed in small letters.
  const small = /[a-z]/i.test(query);
  const low = (s: string): string => (small ? s.toLowerCase() : s);
  const typed = low(query);
  const simp = low(src.toSimplified(query));
  const found: Found[] = [];
  for (const [key, list] of src.rows) {
    // (A traditional spelling the converter takes elsewhere is found by itself.)
    if (!low(key).includes(simp) && !(typed !== simp && list.some((e) => low(e.trad).includes(typed)))) continue;
    for (const e of list) {
      if (e.simp !== key) continue;
      const s = low(e.simp);
      const t = low(e.trad);
      const extra = Math.min(s.length - simp.length, 8);
      let score: number;
      // Typed in traditional, the word written so leads: 麵 "noodles" before 面 "face", which only shares its simplified form.
      if (t === typed) score = 220;
      else if (s === simp) score = typed === simp ? 200 : 60;
      else score = (s.startsWith(simp) ? 60 : 30) - 3 * extra;
      found.push({ e, score });
    }
  }
  return found;
}

function byReadingOrMeaning(src: ChineseRows, query: string): Found[] {
  const pinyin = pinyinQuery(query);
  const read = (gloss: GlossQuery | null): Found[] => {
    const found: Found[] = [];
    for (const [key, list] of src.rows) {
      for (const e of list) {
        if (e.simp !== key) continue;
        const score = Math.max(gloss ? bestGloss(e.defs, gloss).score : 0, pinyin ? pinyinScore(e, pinyin) : 0);
        if (score > 0) found.push({ e, score });
      }
    }
    return found;
  };
  const gloss = glossQuery(query);
  const found = read(gloss);
  return found.length || !gloss || gloss.whole ? found : read(anyCapitals(gloss));
}
