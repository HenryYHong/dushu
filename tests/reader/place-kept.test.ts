// @vitest-environment jsdom
// A place is saved again only when the reader has read on. Opening a book, bigger text, the pinyin or the page the place happens
// to land on puts other words at the top, and a save for that would beat what was read since on another device (sync keeps the
// newest). A book whose last page is on show is finished all the same. Also: the other device's place, offered to a reader who
// had read on here too, and a device with no room left.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppContext, BookMeta, Chapter, Progress } from '../../src/types';
import { REMOTE_PROGRESS_EVENT } from '../../src/core/sync';
import { mount } from '../../src/ui/reader/reader';
import { closePopup } from '../../src/ui/popup/popup';
import { makeCtx, tick } from './helpers';
import { installLayout, scrollToLine } from './layoutFake';

beforeAll(() => {
  installLayout();
  localStorage.setItem('dushu.reader-hint.v1', '1'); // the first-visit walkthrough takes the arrow keys
});

const SENTENCE = '我们在银行门口见面，他慢慢地走了过来。';
const para = (i: number, n = 6) => ({ t: 'p' as const, text: `第${i}段，${SENTENCE.repeat(n)}` });
const chapters: Chapter[] = [
  { title: '第一章', blocks: Array.from({ length: 30 }, (_, i) => para(i)) },
  { title: '第二章', blocks: Array.from({ length: 20 }, (_, i) => para(i)) },
];

let toasts: { message: string; run?: () => void }[] = [];
async function setup(layout: 'pages' | 'scroll') {
  const made = await makeCtx({ pinyin: 'all', layout, scrollFontSize: 28, fontSize: 22, spread: 'single', pageTurn: 'none' });
  toasts = [];
  made.ctx.toast = (message, o) => { toasts.push({ message, run: o?.action?.run }); };
  const meta: BookMeta = await made.ctx.store.books.add({ title: '测试书', author: 'T', format: 'paste', script: 'simplified', chapters, assets: new Map() });
  return { ctx: made.ctx, meta };
}

let cleanup: (() => void) | void;
const leave = () => { cleanup?.(); cleanup = undefined; document.body.innerHTML = ''; };
afterEach(() => {
  try { leave(); } catch { /* ignore */ }
  vi.restoreAllMocks();
  closePopup();
  document.documentElement.className = '';
  window.scrollTo(0, 0);
});

