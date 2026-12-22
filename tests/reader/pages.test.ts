// @vitest-environment jsdom
// The Pages layout end to end in jsdom. jsdom has no layout, so the column geometry is faked: three blocks to a page,
// one page per `paperW` of x. What is under test is the wiring: turning, chapter edges, progress, the lexicon, the names tab.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, BookMeta, Chapter, Lexicon, LexiconEntry } from '../../src/types';
import { closePopup } from '../../src/ui/popup/popup';

const segmentSpy = vi.fn();
vi.mock('../../src/core/segment', async (orig) => {
  const real = await orig<typeof import('../../src/core/segment')>();
  return { ...real, segment: (...args: Parameters<typeof real.segment>) => { segmentSpy(...args); return real.segment(...args); } };
});

const loadSpy = vi.fn();
let pushUpdate: ((lex: Lexicon) => void) | null = null;
vi.mock('../../src/core/lexicon', async (orig) => {
  const real = await orig<typeof import('../../src/core/lexicon')>();
  return {
    ...real,
    loadLexicon: async (ctx: AppContext, bookId: string, onUpdate?: (lex: Lexicon) => void) => {
      loadSpy(bookId);
      pushUpdate = onUpdate ?? null;
      return real.buildLexicon(await ctx.store.lexicon.get(bookId));
    },
  };
});

import { buildLexicon } from '../../src/core/lexicon';
import { mount } from '../../src/ui/reader/reader';
import { makeCtx, stubBrowser, tick } from './helpers';

const PAGE_W = 800;
const BLOCKS_PER_PAGE = 3;
/** As WebKit does with a paragraph drawn a little lower than its lines: the last one of each page also reports a sliver on the next. */
let slivers = false;

beforeAll(() => {
  stubBrowser();
  Object.defineProperty(window, 'innerWidth', { value: PAGE_W, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true });
  // Fake column layout: block i is on page floor(i / 3); a ruby is on the page of its block.
  const pageOf = (el: Element): number => {
    const blockEl = el.closest('[data-b]');
    return blockEl ? Math.floor(Number((blockEl as HTMLElement).dataset.b) / BLOCKS_PER_PAGE) : 0;
  };
  Element.prototype.getBoundingClientRect = function () {
    const el = this as Element;
    if (el.classList?.contains('rd-paged')) return new DOMRect(0, 0, PAGE_W, 900);
    if (el.matches?.('ruby.rd-c, [data-b]') && el.closest('.rd-article.rd-paged')) return new DOMRect(pageOf(el) * PAGE_W + 10, 100, 24, 30);
    return new DOMRect(100, 100, 24, 30);
  };
  Element.prototype.getClientRects = function () {
    const el = this as Element;
    if (el.matches?.('[data-b]') && el.closest('.rd-article.rd-paged')) {
      const own = new DOMRect(pageOf(el) * PAGE_W + 10, 100, 600, 40);
      const last = slivers && Number((el as HTMLElement).dataset.b) % BLOCKS_PER_PAGE === BLOCKS_PER_PAGE - 1;
      return (last ? [own, new DOMRect(own.x + PAGE_W, 0, 600, 1.6)] : [own]) as unknown as DOMRectList;
    }
    return [] as unknown as DOMRectList;
  };
});

const para = (i: number) => ({ t: 'p' as const, text: `第${i}段，我们在银行门口见面，他慢慢地走了过来。` });
const chapters: Chapter[] = [
  { title: '第一章', blocks: Array.from({ length: 9 }, (_, i) => para(i)) }, // title block + 9 = 10 blocks, 4 pages
  { title: '第二章', blocks: Array.from({ length: 4 }, (_, i) => para(i)) }, // 5 blocks, 2 pages
  { title: '第三章', blocks: [para(0)] },
];

async function setup(settings = {}) {
  const made = await makeCtx({ pinyin: 'all', layout: 'pages', pageTurn: 'none', spread: 'single', ...settings });
  const meta: BookMeta = await made.ctx.store.books.add({
    title: '测试书', author: 'T', format: 'paste', script: 'simplified', chapters, assets: new Map(),
  });
  return { ...made, meta };
}

let cleanup: (() => void) | void;
beforeEach(() => { segmentSpy.mockClear(); loadSpy.mockClear(); pushUpdate = null; });
afterEach(() => { try { cleanup?.(); } catch { /* ignore */ } cleanup = undefined; closePopup(); document.body.innerHTML = ''; document.documentElement.className = ''; });

