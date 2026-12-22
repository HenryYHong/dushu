// @vitest-environment jsdom
// A learned word is asked both ways in turn (Settings › Cards ask both ways): by itself, then by its meaning and its sentence
// with a gap, which gives nothing away until the answer is shown.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openStore } from '../../src/store';
import { createSettingsStore } from '../../src/store/settings';
import { mount as mountReview } from '../../src/ui/review/review';
import type { AppContext, VocabItem } from '../../src/types';
import { loadTestDictionary } from '../helpers/data';

vi.mock('../../src/ui/popup/popup', () => ({ openWordPopup: vi.fn() }));
const tick = () => new Promise((r) => setTimeout(r, 30));
const key = (k: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const word = (reps: number, interval: number, more: Partial<VocabItem> = {}): VocabItem => ({
  id: '银行', simp: '银行', trad: '銀行', pinyin: 'yin2 hang2', gloss: 'bank (银行)', addedAt: 1,
  context: { sentence: '他每天去银行上班。' }, srs: { due: 5, interval, ease: 2.5, reps, lapses: 0, last: 2 }, ...more,
});

async function show(v: VocabItem, settings: Record<string, unknown> = {}) {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  const store = await openStore('t' + Math.random());
  const dict = await loadTestDictionary();
  const ctx: AppContext = { dict: () => Promise.resolve(dict), dictSync: () => dict, settings: createSettingsStore(), store, navigate: () => {}, toast: () => {} };
  ctx.settings.set(settings);
  await store.vocab.put(v);
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  await mountReview(root, {}, ctx);
  await tick();
  return { root, store };
}
const front = (root: HTMLElement) => root.querySelector('.rev-front')!.textContent!;

beforeEach(() => { localStorage.clear(); });

describe('cards ask both ways', () => {
  it('every other review of a learned word asks by the meaning, and shows the word only with the answer', async () => {
    const { root, store } = await show(word(3, 4));
    expect(front(root)).toContain('bank');
    expect(front(root)).toContain('他每天去');
    expect(front(root)).not.toContain('银行');
    expect((root.querySelector('.rev-back') as HTMLElement).hidden).toBe(true);
    key(' '); await tick();
    expect(root.querySelector('.rev-ctx mark')?.textContent).toBe('银行');
    expect(root.querySelector('.rev-back .rev-word')?.textContent).toBe('银行');
    key('2'); await tick(); await tick();
    expect((await store.vocab.get('银行'))!.srs.reps).toBe(4);
  });
  it('in the reader’s script', async () => {
    const { root } = await show(word(3, 4), { script: 'traditional' });
    expect(front(root)).toContain('他每天去');
    key(' '); await tick();
    expect(root.querySelector('.rev-ctx mark')?.textContent).toBe('銀行');
  });
  it('the word itself is the question while it is being learned, the other times, with no sentence, and with the setting off', async () => {
    for (const [v, s] of [[word(1, 0), {}], [word(2, 1), {}], [word(3, 4, { context: undefined }), {}], [word(3, 4), { reviewBothWays: false }]] as const) {
      const { root } = await show(v, s);
      expect(root.querySelector('.rev-front .rev-word')?.textContent).toBe('银行');
      expect(root.querySelector('.rev-front .prc-blank')).toBeNull();
    }
  });
});
