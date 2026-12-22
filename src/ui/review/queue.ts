// Review session state: which card is next, what has been graded, and the summary numbers.
// Pure logic; the screen supplies the clock and does the actual store writes.
import { answersNeeded } from '../../core/srs';
import type { Grade, VocabItem } from '../../types';
import { tt, uiLocale } from '../../i18n';

/** A card that comes back within this long is shown again in the same session. */
export const REQUEUE_WITHIN_MS = 20 * 60_000;

export interface SessionSummary {
  /** Grading events, including repeats of the same card. */
  reviews: number;
  /** Distinct cards that left the queue. */
  cards: number;
  grades: [number, number, number, number];
  /** Share of grades that were not Again, 0-1. */
  recall: number;
}

/** Everything a session changes as it goes, kept whole so one answer can be taken back (undo). */
interface State {
  queue: VocabItem[];
  finished: Set<string>;
  /** Cards answered that come back in this session: a new word is asked twice, a forgotten one until it is remembered. */
  again: Set<string>;
  /** Right answers still needed, by card. It only goes down, so a forgotten word never moves the progress bar back. */
  need: Map<string, number>;
  counts: [number, number, number, number];
  run: number;
}

export class ReviewSession {
  private s: State;
  /** The state before the last answer, until it is taken back. */
  private before: State | null = null;
  readonly total: number;
  /** Right answers the whole session takes, for the progress bar: the cards alone would not move it for a round of new words. */
  readonly steps: number;

  constructor(items: VocabItem[]) {
    const queue = items.slice().sort((a, b) => a.srs.due - b.srs.due);
    this.s = { queue, finished: new Set(), again: new Set(), need: new Map(queue.map((v) => [v.id, answersNeeded(v.srs)])), counts: [0, 0, 0, 0], run: 0 };
    this.total = queue.length;
    this.steps = this.stepsLeft();
  }

  get current(): VocabItem | undefined { return this.s.queue[0]; }
  get remaining(): number { return this.s.queue.length; }
  get done(): number { return this.s.finished.size; }
  get stepsDone(): number { return this.steps - this.stepsLeft(); }
  /** Cards answered already that come back before the session ends. */
  get toSeeAgain(): number { return this.s.again.size; }
  get isOver(): boolean { return this.s.queue.length === 0; }
  /** Answers remembered in a row (anything but Again), back to 0 at a forgotten one. A skipped card leaves it as it was. */
  get streak(): number { return this.s.run; }

  /** Record a grade. `updated` is the card as the store rescheduled it. */
  answer(grade: Grade, updated: VocabItem, now: number): void {
    const cur = this.take();
    if (!cur) return;
    const { queue, again, need, counts } = this.s;
    counts[grade]++;
    this.s.run = grade === 0 ? 0 : this.s.run + 1;
    if (updated.srs.due - now <= REQUEUE_WITHIN_MS) {
      queue.push(updated);
      again.add(cur.id);
      need.set(cur.id, Math.min(need.get(cur.id) ?? 1, answersNeeded(updated.srs)));
    } else {
      this.finish(cur.id);
    }
  }

  /** Drop the current card without grading (it was removed elsewhere, or the reader knows the word). */
  skip(): void {
    const cur = this.take();
    if (cur) this.finish(cur.id);
  }

  /** Back to before the last answer or skip: its card is the current one again. One step only; false when there is none. */
  undo(): boolean {
    if (!this.before) return false;
    this.s = this.before;
    this.before = null;
    return true;
  }

  /** The current card off the queue, with the state before it kept for undo. */
  private take(): VocabItem | undefined {
    const { queue, finished, again, need, counts, run } = this.s;
    if (!queue.length) return undefined;
    this.before = this.s;
    this.s = { queue: queue.slice(1), finished: new Set(finished), again: new Set(again), need: new Map(need), counts: [...counts], run };
    return queue[0];
  }

  private finish(id: string): void {
    this.s.finished.add(id);
    this.s.again.delete(id);
    this.s.need.set(id, 0);
  }

  private stepsLeft(): number {
    return [...this.s.need.values()].reduce((a, b) => a + b, 0);
  }

  summary(): SessionSummary {
    const reviews = this.s.counts.reduce((a, b) => a + b, 0);
    return {
      reviews,
      cards: this.s.finished.size,
      grades: [...this.s.counts],
      recall: reviews ? (reviews - this.s.counts[0]) / reviews : 0,
    };
  }
}

/**
 * "now", "in 3 hours": when the next card is due, for "Your next card is due {when}." The counts are Intl's relative times in
 * the app's language ("dans 3 heures", "3 時間後"), which are made to sit inside a sentence.
 */
export function describeNextDue(due: number, now: number): string {
  const ms = due - now;
  if (ms <= 0) return tt('now');
  if (ms < 60_000) return tt('in under a minute');
  const rel = new Intl.RelativeTimeFormat(uiLocale(), { numeric: 'always' });
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return rel.format(mins, 'minute');
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return rel.format(hours, 'hour');
  return rel.format(Math.round(ms / 86_400_000), 'day');
}
