import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { quietLimit, timeLimit } from '../../src/core/timeLimit';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('timeLimit', () => {
  it('stops with the caller’s own reason, or at the limit', () => {
    const ctl = new AbortController();
    const s = timeLimit(10_000, ctl.signal);
    expect(s.aborted).toBe(false);
    ctl.abort();
    expect(s.aborted).toBe(true);
    expect((s.reason as Error).name).toBe('AbortError');
    expect(timeLimit(10_000, ctl.signal).aborted).toBe(true);
    for (const signal of [undefined, new AbortController().signal]) {
      const limit = timeLimit(5000, signal);
      vi.advanceTimersByTime(4999);
      expect(limit.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(limit.aborted).toBe(true);
      expect((limit.reason as Error).name).toBe('TimeoutError');
    }
  });

  it('does not lean on AbortSignal.any, which loses the limit in Safari’s engine', () => {
    vi.spyOn(AbortSignal, 'any').mockImplementation(([first]) => first);
    const limit = timeLimit(1000, new AbortController().signal);
    vi.advanceTimersByTime(1000);
    expect(limit.aborted).toBe(true);
  });

  it('leaves no timer and no listener behind once the reader stops it or the time is up', () => {
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    for (let i = 0; i < 3; i++) timeLimit(1000, signal);
    vi.advanceTimersByTime(1000);
    expect(removed.mock.calls.map((c) => c[1])).toEqual(added.mock.calls.map((c) => c[1]));
    const ctl = new AbortController();
    timeLimit(1000, ctl.signal);
    ctl.abort();
    timeLimit(1000, ctl.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('quietLimit', () => {
  it('starts again with each piece that comes, and stops once nothing has', () => {
    const quiet = quietLimit(1000);
    for (let i = 0; i < 5; i++) { vi.advanceTimersByTime(900); quiet.heard(); }
    expect(quiet.signal.aborted).toBe(false);
    expect(quiet.since).toBe(Date.now());
    vi.advanceTimersByTime(1000);
    expect((quiet.signal.reason as Error).name).toBe('TimeoutError');
    quiet.heard(); // too late: nothing starts again
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for nothing once the request is over', () => {
    const ctl = new AbortController();
    const quiet = quietLimit(1000, ctl.signal);
    quiet.end();
    expect(vi.getTimerCount()).toBe(0);
    ctl.abort();
    expect(quiet.signal.aborted).toBe(false);
  });
});
