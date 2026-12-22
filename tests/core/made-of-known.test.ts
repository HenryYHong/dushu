// Words made of words marked known (core/madeOfKnown.ts), over the real dictionary.
import { beforeAll, describe, expect, it } from 'vitest';
import { madeOfKnown } from '../../src/core/madeOfKnown';
import type { Dictionary } from '../../src/types';
import { loadTestDictionary } from '../helpers/data';

let dict: Dictionary;
let known: (w: string) => boolean;
beforeAll(async () => {
  dict = await loadTestDictionary();
  const set = new Set(dict.hskWords(3));
  known = (w) => set.has(w);
});

describe('made of known words', () => {
  it('counts, counted things, 不 and 没, 上 and 里 say what their parts say', () => {
    for (const w of ['不是', '一个', '八点', '二十', '三十五', '两本', '有一天', '床上', '八点半', '不想', '没来', '這個', '二十歲']) {
      expect(known(dict.toSimplified(w)) || madeOfKnown(w, known, dict), w).toBe(true);
    }
  });
  it('a word of its own is still new', () => {
    for (const w of ['东西', '马上', '水手', '大人', '手下', '口水', '不时', '一流', '不料', '心地', '皇上', '天下', '火气', '一道']) {
      expect(madeOfKnown(w, known, dict), w).toBe(false);
    }
  });
  it('needs every part, and is nothing without marked words', () => {
    expect(madeOfKnown('八点', (w) => w === '八', dict)).toBe(false);
    expect(madeOfKnown('不是', () => false, dict)).toBe(false);
  });
});