async function open(ctx: AppContext, id: string, params: Record<string, string> = {}) {
  location.hash = `#/read/${id}`;
  const root = document.createElement('div');
  document.body.appendChild(root);
  cleanup = await mount(root, { bookId: id, ...params }, ctx);
  await tick(5);
  return root;
}

const q = (sel: string) => document.querySelector(sel) as HTMLElement | null;
const stage = () => q('.rd-stage')!.dataset;
const key = (k: string, init: KeyboardEventInit = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));

/** A pointer event (jsdom has no PointerEvent: a mouse event that says what kind of pointer it came from). */
function pointer(type: string, x: number, pointerType = 'touch'): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 400 });
  Object.defineProperties(e, { pointerType: { value: pointerType }, isPrimary: { value: true }, pointerId: { value: pointerType === 'mouse' ? 1 : 7 } });
  return e;
}
const touch = (type: string, x: number) => q('.rd-stage')!.dispatchEvent(pointer(type, x));
/** A quick tap with a finger. WebKit reports the click after a touch as a mouse click; the reader goes by the pointerdown. */
function tap(x: number) {
  touch('pointerdown', x);
  touch('pointerup', x);
  q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 400 }));
}
/** A swipe with a finger from `from` to `to`, a few px per frame. */
async function swipeTo(from: number, to: number) {
  touch('pointerdown', from);
  for (let i = 1; i <= 6; i++) { touch('pointermove', from + ((to - from) * i) / 6); await tick(8); }
  touch('pointerup', to);
}
/** Counts the page turns that start (the stage's data-turn appearing). */
function countTurns() {
  const s = q('.rd-stage')!;
  let n = 0;
  const add = (recs: MutationRecord[]) => { n += recs.filter((r) => r.oldValue === null).length; };
  const mo = new MutationObserver(add);
  mo.observe(s, { attributes: true, attributeFilter: ['data-turn'], attributeOldValue: true });
  return { started: () => { add(mo.takeRecords()); return n; }, stop: () => mo.disconnect() };
}
const turnEnded = () => vi.waitFor(() => expect(stage().turn).toBeUndefined(), { timeout: 3000, interval: 5 });

