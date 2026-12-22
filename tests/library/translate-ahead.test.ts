import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Translator, TranslatorId } from '../../src/types';
import { forgetTranslations, savedAmong, savedTranslation, translationKey } from '../../src/core/savedTranslations';
import { aDayCovers, groupUnits, spans, translateAhead, unitOf, type AheadProgress, type Unit } from '../../src/ui/library/translateAhead';

const key = (text: string) => translationKey('zh', 'en', text);
const unit = (text: string): Unit => unitOf(text, key);
const units = (n: number, size = 20) => Array.from({ length: n }, (_, i) => unit(`${i}`.padStart(size, '字')));
/** Answers each numbered line (or a whole text) with "T:" and its text. */
const good = (text: string) => (/^1[.．、)]/.test(text) ? text.split('\n').filter(Boolean).map((l) => l.replace(/^(\d+)([.．、)])\s*/, '$1$2 T:')).join('\n') : `T:${text}`);
const translator = (id: TranslatorId, answer: (text: string, n: number) => string | Promise<string>, availability: () => 'yes' | 'no' = () => 'yes') => {
  const sent: string[] = [];
  const t = { id, label: id, availability: async () => availability(), translate: async (req: { text: string }) => { sent.push(req.text); return answer(req.text, sent.length); } } as unknown as Translator;
  return { t, sent };
};
const run = async (todo: Unit[], t: Translator, signal = new AbortController().signal, more: { waits?: number[]; to?: string } = {}) => {
  const seen: AheadProgress[] = [];
  const end = await translateAhead(todo, t, { bookId: 'b', to: 'en', signal, onProgress: (p) => seen.push(p), waits: [1, 1, 1, 1], ...more });
  return { end, seen };
};
/** What a translator throws when no answer came, or when it was too busy for one (translate/account.ts). */
const lost = () => Object.assign(new Error('Load failed.'), { wait: 'silent' });
const busy = () => Object.assign(new Error('Too busy.'), { wait: 'busy' });
/** An event that jsdom would fire on window: here there is no window, and the job listens to what globalThis has. */
const events = new EventTarget();

beforeEach(() => forgetTranslations('zh'));

describe('translating ahead', () => {
  it('sends short paragraphs together and keeps each under its own key, with its book', async () => {
    const todo = units(30);
    const { t, sent } = translator('account', good);
    const { end } = await run(todo, t);
    expect(end).toMatchObject({ state: 'done', done: 30, total: 30, missed: 0 });
    expect(sent.length).toBeLessThan(6);
    for (const s of sent) expect(s.length).toBeLessThanOrEqual(600);
    for (const u of todo) expect(await savedTranslation(u.key)).toMatchObject({ text: `T:${u.text}`, by: 'account', book: 'b' });
  });
  it('asks one by one when an answer did not keep the paragraphs apart', async () => {
    const todo = units(4);
    const { t, sent } = translator('account', (text) => (text.includes('\n') ? 'One long answer.' : `T:${text}`));
    const { end } = await run(todo, t);
    expect(end).toMatchObject({ state: 'done', done: 4 });
    // The run, then each paragraph (a single sentence, so already whole).
    expect(sent.length).toBe(5);
    expect((await savedTranslation(todo[2].key))!.text).toBe(`T:${todo[2].text}`);
  });
  it('keeps each sentence of a paragraph too, so a tapped one has its own translation', async () => {
    const u = unit('天黑了。“我们回家吧！”他说……他走了。');
    expect(u.sentences.map((s) => s.sent)).toEqual(['天黑了。', '“我们回家吧！”', '他说……他走了。']);
    const { t, sent } = translator('account', good);
    expect((await run([u, unit('第二段。')], t)).end).toMatchObject({ done: 2, total: 2 });
    expect(sent).toEqual(['1. 天黑了。\n2. “我们回家吧！”\n3. 他说……他走了。\n4. 第二段。']);
    expect((await savedTranslation(key('“我们回家吧！”')))!.text).toBe('T:“我们回家吧！”');
    expect((await savedTranslation(u.key))!.text).toBe('T:天黑了。 T:“我们回家吧！” T:他说……他走了。');
  });
  it('asks for a paragraph whole when its sentences came back run together', async () => {
    const u = unit('天黑了。我们回家吧！');
    const { t, sent } = translator('claude', (text) => (/^1\./.test(text) ? 'It got dark, so let us go home.' : 'Dark. Home.'));
    expect((await run([u], t)).end).toMatchObject({ state: 'done', done: 1 });
    expect(sent).toHaveLength(2);
    expect((await savedTranslation(u.key))!.text).toBe('Dark. Home.');
    expect(await savedTranslation(key('天黑了。'))).toBeNull();
  });
  it('splits a paragraph longer than a request between its sentences', async () => {
    const u = unit(Array.from({ length: 12 }, (_, i) => `${'走'.repeat(80 + i)}。`).join(''));
    const { t, sent } = translator('account', good);
    expect((await run([u], t)).end).toMatchObject({ state: 'done', done: 1 });
    expect(sent.length).toBeGreaterThan(2);
    for (const s of sent) expect(s.length).toBeLessThanOrEqual(600);
    expect((await savedAmong(u.sentences.map((s) => s.key))).size).toBe(12);
  });
  it('stops when the translator has nothing left for the day, says why, and keeps what was done', async () => {
    const todo = units(12, 300);
    let left = true;
    const { t } = translator('account', (text, n) => { if (n > 4) { left = false; throw new Error('Used up for today.'); } return good(text); }, () => (left ? 'yes' : 'no'));
    const { end } = await run(todo, t);
    expect(end).toMatchObject({ state: 'failed', done: 4, reason: 'Used up for today.' });
    expect((await savedAmong(todo.map((u) => u.key))).size).toBe(4);
  });
  it('passes over one odd paragraph, but gives up after three failures in a row', async () => {
    const todo = units(6, 300);
    const odd = translator('local', (text) => { if (text === todo[2].text) throw new Error('No.'); return good(text); });
    expect((await run(todo, odd.t)).end).toMatchObject({ state: 'done', done: 5, missed: 1 });
    const none = translator('local', () => { throw new Error('No.'); });
    expect((await run(units(9, 301), none.t)).end).toMatchObject({ state: 'failed', done: 0, reason: 'No.' });
    expect(none.sent.length).toBe(3);
  });
  it('never gets stuck at a place: an odd paragraph is passed over wherever it is, and counted once', async () => {
    const todo = Array.from({ length: 12 }, (_, i) => unit(`第${i}个人走了很远的路。他说天黑了。我们回家去吧。`));
    for (const id of ['local', 'account', 'claude'] as const) {
      for (const bad of todo) {
        await forgetTranslations('zh');
        const { t } = translator(id, (text) => { if (text.includes(bad.sentences[0].sent)) throw new Error('No.'); return good(text); });
        expect((await run(todo, t)).end, `${id}, ${bad.text}`).toMatchObject({ state: 'done', done: 11, missed: 1 });
      }
    }
  });
  it('never keeps an answer cut off at the limit', async () => {
    const todo = [unit('他走了很远很远的路。')];
    const { end } = await run(todo, translator('account', () => 'He walked …').t);
    expect(end).toMatchObject({ done: 0, missed: 1 });
    expect(await savedTranslation(todo[0].key)).toBeNull();
  });
  it('stops at once when asked', async () => {
    const ctl = new AbortController();
    const { t, sent } = translator('local', (text, n) => { if (n === 2) ctl.abort(); return good(text); });
    const { end } = await run(units(9, 300), t, ctl.signal);
    expect(end.state).toBe('stopped');
    expect(sent.length).toBe(2);
  });
});

