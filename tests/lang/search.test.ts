// The other languages' dictionary search (LangEngine.search), on their real data.
import { describe, expect, it } from 'vitest';
import { fromRomaji } from '../../src/lang/ja/kana';
import { langVocabItem, lookupOfEntry, entryOfSaved, shortGlossOf } from '../../src/lang/words';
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
  it('finds it with its article, a hyphen, an apostrophe or marks around it', async () => {
    for (const [id, q, head] of [['de', 'das Haus', 'Haus'], ['es', 'la casa', 'casa'], ['es', '¡hola!', 'hola'], ['es', '¿cómo?', 'cómo'], ['es', 'como', 'como'], ['fr', "l'eau", 'eau'], ['fr', 'l’eau', 'eau'],
      ['it', "l'acqua", 'acqua'], ['pt', 'o cão', 'cão'], ['fr', 'grand-mère', 'grand-mère'], ['pt', 'guarda-chuva', 'guarda-chuva'], ['ru', 'что-то', 'что-то'], ['en', 'the library', 'library'],
      ['fr', "à l'heure", "à l'heure"], ['fr', "maître d'hôtel", "maître d'hôtel"]] as const) expect((await heads(id, q))[0], q).toBe(head);
    // Written as the language writes it.
    expect((await heads('fr', 'on time', 20)).filter((h) => /' /.test(h))).toEqual([]);
  });
  it('finds English by a Chinese meaning, an adjective too', async () => {
    expect((await heads('en', '图书馆'))[0]).toBe('library');
    const glad = await heads('en', '高兴', 8);
    expect(glad.some((w) => w === 'happy' || w === 'glad'), glad.join(' ')).toBe(true);
  });
  it('gives a row per word and nothing for nothing', async () => {
    const e = await loadLang('es');
    const all = e.search!('run', 60).map((x) => x.head);
    expect(new Set(all).size).toBe(all.length);
    for (const q of ['', '  ', '¿?', 'qqqqqq']) expect(e.search!(q)).toEqual([]);
  });
});

const EVERYDAY = ['wine', 'year', 'car', 'sun', 'door', 'summer', 'white', 'morning', 'to be', 'to eat', 'outside', 'please', 'however', 'house', 'water', 'to go', 'time', 'day', 'frog', 'to open', 'to return', 'to need', 'bridge', 'cold', 'on time', 'thank you', 'of course'];

describe('the everyday meaning', () => {
  it('leads the card and the flashcard, in a book as in a search', async () => {
    for (const [id, word, gloss] of [['fr', 'argent', /^money/], ['it', 'stazione', /^station/], ['de', 'billig', /^cheap/], ['de', 'Essen', /^food/], ['es', 'tienda', /^shop/], ['pt', 'homem', /^man/], ['it', 'succedere', /^to happen/], ['ru', 'новость', /^news/], ['ru', 'машина', /^car/],
      // As they were: the first sense says it already, or the other is of a trade.
      ['it', 'essere', /to be/], ['de', 'laufen', /^to walk/], ['fr', 'pluie', /^rain/], ['es', 'casa', /^house/]] as const) expect(shortGlossOf((await loadLang(id)).lookup(word).entries, 120), `${id} ${word}`).toMatch(gloss);
  });
  it('gives way to the one that was searched for', async () => {
    const fr = await loadLang('fr');
    const row = fr.search!('silver', 5).find((e) => e.head === 'argent')!;
    const item = langVocabItem(lookupOfEntry(fr, row), {});
    expect(item.gloss).toMatch(/^silver/);
    expect(entryOfSaved(fr, item)!.senses[0].glosses[0]).toMatch(/^silver/);
    expect(langVocabItem(lookupOfEntry(fr, fr.search!('money', 1)[0]), {}).gloss).toMatch(/^money/);
  });
  it('puts the word for it before a rare word spelled like the English one', async () => {
    for (const [id, q, head] of [['fr', 'rain', 'pluie'], ['de', 'rain', 'Regen'], ['de', 'doctor', 'Arzt'], ['it', 'water', 'acqua'], ['it', 'big', 'grande']] as const) expect((await heads(id, q, 3)), `${id} ${q}`).toContain(head);
    expect((await heads('fr', 'pain'))[0]).toBe('pain');
    expect((await heads('de', 'fast'))[0]).toBe('fast');
  });
});

