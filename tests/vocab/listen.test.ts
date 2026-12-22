// "Listen" in Practice: the questions (ui/vocab/listen.ts).
import { afterEach, describe, expect, it } from 'vitest';
import type { Dictionary, LookupRow } from '../../src/types';
import { setLangForTests } from '../../src/lang/active';
import { gapWord, type GapWord } from '../../src/ui/vocab/gap';
import { canHear, hearQuestion, shortMeaning, spokenForm } from '../../src/ui/vocab/listen';

const word = (id: string, pinyin: string, gloss: string): GapWord =>
  gapWord({ day: '2026-12-01', id, word: id, pinyin, gloss, count: 1, first: 1, last: 1 } as LookupRow, (s) => s, null);
const readings: Record<string, string[]> = { 行: ['xing2', 'hang2'], 书: ['shu1'] };
const dict = { lookup: (w: string) => (readings[w] ?? []).map((pinyin) => ({ pinyin, defs: [] })), toSimplified: (s: string) => s, toTraditional: (s: string) => s } as unknown as Dictionary;
const RUN = [word('学习', 'xue2 xi2', 'to learn; to study'), word('工作', 'gong1 zuo4', 'to work; job'), word('休息', 'xiu1 xi5', 'to rest'), word('参观', 'can1 guan1', 'to visit (a place)')];

afterEach(() => setLangForTests(null));

describe('hearQuestion', () => {
  it('asks for the meaning, among three others', () => {
    const q = hearQuestion(RUN[0], RUN, [], dict)!;
    expect(q.choices).toHaveLength(4);
    expect(q.choices[q.answer]).toBe('to learn; to study');
    expect([...q.choices].sort()).toEqual(['to learn; to study', 'to rest', 'to visit', 'to work; job']);
  });

  it('never offers a word that sounds the same, or means the same, as a wrong choice', () => {
    const he = word('他', 'ta1', 'he; him');
    const run = [he, word('她', 'ta1', 'she; her'), word('它', 'ta1', 'it'), ...RUN];
    for (let i = 0; i < 20; i++) expect(hearQuestion(he, run, [], dict)!.choices).not.toEqual(expect.arrayContaining(['she; her']));
    const study = word('读书', 'du2 shu1', 'to study');
    for (let i = 0; i < 20; i++) expect(hearQuestion(RUN[0], [...RUN, study], [], dict)!.choices).not.toContain('to study');
    // "often" beside "oftentimes" is no question either.
    const often = word('时常', 'shi2 chang2', 'often');
    for (let i = 0; i < 20; i++) expect(hearQuestion(often, [...RUN, word('常常', 'chang2 chang2', 'oftentimes')], [], dict)!.choices).not.toContain('oftentimes');
  });

  it('fills up with the reader’s other words, and asks nothing when there are too few', () => {
    expect(hearQuestion(RUN[0], RUN.slice(0, 2), [], dict)).toBeNull();
    expect(hearQuestion(RUN[0], RUN.slice(0, 2), RUN.slice(2), dict)!.choices).toHaveLength(4);
  });
});

describe('canHear', () => {
  it('leaves out a single character with two readings: the voice may say the other one', () => {
    expect(canHear(word('行', 'xing2', 'to walk; OK'), dict)).toBe(false);
    expect(canHear(word('书', 'shu1', 'book'), dict)).toBe(true);
    expect(canHear(word('银行', 'yin2 hang2', 'bank'), dict)).toBe(true);
  });
  it('needs a meaning that is not the word itself', () => {
    setLangForTests('es');
    expect(canHear(word('hotel', '', 'hotel'), null)).toBe(false);
    expect(canHear(word('casa', '', 'house; home'), null)).toBe(true);
  });
});

describe('spokenForm', () => {
  it('is the reading of a lone kanji in Japanese, and the word itself otherwise', () => {
    expect(spokenForm(word('书', 'shu1', 'book').row)).toBe('书');
    setLangForTests('ja');
    expect(spokenForm(word('上', 'うえ', 'above').row)).toBe('うえ');
    expect(spokenForm(word('先生', 'せんせい', 'teacher').row)).toBe('先生');
  });
});

describe('shortMeaning', () => {
  it('is the first two senses when they are short, and is cut at a word when long', () => {
    expect(shortMeaning('to wish; to hope; to be willing; a vow')).toBe('to wish; to hope');
    expect(shortMeaning('to be in the middle of doing something that takes a very long time')).toMatch(/^to be in the middle of doing something.*…$/);
    expect(shortMeaning('to be in the middle of doing something that takes a very long time').length).toBeLessThanOrEqual(47);
    expect(shortMeaning('…; the thing')).toBe('the thing');
  });
  it('leaves out explanations in parentheses, and notes on grammar', () => {
    expect(shortMeaning('to hear (to perceive sounds (or a sound) through the ear)')).toBe('to hear');
    expect(shortMeaning('man (adult male human); fellow')).toBe('man; fellow');
    expect(shortMeaning('power (the ability to coerce, influence or…')).toBe('power');
    expect(shortMeaning('(small) chair')).toBe('(small) chair');
    expect(shortMeaning('used to express the comparative; more')).toBe('more');
    expect(shortMeaning('nominalization of gut; the good')).toBe('the good');
    expect(shortMeaning('The most common adverb of negation in French')).toBe('');
  });
});
