// The other languages' dictionary search (LangEngine.search), on their real data.
import { describe, expect, it } from 'vitest';
import { fromRomaji } from '../../src/lang/ja/kana';
import { loadJa } from './ja/load';
import { loadLang } from './spaced/load';

const heads = async (id: Parameters<typeof loadLang>[0], q: string, n = 6) => (await loadLang(id)).search!(q, n).map((e) => e.head);
const ja = async (q: string, n = 6) => (await loadJa()).search!(q, n).map((e) => e.head);

describe('a spaced language', () => {
  it('finds a word by its meaning, a fixed phrase too', async () => {
    expect((await heads('es', 'library'))[0]).toBe('biblioteca');
    expect((await heads('es', 'dog'))[0]).toBe('perro');
    expect((await heads('es', 'please'))[0]).toBe('por favor');
    expect((await heads('es', 'however')).slice(0, 2)).toContain('sin embargo');
    expect((await heads('de', 'library'))[0]).toBe('Bibliothek');
    expect((await heads('it', 'station'))[0]).toBe('stazione');
    expect((await heads('fr', 'money'))[0]).toBe('argent');
    expect((await heads('ru', 'library'))[0]).toBe('библиотека');
    expect((await heads('en', '图书馆'))[0]).toBe('library');
  });
  it('finds it by its spelling, without its accents or capitals, by its start, and by a form of it', async () => {
    expect((await heads('es', 'nino'))[0]).toBe('niño');
    expect((await heads('de', 'haus'))[0]).toBe('Haus');
    expect(await heads('es', 'bibl')).toContain('biblioteca');
    expect((await heads('es', 'comiendo'))[0]).toBe('comer');
    expect((await heads('de', 'ging'))[0]).toBe('gehen');
    expect((await heads('ru', 'книги'))[0]).toBe('книга');
    expect((await heads('en', 'went'))[0]).toBe('go');
  });
  it('gives a row per word and nothing for nothing', async () => {
    const e = await loadLang('es');
    const all = e.search!('run', 60).map((x) => x.head);
    expect(new Set(all).size).toBe(all.length);
    for (const q of ['', '  ', '¿?', 'qqqqqq']) expect(e.search!(q)).toEqual([]);
  });
});

describe('Japanese', () => {
  it('finds a word by its meaning', async () => {
    expect((await ja('library'))[0]).toBe('図書館');
    expect((await ja('dog'))[0]).toBe('犬');
    expect((await ja('to eat'))[0]).toBe('食べる');
    expect((await ja('Monday'))[0]).toBe('月曜日');
    // "railway station", over 次, whose second meaning is "station".
    const station = await ja('station');
    expect(station.slice(0, 3)).toContain('駅');
    expect(station.indexOf('駅')).toBeLessThan((station.indexOf('次') + 7) % 7);
  });
  it('finds it in kanji, kana or Latin letters, in a form of it too', async () => {
    for (const q of ['図書館', 'としょかん', 'toshokan']) expect((await ja(q))[0], q).toBe('図書館');
    expect((await ja('terebi'))[0]).toBe('テレビ');
    expect((await ja('tsuzuku'))[0]).toBe('続く');
    expect((await ja('konnichiwa'))[0]).toBe('こんにちは');
    expect((await ja('食べました'))[0]).toBe('食べる');
    expect((await ja('tabemasu'))[0]).toBe('食べる');
    expect(await ja('図書')).toContain('図書館');
    expect(await ja('')).toEqual([]);
  });
  it('spells Latin letters in hiragana', () => {
    for (const [q, kana] of [['gakkō', 'がっこう'], ['matcha', 'まっちゃ'], ["kin'en", 'きんえん'], ['shinbun', 'しんぶん'], ['onna', 'おんな'], ['ryokou', 'りょこう'], ['tsuzuku', 'つずく'], ['kitte', 'きって'], ['hon', 'ほん']]) {
      expect(fromRomaji(q), q).toBe(kana);
    }
    for (const q of ['library', 'xyz', '']) expect(fromRomaji(q), q).toBeNull();
  });
});
