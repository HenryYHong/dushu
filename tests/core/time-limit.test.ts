import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeLimit } from '../../src/core/timeLimit';

const any = AbortSignal.any;
afterEach(() => { AbortSignal.any = any; vi.useRealTimers(); });

describe('timeLimit', () => {
  for (const older of [false, true]) {
    it(`stops with the caller's own reason, or at the limit${older ? ', on an iPad without AbortSignal.any' : ''}`, async () => {
      if (older) (AbortSignal as { any?: unknown }).any = undefined;
      const ctl = new AbortController();
      const s = timeLimit(10_000, ctl.signal);
      expect(s.aborted).toBe(false);
      ctl.abort();
      expect(s.aborted).toBe(true);
      expect((s.reason as Error).name).toBe('AbortError');
      expect(timeLimit(10_000, ctl.signal).aborted).toBe(true);
      const t = timeLimit(5, new AbortController().signal);
      await vi.waitFor(() => expect(t.aborted).toBe(true));
      expect((t.reason as Error).name).toBe('TimeoutError');
    });
  }
});