describe('the card and the flashcard of a row', () => {
  it.each(['es', 'fr', 'de', 'it', 'pt', 'ru', 'ja'] as const)('are of that row\'s word: %s', async (id) => {
    const e = id === 'ja' ? await loadJa() : await loadLang(id);
    for (const q of EVERYDAY) {
      for (const row of e.search!(q, 4)) {
        const lu = lookupOfEntry(e, row);
        const item = langVocabItem(lu, {});
        expect([lu.surface, lu.entries[0], item.simp, item.gloss], `${q}: ${row.head}`).toEqual([row.head, row, row.head, shortGlossOf([row], 120)]);
        expect(item.id).toBe(row.key);
        expect(lu.entries.filter((x) => x.head === row.head && x.reading === row.reading && shortGlossOf([x]) === shortGlossOf([row]))).toHaveLength(1);
        // Opened again from the saved words: the same word leads.
        const again = entryOfSaved(e, item);
        expect([again?.head, again?.key], `${q}: ${row.head} again`).toEqual([row.head, item.id]);
      }
    }
  });
  it('writes a German phrase with its capitals, in a search, on its card and in a book', async () => {
    const e = await loadLang('de');
    for (const [q, head] of [['ums leben kommen', 'ums Leben kommen'], ['um Rat fragen', 'um Rat fragen'], ['auf jeden fall', 'auf jeden Fall']] as const) {
      const row = e.search!(q, 1)[0];
      expect(row.head).toBe(head);
      expect(langVocabItem(lookupOfEntry(e, row), {})).toMatchObject({ id: head, simp: head });
      expect(e.lookup(head).entries[0].head).toBe(head);
    }
    expect([(await heads('es', 'feliz navidad'))[0], (await heads('fr', 'joyeux noël'))[0], (await heads('fr', "homme d'église"))[0]]).toEqual(['feliz Navidad', 'joyeux Noël', "homme d'Église"]);
    const text = 'Das ist auf jeden Fall gut.';
    const token = e.segment(text).find((t) => t.text === 'Fall')!;
    const lu = e.lookup('Fall', { token, sentence: text });
    expect([lu.phrase, lu.entries[0].head]).toEqual(['auf jeden fall', 'auf jeden Fall']);
  });
  it('keeps two phrases that start alike apart', async () => {
    const e = await loadLang('es');
    const ids = ['por favor', 'por supuesto'].map((q) => langVocabItem(lookupOfEntry(e, e.search!(q, 1)[0]), {}).id);
    expect(ids).toEqual(['por favor', 'por supuesto']);
    expect(e.lookup('por favor').entries[0].head).toBe('por favor');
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
    // Long vowels typed as vowels or left out, and m for ん.
    for (const [q, w] of [['koohii', 'コーヒー'], ['kōhī', 'コーヒー'], ['biiru', 'ビール'], ['suupaa', 'スーパー'], ['ohayo', 'おはよう'], ['shimbun', '新聞'], ['gambatte', 'がんばって']]) expect(await ja(q), q).toContain(w);
    for (const q of ['New York', 'united states', 'TV', 'dna', 'Mount Fuji', 'world war ii']) expect(await ja(q), q).not.toEqual([]);
    expect(await ja('')).toEqual([]);
  });
  it('spells Latin letters in hiragana', () => {
    for (const [q, kana] of [['gakkō', 'がっこう'], ['matcha', 'まっちゃ'], ["kin'en", 'きんえん'], ['shinbun', 'しんぶん'], ['onna', 'おんな'], ['ryokou', 'りょこう'], ['tsuzuku', 'つずく'], ['kitte', 'きって'], ['hon', 'ほん']]) {
      expect(fromRomaji(q), q).toBe(kana);
    }
    for (const q of ['library', 'xyz', '']) expect(fromRomaji(q), q).toBeNull();
  });
});
