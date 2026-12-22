// Spaced repetition: deterministic SM-2 with learning steps. Contract: ARCHITECTURE.md §4.6.
//
// A card with interval 0 is in learning (new, or relearning after a lapse). Learning steps are
// 1 minute then 10 minutes; the step is recovered from the gap between `last` and `due`, so
// SrsState needs no extra field. Graduating gives 1 day (Good) or 4 days (Easy).
import type { Grade, SrsState } from '../types';
import { tt, ttn } from '../i18n';

export const MINUTE = 60_000;
export const DAY = 86_400_000;
const STEP_1 = 1 * MINUTE;
const STEP_2 = 10 * MINUTE;
const HARD_FIRST_STEP = 6 * MINUTE; // halfway between the two steps, rounded like Anki
const GRADUATE_GOOD_DAYS = 1;
const GRADUATE_EASY_DAYS = 4;
const MIN_EASE = 1.3;
const MAX_INTERVAL_DAYS = 36_500;

export function newSrs(now: number): SrsState {
  return { due: now, interval: 0, ease: 2.5, reps: 0, lapses: 0 };
}

const MAX_EASE = 5;
const MAX_COUNT = 1_000_000;
const MAX_TIME = 8.64e15; // the largest value a JavaScript Date can hold
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A usable scheduling state from untrusted input (a backup file): every field a finite number in a sane range,
 * anything missing or broken replaced by the new-card value. `now` is the fallback for a missing due time. A due
 * time can be at most one maximum interval after the card's last review (or after `now`), so a forged date does
 * not hide a card forever.
 */
export function sanitizeSrs(v: unknown, now: number): SrsState {
  const base = newSrs(now);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return base;
  const r = v as Record<string, unknown>;
  const last = isNum(r.last) && r.last >= 0 && r.last <= MAX_TIME ? Math.round(r.last) : undefined;
  const latest = Math.max(last ?? 0, now) + MAX_INTERVAL_DAYS * DAY;
  const due = isNum(r.due) ? Math.min(Math.max(0, Math.round(r.due)), latest) : base.due;
  const out: SrsState = {
    due,
    interval: isNum(r.interval) ? Math.min(MAX_INTERVAL_DAYS, Math.max(0, r.interval)) : 0,
    ease: isNum(r.ease) ? Math.min(MAX_EASE, Math.max(MIN_EASE, r.ease)) : base.ease,
    reps: isNum(r.reps) ? Math.min(MAX_COUNT, Math.max(0, Math.round(r.reps))) : 0,
    lapses: isNum(r.lapses) ? Math.min(MAX_COUNT, Math.max(0, Math.round(r.lapses))) : 0,
  };
  if (last !== undefined) out.last = last;
  return out;
}

/** The hour a new day of reviews starts: what is learned at 1 a.m. still belongs to the evening before. */
const DAY_STARTS = 4;
const HOUR = 3_600_000;

/** The start of the day of reviews `at` falls in, on this device's clock. */
export function reviewDay(at: number): number {
  const d = new Date(at);
  if (d.getHours() < DAY_STARTS) d.setDate(d.getDate() - 1);
  return d.setHours(DAY_STARTS, 0, 0, 0);
}

/**
 * From when a card can be reviewed. A learning step is minutes, and counts to the minute. An interval of days counts days: a word
 * learned last night is there this morning, not at the same clock time, and flying east loses none. Worked out when asked
 * (`due` stays the exact time), so cards kept before, and devices on an older version, need nothing changed.
 */
export function dueFrom(s: SrsState): number {
  if (isLearning(s)) return s.due;
  // Never within four hours: a card graded at 3:50 a.m. would be back ten minutes later.
  return Math.min(s.due, Math.max(reviewDay(s.due), (s.last ?? 0) + DAY_STARTS * HOUR));
}

export const isDue = (s: SrsState, now: number): boolean => dueFrom(s) <= now;

