import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Translator, TranslatorId } from '../../src/types';
import { forgetTranslations, savedAmong, savedTranslation, translationKey } from '../../src/core/savedTranslations';
import { groupUnits, spans, translateAhead, unitOf, type AheadProgress, type Unit } from '../../src/ui/library/translateAhead';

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
const run = async (todo: Unit[], t: Translator, signal = new AbortController().signal) => {
  const seen: AheadProgress[] = [];
  const end = await translateAhead(todo, t, { bookId: 'b', to: 'en', signal, onProgress: (p) => seen.push(p) });
  return { end, seen };
};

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

describe('the pieces', () => {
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
