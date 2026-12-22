// Time limits on requests. Each is a controller and a timer of its own, never AbortSignal.any: in Safari's engine the
// AbortSignal.timeout inside a joined signal is lost once memory is freed, so the limit never came and the request waited for
// good. Safari also names a request that ran out of time AbortError, as one the reader stopped, so whoever catches one asks the
// reader's own signal whether it was stopped, never the error's name.

/** A limit on silence: it stops a request when nothing has come for a while, however long the whole of it takes. */
export interface QuietLimit {
  signal: AbortSignal;
  /** When something last came (at first, when the limit was made). */
  since: number;
  /** Something came: the wait starts again. */
  heard(): void;
  /** The request is over: nothing is left waiting. */
  end(): void;
}

/** A limit of `ms` with nothing heard, on a request that `signal` (when given) can also stop. */
export function quietLimit(ms: number, signal?: AbortSignal | null): QuietLimit {
  const both = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
  const stop = () => { end(); both.abort(signal?.reason); };
  const limit: QuietLimit = {
    signal: both.signal,
    since: Date.now(),
    heard() {
      if (both.signal.aborted) return;
      limit.since = Date.now();
      clearTimeout(timer);
      timer = setTimeout(() => { end(); both.abort(new DOMException('signal timed out', 'TimeoutError')); }, ms);
    },
    end,
  };
  if (signal?.aborted) stop();
  else {
    signal?.addEventListener('abort', stop);
    limit.heard();
  }
  return limit;
}

/**
 * A signal for a request that must not outlast `ms`, and that `signal` (when given) can also stop. It lets go of `signal` when
 * the time is up, and stopping a request that is already done does nothing.
 */
export const timeLimit = (ms: number, signal?: AbortSignal | null): AbortSignal => quietLimit(ms, signal).signal;
