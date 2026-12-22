// Fill the gap (ui/vocab/gap.ts): questions from the reader's own sentences, whose wrong choices are the reader's own words, like
// the word, and never right too.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Dictionary, LookupRow } from '../../src/types';
import { canAsk, gapQuestion, gapWord, hintOf, otherWords, type GapWord } from '../../src/ui/vocab/gap';
import { setLangForTests } from '../../src/lang/active';
import type { LangEngine } from '../../src/lang/types';
import { loadTestDictionary } from '../helpers/data';
import { loadLang } from '../lang/spaced/load';
import { loadJa } from '../lang/ja/load';

let zh: Dictionary;
beforeAll(async () => { zh = await loadTestDictionary(); });
afterEach(() => setLangForTests('zh'));

const row = (id: string, gloss: string, sentence = '', over: Partial<LookupRow> = {}): LookupRow =>
  ({ day: '2026-12-01', id, word: id, pinyin: '', gloss, count: 1, first: 1, last: 1, ...(sentence ? { context: { sentence } } : {}), ...over });

/** The same "random" numbers every time, so a test that passes keeps passing. */
const seeded = (seed = 7) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const asIs = (s: string) => s;
const gaps = (rows: LookupRow[], text = asIs, dict: Dictionary | null = zh): GapWord[] => rows.map((r) => gapWord(r, text, dict));
/** The question for the first of `run`, asked with many different orders. */
function asked(run: GapWord[], others: GapWord[] = [], dict: Dictionary | null = zh) {
  return Array.from({ length: 12 }, (_, i) => gapQuestion(run[0], run, others, dict, seeded(i + 1)));
}
const wrongOf = (q: ReturnType<typeof gapQuestion>) => q!.choices.filter((_, i) => i !== q!.answer);

