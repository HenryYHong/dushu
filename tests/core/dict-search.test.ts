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
  it('gives each word and reading once, no more than asked, and nothing for nothing', async () => {
    const d = await dictP;
    const ids = d.search!('ma', 60).map((e) => `${e.simp} ${e.pinyin}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(d.search!('water', 5)).toHaveLength(5);
    for (const q of ['', '   ', '…', 'qqqqq']) expect(d.search!(q)).toEqual([]);
  });
});
