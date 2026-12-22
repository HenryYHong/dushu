// @vitest-environment jsdom
// "Listen" and "Write" in the Practice window (ui/vocab/practice.ts).
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, LookupRow } from '../../src/types';
import { makeCtx, stubBrowser } from '../reader/helpers';

const said: string[] = [];
const voice = vi.hoisted(() => ({ list: [{ name: 'Tingting' }] as unknown[] }));
vi.mock('../../src/speech/tts', async (real) => ({
  ...(await real<typeof import('../../src/speech/tts')>()),
  canSpeak: () => true, listChineseVoices: async () => voice.list, listVoicesFor: async () => voice.list, stopSpeaking: () => {},
  speak: async (w: string) => { said.push(w); return true; },
}));
/** Stands in for hanzi-writer: a test writes a character by calling what the quiz was given. */
interface Quiz { char: string; onMistake: (s: { mistakesOnStroke: number }) => void; onComplete: () => void }
const quizzes = vi.hoisted(() => ({ list: [] as Quiz[], shown: 0 }));
vi.mock('hanzi-writer', () => ({ default: { create: (_el: HTMLElement, char: string) => ({
  quiz: (o: Omit<Quiz, 'char'>) => { quizzes.list.push({ char, ...o }); },
  cancelQuiz: () => {}, hideCharacter: () => {}, animateCharacter: async () => { quizzes.shown++; },
}) } }));

const { openPractice } = await import('../../src/ui/vocab/practice');

const row = (id: string, pinyin: string, gloss: string, sentence = ''): LookupRow =>
  ({ day: '2026-12-01', id, word: id, pinyin, gloss, count: 1, first: 1, last: 1, ...(sentence ? { context: { sentence } } : {}) });
const WORDS = [
  row('学习', 'xue2 xi2', 'to learn; to study', '他每天在图书馆学习。'),
  row('工作', 'gong1 zuo4', 'to work; job', '她在北京工作。'),
  row('休息', 'xiu1 xi5', 'to rest', '我们休息一下吧。'),
  row('参观', 'can1 guan1', 'to visit', '明天去参观博物馆。'),
];
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
const $$ = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const press = (key: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const modeNames = () => $$('.prc-modes button').filter((b) => !b.hidden).map((b) => b.textContent);
const open = async (ctx: AppContext, mode: string, words: LookupRow[], up: string) => {
  localStorage.setItem('dushu.practice.mode', mode);
  openPractice(ctx, words, 'Today');
  await vi.waitFor(() => expect($(up)).not.toBeNull());
};
let missing: Set<string>;
/** Characters whose strokes never answer (Wi-Fi with no internet). */
let hanging: Set<string>;

beforeAll(() => stubBrowser());
beforeEach(() => {
  localStorage.clear();
  said.length = 0;
  voice.list = [{ name: 'Tingting' }];
  quizzes.list.length = 0;
  quizzes.shown = 0;
  missing = new Set();
  hanging = new Set();
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const ch = /hanzi-writer-data@[^/]+\/(.+)\.json$/.exec(String(url))?.[1];
    if (!ch) return real(url, init);
    if (hanging.has(decodeURIComponent(ch))) return new Promise((_r, no) => { init!.signal!.addEventListener('abort', () => no(new DOMException('', 'AbortError'))); });
    if (missing.has(decodeURIComponent(ch))) throw new TypeError('Failed to fetch');
    return new Response('{"strokes":[],"medians":[]}');
  });
});
afterEach(() => { $('.prc-close')?.click(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

describe('Listen', () => {
  it('says the word without showing it, and asks for its meaning', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'listen', WORDS, '.prc-hear-btn');
    await vi.waitFor(() => expect(said).toHaveLength(1));
    const w = WORDS.find((x) => x.id === said[0])!;
    expect($('.prc-body')!.textContent).not.toContain(w.id);
    expect($('.prc-body')!.textContent).not.toContain(w.gloss);
    const choices = $$('.prc-choice');
    expect(choices.map((b) => b.lastElementChild!.textContent).sort()).toEqual(WORDS.map((x) => x.gloss).sort());
    // Again, by the button and by P.
    $('.prc-hear-btn')!.click();
    press('p');
    expect(said).toEqual([w.id, w.id, w.id]);
    choices.find((b) => b.lastElementChild!.textContent === w.gloss)!.click();
    expect($('.prc-verdict')!.textContent).toBe('Right');
    expect($('.prc-word')!.textContent).toBe(w.id);
    expect($('.prc-ctx')!.textContent).toContain(w.id);
    press('Enter');
    expect($('.prc-progress')!.textContent).toBe('2 of 4');
    await vi.waitFor(() => expect(said).toHaveLength(4));
    expect(said[3]).not.toBe(w.id);
  });

  it('a wrong meaning names the word, which comes back in the run', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'listen', WORDS, '.prc-hear-btn');
    await vi.waitFor(() => expect(said).toHaveLength(1));
    const w = WORDS.find((x) => x.id === said[0])!;
    $$('.prc-choice').find((b) => b.lastElementChild!.textContent !== w.gloss)!.click();
    expect($('.prc-verdict')!.textContent).toBe(`Not quite. It’s ${w.id}.`);
    press('Enter');
    expect($('.prc-progress')!.textContent).toBe('1 of 4');
  });

  it('says so when the device has no voice', async () => {
    voice.list = [];
    const { ctx } = await makeCtx();
    localStorage.setItem('dushu.practice.mode', 'listen');
    openPractice(ctx, WORDS, 'Today');
    await vi.waitFor(() => expect($('.prc-body')!.textContent).toMatch(/^No Chinese voice is available/));
    expect(said).toEqual([]);
    // The question it could not ask is not answered by a key.
    press('1');
    expect($('.prc-verdict')).toBeNull();
    $$('.prc-modes button')[0].click();
    expect($('.prc-show')).not.toBeNull();
  });
});

