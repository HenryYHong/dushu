// Kana and character classes for Japanese text.
import { isHanCodePoint } from '../../core/text';

/** Katakana to hiragana (ヴ to ゔ, ヵヶ to ゕゖ); everything else unchanged, ー included. */
export function toHiragana(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out += c >= 0x30a1 && c <= 0x30f6 ? String.fromCharCode(c - 0x60) : s[i];
  }
  return out;
}

export function toKatakana(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out += c >= 0x3041 && c <= 0x3096 ? String.fromCharCode(c + 0x60) : s[i];
  }
  return out;
}

export const isHiraganaCode = (c: number): boolean => (c >= 0x3041 && c <= 0x309f);
export const isKatakanaCode = (c: number): boolean => (c >= 0x30a1 && c <= 0x30fa) || (c >= 0x30fc && c <= 0x30ff) || (c >= 0x31f0 && c <= 0x31ff) || (c >= 0xff66 && c <= 0xff9f);
export const isKanaCode = (c: number): boolean => isHiraganaCode(c) || isKatakanaCode(c);

/** Characters written inside words like kanji: ideographs, 々 (repeat), 〆, ヶ (as in 三ヶ月), 〇. */
export function isKanjiCode(cp: number): boolean {
  return cp === 0x3005 || cp === 0x3006 || cp === 0x3007 || cp === 0x30f6 || cp === 0x30f5 || cp === 0x303b || isHanCodePoint(cp);
}

export function hasKanji(s: string): boolean {
  for (const ch of s) if (isKanjiCode(ch.codePointAt(0)!)) return true;
  return false;
}

export function isAllKana(s: string): boolean {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) if (!isKanaCode(s.charCodeAt(i))) return false;
  return true;
}

const ROMAJI: Record<string, string> = Object.fromEntries((
  'a あ i い u う e え o お ka か ki き ku く ke け ko こ ga が gi ぎ gu ぐ ge げ go ご sa さ shi し si し su す se せ so そ ' +
  'za ざ ji じ zi じ zu ず ze ぜ zo ぞ ta た chi ち ti ち tsu つ tu つ te て to と da だ di ぢ du づ de で do ど ' +
  'na な ni に nu ぬ ne ね no の ha は hi ひ fu ふ hu ふ he へ ho ほ ba ば bi び bu ぶ be べ bo ぼ pa ぱ pi ぴ pu ぷ pe ぺ po ぽ ' +
  'ma ま mi み mu む me め mo も ya や yu ゆ yo よ ra ら ri り ru る re れ ro ろ wa わ wo を ' +
  'kya きゃ kyu きゅ kyo きょ gya ぎゃ gyu ぎゅ gyo ぎょ sha しゃ shu しゅ sho しょ sya しゃ syu しゅ syo しょ ja じゃ ju じゅ jo じょ ' +
  'jya じゃ jyu じゅ jyo じょ zya じゃ zyu じゅ zyo じょ cha ちゃ chu ちゅ cho ちょ tya ちゃ tyu ちゅ tyo ちょ nya にゃ nyu にゅ nyo にょ ' +
  'hya ひゃ hyu ひゅ hyo ひょ bya びゃ byu びゅ byo びょ pya ぴゃ pyu ぴゅ pyo ぴょ mya みゃ myu みゅ myo みょ rya りゃ ryu りゅ ryo りょ ' +
  'fa ふぁ fi ふぃ fe ふぇ fo ふぉ she しぇ je じぇ che ちぇ').split(' ').reduce<[string, string][]>((out, x, i, all) => (i % 2 ? [...out, [all[i - 1], x]] : out), []));