describe('pages layout', () => {
  it('does not take the sliver of a paragraph drawn lower for its pinyin for a piece of it on the next page', async () => {
    slivers = true;
    try {
      const { ctx } = await setup();
      const book = await ctx.store.books.add({ title: '六段', author: 'T', format: 'paste', script: 'simplified', assets: new Map(),
        chapters: [{ title: '第一章', blocks: Array.from({ length: 5 }, (_, i) => para(i)) }] }); // 6 blocks: exactly 2 pages
      await open(ctx, book.id);
      expect(stage().pages).toBe('2');
    } finally { slivers = false; }
  });

  it('opens in Pages when selected and lays the chapter out in pages', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    expect(q('.rd-root')!.classList.contains('rd-paged')).toBe(true);
    expect(document.documentElement.classList.contains('rd-lock')).toBe(true);
    expect(q('.rd-article.rd-paged.rd-live')).not.toBeNull();
    expect(stage().page).toBe('1');
    expect(Number(stage().pages)).toBe(4);
    expect(stage().per).toBe('1');
    expect(q('.rd-chapter-title')!.textContent).toBe('第一章');
    expect(q('.rd-ftr-n')!.textContent).toBe('1');
    expect(q('.rd-ftr-left')!.textContent).toBe('3 pages left in chapter');
  });

  it('turns with the arrow keys, Space and Page keys, and stops at the first page of the book', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    key('ArrowRight');
    await tick(5);
    expect(stage().page).toBe('2');
    key(' ');
    await tick(5);
    expect(stage().page).toBe('3');
    key('PageDown');
    await tick(5);
    expect(stage().page).toBe('4');
    key('ArrowLeft');
    await tick(5);
    expect(stage().page).toBe('3');
    key(' ', { shiftKey: true });
    await tick(5);
    expect(stage().page).toBe('2');
    key('PageUp');
    key('PageUp');
    await tick(5);
    expect(stage().page).toBe('1');
    expect(stage().chapter).toBe('0');
  });

  it('flows into the next chapter and back, landing on its last page', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    for (let i = 0; i < 3; i++) { key('ArrowRight'); await tick(5); }
    expect(stage().page).toBe('4');
    key('ArrowRight');
    await vi.waitFor(() => expect(q('.rd-chapter-title')!.textContent).toBe('第二章'));
    expect(stage().page).toBe('1');
    expect(stage().chapter).toBe('1');
    key('ArrowLeft');
    await vi.waitFor(() => expect(q('.rd-chapter-title')!.textContent).toBe('第一章'));
    expect(stage().page).toBe('4');
  });

  it('keeps the next chapter laid out ahead of time', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    await vi.waitFor(() => expect(document.querySelectorAll('.rd-article.rd-paged').length).toBe(2), { timeout: 3000 });
    expect(document.querySelectorAll('.rd-article.rd-live')).toHaveLength(1);
  });

  it('saves the first block of the page and restores it on the next open', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    key('ArrowRight');
    key('ArrowRight');
    await tick(5);
    cleanup?.(); cleanup = undefined;
    // Page 3 starts with view block 6 (title block + 5 paragraphs), which is stored block 5.
    await vi.waitFor(async () => expect((await ctx.store.progress.get(meta.id))?.block).toBe(5));
    await open(ctx, meta.id);
    expect(stage().page).toBe('3');
  });

  it('a book whose last chapter is one page is finished once that page is reached', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id, { ch: '1', b: '3' });
    await vi.waitFor(() => expect(stage().exact).toBe('true'));
    for (let i = 0; i < 4 && stage().chapter !== '2'; i++) { key('ArrowRight'); await tick(60); }
    await vi.waitFor(async () => expect(await ctx.store.progress.get(meta.id)).toMatchObject({ chapter: 2, percent: 1 }), { timeout: 3000 });
  });

  it('re-paginates when the font size changes and stays on the same block', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    key('ArrowRight');
    key('ArrowRight');
    await tick(5);
    expect(stage().page).toBe('3');
    ctx.settings.set({ fontSize: 30 });
    await tick(200);
    expect(stage().page).toBe('3'); // same blocks per page in the fake layout, so the same page
    expect(q('.rd-root')!.style.getPropertyValue('--rd-size')).toBe('30px');
  });

  it('sizes the pinyin grid from the pinyin setting and drops it when pinyin is off', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    const root = q('.rd-root')!;
    expect(root.classList.contains('rd-grid')).toBe(true);
    expect(Number(root.style.getPropertyValue('--rd-cell'))).toBeGreaterThan(1.2);
    ctx.settings.set({ pinyin: 'off' });
    expect(root.classList.contains('rd-grid')).toBe(false);
  });

  it('a click on a Han word looks it up and does not turn the page; a click on the outer third does', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    const word = q('.rd-article.rd-live .rd-p .rd-w ruby')!;
    word.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 780 }));
    expect(q('.pp-pop')).not.toBeNull();
    expect(stage().page).toBe('1');
    closePopup();
    // The outer right strip of the stage is 'next' (the fake stage starts at x = 100; strips are 160 px wide on an 800 px page).
    q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 790 }));
    await tick(5);
    expect(stage().page).toBe('2');
    q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 150 }));
    await tick(5);
    expect(stage().page).toBe('1');
  });

  it('turns a page for every quick click on the outer strip, double and triple clicks included', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    for (const detail of [1, 2]) {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail, clientX: 790 });
      q('.rd-stage')!.dispatchEvent(down);
      // A double or triple click must not select the word nearest the margin (Chrome does, and the click was then spent on it).
      if (detail > 1) expect(down.defaultPrevented).toBe(true);
      q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail, clientX: 790 }));
    }
    await tick(5);
    expect(stage().page).toBe('3');
    // Even with a word selected, a click on the page edge turns the page.
    const word = q('.rd-article.rd-live .rd-p .rd-w ruby')!.firstChild!;
    const range = document.createRange(); range.setStart(word, 0); range.setEnd(word, 1);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 3, clientX: 790 }));
    await tick(5);
    expect(stage().page).toBe('4');
  });

  it('turns as fast as the keys are pressed: a press mid-turn ends that turn at once and plays its own; a held key waits', async () => {
    const { ctx, meta } = await setup({ pageTurn: 'slide' });
    await open(ctx, meta.id);
    key('ArrowRight');
    expect(stage().turn).toBe('slide'); // the first turn animates
    key('ArrowRight');
    // The first turn ended where it was going, and the second is playing.
    expect(stage().page).toBe('2');
    expect(stage().turn).toBe('slide');
    await turnEnded();
    expect(stage().page).toBe('3');
    // A held key's repeats wait for the running turn (only the latest), so the pages never run on after the key is let go.
    key('ArrowLeft');
    key('ArrowLeft', { repeat: true });
    key('ArrowLeft', { repeat: true });
    expect(stage().page).toBe('3');
    await vi.waitFor(() => expect(stage().page).toBe('2'), { timeout: 3000, interval: 5 });
    await vi.waitFor(() => expect(stage().turn).toBeUndefined(), { timeout: 3000, interval: 5 });
    expect(stage().page).toBe('1');
    await tick(700);
    expect(stage().page).toBe('1');
  });

  for (const pageTurn of ['slide', 'flip'] as const) {
    it(`${pageTurn}: a finger's tap never turns the page, at rest or mid-turn; quick swipes turn a page each, at once`, async () => {
      const { ctx, meta } = await setup({ pageTurn });
      await open(ctx, meta.id);
      const turns = countTurns();
      tap(790);
      tap(150);
      await tick(50);
      expect(turns.started()).toBe(0);
      expect(stage().page).toBe('1');
      // Mid-turn too: the text passing under the finger takes no taps, and the tap on the stage does not turn the page.
      key('ArrowRight');
      expect(q('.rd-article.rd-live')!.style.pointerEvents).toBe('none');
      tap(790);
      expect(turns.started()).toBe(1);
      await turnEnded();
      expect(stage().page).toBe('2');
      // Two quick swipes: the second takes hold of the page while the first is still turning, and each turns a page.
      await swipeTo(700, 640);
      await swipeTo(700, 640);
      await turnEnded();
      expect(stage().page).toBe('4');
      expect(turns.started()).toBe(3);
      turns.stop();
    });

    it(`${pageTurn}: a tap on a word in the outer strip mid-turn does nothing: no extra turn, no word card`, async () => {
      const { ctx, meta } = await setup({ pageTurn });
      await open(ctx, meta.id);
      const turns = countTurns();
      // The browser's hit test (jsdom has none): at x = 790 a word of page 2, the page being turned to; blank elsewhere.
      const word = q('.rd-article.rd-live [data-b="3"] .rd-w')!;
      const hitTest = vi.fn((x: number) => (x === 790 ? word : q('.rd-stage')));
      Object.defineProperty(document, 'elementFromPoint', { value: hitTest, configurable: true });
      try {
        key('ArrowRight');
        // The click lands on the stage (the turning text takes no taps), or on the word itself where a browser lets it.
        tap(790);
        touch('pointerdown', 790);
        touch('pointerup', 790);
        word.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 790, clientY: 400 }));
        expect(hitTest).toHaveBeenCalled();
        expect(stage().turn).toBe(pageTurn); // not cut short to show a word either
        await turnEnded();
        await tick(700);
        expect(turns.started()).toBe(1);
        expect(stage().page).toBe('2');
        expect(q('.pp-pop')).toBeNull();
        // A tap off the words mid-turn does not turn the page either.
        key('ArrowRight');
        tap(780);
        await turnEnded();
        await tick(700);
        expect(turns.started()).toBe(2);
        expect(stage().page).toBe('3');
        // At rest nothing changes: the hit test is not even asked.
        hitTest.mockClear();
        touch('pointerdown', 790);
        touch('pointerup', 790);
        expect(hitTest).not.toHaveBeenCalled();
      } finally {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
        turns.stop();
      }
    });

    it(`${pageTurn}: a swipe that starts mid-turn takes hold of the page`, async () => {
      const { ctx, meta } = await setup({ pageTurn });
      await open(ctx, meta.id);
      const turns = countTurns();
      key('ArrowRight');
      touch('pointerdown', 790);
      expect(stage().turn).toBe(pageTurn); // a finger alone does not stop the turn
      await swipeTo(790, 600);
      await turnEnded();
      // The running turn ended where it was going and the swipe turned the next page.
      expect(stage().page).toBe('3');
      expect(turns.started()).toBe(2);
      expect(document.querySelectorAll('.rd-turn:not([data-idle])').length).toBe(0);
      turns.stop();
    });
  }

  it('shows a book’s spine between two pages only when pages flip', async () => {
    const { ctx, meta } = await setup({ pageTurn: 'slide' });
    await open(ctx, meta.id);
    expect(q('.rd-root')!.classList.contains('rd-turn-flip')).toBe(false);
    ctx.settings.set({ pageTurn: 'flip' });
    await vi.waitFor(() => expect(q('.rd-root')!.classList.contains('rd-turn-flip')).toBe(true));
    ctx.settings.set({ pageTurn: 'none' });
    await vi.waitFor(() => expect(q('.rd-root')!.classList.contains('rd-turn-flip')).toBe(false));
  });

  it('flip: every swipe flips, a quick second one too', async () => {
    const { ctx, meta } = await setup({ pageTurn: 'flip' });
    await open(ctx, meta.id);
    await tick(1500); // the flips either way are built while the reader reads
    for (let n = 0; n < 2; n++) {
      touch('pointerdown', 700);
      touch('pointermove', 680);
      touch('pointermove', 640);
      expect(stage().turn).toBe('flip');
      touch('pointerup', 500);
      await tick(20);
    }
    await turnEnded();
    expect(stage().page).toBe('3');
  });

  for (const pageTurn of ['slide', 'none'] as const) {
    it(`${pageTurn}: a short drag that stops and is held still before the finger lifts does not turn the page`, async () => {
      const { ctx, meta } = await setup({ pageTurn });
      await open(ctx, meta.id);
      touch('pointerdown', 700);
      touch('pointermove', 688);
      await tick(40);
      touch('pointermove', 640); // quick, then still
      await tick(300);
      touch('pointerup', 640);
      await tick(700);
      expect(stage().page).toBe('1');
      // The same drag let go while it moves turns the page.
      touch('pointerdown', 700);
      touch('pointermove', 688);
      await tick(40);
      touch('pointermove', 640);
      touch('pointerup', 640);
      await vi.waitFor(() => expect(stage().page).toBe('2'), { timeout: 3000, interval: 5 });
    });
  }

  it('quick clicks under the default flip: every click turns a page, double and triple clicks included', async () => {
    const { ctx, meta } = await setup({ pageTurn: 'flip' });
    await open(ctx, meta.id);
    const turns = countTurns();
    // Three quick clicks on the right of the page (the browser counts them as a double and a triple click).
    for (const detail of [1, 2, 3]) {
      q('.rd-stage')!.dispatchEvent(pointer('pointerdown', 790, 'mouse'));
      q('.rd-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail, clientX: 790 }));
      q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail, clientX: 790 }));
    }
    expect(turns.started()).toBe(3);
    await turnEnded();
    expect(stage().page).toBe('4');
    await tick(700);
    expect(turns.started()).toBe(3);
    turns.stop();
  });

  it('drops the waiting turn when a finger lands on the page, the text is laid out again, or another chapter opens', async () => {
    const { ctx, meta } = await setup({ pageTurn: 'slide' });
    await open(ctx, meta.id);
    // A finger lands mid-turn and stays: the turn plays on, and the one waiting (a held key's repeat) is dropped.
    key('ArrowRight');
    key('ArrowRight', { repeat: true });
    touch('pointerdown', 400);
    await turnEnded();
    await tick(700);
    expect(stage().page).toBe('2');
    expect(stage().turn).toBeUndefined();
    touch('pointerup', 400);
    // A new font size lays the text out again: the turn ends where it was going, and the one waiting does not follow.
    key('ArrowRight');
    key('ArrowRight', { repeat: true });
    ctx.settings.set({ fontSize: 30 });
    await tick(200);
    await turnEnded();
    await tick(700);
    expect(stage().page).toBe('3');
    expect(stage().turn).toBeUndefined();
    // Another chapter opens mid-turn: the waiting turn does not play there (or back in the chapter it left).
    key('ArrowLeft');
    key('ArrowLeft', { repeat: true });
    key('ArrowRight', { shiftKey: true });
    await vi.waitFor(() => expect(stage().chapter).toBe('1'));
    await tick(800);
    expect(stage().turn).toBeUndefined();
    expect(stage().chapter).toBe('1');
    expect(stage().page).toBe('1');
  });

  it('turns once per trackpad swipe, and again for a quick second swipe while the first is still coasting', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    // The pager reads the events' own time stamps (wheelTurns.ts), so each event carries the time a trackpad would give it.
    let t = 1000;
    const wheel = (dx: number, gap = 8) => {
      const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: dx, deltaY: 0 });
      Object.defineProperty(e, 'timeStamp', { value: (t += gap) });
      q('.rd-stage')!.dispatchEvent(e);
    };
    const swipe = (dir: 1 | -1) => {
      for (const d of [3, 6, 8, 11, 14, 24, 29, 41, 49]) wheel(dir * d); // fingers moving
      wheel(dir * 120, 25); // they lift: the coasting starts
      for (let d = 112; d > 30; d *= 0.94) wheel(dir * Math.round(d), 16);
    };
    swipe(1);
    await tick(5);
    expect(stage().page).toBe('2');
    swipe(1); // a new swipe before the coasting stopped
    await tick(5);
    expect(stage().page).toBe('3');
    swipe(-1); // and straight back the other way
    await tick(5);
    expect(stage().page).toBe('2');
  });

  it('animates the turn into the next chapter when that chapter was still loading', async () => {
    const { ctx, meta } = await setup({ pageTurn: 'slide' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const chapter = ctx.store.books.chapter.bind(ctx.store.books);
    ctx.store.books.chapter = async (id, i) => { if (i === 1) await gate; return chapter(id, i); };
    await open(ctx, meta.id);
    for (let i = 0; i < 3; i++) {
      key('ArrowRight');
      await vi.waitFor(() => expect(stage().turn).toBeUndefined(), { timeout: 3000, interval: 5 });
    }
    expect(stage().page).toBe('4');
    key('ArrowRight');
    await tick(20);
    expect(stage().chapter).toBe('0');
    // It was one turn, waiting for its chapter, not a quick second one: it animates like any other.
    release();
    await vi.waitFor(() => expect(stage().turn).toBe('slide'), { timeout: 2000, interval: 2 });
    await vi.waitFor(() => expect(stage().chapter).toBe('1'));
  });

  for (const pageTurn of ['slide', 'flip'] as const) {
    it(`${pageTurn}: a swipe toward a chapter that is still loading turns to it, animated, once it is ready`, async () => {
      const { ctx, meta } = await setup({ pageTurn });
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const chapter = ctx.store.books.chapter.bind(ctx.store.books);
      ctx.store.books.chapter = async (id, i) => { if (i === 1) await gate; return chapter(id, i); };
      await open(ctx, meta.id);
      for (let i = 0; i < 3; i++) { key('ArrowRight'); await turnEnded(); }
      expect(stage().page).toBe('4');
      const turns = countTurns();
      await swipeTo(700, 500);
      await tick(20);
      expect(stage().chapter).toBe('0');
      expect(turns.started()).toBe(0);
      release();
      await vi.waitFor(() => expect(stage().turn).toBe(pageTurn), { timeout: 2000, interval: 2 });
      await turnEnded();
      expect(stage().chapter).toBe('1');
      expect(stage().page).toBe('1');
      await tick(700);
      expect(turns.started()).toBe(1);
      expect(stage().chapter).toBe('1');
      turns.stop();
    });
  }

  it('a click in the middle toggles the bar, and turning a page tucks it away', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    const root = q('.rd-root')!;
    expect(root.classList.contains('rd-chrome-off')).toBe(false);
    key('ArrowRight');
    await tick(5);
    expect(root.classList.contains('rd-chrome-off')).toBe(true);
    // The middle fifth of the 800 px stage (it starts at x = 100): 420 to 580.
    q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 500 }));
    expect(root.classList.contains('rd-chrome-off')).toBe(false);
    q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 500 }));
    expect(root.classList.contains('rd-chrome-off')).toBe(true);
    expect(stage().page).toBe('2');
  });

  it('a click that only closes a popup does not turn the page', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    q('.rd-article.rd-live .rd-p .rd-w ruby')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(q('.pp-pop')).not.toBeNull();
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    q('.rd-stage')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 790 }));
    expect(stage().page).toBe('1');
  });

  it('switching to Scroll in settings rebuilds the reader at the same place', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    key('ArrowRight');
    key('ArrowRight');
    await tick(5);
    ctx.settings.set({ layout: 'scroll' });
    await vi.waitFor(() => expect(q('.rd-stage')).toBeNull());
    expect(q('.rd-root')!.classList.contains('rd-paged')).toBe(false);
    expect(document.documentElement.classList.contains('rd-lock')).toBe(false);
    await vi.waitFor(() => expect(q('.rd-article .rd-w')).not.toBeNull());
    ctx.settings.set({ layout: 'pages' });
    await vi.waitFor(() => expect(q('.rd-stage')).not.toBeNull());
    await vi.waitFor(() => expect(q('.rd-article.rd-live')).not.toBeNull());
  });

  it('cleans up the page lock and the stage on unmount', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    cleanup?.(); cleanup = undefined;
    expect(document.documentElement.classList.contains('rd-lock')).toBe(false);
    key('ArrowRight');
    await tick(5);
    expect(q('.rd-stage')).toBeNull();
  });
});

