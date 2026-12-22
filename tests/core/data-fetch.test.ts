// A dictionary file whose request is never answered, though this device holds the file (core/dataFetch.ts): it is read from the
// offline copy, so the book opens. With no copy the same request goes on, for a first download on a weak line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchDataBytes, fetchDataText } from '../../src/core/dataFetch';

const URL_ = 'https://app.test/data/hsk.tsv.gz';
let answer: (r: Response) => void;
let fail: (e: Error) => void;
let match: ReturnType<typeof vi.fn>;
let stored: string | null;

beforeEach(() => {
  vi.useFakeTimers();
  stored = 'stored copy';
  match = vi.fn(async () => (stored === null ? undefined : new Response(stored)));
  vi.stubGlobal('caches', { match });
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve, reject) => { answer = resolve; fail = reject; })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a data file', () => {
  it('that comes is the server’s (or the worker’s), and the copy is not looked for', async () => {
    const text = fetchDataText(URL_);
    await vi.advanceTimersByTimeAsync(4000);
    answer(new Response('fresh'));
    expect(await text).toBe('fresh');
    expect(match).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('with no answer after 5 seconds is read from the copy on this device', async () => {
    const read = vi.fn();
    const text = fetchDataText(URL_, undefined, read);
    const bytes = fetchDataBytes(URL_);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await text).toBe('stored copy');
    expect(new TextDecoder().decode(await bytes)).toBe('stored copy');
    expect(match).toHaveBeenCalledWith(URL_, { ignoreVary: true });
    expect(read).toHaveBeenCalledWith(0, 11);
  });

  it('whose request fails is read from the copy at once', async () => {
    const text = fetchDataText(URL_);
    fail(new TypeError('Load failed'));
    expect(await text).toBe('stored copy');
  });

  it('with no copy is waited for, on the same request', async () => {
    stored = null;
    const text = fetchDataText(URL_);
    await vi.advanceTimersByTimeAsync(60_000);
    answer(new Response('late'));
    expect(await text).toBe('late');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('with no copy, or no copies in this browser at all, fails with the request’s own error', async () => {
    stored = null;
    for (const setup of [() => {}, () => vi.stubGlobal('caches', undefined)]) {
      setup();
      const text = fetchDataText(URL_).catch((e: Error) => e.message);
      fail(new TypeError('Load failed'));
      expect(await text).toBe('Load failed');
    }
  });
});
