// Searching a dictionary by what a learner can type: the word, how it is said, or what it means. Nothing is indexed ahead: a
// search reads the rows once (tens of milliseconds), so it costs no memory and works offline like the dictionary itself.
import type { DictEntry } from '../types';
import { hasHan } from './text';
import { numberedToMarked } from './pinyin';

// ------------------------------------------------------------- meanings ---

/** A meaning as typed, ready to be looked for in glosses. */
export interface GlossQuery {
  /** Lower case, without a leading "to", "a" or "the". */
  text: string;
  /** Typed with "to": a verb is wanted. */
  verb: boolean;
  /** Finds it as whole words (Chinese meanings have no spaces: anywhere). */
  re: RegExp;
}

const bare = (s: string): string => s.replace(/^(?:to be|to|an|a|the)\s+/, '');

export function glossQuery(query: string): GlossQuery | null {
  const typed = query.normalize('NFC').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const text = bare(typed);
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  const esc = text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  return {
    text,
    verb: /^to\s/.test(typed),
    re: hasHan(text) ? new RegExp(esc, 'iu') : new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'iu'),
  };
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
  if (!q.re.test(gloss)) return 0;
  const low = gloss.toLowerCase();
  const plain = withoutRemarks(low);
  // Only in a remark: 辣 is "hot (spicy)".
  if (!q.re.test(plain)) return low.includes(`(${q.text})`) ? 60 : 8;
  let best = 20;
  plain.split(/[;,；，、]/).forEach((part, i) => {
    const p = part.trim().replace(/[?!.…]+$/, '');
    const b = bare(p);
    let s = 0;
    if (b === q.text || p === q.text) {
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
const FRINGE = /archaic|obsolete|dated|rare\b|slang|vulgar|colloquial|informal|dialect|regional|historical|poetic|literary|derogatory/i;
const PLACE = /^\p{Lu}/u;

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
  if (e.pinyin.charAt(0).toLowerCase() !== q.key.charAt(0)) return 0;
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

/** An entry that only points elsewhere, or a surname: after the words themselves. */
const POINTER = /^(?:\([^)]*\) ?)?(?:surname |(?:old |archaic |erhua |Japanese |ancient )?variant of |same as |used in )/;
const SEE = /^see /;

export function searchChinese(src: ChineseRows, query: string, limit = 60): DictEntry[] {
  const typed = query.normalize('NFC').trim();
  if (!typed) return [];
  const han = hasHan(typed);
  const simp = han ? src.toSimplified(typed) : '';
  const gloss = han ? null : glossQuery(typed);
  const pinyin = han ? null : pinyinQuery(typed);
  if (!han && !gloss && !pinyin) return [];
  const found: { e: DictEntry; score: number }[] = [];
  for (const [key, list] of src.rows) {
    if (han && !key.includes(simp) && !key.includes(typed)) continue;
    for (const e of list) {
      if (e.simp !== key) continue;
      let score = 0;
      if (han) {
        const extra = Math.min(e.simp.length - simp.length, 8);
        if (e.simp === simp || e.trad === typed) score = 200;
        else score = (e.simp.startsWith(simp) || e.trad.startsWith(typed) ? 60 : 30) - 3 * extra;
      } else {
        if (gloss) score = bestGloss(e.defs, gloss).score;
        if (pinyin) score = Math.max(score, pinyinScore(e, pinyin));
      }
      if (score > 0) found.push({ e, score });
    }
  }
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
  // One row for a word and reading (台, 臺 and 檯 are three rows of the dictionary).
  const seen = new Set<string>();
  const out: DictEntry[] = [];
  for (const { e } of found) {
    // Nor two rows that differ only in how a tone changes (请等一下 qǐng, qíng).
    const ids = [`${e.simp} ${e.pinyin.toLowerCase()}`, `${e.simp} ${e.defs[0]}`];
    if (ids.some((id) => seen.has(id))) continue;
    for (const id of ids) seen.add(id);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}
