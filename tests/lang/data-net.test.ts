// Another language's data files when the connection hangs, though this device holds them: an engine reads the copy stored here,
// as the Chinese dictionary does (core/dataFetch.ts), and the book opens.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LangEngine } from '../../src/lang/types';

const DATA = join(__dirname, '..', '..', 'public', 'data');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal('caches', { match: async (url: string) => new Response(await readFile(join(DATA, new URL(url).pathname.slice('/data/'.length)))) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ['es', () => import('../../src/lang/spaced/es'), 'casa'],
  ['ja', () => import('../../src/lang/ja'), '学校'],
] as const)('%s opens from the copy on this device', async (id, module, word) => {
  const { loadEngine } = await module() as { loadEngine: (base: string) => Promise<LangEngine> };
  const loading = loadEngine(`https://app.test/data/${id}/`);
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers(); // the parser takes turns of the event loop
  const engine = await loading;
  expect(engine.lookup(word)?.entries.length).toBeGreaterThan(0);
  expect(fetch).toHaveBeenCalled();
}, 20_000);