const q = (sel: string) => document.querySelector(sel) as HTMLElement | null;
const key = (k: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const allDrawn = () => {
  const blocks = [...document.querySelectorAll('.rd-article:not(.rd-paged) > [data-b]')];
  return blocks.length > 0 && blocks.every((b) => b.childNodes.length > 0);
};
const page = () => Number(q('.rd-stage')!.dataset.page);

async function open(ctx: AppContext, id: string) {
  location.hash = `#/read/${id}`;
  const root = document.createElement('div');
  document.body.appendChild(root);
  cleanup = await mount(root, { bookId: id }, ctx);
  if (q('.rd-stage')) await vi.waitFor(() => expect(page()).toBeGreaterThan(0));
  else await vi.waitFor(() => expect(allDrawn()).toBe(true));
  await tick(900); // the save that follows an opening
}

/** Read on: a page turned, or a screen scrolled. */
async function readOn(b = 20) {
  if (q('.rd-stage')) key('ArrowRight');
  else scrollToLine(b, 0);
  await tick(700);
}
const remote = (progress: Progress, unsent?: true) => window.dispatchEvent(new CustomEvent(REMOTE_PROGRESS_EVENT, { detail: { bookId: progress.bookId, progress, ...(unsent ? { unsent } : {}) } }));

describe.each(['pages', 'scroll'] as const)('the saved place in %s', (layout) => {
  // In the middle of a paragraph and of a page: read on a screen of another size.
  const place = (id: string): Progress => ({ bookId: id, chapter: 0, block: 12, offset: 61, percent: 0.24, updatedAt: 5000 });

  it('is left as it is by opening the book and closing it', async () => {
    const { ctx, meta } = await setup(layout);
    await ctx.store.progress.set(place(meta.id));
    await open(ctx, meta.id);
    leave();
    await tick(20);
    expect(await ctx.store.progress.get(meta.id)).toEqual(place(meta.id));
  });

  it('is left as it is by bigger text and by the pinyin going off and on', async () => {
    const { ctx, meta } = await setup(layout);
    await ctx.store.progress.set(place(meta.id));
    await open(ctx, meta.id);
    for (const change of [() => key(']'), () => key(']'), () => ctx.settings.set({ pinyin: 'off' }), () => ctx.settings.set({ pinyin: 'all' }), () => key('[')]) {
      change();
      await tick(150);
    }
    await tick(700);
    leave();
    await tick(20);
    expect(await ctx.store.progress.get(meta.id)).toEqual(place(meta.id));
  });

  it('is saved, with the time it was read, once the reader reads on', async () => {
    const { ctx, meta } = await setup(layout);
    await ctx.store.progress.set(place(meta.id));
    await open(ctx, meta.id);
    await readOn();
    const p = (await ctx.store.progress.get(meta.id))!;
    expect(p.updatedAt).toBeGreaterThan(5000 + 1);
    expect(p.block).toBeGreaterThan(12);
  });

  it('counts the book as finished when its end is on show, and keeps the time of the place', async () => {
    const { ctx, meta } = await setup(layout);
    // The last page of a smaller screen: here the paragraph before the end is on the last page too.
    const near: Progress = { bookId: meta.id, chapter: 1, block: 19, offset: 60, percent: 0.97, updatedAt: 5000 };
    await ctx.store.progress.set(near);
    await open(ctx, meta.id);
    if (layout === 'scroll') { window.scrollTo(0, 1e6); await tick(700); }
    leave();
    await tick(20);
    const p = (await ctx.store.progress.get(meta.id))!;
    expect(p.percent).toBeGreaterThanOrEqual(0.995);
    // One moment later: enough for the change to be sent, and still older than anything read since on another device.
    if (layout === 'pages') expect(p).toEqual({ ...near, percent: 1, updatedAt: 5001 });
  });

  it('gives way to the other device when nothing was read here on this visit', async () => {
    const { ctx, meta } = await setup(layout);
    await ctx.store.progress.set(place(meta.id));
    await open(ctx, meta.id);
    const theirs: Progress = { bookId: meta.id, chapter: 1, block: 3, percent: 0.7, updatedAt: 9000 };
    await ctx.store.progress.set(theirs);
    remote(theirs, true);
    expect(toasts).toHaveLength(1);
    leave();
    await tick(20);
    expect(await ctx.store.progress.get(meta.id)).toEqual(theirs);
  });

  it('is saved again when the reader had read on here unsent, and leaves the offer alone', async () => {
    const { ctx, meta } = await setup(layout);
    await open(ctx, meta.id);
    await readOn();
    const mine = (await ctx.store.progress.get(meta.id))!;
    const theirs: Progress = { bookId: meta.id, chapter: 1, block: 3, percent: 0.7, updatedAt: mine.updatedAt + 1 };
    await ctx.store.progress.set(theirs);
    remote(theirs, true);
    expect(toasts).toHaveLength(1);
    leave();
    await tick(20);
    const p = (await ctx.store.progress.get(meta.id))!;
    expect([p.chapter, p.block, p.offset ?? 0]).toEqual([mine.chapter, mine.block, mine.offset ?? 0]);
    expect(p.updatedAt).toBeGreaterThanOrEqual(theirs.updatedAt);
  });

  it('is the other device\'s, with its time, when the reader goes there', async () => {
    const { ctx, meta } = await setup(layout);
    await open(ctx, meta.id);
    await readOn();
    const mine = (await ctx.store.progress.get(meta.id))!;
    const theirs: Progress = { bookId: meta.id, chapter: 1, block: 3, offset: 40, percent: 0.7, updatedAt: mine.updatedAt + 1 };
    await ctx.store.progress.set(theirs);
    remote(theirs, true);
    toasts[0].run!();
    await vi.waitFor(() => expect(q('.rd-chapter-title')!.textContent).toBe('第二章'));
    await tick(900);
    leave();
    await tick(20);
    expect(await ctx.store.progress.get(meta.id)).toEqual(theirs);
  });

  it('says once that it could not be saved, and tries again', async () => {
    const { ctx, meta } = await setup(layout);
    await open(ctx, meta.id);
    const set = vi.spyOn(ctx.store.progress, 'set').mockRejectedValue(new Error('Not enough storage space'));
    await readOn(10);
    await readOn(14);
    expect(set.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(toasts.map((t) => t.message)).toEqual(['Not enough storage space']);
    set.mockRestore();
    leave(); // there is room again
    await tick(20);
    expect((await ctx.store.progress.get(meta.id))?.block).toBeGreaterThan(5);
  });
});
