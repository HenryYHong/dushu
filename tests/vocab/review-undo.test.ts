// @vitest-environment jsdom
// The two quiet buttons under the Review card: Undo (U) takes the last answer back, all of it (the word's schedule, the log, the
// counts, the run, a word that answer saved), and "I know this word" (K) marks the word known and takes it out of Review.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newSrs } from '../../src/core/srs';
import { setLangForTests } from '../../src/lang/active';
import { openStore } from '../../src/store';
import { createSettingsStore } from '../../src/store/settings';
import { mount as mountReview } from '../../src/ui/review/review';
import { reviewCount } from '../../src/ui/review/learning';
import type { AppContext, Settings, VocabItem } from '../../src/types';
import { miniDict } from '../helpers/mini';
import { item } from './helpers';

vi.mock('../../src/ui/popup/popup', () => ({ openWordPopup: vi.fn() }));

const tick = () => new Promise((r) => setTimeout(r, 30));
/** Past the moment a second tap of a double tap would land on the next card. */
const settle = () => new Promise((r) => setTimeout(r, 380));
async function until(fn: () => boolean, ms = 2000) {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 10)); }
}
const key = (k: string, over: KeyboardEventInit = {}) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...over }));
/** Cards already in review, days apart: Got it ends each one, and the first word is asked first. */
const card = (w: string, n: number): VocabItem => ({ ...item(w, '', `meaning of ${w}`), addedAt: 1000, srs: { due: 2000 + n, interval: 3, ease: 2.5, reps: 2, lapses: 0, last: 1500 } });
const WORDS = ['山', '水', '火', '木'].map(card);

let stop: (() => void) | undefined;
async function setup(words: VocabItem[], opts: { buttons?: Settings['reviewButtons']; lookups?: string[]; known?: [string, boolean][] } = {}) {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  const store = await openStore('t' + Math.random());
  for (const w of words) await store.vocab.put(w);
  for (const [i, w] of (opts.lookups ?? []).entries()) await store.lookups.log({ day: '2026-12-01', id: w, word: w, pinyin: '', gloss: `meaning of ${w}` }, 9000 - i);
  for (const [w, auto] of opts.known ?? []) await store.known.add([w], { auto });
  const dict = await miniDict({});
  const toasts: string[] = [];
  const ctx: AppContext = { dict: () => Promise.resolve(dict), dictSync: () => dict, settings: createSettingsStore(), store, navigate: () => {}, toast: (m) => { toasts.push(m); } };
  ctx.settings.set({ reviewButtons: opts.buttons ?? 'simple' });
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  stop = await mountReview(root, {}, ctx) as () => void;
  await until(() => !!root.querySelector('.rev-word'));
  return { store, root, toasts };
}
beforeEach(() => { localStorage.clear(); });
afterEach(() => { stop?.(); stop = undefined; setLangForTests('zh'); document.querySelector('.rev-confetti')?.remove(); });

const el = <T extends HTMLElement = HTMLElement>(root: HTMLElement, sel: string) => root.querySelector<T>(sel);
/** What the reader sees: the word, whether its answer shows, the counts, the bar and the run. */
const screen = (root: HTMLElement) => ({
  word: el(root, '.rev-word')?.textContent, answer: el(root, '.rev-back') ? !el(root, '.rev-back')!.hidden : null,
  top: el(root, '.rev-counter')?.textContent, again: el(root, '.rev-left')?.textContent ?? '',
  bar: el(root, '.rev-progress-fill')?.style.width, run: el(root, '.rev-streak')?.textContent ?? '',
});
const change = async (root: HTMLElement, act: () => void) => { const was = JSON.stringify(screen(root)); act(); await until(() => JSON.stringify(screen(root)) !== was); await tick(); };

