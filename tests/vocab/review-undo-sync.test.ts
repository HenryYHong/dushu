// @vitest-environment jsdom
// Undo and "I know this word" on one device, and what the other device then has: the same state on both, whether the sync ran
// before the Undo, after it, or not at all in between (offline). The merge is the real one (scripts/sync-bridge.ts), in process.
import 'fake-indexeddb/auto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSyncer, type Syncer } from '../../src/core/sync';
import { openStore } from '../../src/store';
import { createSettingsStore } from '../../src/store/settings';
import { mount as mountReview } from '../../src/ui/review/review';
import { reviewCount } from '../../src/ui/review/learning';
import type { AppContext, Store, VocabItem } from '../../src/types';
import { createSyncStore } from '../../scripts/sync-bridge';
import { miniDict } from '../helpers/mini';
import { item } from './helpers';

vi.mock('../../src/ui/popup/popup', () => ({ openWordPopup: vi.fn() }));

const dirs: string[] = [];
const syncers: Syncer[] = [];
let stop: (() => void) | undefined;
beforeEach(() => { localStorage.clear(); });
afterEach(() => { stop?.(); stop = undefined; for (const s of syncers.splice(0)) void s.stop(); });
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function until(fn: () => boolean, ms = 2000) {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 10)); }
}
const key = (k: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const old = (w: string, n: number): VocabItem => ({ ...item(w, '', `meaning of ${w}`), addedAt: 1000, srs: { due: 2000 + n, interval: 3, ease: 2.5, reps: 2, lapses: 0, last: 1500 } });

/** Two devices in step, with two saved words due and two looked-up ones, and Review open on the first. */
async function devices() {
  const dir = mkdtempSync(join(tmpdir(), 'dushu-undo-'));
  dirs.push(dir);
  const server = createSyncStore({ dir });
  const sent: number[] = [];
  const open = async () => {
    const store = await openStore('u' + Math.random());
    const sync = createSyncer(store, { everyMs: 0, send: (body) => {
      const req = JSON.parse(body);
      sent.push(req.changes.length);
      return Promise.resolve(new Response(JSON.stringify(server.exchange(req)), { status: 200 }));
    } });
    syncers.push(sync);
    return { store, sync };
  };
  const [a, b] = [await open(), await open()];
  await Promise.all([a.sync.run(), b.sync.run()]);
  for (const v of [old('山', 0), old('水', 1)]) await a.store.vocab.put(v);
  for (const [i, w] of ['火', '木'].entries()) await a.store.lookups.log({ day: '2026-12-01', id: w, word: w, pinyin: '', gloss: `meaning of ${w}` }, 9000 - i);
  const both = async () => { await a.sync.run(); await b.sync.run(); await a.sync.run(); };
  await both();
  const dict = await miniDict({});
  const ctx: AppContext = { dict: () => Promise.resolve(dict), dictSync: () => dict, settings: createSettingsStore(), store: a.store, navigate: () => {}, toast: () => {} };
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  stop = await mountReview(root, {}, ctx) as () => void;
  await until(() => !!root.querySelector('.rev-word'));
  const word = () => root.querySelector('.rev-word')!.textContent;
  /** Does `act` and waits for the card to be `next`. */
  const to = async (next: string, act: () => void) => { act(); await until(() => word() === next && !root.querySelector('.rev-ghost')); await new Promise((r) => setTimeout(r, 20)); };
  return { a, b, both, sent, root, to };
}
const state = async (s: Store) => ({
  words: (await s.vocab.list()).sort((x, y) => (x.id < y.id ? -1 : 1)),
  known: s.known.all().sort(),
  lookups: (await s.lookups.list()).map((r) => r.id).sort(),
  due: await reviewCount(s),
});

describe('Undo on one device', () => {
  it('an answer that had reached the other device is taken back there too', async () => {
    const { a, b, both, to } = await devices();
    const was = await state(a.store);
    key(' '); await to('水', () => key('1'));
    await both();
    expect((await b.store.vocab.get('山'))!.srs.lapses).toBe(1);
    await to('山', () => key('u'));
    await both();
    expect(await state(a.store)).toEqual(was);
    expect(await state(b.store)).toEqual(was);
    expect(a.sync.status().pending).toBe(0);
  });

  it('an answer given and taken back with no sync between sends nothing', async () => {
    const { a, b, both, sent, to } = await devices();
    const was = await state(a.store);
    key(' '); await to('水', () => key('2'));
    await to('山', () => key('u'));
    sent.length = 0;
    await both();
    expect(sent.every((n) => n === 0)).toBe(true);
    expect(await state(b.store)).toEqual(was);
  });

  it('a new word its answer saved is a new card again on both', async () => {
    const { a, b, both, to } = await devices();
    key(' '); await to('水', () => key('2'));
    key(' '); await to('火', () => key('2'));
    await both();
    const was = await state(a.store);
    expect(await state(b.store)).toEqual(was);
    key(' '); await to('木', () => key('2'));
    await both();
    expect(b.store.vocab.has('火')).toBe(true);
    await to('火', () => key('u'));
    await both();
    expect(await state(a.store)).toEqual(was);
    expect(await state(b.store)).toEqual(was);
    expect(b.store.vocab.has('火')).toBe(false);
    // And graded after all: saved on both.
    await to('木', () => key('2'));
    await both();
    expect(b.store.vocab.has('火')).toBe(true);
    expect(await state(b.store)).toEqual(await state(a.store));
  });

  it('“I know this word” reaches the other device, and so does taking it back', async () => {
    const { a, b, both, to } = await devices();
    const was = await state(a.store);
    await to('水', () => key('k'));
    await both();
    expect(await state(b.store)).toEqual(await state(a.store));
    expect(await state(b.store)).toMatchObject({ known: ['山'], due: 3 });
    expect(b.store.vocab.has('山')).toBe(false);
    await to('山', () => key('u'));
    await both();
    expect(await state(a.store)).toEqual(was);
    expect(await state(b.store)).toEqual(was);
  });

  it('a later answer from the other device stands', async () => {
    const { a, b, both, root, to } = await devices();
    key(' '); await to('水', () => key('2'));
    await both();
    const later = await b.store.vocab.review('山', 0, Date.now() + 1000);
    await b.sync.run(); await a.sync.run();
    key('u'); await until(() => !root.querySelector('.rev-undo'));
    await both();
    expect((await a.store.vocab.get('山'))!.srs).toEqual(later.srs);
    expect((await b.store.vocab.get('山'))!.srs).toEqual(later.srs);
  });
});
