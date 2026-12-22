import { describe, expect, it } from 'vitest';
import type { VocabItem } from '../../src/types';
import { practiceRows, PRACTICE_SIZE } from '../../src/ui/review/learning';

const item = (simp: string, lapses: number, interval: number, last = 0): VocabItem =>
  ({ id: simp, simp, trad: simp, pinyin: 'x1', gloss: simp, addedAt: 1, srs: { lapses, interval, last } }) as unknown as VocabItem;

describe('practice with nothing due', () => {
  it('takes the words forgotten most, then the shortest intervals, then those graded longest ago', () => {
    const rows = practiceRows([item('稳', 0, 40), item('忘', 3, 9), item('新', 0, 1, 20), item('早', 0, 1, 10)]);
    expect(rows.map((r) => r.word)).toEqual(['忘', '早', '新', '稳']);
  });
  it('is a short run, and leaves the words as they were', () => {
    const items = Array.from({ length: 50 }, (_, i) => item(`词${i}`, 0, i));
    const before = JSON.stringify(items);
    expect(practiceRows(items)).toHaveLength(PRACTICE_SIZE);
    expect(JSON.stringify(items)).toBe(before);
  });
});