describe('Undo', () => {
  for (const buttons of ['simple', 'detailed'] as const) {
    it(`gives the card back as it was, with its schedule, the log, the counts and the run (${buttons} buttons)`, async () => {
      const { store, root } = await setup(WORDS, { buttons });
      expect(el(root, '.rev-undo')).toBeNull();
      const got = buttons === 'simple' ? '2' : '3';
      for (let i = 0; i < 3; i++) { key(' '); await change(root, () => key(got)); }
      expect(screen(root)).toMatchObject({ word: '木', top: '3 of 4 done', bar: '75%', run: '3 in a row' });
      key(' ');
      const was = screen(root);
      const words = await store.vocab.list();
      const logs = await store.vocab.logs();
      const due = await reviewCount(store);
      // Forgotten by mistake: the only card left, so it comes back at once.
      await change(root, () => key('1'));
      expect(screen(root)).toMatchObject({ again: '1 to see again', run: '' });
      expect((await store.vocab.get('木'))!.srs.lapses).toBe(1);
      expect((await store.vocab.logs()).length).toBe(4);
      await change(root, () => key('u'));
      expect(screen(root)).toEqual(was);
      expect(await store.vocab.list()).toEqual(words);
      expect(await store.vocab.logs()).toEqual(logs);
      expect(await reviewCount(store)).toBe(due);
      // One step back: nothing more to take back, by button or key.
      expect(el(root, '.rev-undo')).toBeNull();
      key('u'); await tick();
      expect(screen(root)).toEqual(was);
      // The right answer now, once.
      key(got); await until(() => !!el(root, '.rev-summary'));
      expect((await store.vocab.logs()).map((l) => [l.itemId, l.grade])).toEqual([['山', 2], ['水', 2], ['火', 2], ['木', 2]]);
    });
  }

  it('makes a looked-up word a new card again: not saved, and saved once when it is graded after all', async () => {
    const { store, root } = await setup([], { lookups: ['山', '水'] });
    key(' ');
    await change(root, () => key('2'));
    expect(store.vocab.has('山')).toBe(true);
    await change(root, () => el(root, '.rev-undo')!.click());
    expect(store.vocab.has('山')).toBe(false);
    expect(await store.vocab.list()).toEqual([]);
    expect(await store.vocab.logs()).toEqual([]);
    expect(await reviewCount(store)).toBe(2);
    expect(screen(root)).toMatchObject({ word: '山', answer: true, top: '0 of 2 done', bar: '0%' });
    await change(root, () => key('1'));
    expect((await store.vocab.list()).map((v) => v.id)).toEqual(['山']);
    expect((await store.vocab.logs()).map((l) => l.grade)).toEqual([0]);
  });

  it('works on the summary, after the last card', async () => {
    const { store, root } = await setup([WORDS[0]]);
    key(' '); key('1'); await tick();
    key(' '); await change(root, () => key('2'));
    key(' '); key('2');
    await until(() => !!el(root, '.rev-summary'));
    expect(el(root, '.rev-know')).toBeNull();
    el(root, '.rev-undo')!.click();
    await until(() => !!el(root, '.rev-card'));
    expect(screen(root)).toMatchObject({ word: '山', answer: true, top: '0 of 1 done', again: '1 to see again' });
    expect((await store.vocab.logs()).length).toBe(2);
    expect(root.contains(document.activeElement)).toBe(true);
  });

  it('leaves a word alone that was reviewed again meanwhile in another tab', async () => {
    const { store, root } = await setup(WORDS);
    key(' '); await change(root, () => key('2'));
    const later = await store.vocab.review('山', 0, Date.now() + 5000);
    key('u'); await until(() => !el(root, '.rev-undo'));
    expect(await store.vocab.get('山')).toEqual(later);
    expect(screen(root)).toMatchObject({ word: '水', top: '1 of 4 done' });
  });

  it('does nothing behind the Practice window, which has keys of its own', async () => {
    const { store, root } = await setup([WORDS[0]]);
    key(' '); key('2');
    await until(() => !!el(root, '.rev-summary'));
    [...root.querySelectorAll<HTMLButtonElement>('.rev-summary button')].find((b) => b.textContent === 'Practice anyway')!.click();
    expect(document.querySelector('.prc-overlay')).toBeTruthy();
    key('u'); await tick();
    expect(el(root, '.rev-summary')).toBeTruthy();
    expect((await store.vocab.logs()).length).toBe(1);
    key('Escape');
  });
});

