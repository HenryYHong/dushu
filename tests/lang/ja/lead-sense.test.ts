// The everyday meaning leads common Japanese words (src/lang/ja/leadSense.ts), and each rule still finds its word and sense.
import { beforeAll, describe, expect, it } from 'vitest';
import { LEAD } from '../../../src/lang/ja/leadSense';
import { shortGlossOf } from '../../../src/lang/words';
import type { LangEngine } from '../../../src/lang/types';
import { loadJa } from './load';

let ja: LangEngine;
beforeAll(async () => { ja = await loadJa(); }, 60000);
const gloss = (w: string) => shortGlossOf(ja.lookup(w).entries, 80);

describe('everyday Japanese meanings', () => {
  it('every rule leads its word', () => {
    for (const [name, lead] of Object.entries(LEAD)) {
      const [kanji, kana] = name.split(' ');
      const entry = ja.lookup(kanji || kana).entries.find((e) => (e.reading ?? e.head) === kana || e.head === kana);
      expect(entry && lead.test(entry.senses[0].glosses[0]), `${name}: ${entry?.senses[0].glosses.slice(0, 3).join('; ')}`).toBe(true);
    }
  });
  it('kana is the word it is written for', () => {
    expect(gloss('いつか')).toMatch(/some ?day|sometime/);
    expect(gloss('ボタン')).toMatch(/^button/);
    expect(gloss('バン')).toMatch(/^van/);
  });
});
