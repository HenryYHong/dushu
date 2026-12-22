/**
 * A signal for a request that must not outlast `ms`, and that `signal` (when given) can also stop. AbortSignal.any came with
 * iPadOS 17.4: without it the two are joined by hand, so an older iPad gets its time limits all the same.
 */
export function timeLimit(ms: number, signal?: AbortSignal | null): AbortSignal {
  const limit = AbortSignal.timeout(ms);
  if (!signal) return limit;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, limit]);
  const both = new AbortController();
  const stop = (from: AbortSignal) => { if (!both.signal.aborted) both.abort(from.reason); };
  for (const s of [signal, limit]) {
    if (s.aborted) stop(s);
    else s.addEventListener('abort', () => stop(s), { once: true });
  }
  return both.signal;
}
