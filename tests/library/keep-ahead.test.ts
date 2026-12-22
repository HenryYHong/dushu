// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://henryyhong.com/dushu/#/" }
// "Keep going as I read" (the switch in the Save translations dialog): the app saves the next chapters by itself, says nothing,
// never uses Claude for a reader who did not see it, and leaves off when the day is used up, the connection is gone or the reader
// says so. And the button that opens the dialog from Settings.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, BookMeta } from '../../src/types';
import { resetReach } from '../../src/core/cloud';
import { forgetTranslations, savedAmong, translationKey } from '../../src/core/savedTranslations';
import { openStore } from '../../src/store';
import { createSettingsStore } from '../../src/store/settings';
import { resetAccountTranslator } from '../../src/translate/account';
import { resetClaudeStatus } from '../../src/translate/claude';
import { bookToSave, keepAhead, keptAhead, resetKeepAhead, setAhead, startKeepingAhead } from '../../src/ui/library/keepAhead';
import { openTranslateAhead, stopFor } from '../../src/ui/library/translateAhead';
import { dataGroup, eraseAllData } from '../../src/ui/settings/data';
import { loadTestDictionary } from '../helpers/data';

const KEY = 'dushu.ahead.v1';
const DAY = 86_400_000;
let n = 0;
let ctx: AppContext;
let toast: ReturnType<typeof vi.fn>;
let up: boolean;
let claude: boolean;
/** What the account's server and Claude were asked to translate. */
let asked: string[];
let askedClaude: string[];
/** What the account's server answers a text with, instead of a translation. */
let refuse: (text: string) => Response | Promise<Response> | null;
/** Resolves when the server says that it is there. */
let there: () => Promise<void>;

const english = (text: string) => text.split('\n').map((l) => `${/^\d+\. /.exec(l)?.[0] ?? ''}He left.`).join('\n');
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const textOf = (book: number, chapter: number) => `书${'一二三四五六七八九'[book]}的第${'一二三四五六七八九'[chapter]}章他走了。`;
let made = 0;
/** A book of `chapters` one-paragraph chapters, read up to `at` at `read` (none: never opened). */
async function addBook(chapters = 6, at?: number, read = Date.now(), percent = 0.1): Promise<BookMeta & { key: (chapter: number) => string }> {
  const nth = made++;
  const book = await ctx.store.books.add({ title: `书${nth}`, author: '作者', format: 'txt', script: 'simplified', assets: new Map(),
    chapters: Array.from({ length: chapters }, (_, i) => ({ title: `${i}`, blocks: [{ t: 'p' as const, text: textOf(nth, i) }] })) });
  if (at !== undefined) await ctx.store.progress.set({ bookId: book.id, chapter: at, block: 0, percent, updatedAt: read });
  return { ...book, key: (i) => translationKey('zh', 'en', textOf(nth, i)) };
}
const saved = async (book: { chapterCount: number; key: (i: number) => string }): Promise<number[]> => {
  const have = await savedAmong(Array.from({ length: book.chapterCount }, (_, i) => book.key(i)));
  return Array.from({ length: book.chapterCount }, (_, i) => i).filter((i) => have.has(book.key(i)));
};
/** What a page that is loaded again no longer knows. */
const reload = () => { resetKeepAhead(); resetReach(); resetClaudeStatus(); resetAccountTranslator(); };
/** Runs a look to its end with the clock faked: a job that waits for the server takes minutes. */
const passing = async (look: Promise<void>) => {
  let over = false;
  void look.then(() => { over = true; });
  for (let i = 0; i < 4000 && !over; i++) { await new Promise((r) => { setImmediate(r); }); vi.advanceTimersByTime(500); }
  expect(over).toBe(true);
};
const at = (ms: number) => { vi.useRealTimers(); vi.useFakeTimers({ toFake: ['Date'], now: ms }); };

const dialog = () => document.querySelector('dialog');
const line = () => document.querySelector('.lib-ahead-line')?.textContent ?? '';
const help = () => document.querySelector('.lib-ahead-help')!.textContent;
const keep = () => document.querySelector<HTMLInputElement>('.lib-ahead input[role="switch"]')!;
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name)!;
const said = (text: string | RegExp) => vi.waitFor(() => expect(line()).toMatch(text), { timeout: 5000, interval: 5 });
const open = async (book: BookMeta) => { void openTranslateAhead(ctx, book, book.title); await said(/to translate|saved on this device|used up|reached now|Saved/); };

