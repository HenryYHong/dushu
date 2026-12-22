// The small words of grammar that a chapter's practice leaves out (lang/grammarWords.ts).
import { afterEach, describe, expect, it } from 'vitest';
import { setLangForTests } from '../../src/lang/active';
import { isGrammarWord } from '../../src/lang/grammarWords';
import { safeLookup } from '../../src/lang/words';
import { loadLang } from './spaced/load';

afterEach(() => setLangForTests(null));

describe('isGrammarWord', () => {
  it('Chinese: particles, pronouns and the like, not words with a meaning of their own', () => {
    expect(['的', '了', '我们', '因为', '之'].every((w) => isGrammarWord(w))).toBe(true);
    expect(['人', '春', '学习', '银行', '忽然'].some((w) => isGrammarWord(w))).toBe(false);
  });
  it.each([
    ['es', 'de y que el en', 'casa prado bien suelto'],
    ['de', 'der und mit dass er', 'Haus wieder werden'],
    ['ru', 'и в на что он', 'дом быть очень'],
  ] as const)('%s: by the part of speech the dictionary gives', async (id, grammar, others) => {
    setLangForTests(id);
    const e = await loadLang(id);
    const is = (w: string) => isGrammarWord(w, safeLookup(e, w));
    expect(grammar.split(' ').filter((w) => !is(w))).toEqual([]);
    expect(others.split(' ').filter(is)).toEqual([]);
  });
});