describe('fill the gap: Chinese', () => {
  const run = [
    row('学习', 'to learn; to study', '他每天在图书馆学习。'),
    row('工作', 'to work; job', '她在北京工作。'),
    row('休息', 'to rest', '我们休息一下吧。'),
    row('参观', 'to look around; to visit (a place)', '明天去参观博物馆。'),
    row('书', 'book', '桌子上有一本书。'),
    row('念书', 'to study; to read a book', '孩子们都在念书。'),
  ];

  it('takes the word out of its sentence, and offers it with three others', () => {
    for (const q of asked(gaps(run))) {
      expect([q!.parts.before, q!.parts.match, q!.parts.after]).toEqual(['他每天在图书馆', '学习', '。']);
      expect(q!.hint).toBe('to learn; to study');
      expect(q!.choices).toHaveLength(4);
      expect(new Set(q!.choices).size).toBe(4);
      expect(q!.choices[q!.answer]).toBe('学习');
    }
  });

  it('never offers a word that means the same, and prefers words of the same length and kind', () => {
    // 念书 is "to study" too, and 书 is one character and a noun.
    for (const q of asked(gaps(run))) expect(wrongOf(q).sort()).toEqual(['休息', '参观', '工作']);
  });

  it('puts the answer in every place', () => {
    const at = new Set(Array.from({ length: 40 }, (_, i) => gapQuestion(gaps(run)[0], gaps(run), [], zh, seeded(i + 1))!.answer));
    expect([...at].sort()).toEqual([0, 1, 2, 3]);
  });

  it('takes this run’s words before others as alike, and the others before one unlike the word', () => {
    const others = gaps([row('旅行', 'to travel'), row('唱歌', 'to sing a song'), row('跑步', 'to run')]);
    for (const q of asked(gaps(run), others)) expect(wrongOf(q).sort()).toEqual(['休息', '参观', '工作']);
    const short = gaps([run[0], run[4], row('水', 'water'), row('山', 'mountain')]);
    for (const q of asked(short, others)) expect(wrongOf(q).sort()).toEqual(['唱歌', '旅行', '跑步']);
  });

  it('has nothing to ask without a sentence, a meaning, or three words that do not fit too', () => {
    const ask = (r: LookupRow) => canAsk(gapWord(r, asIs, zh));
    expect(ask(run[0])).toBe(true);
    expect(ask(row('学习', 'to learn'))).toBe(false);
    expect(ask(row('学习', '', '他在学习。'))).toBe(false);
    expect(ask(row('学习', 'to learn', '他在看书。'))).toBe(false);
    expect(ask(row('学习', 'to learn', '学习！'))).toBe(false);
    expect(gapQuestion(gaps(run)[0], gaps([run[0], run[1], run[2], run[5]]), [], zh)).toBeNull();
  });

  it('blanks the place the word was met at', () => {
    const two = '他说的话是对的。';
    const r = { ...row('的', 'of; ~\'s', two, { pinyin: 'de5' }), context: { sentence: two, at: 6 } };
    expect(gapWord(r, asIs, zh).parts).toEqual({ before: '他说的话是对', match: '的', after: '。' });
  });

  it('asks in the script the reader reads', () => {
    const trad = gaps(run, (s) => zh.toTraditional(s));
    for (const q of asked(trad)) {
      expect(q!.parts.before + q!.parts.match).toBe('他每天在圖書館學習');
      expect(wrongOf(q).sort()).toEqual(['休息', '參觀', '工作'].sort());
    }
  });

  it('does not let the script of a choice give it away when books are shown as written', () => {
    const mixed = gaps([
      row('学习', 'to learn; to study', '他每天在圖書館學習。', { word: '學習' }),
      row('参观', 'to visit (a place)', '明天去参观博物馆。'),
      row('练习', 'to practice', '他在练习写字。'),
      row('讨论', 'to discuss', '我们讨论这个问题。'),
    ]);
    for (const q of asked(mixed)) expect([...q!.choices].sort()).toEqual(['參觀', '學習', '練習', '討論'].sort());
    const simp = [mixed[1], mixed[0], mixed[2], mixed[3]];
    for (const q of asked(simp)) expect([...q!.choices].sort()).toEqual(['参观', '学习', '练习', '讨论'].sort());
  });

  it('works while the dictionary is not there', () => {
    const q = asked(gaps(run, asIs, null), [], null)[0];
    expect(q!.choices[q!.answer]).toBe('学习');
  });
});

describe('fill the gap: the hint', () => {
  it('never says the word itself', () => {
    expect(hintOf('abbr. for 北京', ['北京'])).toBe('abbr. for …');
    setLangForTests('es', null);
    expect(hintOf('hotel; inn', ['hotel', 'hoteles'])).toBe('…; inn');
    expect(hintOf('no one', ['on'])).toBe('no one');
  });
  it('asks nothing when the word is all the meaning says', () => {
    setLangForTests('es', null);
    expect(canAsk(gapWord(row('hotel', 'hotel', 'El hotel es grande.'), asIs, null))).toBe(false);
  });
});

/** Rows as lookups are logged: the form on the page, under its dictionary form's key, with the engine's own meaning. */
const met = (e: LangEngine, list: [string, string][]): LookupRow[] => list.map(([word, sentence]) => {
  const token = e.segment(sentence).find((t) => t.kind === 'word' && t.text === word)!;
  const lu = e.lookup(word, { token, sentence });
  return row(lu.key, lu.entries[0].senses[0].glosses.join('; '), sentence, { word });
});