beforeEach(async () => {
  localStorage.clear();
  reload();
  up = true; claude = false; asked = []; askedClaude = []; refuse = () => null; there = async () => {}; made = 0;
  await forgetTranslations('zh');
  const dict = await loadTestDictionary();
  toast = vi.fn();
  ctx = { dict: async () => dict, dictSync: () => dict, settings: createSettingsStore(), store: await openStore(`keep-ahead-${++n}`), navigate() {}, toast } as unknown as AppContext;
  localStorage.setItem('dushu.cloud.v1', JSON.stringify({ token: 't', email: 'reader@example.com' }));
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, location.href);
    if (!up) throw new TypeError('Load failed');
    init?.signal?.throwIfAborted();
    if (pathname === '/' || pathname === '/claude/status') await there();
    if (pathname === '/claude/status') return json({ configured: claude });
    const text = init?.body ? (JSON.parse(String(init.body)) as { text?: string }).text ?? '' : '';
    if (pathname === '/claude/translate') {
      askedClaude.push(text);
      return new Response(`${JSON.stringify({ type: 'text', text: english(text) })}\n${JSON.stringify({ type: 'done', stop: 'end_turn' })}\n`);
    }
    if (pathname === '/ai/translate') { asked.push(text); return await refuse(text) ?? json({ text: english(text) }); }
    return pathname === '/' ? json({ app: 'dushu-sync' }) : json({}, 404);
  });
});
afterEach(async () => {
  vi.useRealTimers();
  document.querySelectorAll('dialog').forEach((d) => d.dispatchEvent(new Event('cancel', { cancelable: true })));
  await stopFor();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Keep going as I read', () => {
  it('is off until it is turned on, and then keeps the chosen chapters ahead of the reading place saved, saying nothing', async () => {
    const book = await addBook(9, 1);
    await keepAhead(ctx);
    expect(asked).toEqual([]);
    await open(book);
    expect(keep().checked).toBe(false);
    keep().click();
    document.querySelector<HTMLSelectElement>('.lib-ahead-span')!.value = '3';
    document.querySelector('.lib-ahead-span')!.dispatchEvent(new Event('change'));
    // Nothing starts under the reader's finger.
    await keepAhead(ctx);
    expect(asked).toEqual([]);
    button('Close').click();
    await keepAhead(ctx);
    expect(await saved(book)).toEqual([1, 2, 3]);
    // The reader moves on: only what is new is asked for.
    await ctx.store.progress.set({ bookId: book.id, chapter: 4, block: 0, percent: 0.5, updatedAt: Date.now() });
    const before = asked.length;
    await keepAhead(ctx);
    expect(await saved(book)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(asked.slice(before).join()).not.toContain('第四章');
    await keepAhead(ctx);
    expect(asked.length).toBe(before + 1);
    expect(toast).not.toHaveBeenCalled();
    await open(book);
    expect([keep().checked, document.querySelector<HTMLSelectElement>('.lib-ahead-span')!.value]).toEqual([true, '3']);
  });

  it('takes the book read last first, and leaves a finished one, and one it is off for, alone', async () => {
    const now = Date.now();
    const [older, last, done, off] = [await addBook(3, 0, now - 9000), await addBook(3, 0, now), await addBook(3, 2, now + 1, 1), await addBook(3, 0, now + 2)];
    for (const b of [older, last, done]) setAhead(b.id, { n: 0, by: 'account' });
    await keepAhead(ctx);
    expect(await saved(last)).toEqual([0, 1, 2]);
    expect(await saved(older)).toEqual([0, 1, 2]);
    expect(await saved(done)).toEqual([]);
    expect(await saved(off)).toEqual([]);
    expect(asked[0]).toContain('书二');
    expect(asked.at(-1)).toContain('书一');
  });

  it('looks a little after the app opens, and when the reader moves into another chapter', async () => {
    const book = await addBook(6, 0);
    setAhead(book.id, { n: 1, by: 'account' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    startKeepingAhead(ctx);
    vi.advanceTimersByTime(14_000);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(2_000);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await saved(book)).toEqual([0]));
    // Two pages of a chapter are one move.
    const place = (chapter: number, block: number) => ctx.store.progress.set({ bookId: book.id, chapter, block, percent: 0.3, updatedAt: Date.now() });
    await new Promise((r) => { setTimeout(r, 20); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await place(1, 0);
    vi.advanceTimersByTime(3_000);
    await place(1, 4);
    vi.advanceTimersByTime(2_500);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await saved(book)).toEqual([0, 1]));
  });

  it('never goes on with Claude for a reader who did not see it, says so, and does once they turn it on again', async () => {
    const book = await addBook(3, 0);
    await open(book);
    expect(line()).toContain('Qwen');
    keep().click();
    button('Close').click();
    claude = true;
    reload();
    await keepAhead(ctx);
    expect([asked, askedClaude]).toEqual([[], []]);
    await open(book);
    expect(help()).toMatch(/^Paused: it would use Claude now/);
    keep().click();
    keep().click();
    expect(help()).toMatch(/^As you read on/);
    button('Close').click();
    await keepAhead(ctx);
    expect(asked).toEqual([]);
    expect(await saved(book)).toEqual([0, 1, 2]);
    expect(askedClaude).toHaveLength(1);
  });

  it('takes Save, pressed while it is paused, for these chapters only', async () => {
    const book = await addBook(9, 0);
    setAhead(book.id, { n: 3, by: 'account' });
    claude = true;
    await open(book);
    button('Save').click();
    await said('Everything here is saved on this device.');
    expect(help()).toMatch(/^Paused: it would use Claude now/);
    button('Close').click();
    expect(askedClaude).toHaveLength(1);
    await ctx.store.progress.set({ bookId: book.id, chapter: 4, block: 0, percent: 0.5, updatedAt: Date.now() });
    await keepAhead(ctx);
    expect(askedClaude).toHaveLength(1);
    expect(keptAhead(book.id)!.by).toBe('account');
  });

  it('says that Claude is paid for also when it is turned on while Claude translates', async () => {
    claude = true;
    const book = await addBook(9, 0);
    await open(book);
    document.querySelector<HTMLSelectElement>('.lib-ahead-span')!.value = '1';
    document.querySelector('.lib-ahead-span')!.dispatchEvent(new Event('change'));
    await said(/^1 paragraph to translate, with Claude/);
    let go = () => {};
    const wait = new Promise<void>((r) => { go = r; });
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => { if (String(a[0]).includes('/claude/translate')) await wait; return answer(...a); });
    button('Save').click();
    button('Close').click();
    void openTranslateAhead(ctx, book, book.title);
    await said(/^Saved 0 of 1 paragraph/);
    expect(help()).toMatch(/^As you read on/);
    keep().click();
    expect(help()).toMatch(/^Paused: it would use Claude now/);
    keep().click();
    keep().click();
    expect(help()).toMatch(/^As you read on/);
    button('Close').click();
    go();
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(await saved(book)).toEqual([0]);
    await keepAhead(ctx);
    expect(await saved(book)).toEqual([0, 1, 2, 3, 4]);
  });

  it('goes on with a free translator where Claude was seen and is not there now', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'claude' });
    await keepAhead(ctx);
    expect(asked).toHaveLength(1);
    expect(await saved(book)).toEqual([0, 1, 2]);
  });

  it('asks no more that day once the free translations are used up, also after a reload', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    refuse = () => json({ error: 'Used up.', code: 'ahead_limit' }, 429);
    const noon = Math.floor(Date.now() / DAY) * DAY + DAY / 2;
    at(noon);
    await keepAhead(ctx);
    expect(asked).toHaveLength(1);
    refuse = () => null;
    for (const later of [11 * 60_000, DAY / 2 - 1000]) { at(noon + later); reload(); await keepAhead(ctx); }
    expect(asked).toHaveLength(1);
    expect(toast).not.toHaveBeenCalled();
    // The day is the server's, whose clock may be a little behind this one: asked at once, it would refuse the next day too.
    at(noon + DAY / 2 + 1000);
    reload();
    await keepAhead(ctx);
    expect(asked).toHaveLength(1);
    at(noon + DAY / 2 + 61_000);
    await keepAhead(ctx);
    expect(await saved(book)).toEqual([0, 1, 2]);
  });

  it('waits ten minutes after it found no connection', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    up = false;
    await keepAhead(ctx);
    up = true;
    reload();
    await keepAhead(ctx);
    expect(asked).toEqual([]);
    at(Date.now() + 10 * 60_000 + 1);
    await keepAhead(ctx);
    expect(await saved(book)).toEqual([0, 1, 2]);
  });

  it('does not wait for a time that a wrong clock has set', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    localStorage.setItem(KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(KEY)!), until: Date.now() + 40 * DAY }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    startKeepingAhead(ctx);
    vi.advanceTimersByTime(16_000);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await saved(book)).toEqual([0, 1, 2]));
  });

  it('asks again the same day for what the server was too busy for, after ten minutes', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Math.floor(Date.now() / DAY) * DAY + DAY / 2 });
    refuse = () => json({ error: 'Try again in a moment.', code: 'model_failed' }, 502);
    await passing(keepAhead(ctx));
    const before = asked.length;
    expect([before > 3, await saved(book), keptAhead(book.id)]).toEqual([true, [], { n: 0, by: 'account' }]);
    refuse = () => null;
    await passing(keepAhead(ctx));
    expect(asked).toHaveLength(before);
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    await passing(keepAhead(ctx));
    expect(await saved(book)).toEqual([0, 1, 2]);
  });

  it('goes on to the next book where one paragraph gets no answer', async () => {
    const now = Math.floor(Date.now() / DAY) * DAY + DAY / 2;
    const [last, older] = [await addBook(1, 0, now), await addBook(3, 0, now - 9000)];
    for (const b of [last, older]) setAhead(b.id, { n: 0, by: 'account' });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    refuse = (text) => (text.includes('书一') ? json({ error: 'Try again in a moment.', code: 'model_failed' }, 502) : null);
    await passing(keepAhead(ctx));
    expect([await saved(last), await saved(older)]).toEqual([[], [0, 1, 2]]);
  });

  it('stops when the browser no longer keeps translations', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    let upgraded: Promise<void> | undefined;
    refuse = () => {
      // A later version of the app in another tab upgrades the database: this one's is closed, and does not open again.
      upgraded ??= new Promise((done) => {
        const other = indexedDB.open('dushu-translations', 2);
        other.onsuccess = () => { other.result.close(); done(); };
      });
      return asked.length > 9 ? json({}, 401) : null;
    };
    await keepAhead(ctx);
    expect(asked).toHaveLength(1);
    await upgraded;
    await new Promise((done) => { indexedDB.deleteDatabase('dushu-translations').onsuccess = done; });
  });

  it('asks for a refused paragraph once a day, three days, and then not before Save is pressed', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    refuse = (text) => (text.includes('第二章') ? json({ error: 'No.', code: 'empty' }, 502) : null);
    const odd = () => asked.filter((x) => x.includes('第二章')).length;
    const start = Date.now();
    const counts: number[] = [];
    for (let day = 0; day < 5; day++) {
      at(start + day * DAY);
      for (let i = 0; i < 2; i++) { reload(); await keepAhead(ctx); }
      counts.push(odd());
    }
    expect(await saved(book)).toEqual([0, 2]);
    // The first day in a request with the others, and then by itself.
    expect(counts).toEqual([2, 3, 4, 4, 4]);
    refuse = () => null;
    vi.useRealTimers();
    await open(book);
    await said(/^1 paragraph to translate/);
    button('Save').click();
    await said('Everything here is saved on this device.');
    expect(keptAhead(book.id)).toEqual({ n: 0, by: 'account' });
  });

  it('Stop ends the job for now and leaves the switch on; turning it off ends it for good', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    const held = () => { let go = () => {}; const wait = new Promise<void>((r) => { go = r; }); refuse = () => wait.then(() => json({ text: 'x' })); return () => go(); };
    let go = held();
    let running = keepAhead(ctx);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await open(book);
    expect(line()).toMatch(/^Saved 0 of 3 paragraphs/);
    button('Stop').click();
    go();
    await running;
    await said(/^Stopped\./);
    expect(keep().checked).toBe(true);
    button('Close').click();
    refuse = () => null;
    await keepAhead(ctx);
    expect(asked).toHaveLength(1);
    at(Date.now() + 61 * 60_000);
    go = held();
    running = keepAhead(ctx);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await open(book);
    keep().click();
    go();
    await running;
    expect(await saved(book)).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
    button('Close').click();
    refuse = () => null;
    await keepAhead(ctx);
    expect(asked).toHaveLength(2);
  });

  it('leaves it to another tab that is at it, and holds others off while the reader’s own job runs', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    const held: unknown[] = [];
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (...a: [string, object, (l: null) => unknown]) => { held.push(a.slice(0, 2)); return a[2](null); } } });
    try {
      await keepAhead(ctx);
      expect(asked).toEqual([]);
      await open(book);
      button('Save').click();
      await said('Everything here is saved on this device.');
      expect(held).toEqual([['dushu-ahead', { ifAvailable: true }], ['dushu-ahead', { mode: 'shared', ifAvailable: true }]]);
    } finally { delete (navigator as { locks?: unknown }).locks; }
  });

  it('ends its job when Local only is turned on', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    startKeepingAhead(ctx);
    let go = () => {};
    refuse = () => (asked.length > 1 ? null : new Promise<Response>((r) => { go = () => r(json({ text: 'x' })); }));
    const running = keepAhead(ctx);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    ctx.settings.set({ localOnly: true });
    go();
    await running;
    await keepAhead(ctx);
    expect(asked).toHaveLength(1);
    expect(await saved(book)).toEqual([]);
  });

  it('sends nothing with the old choice when Local only is turned on while the server is asked whether it is there', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    let go: (() => void) | undefined;
    there = () => new Promise<void>((r) => { go = r; });
    const running = keepAhead(ctx);
    await vi.waitFor(() => expect(go).toBeDefined());
    ctx.settings.set({ localOnly: true });
    go!();
    await running;
    expect(asked).toEqual([]);
  });

  it('plans again at once when the language is changed while the server is asked', async () => {
    const book = await addBook(3, 0);
    setAhead(book.id, { n: 0, by: 'account' });
    let go: (() => void) | undefined;
    there = () => (go ? Promise.resolve() : new Promise<void>((r) => { go = r; }));
    const running = keepAhead(ctx);
    await vi.waitFor(() => expect(go).toBeDefined());
    ctx.settings.set({ translateTo: 'fr' });
    refuse = (text) => json({ text: english(text), to: 'fr' });
    go!();
    await running;
    expect(await saved(book)).toEqual([]);
    expect((await savedAmong([0, 1, 2].map((i) => translationKey('zh', 'fr', textOf(0, i))))).size).toBe(3);
  });

  it('a deleted book’s entry goes with it, and Delete all data takes the rest', async () => {
    const [gone, here] = [await addBook(1, 0), await addBook(1, 0)];
    for (const b of [gone, here]) setAhead(b.id, { n: 1, by: 'account' });
    // Deleted in another tab, say.
    await ctx.store.books.remove(gone.id);
    await keepAhead(ctx);
    expect(keptAhead(gone.id)).toBeUndefined();
    expect(keptAhead(here.id)).toBeDefined();
    await eraseAllData(ctx);
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe('Save translations in Settings', () => {
  const show = async () => {
    document.body.replaceChildren(dataGroup(ctx));
    const row = await vi.waitFor(() => { const li = [...document.querySelectorAll('.set-ready li')].find((x) => /^Translations/.test(x.textContent!)); expect(li).toBeTruthy(); return li!; }, { timeout: 5000 });
    return row.querySelector('button');
  };
  it('opens the dialog for the book read last that is not finished, and counts again when it closes', async () => {
    const now = Date.now();
    await addBook(1, 0, now, 1);
    const last = await addBook(1, 0, now - 1000);
    await addBook(1, 0, now - 2000);
    await addBook(1);
    const btn = (await show())!;
    expect(btn.textContent).toBe('Save translations');
    btn.click();
    await said(/1 paragraph to translate/);
    expect(dialog()!.textContent).toContain(`“${last.title}”`);
    button('Save').click();
    await said('Everything here is saved on this device.');
    button('Close').click();
    await vi.waitFor(() => expect(document.querySelector('.set-ready')!.textContent).toContain('1 paragraph or sentence saved, from 1 book.'));
  });
  it('is not there without a book; with none read it is the newest', async () => {
    expect(await show()).toBeNull();
    const [a, b] = [await addBook(1), await addBook(1)];
    expect((await bookToSave(ctx, [{ ...a, addedAt: 5 }, { ...b, addedAt: 9 }]))!.id).toBe(b.id);
  });
});
