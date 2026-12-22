// A saved word is marked where it was met, not where its characters come up first: the last 了 of 过不了几个月，居然收获了！ is le,
// the one in 不了 is liǎo. The place is saved with the sentence, and the words saved before it was are found by their reading.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Dictionary, LookupRow } from '../../src/types';
import { splitContext } from '../../src/ui/vocab/model';
import { vocabItemFor } from '../../src/ui/popup/saveWord';
import { cleanLookup, cleanVocab } from '../../src/store';
import { setLangForTests } from '../../src/lang/active';
import { loadTestDictionary } from '../helpers/data';
import { fakeEngine } from '../lang/app/fakeEngine';

let dict: Dictionary;
beforeAll(async () => { dict = await loadTestDictionary(); });
afterEach(() => setLangForTests('zh'));

const LE = '过不了几个月，居然收获了！';
const last = { before: '过不了几个月，居然收获', match: '了', after: '！' };

describe('the word marked in its sentence', () => {
  it('is the one at the place it was saved with', () => {
    expect(splitContext(LE, ['了'], '了', { at: 11 })).toEqual(last);
    expect(splitContext(LE, ['了'], '了', { at: 2 })?.before).toBe('过不');
  });
  it('is found another way when the text at that place is not the word', () => {
    expect(splitContext(LE, ['了'], '了', { at: 4, dict, reading: 'le5' })).toEqual(last);
    expect(splitContext('我爱你', ['爱'], '爱', { at: 99 })).toEqual({ before: '我', match: '爱', after: '你' });
  });
  it('without a place, is the first that is a word of its own', () => {
    expect(splitContext(LE, ['了'], '了', { dict })).toEqual(last);
    expect(splitContext(dict.toTraditional(LE), ['了', '瞭'], '了', { dict })?.after).toBe('！');
  });
  it('without a place, is the first with the saved reading', () => {
    const s = '他长得很高，头发也很长。';
    expect(splitContext(s, ['长'], '长', { dict, reading: 'chang2' })).toEqual({ before: '他长得很高，头发也很', match: '长', after: '。' });
    expect(splitContext(s, ['长'], '长', { dict, reading: 'zhang3' })?.before).toBe('他');
  });
  it('is the first occurrence while the dictionary is not there', () => {
    expect(splitContext(LE, ['了'], '了', {})?.before).toBe('过不');
  });
  it('is a form of the word in another language, at its place', () => {
    setLangForTests('es', fakeEngine());
    const s = 'Fue a casa y no fue a la casa.';
    expect(splitContext(s, ['casa'], 'casa', { at: 25 })).toEqual({ before: 'Fue a casa y no fue a la ', match: 'casa', after: '.' });
    expect(splitContext(s, ['ir'], 'ir', { at: 16 })).toEqual({ before: 'Fue a casa y no ', match: 'fue', after: ' a la casa.' });
    expect(splitContext(s, ['ir'], 'ir')?.match).toBe('Fue');
    // A place inside a word is not the word.
    expect(splitContext('una casa', ['a'], 'a', { at: 2 })).toBeNull();
  });
});

describe('the place is kept', () => {
  const context = { sentence: LE, at: 11, bookId: 'b1', bookTitle: '现代短文四篇', chapter: 0 };
  it('on the flashcard of the word tapped, not of another word opened from its card', () => {
    expect(vocabItemFor(dict, { word: '了', syllables: ['le5'], context }).context).toEqual(context);
    expect(vocabItemFor(dict, { word: '收获', syllables: ['shou1', 'huo4'], context: { ...context, at: 9 } }).context?.at).toBe(9);
    expect(vocabItemFor(dict, { word: '获', syllables: ['huo4'], context: { ...context, at: 9 } }).context).toEqual({ ...context, at: undefined });
  });
  it('when a word or a lookup comes from another device or a backup, and a wrong one is dropped', () => {
    const item = vocabItemFor(dict, { word: '了', syllables: ['le5'], context, now: 5 });
    expect(cleanVocab(JSON.parse(JSON.stringify(item)))).toEqual(item);
    const row: LookupRow = { day: '2026-12-01', id: '了', word: '了', pinyin: 'le5', gloss: 'x', count: 1, first: 1, last: 1, context };
    expect(cleanLookup(JSON.parse(JSON.stringify(row)))).toEqual(row);
    for (const at of [-1, 1.5, 13, '11', null]) expect(cleanVocab({ ...item, context: { ...context, at } })!.context).not.toHaveProperty('at');
  });
});
