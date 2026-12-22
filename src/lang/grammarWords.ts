// The small words that hold sentences together (the, of, und, que, は, 的): a reader meets them in every line, and a card with one
// alone teaches little. Practice of a chapter's words (ui/reader/wordsTab.ts) passes over them.
import type { WordLookup } from './types';
import { isChinese } from './active';

/** Wiktionary's and JMdict's names for them, as a sense's part of speech begins. */
const GRAMMAR = /^(?:article|preposition|postposition|conjunction|pronoun|determiner|particle|contraction|copula|auxiliary|pre-noun)\b/;
/** Chinese: CC-CEDICT names no parts of speech. */
const CHINESE = new Set(['的', '地', '得', '了', '着', '过', '是', '在', '和', '与', '跟', '或', '及', '而', '而且', '但', '但是', '因为', '所以', '如果',
  '虽然', '不', '没', '没有', '也', '都', '就', '才', '又', '还', '很', '把', '被', '给', '对', '从', '向', '往', '到', '于', '以', '为', '之', '其',
  '吗', '呢', '吧', '啊', '呀', '嘛', '啦', '个', '一', '一个', '这', '那', '哪', '这个', '那个', '这些', '那些', '我', '你', '您', '他', '她', '它',
  '我们', '你们', '他们', '她们', '它们', '咱们', '自己', '有', '等', '者', '所', '则', '乃', '矣', '乎', '焉', '哉', '兮', '也是', '就是', '只', '便']);

/** `key`: the word as it is counted (simplified, or its dictionary form); `lu`: its entries, for a language other than Chinese. */
export function isGrammarWord(key: string, lu?: WordLookup): boolean {
  if (isChinese()) return CHINESE.has(key);
  // One kana alone is a particle or an ending, whatever else the dictionary has under it.
  if (/^[\u3041-\u30ff]$/.test(key)) return true;
  return GRAMMAR.test(lu?.entries[0]?.senses[0]?.pos ?? '');
}