describe('book lexicon in the reader', () => {
  const entry = (word: string, extra: Partial<LexiconEntry> = {}): LexiconEntry =>
    ({ word, pinyin: 'guo1 jing4', gloss: 'name (person)', kind: 'name', count: 40, enabled: true, origin: 'auto', ...extra });

  it('loads the lexicon on open and gives it to segmentation', async () => {
    const { ctx, meta } = await setup();
    await ctx.store.lexicon.putDetected(meta.id, [entry('郭靖')]);
    await open(ctx, meta.id);
    expect(loadSpy).toHaveBeenCalledWith(meta.id);
    const lex = segmentSpy.mock.calls[0][2] as Lexicon;
    expect(lex.has('郭靖')).toBe(true);
    expect(lex.get('郭靖')?.pinyin).toBe('guo1 jing4');
  });

  it('re-segments the chapter and keeps the page when detection finishes in the background', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    key('ArrowRight');
    key('ArrowRight');
    await tick(5);
    expect(stage().page).toBe('3');
    segmentSpy.mockClear();
    pushUpdate!(buildLexicon([entry('银行门口')]));
    await tick(20);
    expect(segmentSpy).toHaveBeenCalled();
    expect((segmentSpy.mock.calls[0][2] as Lexicon).has('银行门口')).toBe(true);
    expect(stage().page).toBe('3');
  });

  it('keeps the open popup when names are found in the background, and applies them once it is closed', async () => {
    const { ctx, meta } = await setup();
    await open(ctx, meta.id);
    q('.rd-article.rd-live .rd-p .rd-w ruby')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(q('.pp-pop')).not.toBeNull();
    segmentSpy.mockClear();
    // The rest of the chapter may still be laying out in the background (slow machines), so count only
    // re-segmentation that uses the new names: that is what must wait for the popup to close.
    const appliedNames = () => segmentSpy.mock.calls.some((c) => (c[2] as Lexicon | undefined)?.has?.('郭靖') === true);
    pushUpdate!(buildLexicon([entry('郭靖')]));
    await tick(400);
    expect(q('.pp-pop')).not.toBeNull();
    expect(appliedNames()).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(q('.pp-pop')).toBeNull();
    await vi.waitFor(() => expect(appliedNames()).toBe(true), { timeout: 2000 });
  });

  it('lists names and terms in the chapter drawer and lets the reader switch one off', async () => {
    const { ctx, meta } = await setup();
    await ctx.store.lexicon.putDetected(meta.id, [entry('郭靖', { count: 90 }), entry('桃花岛', { kind: 'place', pinyin: 'tao2 hua1 dao3', gloss: 'place name', count: 30 })]);
    await open(ctx, meta.id);
    key('n');
    await vi.waitFor(() => expect(document.querySelectorAll('.rd-name')).toHaveLength(2));
    const rows = [...document.querySelectorAll('.rd-name')].map((r) => r.textContent);
    expect(rows[0]).toContain('郭靖'); // most frequent first
    expect(rows[0]).toContain('Guō Jìng'); // a person's name starts each syllable with a capital
    expect(rows[0]).toContain('Person');
    expect(rows[0]).toContain('90');
    expect(rows[1]).toContain('Place');
    const toggle = document.querySelector<HTMLInputElement>('.rd-name .rd-sw-input')!;
    expect(toggle.checked).toBe(true);
    segmentSpy.mockClear();
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    // Switched off is a fix of the book's ("Not a word"), which syncs; what was found stays as found.
    await vi.waitFor(async () => {
      expect(await ctx.store.fixes.list()).toEqual([expect.objectContaining({ kind: 'unword', word: '郭靖', bookId: meta.id })]);
    });
    expect((await ctx.store.lexicon.get(meta.id)).find((r) => r.word === '郭靖')).toMatchObject({ enabled: true, origin: 'auto' });
    // The page is cut again without the rejected word, and the row stays in the list, switched off.
    await vi.waitFor(() => expect(segmentSpy.mock.calls.some((c) => (c[2] as Lexicon | undefined)?.has?.('郭靖') === false)).toBe(true));
    const rowOf = (w: string) => [...document.querySelectorAll('.rd-name')].find((r) => r.querySelector('.rd-name-word')?.textContent === w);
    await vi.waitFor(() => expect(rowOf('郭靖')?.querySelector<HTMLInputElement>('.rd-sw-input')?.checked).toBe(false));
  });

  it('opens the word popup from a row of the names tab', async () => {
    const { ctx, meta } = await setup();
    await ctx.store.lexicon.putDetected(meta.id, [entry('郭靖')]);
    await open(ctx, meta.id);
    key('n');
    await vi.waitFor(() => expect(document.querySelector('.rd-name-main')).not.toBeNull());
    document.querySelector<HTMLElement>('.rd-name-main')!.click();
    await vi.waitFor(() => expect(q('.pp-pop')).not.toBeNull());
  });
});