describe('I know this word', () => {
  it('marks a saved word known and takes it out of Review, before or after the answer shows; Undo brings it back whole', async () => {
    const { store, root } = await setup(WORDS);
    const words = await store.vocab.list();
    await change(root, () => el(root, '.rev-know')!.click());
    expect(store.known.has('山')).toBe(true);
    expect(store.vocab.has('山')).toBe(false);
    expect(await reviewCount(store)).toBe(3);
    // It is no answer: nothing in the log, and no run.
    expect(await store.vocab.logs()).toEqual([]);
    expect(screen(root)).toMatchObject({ word: '水', answer: false, top: '1 of 4 done', bar: '25%' });
    await change(root, () => key('u'));
    expect(screen(root)).toMatchObject({ word: '山', answer: false, top: '0 of 4 done', bar: '0%' });
    expect(store.known.has('山')).toBe(false);
    expect((await store.vocab.list()).sort((a, b) => a.srs.due - b.srs.due)).toEqual([...words].sort((a, b) => a.srs.due - b.srs.due));
    key(' '); await settle();
    await change(root, () => key('K'));
    expect(store.known.has('山')).toBe(true);
    await change(root, () => key('U'));
    expect(screen(root)).toMatchObject({ word: '山', answer: true });
  });

  it('marks a looked-up word known without saving it, as the word card does', async () => {
    const { store, root } = await setup([], { lookups: ['山', '水'] });
    await change(root, () => key('k'));
    expect(store.known.all()).toEqual(['山']);
    expect(store.known.isAuto('山')).toBe(false);
    expect(await store.vocab.list()).toEqual([]);
    expect(await reviewCount(store)).toBe(1);
    await change(root, () => key('u'));
    expect(store.known.all()).toEqual([]);
    expect(await reviewCount(store)).toBe(2);
  });

  it('Undo takes off only the mark made here: a word known before stays as it was, by hand or learned from reading', async () => {
    const { store, root } = await setup(WORDS, { known: [['山', false], ['水', true]] });
    await change(root, () => key('k'));
    await change(root, () => key('u'));
    expect([store.known.has('山'), store.known.isAuto('山')]).toEqual([true, false]);
    await settle(); await change(root, () => key('k'));
    await settle(); await change(root, () => key('k'));
    expect([store.known.has('水'), store.known.isAuto('水')]).toEqual([true, false]);
    await change(root, () => key('u'));
    expect([store.known.has('水'), store.known.isAuto('水')]).toEqual([true, true]);
    expect(store.vocab.has('水')).toBe(true);
  });

  it('takes one word for a double tap or a held key', async () => {
    const { store, root } = await setup(WORDS);
    await change(root, () => el(root, '.rev-know')!.click());
    el(root, '.rev-know')!.click(); await tick();
    await settle();
    key('k', { repeat: true }); await tick();
    expect(store.known.all()).toEqual(['山']);
    expect(screen(root).word).toBe('水');
  });

  it('a session of only known words ends without numbers for answers never given', async () => {
    const { root } = await setup([WORDS[0]]);
    key('k');
    await until(() => !!el(root, '.rev-summary'));
    expect(el(root, '.rev-stats')).toBeNull();
    expect(el(root, '.rev-summary .muted')!.textContent).toBe('1 card, 0 answers');
  });

  it('works in another language’s library, under the word’s own key', async () => {
    setLangForTests('es');
    const word: VocabItem = { id: 'comer', simp: 'comer', trad: 'comer', pinyin: '', gloss: 'to eat', addedAt: 1000, srs: newSrs(1000) };
    const { store, root } = await setup([word, { ...word, id: 'beber', simp: 'beber', trad: 'beber', srs: newSrs(2000) }]);
    await change(root, () => key('k'));
    expect(store.known.all()).toEqual(['comer']);
    await change(root, () => key('u'));
    expect(store.known.all()).toEqual([]);
    expect(await store.vocab.get('comer')).toEqual(word);
    key(' '); await change(root, () => key('2')); await change(root, () => key('u'));
    expect(await store.vocab.get('comer')).toEqual(word);
  });
});

describe('by keyboard and screen reader', () => {
  it('Space shows the answer with the focus still on the menu link that opened Review; Enter stays the link’s', async () => {
    const { root } = await setup(WORDS);
    const link = document.createElement('a');
    link.href = '#/review';
    document.body.append(link);
    link.focus();
    expect(key('Enter')).toBe(true);
    expect(screen(root).answer).toBe(false);
    // Taken from the browser too, or the page would scroll.
    expect(key(' ')).toBe(false);
    expect(screen(root).answer).toBe(true);
    // The keys are the card's from here on, Enter too.
    expect(document.activeElement).toBe(el(root, '.rev-back'));
    await change(root, () => key('2'));
    expect(screen(root).word).toBe('水');
    key('Enter');
    expect(screen(root).answer).toBe(true);
    await change(root, () => key('2'));
    // A focused button keeps its own Space.
    el(root, '.rev-reveal')!.focus();
    expect(key(' ')).toBe(true);
    expect(screen(root).answer).toBe(false);
  });

  it('the summary’s title takes the focus from the last card, and leaves it alone elsewhere on the page', async () => {
    const { root } = await setup([WORDS[0]]);
    key(' '); key('2');
    await until(() => !!el(root, '.rev-summary'));
    expect(document.activeElement).toBe(el(root, '.rev-summary-title'));
    expect(document.activeElement!.textContent).toBe('Session complete');
    stop?.();
    const b = await setup([WORDS[0]]);
    const outside = document.body.appendChild(document.createElement('input'));
    outside.focus();
    el(b.root, '.rev-reveal')!.click();
    el(b.root, '.rev-grade-good')!.click();
    await until(() => !!el(b.root, '.rev-summary'));
    expect(document.activeElement).toBe(outside);
  });

  it('says how much of a first round of new words is behind you: the bar moves and the words to see again are counted', async () => {
    const { root } = await setup([], { lookups: ['山', '水'] });
    expect(screen(root)).toMatchObject({ top: '0 of 2 done', again: '', bar: '0%' });
    key(' '); await change(root, () => key('2'));
    expect(screen(root)).toMatchObject({ top: '0 of 2 done', again: '1 to see again', bar: '25%' });
    expect(el(root, '[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('1');
    key(' '); await change(root, () => key('2'));
    expect(screen(root)).toMatchObject({ top: '0 of 2 done', again: '2 to see again', bar: '50%' });
    key(' '); await change(root, () => key('2'));
    expect(screen(root)).toMatchObject({ top: '1 of 2 done', again: '1 to see again', bar: '75%' });
  });
});