/** Latin letters as hiragana (toshokan → としょかん, gakkō → がっこう), or null when they do not spell Japanese. */
export function fromRomaji(s: string): string | null {
  let r = s.toLowerCase().normalize('NFD').replace(/([aeiou])[\u0302\u0304]/g, (_, v: string) => v + (v === 'o' ? 'u' : v)).normalize('NFC').replace(/[\s-]/g, '');
  let out = '';
  while (r) {
    // ん: before a consonant, at the end, or marked off with an apostrophe (kin'en); m before b, m and p (shimbun, sempai).
    if (/^m[bmp]/.test(r)) { out += 'ん'; r = r.slice(1); continue; }
    if (/^n(?:'|$|[^aeiouy'])/.test(r)) { out += 'ん'; r = r.slice(r[1] === "'" ? 2 : 1); continue; }
    // A doubled consonant: っ (kitte, matcha).
    if (/^(?:([bcdfghjkpqrstvwyz])\1|tch)/.test(r)) { out += 'っ'; r = r.slice(1); continue; }
    const n = [3, 2, 1].find((k) => r.length >= k && ROMAJI[r.slice(0, k)]);
    if (!n) return null;
    out += ROMAJI[r.slice(0, n)];
    r = r.slice(n);
  }
  return out || null;
}

/** Hiragana with the long-vowel mark spelled out as the vowel it lengthens (ラーメン → らあめん), for comparing readings. */
export function foldReading(s: string): string {
  const h = toHiragana(s);
  if (!h.includes('ー')) return h;
  let out = '';
  for (const ch of h) {
    if (ch === 'ー' && out) out += vowelOf(out[out.length - 1]) ?? ch;
    else out += ch;
  }
  return out;
}

/** A reading with every long vowel one way: コーヒー, こおひい and こうひい are alike. */
export const longVowels = (s: string): string => foldReading(s).replace(/([おこそとのほもよろをごぞどぼぽょ])う/g, '$1お');
/** A reading without its long vowels, for one typed without them (ohayo, arigato). */
export const shortVowels = (s: string): string => longVowels(s).replace(/([おこそとのほもよろをごぞどぼぽょ])お+/g, '$1')
  .replace(/([うくすつぬふむゆるぐずづぶぷゅ])う+/g, '$1');

const VOWEL_ROWS: [string, string][] = [
  ['あかさたなはまやらわがざだばぱぁゃゎ', 'あ'],
  ['いきしちにひみりぎじぢびぴぃ', 'い'],
  ['うくすつぬふむゆるぐずづぶぷぅゅゔ', 'う'],
  ['えけせてねへめれげぜでべぺぇ', 'え'],
  ['おこそとのほもよろをごぞどぼぽぉょ', 'お'],
];

export function vowelOf(ch: string): string | undefined {
  for (const [row, v] of VOWEL_ROWS) if (row.includes(ch)) return v;
  return undefined;
}

/** The kana of the same consonant on another vowel row: shiftRow('く', 'え') === 'け'. Used for godan stems. */
const GOJUON = [
  'あいうえお', 'かきくけこ', 'がぎぐげご', 'さしすせそ', 'ざじずぜぞ', 'たちつてと', 'だぢづでど', 'なにぬねの',
  'はひふへほ', 'ばびぶべぼ', 'ぱぴぷぺぽ', 'まみむめも', 'やいゆえよ', 'らりるれろ', 'わいうえを',
];
export function shiftRow(ch: string, vowel: 'あ' | 'い' | 'う' | 'え' | 'お'): string | undefined {
  const col = 'あいうえお'.indexOf(vowel);
  for (const row of GOJUON) {
    const i = row.indexOf(ch);
    if (i >= 0) return row[col];
  }
  return undefined;
}

/** Rendaku and gemination variants of a reading, for aligning furigana in compounds (ほん → ぼん, ぽん; がく → がっ). */
const VOICED: Record<string, string> = {
  か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ',
  た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ',
};
const HALF: Record<string, string> = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };

export function readingVariants(r: string): string[] {
  const out = [r];
  const first = r[0];
  const rest = r.slice(1);
  if (VOICED[first]) out.push(VOICED[first] + rest);
  if (HALF[first]) out.push(HALF[first] + rest);
  if (first === 'ち') out.push('じ' + rest);
  if (first === 'つ') out.push('ず' + rest);
  for (const v of out.slice()) {
    const last = v[v.length - 1];
    if (v.length >= 2 && 'つちくき'.includes(last)) out.push(v.slice(0, -1) + 'っ');
  }
  return out;
}