describe('long chapters are paginated a few spreads ahead, not all at once', () => {
  const longChapters: Chapter[] = [{ title: '长章', blocks: Array.from({ length: 450 }, (_, i) => ({ t: 'p' as const, text: `第${i}段，我们在银行门口见面，他慢慢地走了过来，跟我聊了好半天的天。` + '我们约好在银行门口碰头，然后一起回学校上汉语课。'.repeat(1) })) }];

  async function openLong(settings = {}, params: Record<string, string> = {}) {
    const made = await makeCtx({ pinyin: 'all', layout: 'pages', pageTurn: 'none', spread: 'single', ...settings });
    const meta: BookMeta = await made.ctx.store.books.add({ title: '长书', author: 'T', format: 'paste', script: 'simplified', chapters: longChapters, assets: new Map() });
    await open(made.ctx, meta.id, params);
    return { ...made, meta };
  }
  const drawn = () => [...document.querySelectorAll('.rd-article.rd-live [data-b]')].filter((b) => b.querySelector('.rd-w')).length;

  it('shows the first spread with a handful of blocks drawn and an estimated page count', async () => {
    await openLong();
    expect(stage().page).toBe('1');
    expect(stage().exact).toBe('false');
    expect(drawn()).toBeLessThan(120);
    expect(Number(stage().pages)).toBeGreaterThan(20);
    expect(q('.rd-ftr-left')!.textContent).toMatch(/^About \d+ pages left in chapter$/);
    // The blocks that are not measured yet take no part in the layout.
    expect(document.querySelectorAll('.rd-article.rd-live .rd-wait').length).toBeGreaterThan(300);
  });

  it('keeps measuring ahead of the reader as pages turn', async () => {
    await openLong();
    const before = drawn();
    // Far enough to need what was not measured at the start.
    for (let i = 0; i < 60; i++) { key('ArrowRight'); await tick(2); }
    expect(stage().page).toBe('61');
    await tick(150);
    expect(drawn()).toBeGreaterThan(before);
    expect(drawn()).toBeLessThan(300);
    expect(stage().exact).toBe('false');
  });

  it('measures to the end when the reader asks for it, and then the count is exact', async () => {
    await openLong();
    key('End');
    await vi.waitFor(() => expect(stage().exact).toBe('true'), { timeout: 5000 });
    expect(Number(stage().pages)).toBe(151); // 450 blocks and the title, three to a page
    expect(stage().page).toBe('151');
    expect(q('.rd-ftr-left')!.textContent).toBe('End of the book'); // the only chapter of the book
  });

  it('opens at a saved place far into the chapter, measuring only up to it', async () => {
    const { ctx, meta } = await openLong();
    cleanup?.(); cleanup = undefined; document.body.innerHTML = ''; // (leaving saves the place it was at)
    await tick(30);
    await ctx.store.progress.set({ bookId: meta.id, chapter: 0, block: 300, offset: 0, percent: 0.5, updatedAt: Date.now() });
    await open(ctx, meta.id);
    await vi.waitFor(() => expect(stage().page).toBe('101'), { timeout: 5000 }); // block 300 (+ the title) / 3 per page = page 100
    expect(stage().exact).toBe('false');
  });

  it('keeps the place through a change of font size, taking the chapter out of the layout first', async () => {
    const { ctx } = await openLong();
    for (let i = 0; i < 20; i++) { key('ArrowRight'); await tick(2); }
    expect(stage().page).toBe('21');
    ctx.settings.set({ fontSize: 30 });
    // At once the text is out of the layout, so the browser has nothing big to lay out at the new size.
    expect(q('.rd-stage')!.classList.contains('rd-measuring')).toBe(true);
    expect(document.querySelectorAll('.rd-article.rd-live .rd-wait').length).toBeGreaterThan(400);
    await vi.waitFor(() => expect(q('.rd-stage')!.classList.contains('rd-measuring')).toBe(false), { timeout: 5000 });
    expect(stage().page).toBe('21');
  });

  it('draws the pinyin only for the pages near the reader', async () => {
    await openLong();
    const withRt = [...document.querySelectorAll('.rd-article.rd-live [data-b]')].filter((b) => b.querySelector('rt')).length;
    expect(withRt).toBeGreaterThan(0);
    expect(withRt).toBeLessThan(40);
  });
});

// The reading walkthrough (ui/guide.ts) covers the reader the first time a book opens; these tests read past it. Registered
// last, so it runs after any clearing of storage above.
beforeEach(() => { try { localStorage.setItem('dushu.reader-hint.v1', '1'); } catch { /* no storage here */ } });
