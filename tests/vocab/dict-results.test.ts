// @vitest-environment jsdom
// The dictionary under Vocabulary's search box (ui/vocab/dictResults.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, Dictionary, Settings } from '../../src/types';
import { glossQuery } from '../../src/core/dictSearch';
import { miniDict } from '../helpers/mini';

const popup = vi.fn();
vi.mock('../../src/ui/popup/popup', () => ({ openWordPopup: (o: unknown) => popup(o) }));
const { createDictResults, glossShowing } = await import('../../src/ui/vocab/dictResults');

const ROWS = [
  ['圖書館', '图书馆', 'tu2 shu1 guan3', 'library/CL:家[jia1]'],
  ['庫', '库', 'ku4', 'warehouse/storehouse/shed/barn/library'],
  ...Array.from({ length: 30 }, (_, i) => [`甲${String.fromCharCode(0x4e00 + i)}`, `甲${String.fromCharCode(0x4e00 + i)}`, 'jia3 yi1', `number ${i} library`]),
];
let dict: Dictionary;
let settings: Partial<Settings>;
let loads: number;
const ctx = (load: () => Promise<Dictionary> = async () => dict): AppContext => ({
  dict: () => { loads++; return load(); }, dictSync: () => dict, settings: { get: () => settings, subscribe: () => () => {} }, toast: vi.fn(),
}) as unknown as AppContext;
const rows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.voc-dict-row')];
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  dict = await miniDict({ cedict: ROWS, words: [['图书馆', 900], ['库', 500]] });
  settings = { script: 'simplified', pinyinStyle: 'marks', toneColors: false };
  loads = 0;
  popup.mockClear();
});
afterEach(() => { document.body.replaceChildren(); });

describe('the dictionary under the search box', () => {
  it('waits for a pause in typing, then lists the words, twelve at a time', async () => {
    const r = createDictResults(ctx(), () => false);
    expect(r.el.hidden).toBe(true);
    for (const q of ['l', 'li', 'libr', 'library']) r.update(q, 0);
    expect(r.el.textContent).toContain('Searching');
    await wait();
    expect(loads).toBe(1);
    expect(r.el.querySelector('h2')!.textContent).toBe('In the dictionary');
    expect(rows(r.el)).toHaveLength(12);
    expect(rows(r.el)[0].textContent).toBe('图书馆tú shū guǎnlibrary');
    r.el.querySelector<HTMLButtonElement>('.voc-dict-more')!.click();
    expect(rows(r.el)).toHaveLength(24);
    r.el.querySelector<HTMLButtonElement>('.voc-dict-more')!.click();
    expect(rows(r.el)).toHaveLength(32);
    expect(r.el.querySelector('.voc-dict-more')).toBeNull();
    // An empty box takes it all away.
    r.update('', 0);
    expect(r.el.hidden).toBe(true);
    expect(rows(r.el)).toHaveLength(0);
  });
  it('shows the meaning that was searched for, though it is the fifth', async () => {
    const r = createDictResults(ctx(), () => false);
    r.update('library', 0);
    await wait();
    expect(rows(r.el).find((x) => x.textContent!.startsWith('库'))!.querySelector('.voc-gloss')!.textContent).toBe('warehouse; storehouse; shed; library');
    expect(glossShowing('book', ['book', 'volume'], glossQuery('book'))).toBe('book');
    expect(glossShowing('book', ['book', 'volume'], null)).toBe('book');
  });
  it('opens the card with the reading shown, by a tap or the keyboard, in the script being read', async () => {
    settings.script = 'traditional';
    const r = createDictResults(ctx(), () => false);
    document.body.append(r.el);
    r.update('tushuguan', 0);
    await wait();
    const [row] = rows(r.el);
    expect(row.querySelector('.voc-word')!.textContent).toBe('圖書館');
    expect(row.querySelector('.voc-word')!.getAttribute('lang')).toBe('zh-Hant');
    row.click();
    expect(popup).toHaveBeenLastCalledWith(expect.objectContaining({ word: '圖書館', reading: ['tu2', 'shu1', 'guan3'], entry: expect.objectContaining({ trad: '圖書館' }) }));
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(popup).toHaveBeenCalledTimes(2);
  });
  it('marks a saved word, and says when nothing matches only if no saved word does either', async () => {
    const saved = new Set<string>();
    const r = createDictResults(ctx(), (e) => 'trad' in e && saved.has(e.simp));
    document.body.append(r.el);
    r.update('图书馆', 1);
    await wait();
    expect(r.el.textContent).not.toContain('Saved');
    // Saved from its card: the row says so where it is, and keeps the keyboard's place.
    const [row] = rows(r.el);
    row.focus();
    saved.add('图书馆');
    r.savedChanged();
    r.update('图书馆', 2);
    expect(rows(r.el)[0]).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(row.querySelector('.chip')!.textContent).toBe('Saved');
    saved.clear();
    r.savedChanged();
    expect(row.querySelector('.chip')).toBeNull();
    r.update('zzz', 1);
    await wait();
    expect(r.el.textContent).toBe('');
    r.update('zzzz', 0);
    await wait();
    expect(r.el.textContent).toBe('Nothing matches "zzzz".');
  });
  it('tells two words with one simplified spelling apart', async () => {
    dict = await miniDict({ cedict: [['面', '面', 'mian4', 'face'], ['麵', '面', 'mian4', 'flour; noodles'], ['貓', '猫', 'mao1', 'cat']] });
    const r = createDictResults(ctx(), () => false);
    r.update('面', 0);
    await wait();
    expect(rows(r.el).map((x) => x.textContent)).toEqual(['面miànface', '面miàn麵flour; noodles']);
    r.update('cat', 0);
    await wait();
    expect(rows(r.el)[0].textContent).toBe('猫māocat');
  });
  it('says so when the dictionary could not be loaded, and an answer that comes late is not shown', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = createDictResults(ctx(() => Promise.reject(new Error('offline'))), () => false);
    r.update('library', 2);
    await wait();
    expect(r.el.textContent).toBe('The dictionary is not available.');
    error.mockRestore();
    let give!: (d: Dictionary) => void;
    const late = createDictResults(ctx(() => new Promise((res) => { give = res; })), () => false);
    late.update('library', 0);
    await wait();
    late.update('', 0);
    give(dict);
    await wait(20);
    expect(late.el.hidden).toBe(true);
    expect(rows(late.el)).toHaveLength(0);
  });
});