/** How long until a card can be reviewed, in ms: whole days for an interval of days ("Due in 1d" the evening before). */
export function dueIn(s: SrsState, now: number): number {
  return isLearning(s) ? s.due - now : Math.max(1, Math.round((reviewDay(s.due) - reviewDay(now)) / DAY)) * DAY;
}

/** True while the card is new or relearning (still on minute steps). */
export function isLearning(s: SrsState): boolean { return s.interval <= 0; }

/** 0 = first learning step (1 min), 1 = second (10 min). */
function learningStep(s: SrsState): 0 | 1 {
  return s.last !== undefined && s.due - s.last >= STEP_2 ? 1 : 0;
}

/** Right answers (Good) until the card is done for the day: 2 on the first learning step (it comes back ten minutes on), else 1. */
export function answersNeeded(s: SrsState): 1 | 2 { return isLearning(s) && learningStep(s) === 0 ? 2 : 1; }

const round2 = (n: number) => Math.round(n * 100) / 100;
const clampEase = (n: number) => Math.max(MIN_EASE, round2(n));

function graduate(s: SrsState, days: number, now: number): SrsState {
  return { ...s, interval: days, due: now + days * DAY, reps: s.reps + 1, last: now };
}

function stay(s: SrsState, delay: number, now: number): SrsState {
  return { ...s, interval: 0, due: now + delay, last: now };
}

export function schedule(s: SrsState, grade: Grade, now: number): SrsState {
  if (isLearning(s)) {
    const step = learningStep(s);
    switch (grade) {
      case 0: return stay(s, STEP_1, now);
      case 1: return stay(s, step === 0 ? HARD_FIRST_STEP : STEP_2, now);
      case 2: return step === 0 ? stay(s, STEP_2, now) : graduate(s, GRADUATE_GOOD_DAYS, now);
      default: return graduate(s, GRADUATE_EASY_DAYS, now);
    }
  }
  const iv = s.interval;
  const hard = Math.max(iv + 1, Math.round(iv * 1.2));
  const good = Math.max(hard + 1, Math.round(iv * s.ease));
  const easy = Math.max(good + 1, Math.round(iv * s.ease * 1.3));
  const review = (days: number, ease: number): SrsState => ({
    ...s,
    interval: Math.min(days, MAX_INTERVAL_DAYS),
    ease,
    due: now + Math.min(days, MAX_INTERVAL_DAYS) * DAY,
    reps: s.reps + 1,
    last: now,
  });
  switch (grade) {
    case 0: return { ...stay(s, STEP_1, now), ease: clampEase(s.ease - 0.2), lapses: s.lapses + 1 };
    case 1: return review(hard, clampEase(s.ease - 0.15));
    case 2: return review(good, s.ease);
    default: return review(easy, clampEase(s.ease + 0.15));
  }
}

/** "10m", "3h", "4d", "1.5mo", "2y": a short label for a delay in ms. */
export function formatInterval(ms: number): string {
  // Each unit is a count (ttn), so a language can give it the form its number takes; English writes one form for all.
  if (ms < MINUTE) return tt('<1m');
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return ttn(minutes, '{n}m', '{n}m');
  const hours = Math.round(ms / (60 * MINUTE));
  if (hours < 24) return ttn(hours, '{n}h', '{n}h');
  const days = Math.round(ms / DAY);
  if (days < 31) return ttn(days, '{n}d', '{n}d');
  const months = Math.round((ms / DAY / 30.4) * 10) / 10;
  if (months < 12) return ttn(months, '{n}mo', '{n}mo');
  const years = Math.round((ms / DAY / 365) * 10) / 10;
  return ttn(years, '{n}y', '{n}y');
}

/** What each grade button would schedule, for the review UI: { again:'1m', hard:'6m', good:'10m', easy:'4d' }. */
export function nextIntervals(s: SrsState, now: number): Record<'again' | 'hard' | 'good' | 'easy', string> {
  const label = (g: Grade) => formatInterval(schedule(s, g, now).due - now);
  return { again: label(0), hard: label(1), good: label(2), easy: label(3) };
}
