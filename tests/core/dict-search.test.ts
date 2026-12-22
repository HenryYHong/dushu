// Searching the real dictionaries as a learner types: the word, its reading, or its meaning (core/dictSearch.ts, lang engines).
import { describe, expect, it } from 'vitest';
import { bestGloss, glossQuery, glossScore } from '../../src/core/dictSearch';
import { loadTestDictionary } from '../helpers/data';

const dictP = loadTestDictionary();
const words = async (q: string, n = 6) => (await dictP).search!(q, n).map((e) => e.simp);

describe('glossScore', () => {
  const s = (gloss: string, q: string) => glossScore(gloss, glossQuery(q)!);
  it('puts the meaning itself over one that only has the word in it', () => {
    expect(s('library', 'library')).toBeGreaterThan(s('train library', 'library'));
    // "train station" is a station; a "station wagon" is not.
    expect(s('train station', 'station')).toBeGreaterThan(s('station wagon', 'station'));
    expect(s('station wagon', 'station')).toBeGreaterThan(0);
    expect(s('stationary', 'station')).toBe(0);
  });
  it('takes a verb with or without "to", and prefers a verb when "to" was typed', () => {
    expect(s('to eat; to consume', 'eat')).toBeGreaterThan(90);
    expect(s('to run', 'to run')).toBeGreaterThan(s('run', 'to run'));
  });
  it('reads past remarks, one inside another too, and a question mark', () => {
    expect(s('dog (Canis (lupus) familiaris)', 'dog')).toBeGreaterThan(90);
    expect(s('how much?; how many?', 'how much')).toBe(100);
    expect(s('hot (spicy)', 'spicy')).toBeGreaterThan(s('a sauce (it is spicy to some)', 'spicy'));
  });
  it('counts the first meanings more', () => {
    expect(bestGloss(['stage', 'station'], glossQuery('station')!)).toEqual({ score: 94, at: 1 });
    expect(glossQuery('…')).toBeNull();
    expect(glossQuery('a+b (c')).not.toBeNull();
  });
  it('takes hyphens, marks around the words, a very long paste, and any capitals', () => {
    expect(s('e-mail; email', 'e-mail')).toBeGreaterThan(90);
    expect(s('hello; hi', 'hello!')).toBe(100);
    expect(s('email; CL:封', 'e-mail')).toBe(100);
    expect(s('X ray', 'x-ray')).toBeGreaterThan(90);
    expect(s('emails', 'e-mail')).toBe(0);
    expect(s('United States of America', 'united states')).toBeGreaterThan(0);
    expect(s('DNA', 'dna')).toBe(100);
    expect(glossQuery('水'.repeat(20000))!.text).toHaveLength(100);
    expect(glossQuery('x '.repeat(20000))).not.toBeNull();
    for (const c of '-.*+?^${}()|[]\\/') expect(() => glossQuery(`a${c}b`)).not.toThrow();
  });
  it('takes a word that is in half of all meanings only as a meaning of its own', () => {
    expect(s('to; towards; at', 'to')).toBeGreaterThan(90);
    expect(s('to eat', 'to')).toBe(0);
    expect(s('to be', 'be')).toBeGreaterThan(90);
    expect(s('the other day', 'the')).toBe(0);
  });
});

describe('Chinese', () => {
  it('finds a word by its meaning, the common one first', async () => {
    expect((await words('library'))[0]).toBe('图书馆');
    expect((await words('to eat'))[0]).toBe('吃');
    expect((await words('airport'))[0]).toBe('机场');
    expect((await words('how much'))[0]).toBe('多少');
    expect((await words('spicy'))[0]).toBe('辣');
    expect((await words('doctor'))[0]).toBe('医生');
    expect(await words('beautiful')).toEqual(expect.arrayContaining(['美丽', '漂亮']));
    // A rare reading does not ride on its spelling's count: 那 nuó is "beautiful" in old books.
    expect(await words('beautiful')).not.toContain('那');
  });
  it('finds a word by its pinyin, with tones, with numbers, apart or together, and with v for ü', async () => {
    for (const q of ['tushuguan', 'tu shu guan', 'tú shū guǎn', 'tu2shu1guan3', 'TuShuGuan']) expect((await words(q))[0], q).toBe('图书馆');
    expect((await words('nvren'))[0]).toBe('女人');
    expect((await words('nǚrén'))[0]).toBe('女人');
    expect((await words('xiexie'))[0]).toBe('谢谢');
    // Typed apart: xī'ān is not xiān.
    expect(await words("xi'an")).toContain('西安');
    expect(await words("xi'an", 60)).not.toContain('先');
    // The tone typed comes first.
    expect((await dictP).search!('xing2', 3).every((e) => /2$/.test(e.pinyin))).toBe(true);
  });
  it('finds a word by its characters, in either script, and the words it begins', async () => {
    expect((await words('圖書館'))[0]).toBe('图书馆');
    const tushu = await words('图书');
    expect(tushu[0]).toBe('图书');
    expect(tushu).toContain('图书馆');
    expect(new Set((await dictP).search!('行', 4).slice(0, 2).map((e) => e.pinyin))).toEqual(new Set(['xing2', 'hang2']));
  });
  it('finds a word typed in traditional before one that only shares its simplified spelling, and lists both', async () => {
    const d = await dictP;
    for (const w of ['麵', '錶', '鬆', '製', '週', '準']) expect(d.search!(w, 5)[0].trad, w).toBe(w);
    expect(new Set(d.search!('mian', 30).filter((e) => e.simp === '面').map((e) => e.trad))).toEqual(new Set(['面', '麵']));
  });
  it('finds words with letters in them typed small, with a hyphen, or with marks around them', async () => {
    expect((await words('t恤'))[0]).toBe('T恤');
    expect((await words('卡拉ok'))[0]).toBe('卡拉OK');
    expect(await words('T-shirt')).toContain('T恤');
    expect((await words('ni hao!'))[0]).toBe('你好');
    expect((await words('thank you!'))[0]).toBe('谢谢');
  });
  it('saves the word of the row, not another spelled and read the same', async () => {
    const d = await dictP;
    const { vocabItemFor } = await import('../../src/ui/popup/saveWord');
    for (const [q, trad, gloss] of [['noodles', '麵', /noodles/], ['week', '週', /week/], ['typhoon', '颱風', /typhoon/], ['valley', '谷', /valley/], ['queen', '后', /empress|queen/]] as const) {
      const e = d.search!(q, 12).find((x) => x.trad === trad)!;
      expect(e, q).toBeTruthy();
      const own = d.lookup(e.simp).filter((x) => x.trad === e.trad && x.simp === e.simp);
      const item = vocabItemFor(d, { word: e.simp, entries: own, syllables: e.pinyin.split(' ') });
      expect(item.trad, q).toBe(trad);
      expect(item.gloss, q).toMatch(gloss);
    }
  });
  it('gives each word and reading once, no more than asked, and nothing for nothing', async () => {
    const d = await dictP;
    const ids = d.search!('ma', 60).map((e) => `${e.simp} ${e.trad} ${e.pinyin}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(d.search!('water', 5)).toHaveLength(5);
    for (const q of ['', '   ', '…', 'qqqqq']) expect(d.search!(q)).toEqual([]);
  });
});