describe('the end of a run', () => {
  it('saves the missed words to the flashcards together, and only those', async () => {
    const { ctx } = await makeCtx();
    openPractice(ctx, WORDS, 'Today');
    const wrong = new Set<string>();
    // The first two come back once; the rest are known.
    while ($('.prc-show')) {
      $('.prc-show')!.click();
      const w = $('.prc-word')!.textContent!;
      const miss = wrong.size < 2 && !wrong.has(w);
      if (miss) wrong.add(w);
      press(miss ? '1' : '2');
    }
    const button = $<HTMLButtonElement>('.prc-save-missed')!;
    expect(button.textContent).toBe('Save the 2 missed words to flashcards');
    button.click();
    await vi.waitFor(() => expect(button.textContent).toBe('In your flashcards'));
    expect(button.disabled).toBe(true);
    const saved = await ctx.store.vocab.list();
    expect(new Set(saved.map((v) => v.id))).toEqual(wrong);
    expect(saved.every((v) => !!v.context?.sentence && !!v.gloss)).toBe(true);
  });

  it('offers nothing to save when none was missed', async () => {
    const { ctx } = await makeCtx();
    openPractice(ctx, WORDS.slice(0, 2), 'Today');
    while ($('.prc-show')) { $('.prc-show')!.click(); press('2'); }
    expect($('.prc-end')).not.toBeNull();
    expect($('.prc-save-missed')).toBeNull();
  });
});

