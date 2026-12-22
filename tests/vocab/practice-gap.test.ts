// @vitest-environment jsdom
// "Fill the gap" in the Practice window (ui/vocab/practice.ts), and the window itself: keys, focus, what a screen reader hears.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, LookupRow } from '../../src/types';
import { openPractice } from '../../src/ui/vocab/practice';
import { saveTranslations, translationKey } from '../../src/core/savedTranslations';
import { makeCtx, stubBrowser, tick } from '../reader/helpers';

const row = (id: string, pinyin: string, gloss: string, sentence = ''): LookupRow =>
  ({ day: '2026-12-01', id, word: id, pinyin, gloss, count: 1, first: 1, last: 1, ...(sentence ? { context: { sentence } } : {}) });
const WORDS = [
  row('学习', 'xue2 xi2', 'to learn; to study', '他每天在图书馆学习。'),
  row('工作', 'gong1 zuo4', 'to work; job', '她在北京工作。'),
  row('休息', 'xiu1 xi5', 'to rest', '我们休息一下吧。'),
  row('参观', 'can1 guan1', 'to visit (a place)', '明天去参观博物馆。'),
];

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
const $$ = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const press = (key: string, over: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return e;
};
const pick = (label: string) => $$('.prc-modes button').find((b) => b.textContent === label)!;
/** The word the question on screen is about, by its sentence. */
const asked = () => WORDS.find((w) => $('.prc-q')!.textContent!.replace(' blank ', w.id) === w.context!.sentence)!;
const choices = () => $$('.prc-choice') as HTMLButtonElement[];
const wordOf = (b: HTMLElement) => b.lastElementChild!.textContent!;
const place = (right: boolean) => choices().findIndex((b) => (wordOf(b) === asked().id) === right);

/** Opens Practice on "Fill the gap", with its first question up. */
async function openGap(ctx: AppContext, words = WORDS): Promise<void> {
  localStorage.setItem('dushu.practice.mode', 'gap');
  openPractice(ctx, words, 'Today');
  await vi.waitFor(() => expect($('.prc-q')).not.toBeNull());
}

beforeAll(() => stubBrowser());
beforeEach(() => { localStorage.clear(); });
afterEach(() => { ($('.prc-close') as HTMLElement | null)?.click(); document.body.innerHTML = ''; });

