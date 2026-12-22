// Pure logic for the vocabulary screen: search, sort, due labels, context excerpts, exports.
// No DOM here so it can be tested in Node.
import { dueIn, formatInterval, isDue } from '../../core/srs';
import { formatPinyin } from '../../core/pinyin';
import { dayOf } from '../../core/activity';
import { activeEngine, isChinese, lang, langId } from '../../lang/active';
import { LANGS } from '../../lang/registry';
import type { LangId } from '../../lang/types';
import type { Dictionary, PinyinStyle, Token, VocabItem } from '../../types';
import { segment } from '../../core/segment';
import { isWord } from '../../lang/token';
import { num, tt, ttn } from '../../i18n';

export type SortKey = 'added' | 'due' | 'pinyin';

const MARKS = /[\u0300-\u036f]/g;

/** Lowercase pinyin with no tone numbers or marks: "ni3 hao3" and "nǐ hǎo" both give "ni hao". */
export function pinyinBase(pinyin: string): string {
  return pinyin.normalize('NFD').replace(MARKS, '').replace(/[0-5]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * A word or a query as a search compares it: lowercase, and without accents in the languages written in Latin letters, so
 * "vorwort" finds Vorwort and "tambien" finds también. Russian loses only its stress marks and ё (й stays: мои is not мой).
 * Chinese and Japanese are only lowercased (the kana's voicing marks are never taken off: が is not か).
 */
export function foldSearch(s: string, id: LangId = langId()): string {
  const t = s.normalize('NFC').toLocaleLowerCase(LANGS[id].tag);
  if (id === 'zh' || id === 'ja') return t;
  if (id === 'ru') return t.normalize('NFD').replace(/[\u0300\u0301]/g, '').normalize('NFC').replace(/ё/g, 'е');
  return t.normalize('NFD').replace(MARKS, '').normalize('NFC').replace(/ß/g, 'ss');
}

/** Everything a search can match, folded (foldSearch), in one string. */
export function searchText(item: VocabItem): string {
  const fold = (x: string | undefined) => (x ? foldSearch(x) : '');
  const own = [fold(item.simp), fold(item.trad), fold(item.id), fold(item.gloss), fold(item.context?.sentence), fold(item.context?.bookTitle)];
  // Another language's reading (Japanese kana, Russian stress) is matched as it is, folded the same way.
  if (!isChinese()) return [...own, fold(item.pinyin)].join('\n');
  const base = pinyinBase(item.pinyin.replace(/u:/g, 'v').replace(/ü/g, 'v'));
  const baseU = base.replace(/v/g, 'u');
  return [
    ...own, item.pinyin.toLowerCase(), item.pinyin.toLowerCase().replace(/ü|u:/g, 'u'), item.pinyin.toLowerCase().replace(/ü|u:/g, 'v'), formatPinyin(item.pinyin, 'marks').toLowerCase(),
    formatPinyin(item.pinyin, 'marks').toLowerCase().replace(/ /g, ''), base, base.replace(/ /g, ''), baseU,
  ].join('\n');
}

const queryTerms = (query: string) => foldSearch(query.trim()).split(/\s+/).filter(Boolean);
const hasTerms = (item: VocabItem, terms: string[]) => {
  const hay = searchText(item);
  return terms.every((t) => hay.includes(t));
};

/** Every whitespace-separated term of the query must appear somewhere in the item. */
export function matchesQuery(item: VocabItem, query: string): boolean {
  const terms = queryTerms(query);
  return !terms.length || hasTerms(item, terms);
}

function comparePinyin(a: VocabItem, b: VocabItem): number {
  // Another language: alphabetical in that language (Japanese by its kana reading, so 食べる sits under た).
  if (!isChinese()) {
    const tag = lang().tag;
    return (a.pinyin || a.simp).localeCompare(b.pinyin || b.simp, tag) || a.simp.localeCompare(b.simp, tag);
  }
  const ba = pinyinBase(a.pinyin);
  const bb = pinyinBase(b.pinyin);
  if (ba !== bb) return ba < bb ? -1 : 1;
  if (a.pinyin !== b.pinyin) return a.pinyin < b.pinyin ? -1 : 1;
  return a.simp.localeCompare(b.simp, 'zh');
}

export function filterAndSort(items: VocabItem[], query: string, sort: SortKey): VocabItem[] {
  // The query is folded once, not once a word (the list is sorted again on every change to the words).
  const terms = queryTerms(query);
  const out = terms.length ? items.filter((i) => hasTerms(i, terms)) : items.slice();
  switch (sort) {
    case 'added': out.sort((a, b) => b.addedAt - a.addedAt || a.simp.localeCompare(b.simp, 'zh')); break;
    case 'due': out.sort((a, b) => a.srs.due - b.srs.due || b.addedAt - a.addedAt); break;
    case 'pinyin': out.sort(comparePinyin); break;
  }
  return out;
}

/**
 * The line under the Vocabulary title: the saved words, how many are due, and the looked-up words Review adds as new cards,
 * so it adds up to the Review button. "2 words saved, 2 due. 3 new from words you looked up."
 */
export function reviewLine(saved: number, due: number, fresh: number): string {
  if (!saved) return fresh ? ttn(fresh, '{n} new from words you looked up.', '{n} new from words you looked up.') : '';
  if (!fresh) {
    return due
      ? ttn(saved, '{n} word saved, {due} due for review', '{n} words saved, {due} due for review', { due: num(due) })
      : ttn(saved, '{n} word saved, none due for review', '{n} words saved, none due for review');
  }
  return due
    ? ttn(saved, '{n} word saved, {due} due. {fresh} new from words you looked up.', '{n} words saved, {due} due. {fresh} new from words you looked up.', { due: num(due), fresh: num(fresh) })
    : ttn(saved, '{n} word saved, none due. {fresh} new from words you looked up.', '{n} words saved, none due. {fresh} new from words you looked up.', { fresh: num(fresh) });
}

export interface DueLabel { text: string; state: 'new' | 'due' | 'later' }

/** "New", "Due now" or "Due in 3d". */
export function dueLabel(item: VocabItem, now: number): DueLabel {
  if (isDue(item.srs, now)) {
    return item.srs.reps === 0 && !item.srs.last ? { text: tt('New'), state: 'new' } : { text: tt('Due now'), state: 'due' };
  }
  return { text: tt('Due in {when}', { when: formatInterval(dueIn(item.srs, now)) }), state: 'later' };
}

export interface ContextParts { before: string; match: string; after: string }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A letter, mark or digit is what a word is made of, so "un" is not found inside "una". */
const ENDS_IN_WORD = /[\p{L}\p{M}\p{N}]$/u;
const STARTS_IN_WORD = /^[\p{L}\p{M}\p{N}]/u;

/**
 * Where `w` stands in `sentence` as a whole word, in any case ("La" for la), with the text as the sentence has it; null if
 * absent. With `at`, only the word that starts there counts. The letters are found first and what is around them looked at
 * after: one pattern for both takes most of a millisecond to build, for every word of a list of hundreds.
 */
function findWord(sentence: string, w: string, at?: number): { at: number; text: string } | null {
  const own = w.trim();
  if (!own) return null;
  const re = new RegExp(escapeRe(own).replace(/\s+/g, '\\s+'), at === undefined ? 'giu' : 'iuy');
  re.lastIndex = at ?? 0;
  for (let m = re.exec(sentence); m; m = at === undefined ? re.exec(sentence) : null) {
    const end = m.index + m[0].length;
    if (!ENDS_IN_WORD.test(sentence.slice(Math.max(0, m.index - 2), m.index)) && !STARTS_IN_WORD.test(sentence.slice(end, end + 2))) return { at: m.index, text: m[0] };
    re.lastIndex = m.index + String.fromCodePoint(sentence.codePointAt(m.index)!).length;
  }
  return null;
}

/** What is known of where a saved word stood in its sentence, to mark that place and not another that is spelled alike. */
export interface WordPlace {
  /** Its offset, when it was saved with one (VocabItem.context). */
  at?: number;
  /** The reading it was saved with: of the two 了 in 过不了几个月，居然收获了 the one read le, not liǎo. */
  reading?: string;
  /** The Chinese dictionary, to cut the sentence into words. */
  dict?: Dictionary | null;
}

const partsAt = (sentence: string, start: number, end: number): ContextParts =>
  ({ before: sentence.slice(0, start), match: sentence.slice(start, end), after: sentence.slice(end) });

/** Recent splits by a sentence's own words (a long Vocabulary list draws the same rows again as the search changes). */
const byToken = new Map<string, ContextParts | null>();

/**
 * The sentence around the word `pick` takes from its words, as the language's engine or the Chinese dictionary cuts it; null when
 * it takes none, or while neither is loaded. `what` names the choice, so the same one is not worked out again.
 */
function splitByWord(sentence: string, what: string, pick: (words: Token[]) => Token | undefined, dict?: Dictionary | null): ContextParts | null {
  const engine = activeEngine();
  if (!engine && !(dict && isChinese())) return null;
  const k = `${what}\u0000${sentence}`;
  const had = byToken.get(k);
  if (had !== undefined) return had;
  let out: ContextParts | null = null;
  try {
    const t = pick((engine ? engine.segment(sentence) : segment(sentence, dict!)).filter(isWord));
    if (t) out = partsAt(sentence, t.start, t.end);
  } catch { /* no mark */ }
  if (byToken.size > 2000) byToken.clear();
  byToken.set(k, out);
  return out;
}

/** The sentence around the word that starts at `at`: one of `words`, or a form of the word whose key is `key`. */
function splitAt(sentence: string, words: string[], key: string | undefined, at: number, spaced: boolean): ContextParts | null {
  for (const w of words) {
    if (!w) continue;
    const text = spaced ? findWord(sentence, w, at)?.text : sentence.startsWith(w, at) ? w : undefined;
    if (text) return partsAt(sentence, at, at + text.length);
  }
  return key && !isChinese() ? splitByWord(sentence, `${key} ${at}`, (ts) => ts.find((t) => t.start === at && t.key === key)) : null;
}

/** Does any of `words` stand at more than one place of the sentence, counting the places inside other words? */
function repeats(sentence: string, words: string[]): boolean {
  const found = new Set<number>();
  for (const w of words) for (let i = w ? sentence.indexOf(w) : -1; i >= 0; i = sentence.indexOf(w, i + 1)) found.add(i);
  return found.size > 1;
}

/**
 * Split a sentence around the word (either script), or null if absent. The place it was saved at counts first (`place.at`), if
 * the word is still there. Without one, the first occurrence is taken; where words have no spaces between them and it occurs
 * more than once, the first that is a word of its own with the saved reading, so 了 is not marked inside 过不了. With spaces
 * between words, a word is found whole and in any case, and marked as the sentence spells it. When none of `words` is there and
 * `key` is given, the sentence is cut by the language's engine and the word with that key is marked (an inflected form).
 */
export function splitContext(sentence: string, words: string[], key?: string, place: WordPlace = {}): ContextParts | null {
  const spaced = lang().spaced;
  const saved = place.at === undefined ? null : splitAt(sentence, words, key, place.at, spaced);
  if (saved) return saved;
  if (!spaced && repeats(sentence, words)) {
    const reading = place.reading?.toLowerCase() ?? '';
    const cut = splitByWord(sentence, `${words.join('|')} ${reading}`, (ts) => {
      const own = ts.filter((t) => words.includes(t.text));
      return own.find((t) => reading && (t.pinyin?.join(' ') ?? t.reading)?.toLowerCase() === reading) ?? own[0];
    }, place.dict);
    if (cut) return cut;
  }
  let best = -1;
  let hit = '';
  for (const w of words) {
    if (!w) continue;
    const found = spaced ? findWord(sentence, w) : (() => { const i = sentence.indexOf(w); return i >= 0 ? { at: i, text: w } : null; })();
    if (found && (best < 0 || found.at < best)) { best = found.at; hit = found.text; }
  }
  if (best < 0) return key && !isChinese() ? splitByWord(sentence, key, (ts) => ts.find((t) => t.key === key)) : null;
  return partsAt(sentence, best, best + hit.length);
}

/**
 * Shorten a long sentence to a window around the word, cutting on code points. With spaces between words (`spaced`), a cut
 * falls between words, never inside one.
 */
export function excerpt(parts: ContextParts, max = 80, spaced = lang().spaced): ContextParts {
  const before = [...parts.before];
  const after = [...parts.after];
  const room = Math.max(0, max - [...parts.match].length);
  let kb = Math.min(before.length, Math.ceil(room / 2));
  const ka = Math.min(after.length, room - kb);
  kb = Math.min(before.length, room - ka); // leftover room goes to the other side
  let b = before.slice(before.length - kb).join('');
  let a = after.slice(0, ka).join('');
  const cutB = before.length > kb;
  const cutA = after.length > ka;
  if (spaced) {
    // Start at a word: drop what is left of a word cut in two, and the space after it.
    if (cutB && !/\s/.test(before[before.length - kb - 1] ?? '')) b = b.replace(/^\S*\s*/u, '');
    else if (cutB) b = b.replace(/^\s+/u, '');
    if (cutA && !/\s/.test(after[ka] ?? '')) a = a.replace(/\s*\S*$/u, '');
    else if (cutA) a = a.replace(/\s+$/u, '');
  }
  return {
    before: (cutB ? (spaced && b ? '… ' : '…') : '') + b,
    match: parts.match,
    after: a + (cutA ? (spaced && a ? ' …' : '…') : ''),
  };
}

// ---------------------------------------------------------------- exports ---

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One Anki text-import field: quoted when it holds a tab, quote or line break. */
function ankiField(s: string): string {
  const flat = s.replace(/\r?\n/g, '<br>');
  return /[\t"]/.test(flat) ? `"${flat.replace(/"/g, '""')}"` : flat;
}

function sentenceHtml(item: VocabItem): string {
  const s = item.context?.sentence;
  if (!s) return '';
  // Whole words only (no engine here): "un" is not marked inside "una".
  const parts = splitContext(s, [item.simp, item.trad], undefined, { at: item.context?.at });
  if (!parts) return escHtml(s);
  return `${escHtml(parts.before)}<b>${escHtml(parts.match)}</b>${escHtml(parts.after)}`;
}

/** The language in a file name or a tag: "spanish", "chinese". */
const langSlug = () => lang().name.toLowerCase().replace(/[^a-z]+/g, '-');

/** A download's name, dated by this device's calendar: lingupengu-spanish-vocab-2026-11-09.csv. */
export function exportFileName(kind: 'anki' | 'vocab', now: number = Date.now()): string {
  return `lingupengu-${langSlug()}-${kind}-${dayOf(now)}.${kind === 'anki' ? 'txt' : 'csv'}`;
}

/** A saved word's reading as an export shows it: pinyin in the chosen style, another language's as it is. */
const readingOf = (it: VocabItem, style: PinyinStyle) => (isChinese() ? formatPinyin(it.pinyin, style) : it.pinyin);

/**
 * Anki text import: tab separated, HTML on. Front = word + context sentence,
 * back = reading (when there is one) + gloss, third column = tag.
 */
export function ankiTsv(items: VocabItem[], style: PinyinStyle): string {
  const lines = ['#separator:tab', '#html:true', '#tags column:3'];
  const tag = `lingupengu::${langSlug()}`;
  for (const it of items) {
    const sentence = sentenceHtml(it);
    const front = `<b>${escHtml(it.simp)}</b>${sentence ? `<br>${sentence}` : ''}`;
    // No reading (Spanish, German...), or kana that only repeat the word: the back opens on the meaning.
    const reading = readingOf(it, style).trim();
    const back = reading && reading !== it.simp ? `${escHtml(reading)}<br>${escHtml(it.gloss)}` : escHtml(it.gloss);
    lines.push([ankiField(front), ankiField(back), tag].join('\t'));
  }
  return lines.join('\n') + '\n';
}

function csvField(s: string): string {
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The day on this device's calendar (the one the Vocabulary rows show), not the UTC day. */
const isoDay = (ms: number) => dayOf(ms);

/**
 * The columns a language has: Chinese its traditional form and pinyin, Japanese the kana reading, the others only the word.
 */
export function vocabCsv(items: VocabItem[], style: PinyinStyle): string {
  const id = langId();
  const extra = id === 'zh' ? ['traditional', 'pinyin'] : id === 'ja' ? ['reading'] : [];
  const head = ['word', ...extra, 'meaning', 'sentence', 'book', 'added', 'due'];
  const rows = items.map((it) => [
    it.simp, ...(id === 'zh' ? [it.trad, formatPinyin(it.pinyin, style)] : id === 'ja' ? [it.pinyin] : []), it.gloss, it.context?.sentence ?? '',
    it.context?.bookTitle ?? '', isoDay(it.addedAt), isoDay(it.srs.due),
  ]);
  // BOM so Excel reads the file as UTF-8.
  return '\uFEFF' + [head, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}