describe('when no answer comes', () => {
  beforeEach(() => {
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
    vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('waits, says so, and asks for the same again, so a dropped connection costs nothing', async () => {
    for (const id of ['account', 'claude', 'local'] as const) {
      await forgetTranslations('zh');
      const todo = units(40, 100);
      // Everything that is out at one moment is lost, twice over; later one alone is.
      const { t } = translator(id, (text, n) => { if ((n >= 3 && n <= 6) || n === 9) throw lost(); return good(text); });
      const { end, seen } = await run(todo, t);
      expect(end, id).toMatchObject({ state: 'done', done: 40, missed: 0, waiting: false });
      expect(seen.some((p) => p.waiting && p.state === 'running'), id).toBe(true);
    }
  });
  it('ends when nothing answers for all of the waits, with the reason, and what was done is kept', async () => {
    const todo = units(12, 300);
    const { t, sent } = translator('local', (text, n) => { if (n > 4) throw lost(); return good(text); });
    const { end } = await run(todo, t);
    expect(end).toMatchObject({ state: 'failed', done: 4, missed: 0, reason: 'Load failed.' });
    // The fifth, and once more after each of the four waits.
    expect(sent.length).toBe(4 + 5);
  });
  it('passes over a text the translator is always too busy for, and ends when it is too busy for all of them', async () => {
    const todo = units(6, 300);
    const one = translator('local', (text) => { if (text === todo[2].text) throw busy(); return good(text); });
    expect((await run(todo, one.t)).end).toMatchObject({ state: 'done', done: 5, missed: 1 });
    // A request that never gets through while the others do is about its text too.
    await forgetTranslations('zh');
    const slow = translator('account', (text) => { if (text === todo[2].text) throw lost(); return good(text); });
    expect((await run(todo, slow.t)).end).toMatchObject({ state: 'done', done: 5, missed: 1 });
    expect((await run(units(9, 301), translator('account', () => { throw busy(); }).t)).end).toMatchObject({ state: 'failed', done: 0, reason: 'Too busy.' });
  });
  it('does not wait when the translator has said that it is over', async () => {
    const { t, sent } = translator('account', () => { throw Object.assign(new Error('Used up.'), { final: true }); });
    expect((await run(units(9, 300), t, undefined, { waits: [60_000] })).end).toMatchObject({ state: 'failed', reason: 'Used up.' });
    expect(sent.length).toBeLessThanOrEqual(2);
  });
  /** A job that is waiting for a long time after its second request was lost. */
  const waiting = async (signal?: AbortSignal) => {
    let up = true;
    const { t } = translator('local', (text, n) => { if (n === 2) up = false; if (!up) throw lost(); return good(text); });
    let onWait = () => {};
    const waits = new Promise<void>((resolve) => { onWait = resolve; });
    const end = translateAhead(units(4, 300), t, { bookId: 'b', to: 'en', signal: signal ?? new AbortController().signal, waits: [60_000], onProgress: (p) => { if (p.waiting) onWait(); } });
    await waits;
    return { end, back: () => { up = true; } };
  };
  it('goes on at once when the device is online again, or the page is looked at again', async () => {
    const first = await waiting();
    first.back();
    events.dispatchEvent(new Event('online'));
    expect(await first.end).toMatchObject({ state: 'done', done: 4 });
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    vi.stubGlobal('document', page);
    const second = await waiting();
    second.back();
    page.dispatchEvent(new Event('visibilitychange'));
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(await second.end).toMatchObject({ state: 'done', done: 4 });
  });
  it('Stop ends a wait at once', async () => {
    const ctl = new AbortController();
    const job = await waiting(ctl.signal);
    ctl.abort();
    expect(await job.end).toMatchObject({ state: 'stopped', done: 1, waiting: false });
  });
});

describe('what the checks could not confirm', () => {
  it('is said of the sentence it is about and its paragraph only, and found though the lines are numbered', async () => {
    const todo = [unit('他走了。天黑了。他拿出三斗米和二尺布给了我们。'), unit('她来了。')];
    const { t } = translator('account', () => '1. He left.\n2. It got dark.\n3. He took out some rice and some cloth and gave them to us.\n4. She came.');
    expect((await run(todo, t)).end).toMatchObject({ done: 2 });
    const note = async (k: string) => (await savedTranslation(k))!.unverified;
    expect(await note(todo[0].sentences[2].key)).toBe('a number may be missing');
    expect(await note(todo[0].key)).toBe('a number may be missing');
    expect(await note(todo[0].sentences[0].key)).toBeUndefined();
    expect(await note(todo[0].sentences[1].key)).toBeUndefined();
    expect(await note(todo[1].key)).toBeUndefined();
  });
  it('is not taken from the request, whose note may be about anything in it, nor looked for in Claude’s answers', async () => {
    const u = unit('他买了三斤米。');
    const t = { id: 'account', label: 'Qwen', availability: async () => 'yes', translate: async (_r: unknown, o: { onNote?(n: object): void }) => { o.onNote?.({ kind: 'unverified', detail: 'a number may be missing' }); return 'He bought three jin of rice.'; } } as unknown as Translator;
    await run([u], t);
    expect((await savedTranslation(u.key))!.unverified).toBeUndefined();
    await run([u], translator('claude', () => 'He bought rice.').t);
    expect((await savedTranslation(u.key))!.unverified).toBeUndefined();
  });
  it('a couplet that came back on two lines is kept whole', async () => {
    const todo = [unit('床前明月光，疑是地上霜。'), unit('举头望明月，低头思故乡。')];
    await run(todo, translator('claude', () => '1. Bright moonlight before my bed,\nI took it for frost on the ground.\n2. I raise my head to the bright moon,\nand bow it, thinking of home.').t);
    expect((await savedTranslation(todo[0].key))!.text).toBe('Bright moonlight before my bed,\nI took it for frost on the ground.');
  });
  it('an answer that trails off where the source does is a whole one', async () => {
    const todo = [unit('天黑了。'), unit('他走了……')];
    const { t, sent } = translator('account', () => '1. Es wurde dunkel.\n2. Er ging …');
    expect((await run(todo, t, undefined, { to: 'de' })).end).toMatchObject({ done: 2, missed: 0 });
    expect(sent).toHaveLength(1);
    expect((await savedTranslation(todo[1].key))!.text).toBe('Er ging …');
  });
});

describe('the pieces', () => {
  it('says about how many paragraphs a day’s free allowance covers, and nothing when it covers them all', () => {
    expect(aDayCovers(units(400, 100), false)).toBe(170);
    expect(aDayCovers(units(400, 100), true)).toBeNull();
    expect(aDayCovers(units(170, 100), false)).toBeNull();
    expect(aDayCovers([unit('长'.repeat(20_000)), unit('短')], false)).toBe(1);
  });
  it('never groups for a translator that takes one text at a time', () => {
    expect(groupUnits(units(5), 0).map((g) => g.length)).toEqual([1, 1, 1, 1, 1]);
    expect(groupUnits(units(5), 420).flat()).toHaveLength(5);
  });
  it('offers no more chapters than the book has left', () => {
    expect(spans(8, 0).map((s) => s.count)).toEqual([1, 3, 5, 8]);
    expect(spans(8, 6).map((s) => s.count)).toEqual([1, 2]);
    expect(spans(1, 0)).toEqual([{ count: 1, label: 'The whole book' }]);
    expect(spans(8, 7)).toEqual([{ count: 1, label: 'To the end of the book' }]);
  });
});
