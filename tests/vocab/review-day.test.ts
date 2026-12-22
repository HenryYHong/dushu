// A review interval of days counts days, not 24 hours to the minute (core/srs.ts dueFrom).
import { describe, expect, it } from 'vitest';
import { DAY, dueFrom, dueIn, isDue, newSrs, schedule } from '../../src/core/srs';

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
/** A new word learned at `now`: right twice, the second time ten minutes on. */
const learned = (now: number) => schedule(schedule(newSrs(now), 2, now), 2, now + 600_000);

describe('the day a card is due', () => {
  it('a word learned in the evening is there the next morning, and not that night', () => {
    const s = learned(at(24, 21));
    expect(s.interval).toBe(1);
    expect(isDue(s, at(24, 23, 59))).toBe(false);
    expect(isDue(s, at(25, 3, 59))).toBe(false);
    expect(isDue(s, at(25, 7))).toBe(true);
  });
  it('what is learned after midnight belongs to the evening before', () => {
    const s = learned(at(25, 1));
    expect(isDue(s, at(25, 3))).toBe(false);
    expect(isDue(s, at(25, 9))).toBe(true);
  });
  it('never comes back within four hours', () => {
    const s = learned(at(25, 3, 40));
    expect(isDue(s, at(25, 4, 5))).toBe(false);
    expect(isDue(s, at(25, 8))).toBe(true);
  });
  it('a learning step still counts minutes', () => {
    const s = schedule(newSrs(at(24, 21)), 2, at(24, 21));
    expect(dueFrom(s)).toBe(at(24, 21, 10));
    expect(isDue(s, at(24, 21, 9))).toBe(false);
    expect(dueIn(s, at(24, 21, 4))).toBe(6 * 60_000);
  });
  it('says days as days, and the exact time is kept as it was', () => {
    const s = learned(at(24, 21));
    expect(s.due).toBe(at(24, 21, 10) + DAY);
    expect(dueIn(s, at(24, 22))).toBe(DAY);
    const four = { ...s, interval: 4, due: at(28, 21) };
    expect(dueIn(four, at(24, 22))).toBe(4 * DAY);
    expect(isDue(four, at(27, 23))).toBe(false);
    expect(isDue(four, at(28, 6))).toBe(true);
  });
  it('is never put off by the rule: once the exact time has come the card is due', () => {
    for (let h = 0; h < 24; h++) expect(isDue({ ...learned(at(24, h)), due: at(25, h) }, at(25, h))).toBe(true);
  });
});
