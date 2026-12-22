// Chinese has no spaces, so a page cuts 不是, 一个, 八点 and 二十 as words, though no list teaches them: a reader who marked HSK 1
// to 3 known has every piece of them. Counted as new words they made a chapter look much harder than it is, and Practice asked
// them. Only what counting the pieces of can say is told so: a number, a counted thing, 不 or 没 before a word, 上 and 里 after one.
import type { Dictionary, Store } from '../types';
import { COUNTED, NUMBER, POINTED } from './leadSense';

/** Spelled as such a combination, but words of their own. */
const OWN = new Set(['不时', '不已', '不下', '不日', '不外', '不才', '不快', '不公', '不法', '不道', '不得', '不成', '不着', '不起', '不住', '不和', '不一', '没谱', '没治', '一道', '一起', '一手', '一流',
  '一头', '一世', '一度', '一样', '一对', '一派', '一套', '一条', '一番', '半道', '半天', '几度', '百家', '万世', '千古', '手上', '头里', '天上', '皇上', '圣上', '有一套']);

/** Is every part of `word` known, in a word that says no more than its parts? `known` answers for a simplified word. */
export function madeOfKnown(word: string, known: (w: string) => boolean, dict: Pick<Dictionary, 'hsk' | 'toSimplified'>): boolean {
  const w = dict.toSimplified(word);
  const n = [...w].length;
  // A word the lists teach is learned as itself: 东西 is not "east west", 马上 not "on a horse".
  if (n < 2 || n > 6 || OWN.has(w) || dict.hsk(w)) return false;
  const counts = (s: string): boolean => NUMBER.test(s) && [...s].every((c) => known(c));
  if (counts(w)) return true;
  if (w[0] === '有' && w[1] === '一') return known('有') && madeOfKnown(w.slice(1), known, dict);
  for (let cut = n - 1; cut > 0; cut--) {
    const a = w.slice(0, cut);
    const b = w.slice(cut);
    if (counts(a)) {
      // 一个, 八点, 三十天, and 八点半.
      const [thing, half] = b.endsWith('半') && b.length > 1 ? [b.slice(0, -1), true] : [b, false];
      if ((thing === '个' || thing === '年' || thing === '月' || thing === '岁' || COUNTED[thing]) && known(thing) && (!half || known('半'))) return true;
    }
  }
  const rest = w.slice(1);
  if ((w[0] === '不' || w[0] === '没') && known(w[0]) && known(rest)) return true;
  if ('这那哪每某各'.includes(w[0]) && known(w[0]) && ('天年月人个'.includes(rest) || POINTED.has(rest)) && known(rest)) return true;
  const last = w.slice(-1);
  return '上里们'.includes(last) && known(w.slice(0, -1)) && known(last);
}

/** The reader's test of a word: marked known, or (Chinese) made of words marked known. Without the dictionary, the first alone. */
export function countsAsKnown(store: Pick<Store, 'known'>, dict: Dictionary | null, chinese: boolean): (w: string) => boolean {
  const known = (w: string): boolean => store.known.has(w);
  if (!chinese || !dict) return known;
  return (w) => known(w) || (store.known.count() > 0 && madeOfKnown(w, known, dict));
}