describe('the ways to practice', () => {
  it('opens on cards, switches, and opens next time on the one used last', async () => {
    const { ctx } = await makeCtx();
    openPractice(ctx, WORDS, 'Today');
    // Listen is not offered where nothing can speak (jsdom), and Write is there for Chinese (practice-listen-write.test.ts).
    expect($$('.prc-modes button').filter((b) => !b.hidden).map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Cards', 'true'], ['Fill the gap', 'false'], ['Write', 'false']]);
    expect($('.prc-show')).not.toBeNull();
    pick('Fill the gap').click();
    await vi.waitFor(() => expect($('.prc-q')).not.toBeNull());
    expect(pick('Fill the gap').getAttribute('aria-pressed')).toBe('true');
    $('.prc-close')!.click();
    openPractice(ctx, WORDS, 'Today');
    await vi.waitFor(() => expect($('.prc-q')).not.toBeNull());
    press('1');
    pick('Cards').click();
    expect($('.prc-show')).not.toBeNull();
    // Back again, a new run begins at its question, not at the answer that was left.
    pick('Fill the gap').click();
    expect($('.prc-verdict')).toBeNull();
    expect(document.activeElement).toBe($('.prc-q'));
    pick('Cards').click();
    expect(localStorage.getItem('dushu.practice.mode')).toBe('cards');
  });

  it('does not offer it, and opens on cards, when fewer than four words have a sentence with the word in it', async () => {
    const { ctx } = await makeCtx();
    localStorage.setItem('dushu.practice.mode', 'gap');
    openPractice(ctx, [...WORDS.slice(0, 3), row('书', 'shu1', 'book'), row('水', 'shui3', 'water', '天很蓝。')], 'Today');
    await tick(20);
    expect(pick('Fill the gap').hidden).toBe(true);
    expect($('.prc-show')).not.toBeNull();
    // The choice is kept for a run that can use it.
    expect(localStorage.getItem('dushu.practice.mode')).toBe('gap');
  });

  it('opens on the question even when the dictionary never comes', async () => {
    const { ctx } = await makeCtx({}, { dictReady: false });
    ctx.dict = () => new Promise(() => {});
    localStorage.setItem('dushu.practice.mode', 'gap');
    openPractice(ctx, WORDS, 'Today');
    expect($('.prc-body')!.textContent).toBe('Loading…');
    await vi.waitFor(() => expect($('.prc-q')).not.toBeNull(), { timeout: 5000 });
  }, 8000);
});

describe('a question', () => {
  it('is the sentence with a gap read as "blank", the meaning, and four choices', async () => {
    const { ctx } = await makeCtx();
    await openGap(ctx);
    const w = asked();
    expect($('.prc-blank')!.textContent!.trim()).toBe('blank');
    expect($('.prc-blank')!.firstElementChild!.getAttribute('lang')).toMatch(/^en/);
    expect($('.prc-gloss')!.textContent).toBe(w.gloss);
    expect(choices().map(wordOf).sort()).toEqual(WORDS.map((x) => x.id).sort());
    expect($('.prc-progress')!.textContent).toBe('1 of 4');
    // Nothing on it says the word, or its reading.
    expect($('.prc-body')!.textContent).not.toContain(w.id);
    expect($('.prc-py')).toBeNull();
    // A screen reader starts at the sentence.
    expect(document.activeElement).toBe($('.prc-q'));
  });

  it('a right choice is marked with a check, and the sentence is shown whole with its reading', async () => {
    const { ctx } = await makeCtx();
    await openGap(ctx);
    const w = asked();
    const i = place(true);
    press(String(i + 1));
    expect($('.prc-verdict')!.textContent).toBe('Right');
    expect(document.activeElement).toBe($('.prc-verdict'));
    expect($('.prc-q')!.textContent).toBe(w.context!.sentence);
    expect($('.prc-q b')!.textContent).toBe(w.id);
    expect($('.prc-py')!.textContent!.split(' ')).toHaveLength(2);
    expect(choices().map((b) => b.dataset.state)).toEqual(choices().map((_, k) => (k === i ? 'right' : 'other')));
    expect(choices()[i].querySelector('svg')).not.toBeNull();
    expect(choices().every((b) => b.disabled)).toBe(true);
    expect($$('.prc-tools button').map((b) => b.textContent)).toEqual(['Say it', 'Save to flashcards']);
    // Another choice changes nothing; Enter goes on.
    press(String(((i + 1) % 4) + 1));
    expect($('.prc-verdict')!.textContent).toBe('Right');
    press('Enter');
    expect($('.prc-progress')!.textContent).toBe('2 of 4');
    expect($('.prc-verdict')).toBeNull();
  });

  it('a wrong choice says which word it is, and the word comes back in the run', async () => {
    const { ctx } = await makeCtx();
    await openGap(ctx);
    const w = asked();
    const i = place(false);
    choices()[i].click();
    expect($('.prc-verdict')!.textContent).toBe(`Not quite. It’s ${w.id}.`);
    expect([choices()[i].dataset.state, choices()[i].getAttribute('aria-pressed')]).toEqual(['wrong', 'true']);
    expect(choices().find((b) => b.dataset.state === 'right')!.textContent).toBe(w.id);
    $('.prc-next')!.click();
    expect($('.prc-progress')!.textContent).toBe('1 of 4');
    const seen: string[] = [];
    while ($('.prc-q')) { seen.push(asked().id); press(String(place(true) + 1)); press(' '); }
    expect(seen).toHaveLength(4);
    expect(seen.at(-1)).toBe(w.id);
    expect($('.prc-end')!.textContent).toContain('3 of 4 on the first try.');
    $$('.prc-foot button').find((b) => b.textContent === 'Practice the missed ones')!.click();
    expect(asked().id).toBe(w.id);
    expect($('.prc-progress')!.textContent).toBe('1 of 1');
  });

  it('shows the sentence’s saved translation once a choice is made, and not before', async () => {
    const { ctx, dict } = await makeCtx();
    await saveTranslations(WORDS.map((w) => ({ key: translationKey('zh', 'en', w.context!.sentence, (t) => dict.toSimplified(t)), text: `In English: ${w.gloss}`, by: 'account', at: 1, book: 'b1' })));
    await openGap(ctx);
    await tick(20);
    expect($('.prc-ctx-tr')).toBeNull();
    const w = asked();
    press('1');
    await vi.waitFor(() => expect($('.prc-ctx-tr')!.hidden).toBe(false));
    expect($('.prc-ctx-tr')!.textContent).toBe(`In English: ${w.gloss}`);
  });

  it('before a choice, no key gives the word away or goes on; a held Enter does not skip the answer', async () => {
    const { ctx } = await makeCtx();
    await openGap(ctx);
    const put = vi.spyOn(ctx.store.vocab, 'put');
    for (const k of ['s', 'p', ' ', 'Enter', '5', '0']) press(k);
    expect($('.prc-verdict')).toBeNull();
    expect(put).not.toHaveBeenCalled();
    press('1');
    press('Enter', { repeat: true });
    expect($('.prc-verdict')).not.toBeNull();
  });

  it('never touches the review schedule', async () => {
    const { ctx } = await makeCtx();
    const { practiceRows } = await import('../../src/ui/review/learning');
    const { newSrs } = await import('../../src/core/srs');
    for (const w of WORDS) await ctx.store.vocab.put({ id: w.id, simp: w.id, trad: w.id, pinyin: w.pinyin, gloss: w.gloss, context: w.context, addedAt: 1, srs: newSrs(1) });
    const before = JSON.stringify(await ctx.store.vocab.list());
    await openGap(ctx, practiceRows(await ctx.store.vocab.list()));
    while ($('.prc-q')) { press(String(place(true) + 1)); press('Enter'); }
    expect($('.prc-end')).not.toBeNull();
    expect(JSON.stringify(await ctx.store.vocab.list())).toBe(before);
    expect(await ctx.store.vocab.logs()).toEqual([]);
  });

  it('chooses from the reader’s other words when this run has none like the word', async () => {
    const { ctx } = await makeCtx();
    for (const [i, w] of [row('旅行', 'lü3 xing2', 'to travel'), row('唱歌', 'chang4 ge1', 'to sing a song'), row('跑步', 'pao3 bu4', 'to run')].entries()) {
      await ctx.store.lookups.log({ ...w, day: '2026-11-30' }, i + 1);
    }
    await openGap(ctx, [
      WORDS[0], row('书', 'shu1', 'book', '桌子上有一本书。'), row('水', 'shui3', 'water', '请喝水。'), row('山', 'shan1', 'mountain', '山很高。'),
    ]);
    while ($('.prc-gloss')!.textContent !== WORDS[0].gloss) { press('1'); press('Enter'); }
    expect(choices().map(wordOf).sort()).toEqual(['唱歌', '学习', '旅行', '跑步']);
  });
});

describe('a card', () => {
  it('marks the word with the saved reading, not another spelled alike before it', async () => {
    const { ctx } = await makeCtx();
    openPractice(ctx, [row('了', 'le5', '(completed action marker)', '过不了几个月，居然收获了！')], 'Today');
    press('Enter');
    $('.prc-show')?.click();
    expect($('.prc-ctx b')!.previousSibling!.textContent).toBe('过不了几个月，居然收获');
  });
});

describe('the window', () => {
  it('keeps Tab inside, both ways, from cards and from a question', async () => {
    const { ctx } = await makeCtx();
    document.body.append(Object.assign(document.createElement('button'), { textContent: 'Behind' }));
    openPractice(ctx, WORDS, 'Today');
    const inside = () => $('.prc-card')!.contains(document.activeElement);
    const label = () => document.activeElement!.getAttribute('aria-label') ?? document.activeElement!.textContent;
    expect(label()).toBe('Show');
    const round = Array.from({ length: 5 }, () => { expect(press('Tab').defaultPrevented).toBe(true); return label(); });
    expect(round).toEqual(['Close practice', 'Cards', 'Fill the gap', 'Write', 'Show']);
    press('Tab', { shiftKey: true });
    expect(label()).toBe('Write');
    (document.activeElement as HTMLElement).blur();
    press('Tab');
    expect(label()).toBe('Close practice');
    pick('Fill the gap').click();
    await vi.waitFor(() => expect($('.prc-q')).not.toBeNull());
    // From the sentence, which is no stop of its own: on to the first choice, or back to the switch.
    press('Tab');
    expect(document.activeElement).toBe(choices()[0]);
    $('.prc-q')!.focus();
    press('Tab', { shiftKey: true });
    expect(label()).toBe('Write');
    press('1');
    for (let i = 0; i < 9; i++) { press('Tab'); expect(inside()).toBe(true); }
  });

  it('dims the page behind it in every theme, as the other dialogs do', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'src', 'styles', 'practice.css'), 'utf8');
    expect(/\.prc-overlay\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/background:\s*var\(--scrim\)/);
  });

  it('shows no key hints on a screen with no keyboard', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'src', 'styles', 'practice.css'), 'utf8');
    expect(css).toMatch(/@media \(hover: none\) and \(pointer: coarse\) \{\s*\.prc-card \.kbd \{ display: none; \}\s*\}/);
  });
});