describe('fill the gap: other languages', () => {
  it('Spanish: blanks the form in the sentence, and offers forms of the same kind', async () => {
    const e = await loadLang('es');
    setLangForTests('es', e);
    const run = gaps(met(e, [
      ['vivía', 'En un pueblo vivía un hidalgo.'], ['comía', 'El perro comía en la calle.'], ['cantaba', 'Mi abuela cantaba por la noche.'],
      ['dormía', 'El niño dormía en su cama.'], ['ventana', 'Abrió la ventana del cuarto.'], ['mesa', 'El pan estaba en la mesa.'],
    ]), asIs, null);
    for (const q of asked(run, [], null)) {
      expect(q!.parts).toEqual({ before: 'En un pueblo ', match: 'vivía', after: ' un hidalgo.' });
      expect(wrongOf(q).sort()).toEqual(['cantaba', 'comía', 'dormía']);
    }
  });

  it('Spanish: a saved word, kept as its dictionary form, is blanked and offered as it stands in its sentence', async () => {
    const e = await loadLang('es');
    setLangForTests('es', e);
    const w = gapWord(row(e.normalize('vivir'), 'to live', 'En un pueblo vivía un hidalgo.', { word: 'vivir' }), asIs, null);
    expect(w.parts).toEqual({ before: 'En un pueblo ', match: 'vivía', after: ' un hidalgo.' });
    expect(w.form).toBe('vivía');
  });

  it('a capital never gives the word away', async () => {
    const e = await loadLang('es');
    setLangForTests('es', e);
    const rows = met(e, [['Ventanas', 'Ventanas grandes daban a la calle.'], ['mesa', 'El pan estaba en la mesa.'], ['calle', 'La calle estaba oscura.'], ['perro', 'El perro comía.']]);
    for (const q of asked(gaps(rows, asIs, null), [], null)) expect([...q!.choices].sort()).toEqual(['Calle', 'Mesa', 'Perro', 'Ventanas']);
    const turned = gaps([rows[1], rows[0], rows[2], rows[3]], asIs, null);
    for (const q of asked(turned, [], null)) expect([...q!.choices].sort()).toEqual(['calle', 'mesa', 'perro', 'ventanas']);
  });

  it('German: nouns keep their capitals, and a noun is offered beside nouns', async () => {
    const e = await loadLang('de');
    setLangForTests('de', e);
    const run = gaps(met(e, [
      ['Haus', 'Das alte Haus steht am Wald.'], ['Baum', 'Vor der Tür steht ein Baum.'], ['Tisch', 'Das Brot liegt auf dem Tisch.'],
      ['Garten', 'Sie sitzt im Garten.'], ['ging', 'Er ging nach Hause.'], ['schön', 'Der Tag war schön.'],
    ]), asIs, null);
    for (const q of asked(run, [], null)) expect([...q!.choices].sort()).toEqual(['Baum', 'Garten', 'Haus', 'Tisch']);
  });

  it('Japanese: an inflected verb is offered beside others in the same form', async () => {
    const e = await loadJa();
    setLangForTests('ja', e);
    const run = gaps(met(e, [
      ['食べた', '彼はパンを食べた。'], ['飲んだ', '私は水を飲んだ。'], ['読んだ', '母は本を読んだ。'], ['書いた', '兄は手紙を書いた。'],
      ['山', '遠くに山が見える。'], ['静か', '夜の町は静かだ。'],
    ]), asIs, null);
    for (const q of asked(run, [], null)) {
      expect(q!.parts).toEqual({ before: '彼はパンを', match: '食べた', after: '。' });
      expect(wrongOf(q).sort()).toEqual(['書いた', '読んだ', '飲んだ'].sort());
    }
  });
});

describe('the reader’s other words', () => {
  it('one row a word, newest first, none of this run, as it was looked up rather than as it was saved', () => {
    const looked = [row('ir', 'to go', '', { word: 'fue', last: 5 }), row('ir', 'to go', '', { word: 'fuimos', last: 9 }), row('casa', 'house', '', { last: 3 })];
    const saved = [row('ir', 'to go', '', { last: 20 }), row('perro', 'dog', '', { last: 10 })];
    expect(otherWords([row('casa', 'house')], looked, saved).map((r) => r.word)).toEqual(['perro', 'fuimos']);
    expect(otherWords([], looked, saved, 1).map((r) => r.word)).toEqual(['perro']);
  });
});
