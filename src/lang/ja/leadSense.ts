// The everyday meaning of common Japanese words, where JMdict's first sense is an older or rarer one (渡す "to ferry across", 差す "to
// shine", 横 "horizontal"). The senses are all kept: this only says which leads, on the card, the flashcard and over the word. A word
// is named by its entry's first spelling and first reading; the pattern is tested against its glosses (tests/lang/ja/lead-sense).
import type { Entry } from './data';

export const LEAD: Readonly<Record<string, RegExp>> = {
  // N5
  '渡す わたす': /^to hand over/, '差す さす': /^to hold up \(an umbrella/, '横 よこ': /^side \(/, '肉 にく': /^meat$/, '言葉 ことば': /^word$/,
  '浴びる あびる': /^to take \(e\.g\. shower/, '大変 たいへん': /^hard$/, '結構 けっこう': /^fine$/, '如何して どうして': /^why$/,
  // N4
  '凄い すごい': /^amazing/, '下げる さげる': /^to lower$/, '差し上げる さしあげる': /^to give$/, ' どんどん': /^rapidly$/, 'お陰 おかげ': /^assistance$/,
  '急行 きゅうこう': /^express/, '酷い ひどい': /^terrible$/, ' チェック': /^check$/, '今度 こんど': /^next time$/,
  // N3
  '得意 とくい': /^one's strong point/, '調子 ちょうし': /^condition$/, ' そっくり': /^exactly alike/, '機関 きかん': /^organi[sz]ation$/, '額 がく': /^amount/,
  '割る わる': /^to break$/, '宜しく よろしく': /^best regards$/, '博士 はかせ': /^doctor$/, '位 くらい': /^rank$/, '監督 かんとく': /^director$/, '性 せい': /^sex$/,
};

/** Kana that spells several words: the one meant by it when it is written so (いつか is seldom the fifth of the month). */
export const KANA_MEANS: Readonly<Record<string, RegExp>> = {
  いつか: /^(?:some ?day|sometime)/, ボタン: /^button/, バン: /^van\b/, グランド: /\bground\b|^playground|^stadium/,
};

/** An entry's senses with its everyday one first, and in that sense the gloss that says it. */
export function leadSense(e: Entry): Entry {
  const lead = LEAD[`${e.kanji[0]?.text ?? ''} ${e.kana[0]?.text ?? ''}`];
  if (!lead) return e;
  // 大変 has "terribly" before "hard", 性 two senses "sex": the first sense whose own first gloss says it, else the first that has it.
  let at = e.senses.findIndex((s) => lead.test(s.glosses[0] ?? ''));
  if (at < 0) at = e.senses.findIndex((s) => s.glosses.some((g) => lead.test(g)));
  if (at < 0) return e;
  const s = e.senses[at];
  const k = s.glosses.findIndex((g) => lead.test(g));
  const own = k > 0 ? { ...s, glosses: [s.glosses[k], ...s.glosses.filter((_, i) => i !== k)] } : s;
  return { ...e, senses: [own, ...e.senses.filter((_, i) => i !== at)] };
}