describe('Write', () => {
  const openWrite = async (ctx: AppContext, words: LookupRow[], timeout: number) => {
    localStorage.setItem('dushu.practice.mode', 'write');
    openPractice(ctx, words, 'Today');
    await vi.waitFor(() => expect($('.wr-pad')).not.toBeNull(), { timeout });
  };
  const finish = () => quizzes.list[quizzes.list.length - 1].onComplete();
  const last = () => quizzes.list[quizzes.list.length - 1];

  it('gives the reading and the meaning, and the word is written one character after another', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'write', [WORDS[0]], '.wr-pad');
    expect(modeNames()).toEqual(['Cards', 'Write']);
    expect($('.prc-gloss')!.textContent).toBe('to learn; to study');
    expect($('.prc-body')!.textContent).not.toContain('学');
    expect(last().char).toBe('学');
    finish();
    expect($$('.prc-cell').map((c) => c.textContent)).toEqual(['学', '']);
    await vi.waitFor(() => expect(last().char).toBe('习'), { timeout: 2000 });
    expect($('.prc-verdict')).toBeNull();
    // Enter does nothing before the word is written.
    press('Enter');
    expect($('.prc-progress')!.textContent).toBe('1 of 1');
    finish();
    expect($('.prc-verdict')!.textContent).toBe('Right');
    expect($('.prc-ctx')!.textContent).toContain('学习');
    press('Enter');
    expect($('.prc-end')!.textContent).toContain('All 1 on the first try.');
  });

  it('a word that needed a stroke shown comes back; a slip or two does not count', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'write', [row('水', 'shui3', 'water')], '.wr-pad');
    last().onMistake({ mistakesOnStroke: 2 });
    last().onMistake({ mistakesOnStroke: 3 });
    finish();
    expect($('.prc-verdict')!.textContent).toBe('You will see this one again.');
    $('.prc-next')!.click();
    await vi.waitFor(() => expect(quizzes.list).toHaveLength(2));
    last().onMistake({ mistakesOnStroke: 1 });
    finish();
    expect($('.prc-verdict')!.textContent).toBe('Right');
  });

  it('"Show me" draws the character, starts the square again, and counts as help', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'write', [row('水', 'shui3', 'water')], '.wr-pad');
    $('.prc-show-me')!.click();
    $('.prc-show-me')!.click();
    await vi.waitFor(() => expect(quizzes.list).toHaveLength(2), { timeout: 2000 });
    expect(quizzes.shown).toBe(1);
    finish();
    expect($('.prc-verdict')!.dataset.state).toBe('wrong');
  });

  it('"Show me" pressed between two characters is for the one to come', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'write', [WORDS[0]], '.wr-pad');
    finish();
    $('.prc-show-me')!.click();
    expect(quizzes.shown).toBe(0);
    await vi.waitFor(() => expect(quizzes.shown).toBe(1), { timeout: 2000 });
    expect(last().char).toBe('习');
    // It is asked again after it was shown, and the word counts as helped.
    await vi.waitFor(() => expect(quizzes.list).toHaveLength(3), { timeout: 2000 });
    finish();
    expect($('.prc-verdict')!.dataset.state).toBe('wrong');
  });

  it('ends with what was written when the strokes of the rest do not come', async () => {
    const { ctx } = await makeCtx();
    hanging = new Set(['木', '林']);
    await openWrite(ctx, [row('木', 'mu4', 'tree'), row('林', 'lin2', 'forest'), row('土', 'tu3', 'earth')], 9000);
    finish();
    $('.prc-next')!.click();
    // One is waited for to the end, and not the other after it.
    await vi.waitFor(() => expect($('.prc-end')).not.toBeNull(), { timeout: 12_000 });
    expect($('.prc-end')!.textContent).toBe('DoneAll 1 on the first try.2 words were left out: their strokes need the internet.');
  }, 25_000);

  it('a stroke let go outside the card does not close the window, and a tap beside it does', async () => {
    const { ctx } = await makeCtx();
    await open(ctx, 'write', [WORDS[0]], '.wr-pad');
    const overlay = $('.prc-overlay')!;
    $('.wr-pad')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    overlay.click();
    expect($('.prc-card')).not.toBeNull();
    overlay.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    overlay.click();
    expect($('.prc-card')).toBeNull();
  });

  it('passes over a word whose strokes are not on the device, and says so when there is no other', async () => {
    const { ctx } = await makeCtx();
    missing = new Set(['龘']);
    await open(ctx, 'write', [row('龘', 'da2', 'a dragon in flight'), row('火', 'huo3', 'fire')], '.wr-pad');
    // Whichever of the two came up first, only the one that can be written was asked for, and it is the whole run.
    expect(last().char).toBe('火');
    finish();
    press('Enter');
    await vi.waitFor(() => expect($('.prc-end')!.textContent).toBe('DoneAll 1 on the first try.One word was left out: its strokes need the internet.'));
    $('.prc-close')!.click();
    openPractice(ctx, [row('龘', 'da2', 'a dragon in flight')], 'Today');
    await vi.waitFor(() => expect($('.prc-body')!.textContent).toBe('Stroke order for this character needs the internet.'));
  });

  it('goes on to a word that is ready when the strokes of one never come', async () => {
    const { ctx } = await makeCtx();
    hanging = new Set(['木', '林']);
    // Whichever is drawn first, the one that can be written is there within three seconds.
    await openWrite(ctx, [row('木', 'mu4', 'tree'), row('林', 'lin2', 'forest'), row('土', 'tu3', 'earth')], 9000);
    expect(last().char).toBe('土');
    expect($('.prc-gloss')!.textContent).toBe('earth');
    expect($('.prc-progress')!.textContent).toBe('1 of 3');
  }, 12000);

  it('says it needs the internet after two words when nothing answers, not after twenty', async () => {
    const { ctx } = await makeCtx();
    const chars = ['金', '木', '林', '森', '炎', '品', '晶', '众'];
    hanging = new Set(chars);
    localStorage.setItem('dushu.practice.mode', 'write');
    openPractice(ctx, chars.map((c) => row(c, 'x1', c)), 'Today');
    await vi.waitFor(() => expect($('.prc-body')!.textContent).toBe('Stroke order for this character needs the internet.'), { timeout: 7000 });
    expect($('.prc-show-me')).toBeNull();
    $$('.prc-modes button')[0].click();
    expect($('.prc-show')).not.toBeNull();
  }, 10000);

  it('is not offered for a word with letters in it', async () => {
    const { ctx } = await makeCtx();
    openPractice(ctx, [row('卡拉OK', 'ka3 la1 O K', 'karaoke')], 'Today');
    expect($('.prc-modes')!.hidden).toBe(true);
  });
});
