// A connection that goes quiet, as Safari shows it: a request that is stopped rejects with "AbortError" whatever stopped it, the
// reader or its time limit (Chrome says "TimeoutError" for a limit), so only the signal tells which.
import { vi } from 'vitest';

const stoppedAsSafari = () => new DOMException('Fetch is aborted', 'AbortError');

/** An answer that never comes. */
export const silence = (init?: RequestInit): Promise<Response> => new Promise((_, reject) => {
  const signal = init?.signal;
  if (signal?.aborted) reject(stoppedAsSafari());
  else signal?.addEventListener('abort', () => reject(stoppedAsSafari()));
});

/** An answer that comes after `ms`, unless its request is stopped before. */
export const answerAfter = (ms: number, init: RequestInit | undefined, answer: () => Response): Promise<Response> =>
  Promise.race([new Promise<Response>((resolve) => { setTimeout(() => resolve(answer()), ms); }), silence(init)]);

/** An answer whose body sends each piece at its time (ms from the start), and then never ends unless `ends` is given. */
export const inPieces = (pieces: [number, string][], init: RequestInit | undefined, ends?: number): Response => {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const [at, text] of pieces) setTimeout(() => { if (!init?.signal?.aborted) controller.enqueue(encoder.encode(text)); }, at);
      if (ends !== undefined) setTimeout(() => { if (!init?.signal?.aborted) controller.close(); }, ends);
      init?.signal?.addEventListener('abort', () => { try { controller.error(stoppedAsSafari()); } catch { /* it has ended */ } });
    },
  }));
};

/** Fake timers that drive AbortSignal.timeout as well, which runs on the platform's own clock. */
export function fakeClock(): void {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms);
    return c.signal;
  });
}
