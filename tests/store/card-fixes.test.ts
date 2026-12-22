// @vitest-environment jsdom
// Saved words that took a wrong meaning from the dictionary of their day (药 "leaf of the iris") are corrected when the store
// opens (store/cardFixes.ts): the card becomes the one saved today, with its schedule and sentence, and a card that was right
// in its own sentence stays. So are the words that were only looked up, which Practice asks. The correction is each device's own: sync neither sends it nor lets it undo a change made
// elsewhere. The merge is the real one (scripts/sync-bridge.ts), in process.
import 'fake-indexeddb/auto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createSyncer, type Syncer } from '../../src/core/sync';
import { openStore } from '../../src/store';
import { correctedCard, correctedLookup } from '../../src/store/cardFixes';
import { vocabItemFor } from '../../src/ui/popup/saveWord';
import { setLangForTests } from '../../src/lang/active';
import type { LookupRow, SrsState, VocabItem } from '../../src/types';
import { createSyncStore } from '../../scripts/sync-bridge';
import { loadTestDictionary } from '../helpers/data';

const dirs: string[] = [];
const syncers: Syncer[] = [];
afterEach(() => { for (const s of syncers.splice(0)) void s.stop(); setLangForTests(null); localStorage.clear(); });
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const SRS: SrsState = { due: 5000, interval: 3, ease: 2.5, reps: 2, lapses: 0, last: 1500 };
/** A card as the app saved it before the fix. */
const card = (simp: string, trad: string, pinyin: string, gloss: string, sentence?: string): VocabItem =>
  ({ id: simp, simp, trad, pinyin, gloss, addedAt: 1000, srs: { ...SRS }, ...(sentence ? { context: { sentence, bookId: 'b1', bookTitle: 'A book' } } : {}) });

const WRONG: [string, string, string, string][] = [
  ['药', '葯', 'yao4', 'leaf of the iris'],
  ['云', '云', 'yun2', '(classical) to say'],
  ['愿', '愿', 'yuan4', 'honest and prudent'],
  ['证', '証', 'zheng4', 'to admonish'],
  ['录', '彔', 'lu4', 'to carve wood'],
  ['钟', '鍾', 'zhong1', "handleless cup; goblet; (bound form) to concentrate (one's affection etc)"],
  ['咸', '咸', 'xian2', 'all; everyone; each'],
  ['坝', '垻', 'ba4', '(used in place names) plain; flatland; (dialect) sandbar; shoal'],
  ['台', '台', 'tai2', '(classical) you (in letters)'],
  ['丑', '丑', 'chou3', 'clown; 2nd earthly branch: 1-3 a.m., 12th solar month (6th January to 3rd February), year of the Ox; ancient Chinese co…'],
  ['余', '余', 'yu2', '(literary) I; me'],
  ['辟', '辟', 'pi4', 'penal law'],
  ['拟', '儗', 'ni3', 'doubtful; suspicious; to emulate'],
  ['筑', '筑', 'zhu4', 'five-string lute'],
  ['帘', '帘', 'lian2', 'flag used as a shop sign'],
  ['尸', '尸', 'shi1', '(literary) person representing the deceased (during burial ceremonies); (literary) to put a corpse on display (after ex…'],
  ['松散', '鬆散', 'song1 san5', 'to relax; loose; not consolidated'],
];

describe('the card a wrong meaning becomes', () => {
  it.each(WRONG)('%s: the one saved today, with its schedule', async (simp, trad, pinyin, gloss) => {
    const old = card(simp, trad, pinyin, gloss);
    const fixed = correctedCard(old)!;
    const today = vocabItemFor(await loadTestDictionary(), { word: simp, syllables: fixed.pinyin.split(' '), now: 1 });
    expect({ trad: fixed.trad, gloss: fixed.gloss, pinyin: fixed.pinyin }).toEqual({ trad: today.trad, gloss: today.gloss, pinyin: today.pinyin });
    expect(fixed).toMatchObject({ id: old.id, simp, addedAt: old.addedAt, srs: old.srs });
    expect(correctedCard(fixed)).toBeNull(); // once
  });

  it.each([
    ['云', '云', 'yun2', '(classical) to say', '子云：「学而时习之。」'],
    ['余', '余', 'yu2', '(literary) I; me', '余乃归家。'],
    ['咸', '咸', 'xian2', 'all; everyone; each', '众人咸知其事。'],
    ['钟', '鍾', 'zhong1', 'handleless cup; goblet', '他吃了两钟酒。'],
    ['钟', '鍾', 'zhong1', 'handleless cup; goblet', '他吃了兩鍾酒。'], // a page that wrote the character itself
    ['松散', '鬆散', 'song1 san5', 'to relax; loose; not consolidated', '你也该松散些。'],
  ])('%s (%s) stays when its sentence says the old meaning was right', (simp, trad, pinyin, gloss, sentence) => {
    expect(correctedCard(card(simp, trad, pinyin, gloss, sentence))).toBeNull();
  });

  it('is decided at the word that was tapped, and leaves the reader\'s other meanings alone', () => {
    const sentence = '子云：「天上有云。」';
    const at = (n: number) => ({ ...card('云', '云', 'yun2', '(classical) to say', sentence), context: { sentence, at: n } });
    expect(correctedCard(at(1))).toBeNull();
    expect(correctedCard(at(7))?.gloss).toBe('cloud');
    expect(correctedCard(card('药', '藥', 'yao4', 'medicine; drug'))).toBeNull();
    expect(correctedCard(card('云', '云', 'yun2', 'a name in this book'))).toBeNull();
    expect(correctedCard(card('学生', '學生', 'xue2 sheng5', 'student'))).toBeNull();
  });
});

describe('opening the store', () => {
  it('corrects the saved words of the Chinese library, and no other library\'s', async () => {
    for (const [lang, want] of [['zh', '藥'], ['ja', '葯']] as const) {
      setLangForTests(lang);
      const name = `fix-${lang}-${Math.random()}`;
      await (await openStore(name)).vocab.put(card('药', '葯', 'yao4', 'leaf of the iris', '他每天吃药。'));
      const store = await openStore(name);
      expect(await store.vocab.get('药')).toMatchObject({ trad: want, srs: SRS, context: { sentence: '他每天吃药。', bookId: 'b1' } });
      expect(store.vocab.has(want)).toBe(true);
    }
  });

  it('waits for a sync to complete the row of a word synced long ago, so the correction is never sent as a change', async () => {
    const name = `fix-row-${Math.random()}`;
    const store = await openStore(name);
    await store.vocab.put(card('药', '葯', 'yao4', 'leaf of the iris'));
    await store.sync.write([{ key: 'v:药', at: 1, sig: 'x' }]);
    const again = await openStore(name);
    expect((await again.vocab.get('药'))!.trad).toBe('葯');
    expect(again.vocab.has('药')).toBe(true);
  });

  it('does not send the correction, and takes a review or a deletion made meanwhile on another device', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dushu-cards-'));
    dirs.push(dir);
    const server = createSyncStore({ dir });
    const sent: string[][] = [];
    const sync = (store: Awaited<ReturnType<typeof openStore>>) => {
      const s = createSyncer(store, { everyMs: 0, send: (body) => {
        const req = JSON.parse(body);
        sent.push(req.changes.map((c: { key: string }) => c.key).filter((k: string) => k.startsWith('v:')));
        return Promise.resolve(new Response(JSON.stringify(server.exchange(req)), { status: 200 }));
      } });
      syncers.push(s);
      return s;
    };
    const [nameA, nameB] = [`a-${Math.random()}`, `b-${Math.random()}`];
    const a = await openStore(nameA);
    const b = await openStore(nameB);
    for (const [simp, trad, pinyin, gloss] of WRONG.slice(0, 4)) await a.vocab.put(card(simp, trad, pinyin, gloss, `这里有${simp}。`));
    const syncA = sync(a);
    const syncB = sync(b);
    await syncA.run(); await syncB.run(); await syncA.run();
    expect((await b.vocab.get('药'))!.trad).toBe('葯');

    // The other device reviews one word and removes another; this one is then opened with the corrected dictionary.
    await b.vocab.review('药', 3, Date.now());
    await b.vocab.remove('愿');
    await syncB.run();
    const reviewed = (await b.vocab.get('药'))!.srs;
    void syncA.stop();
    const again = await openStore(nameA);
    expect((await again.vocab.list()).map((v) => v.trad).sort()).toEqual(['藥', '證', '雲', '願'].sort());
    sent.length = 0;
    await sync(again).run();
    expect(sent.flat()).toEqual([]);
    expect((await again.vocab.get('药'))!.srs).toEqual(reviewed);
    expect(await again.vocab.get('愿')).toBeUndefined();
    expect((await again.vocab.get('云'))!.gloss).toBe('cloud');
    // The reviewed word came back as the other device still has it; the next opening corrects it, and nothing is sent then either.
    const third = await openStore(nameA);
    expect(await third.vocab.get('药')).toMatchObject({ trad: '藥', srs: reviewed });
    await sync(third).run();
    expect(sent.flat()).toEqual([]);
  });
});

describe('a looked-up word', () => {
  const DAY = '2026-12-01';
  const looked = (id: string, word: string, pinyin: string, gloss: string, sentence?: string, day = DAY): LookupRow =>
    ({ day, id, word, pinyin, gloss, count: 2, first: 1000, last: 2000, ...(sentence ? { context: { sentence, bookId: 'b1', bookTitle: 'A book' } } : {}) });

  it.each(WRONG)('%s becomes the one kept today, with its day and count', async (simp, _trad, pinyin, gloss) => {
    const old = looked(simp, simp, pinyin, gloss, `这里有${simp}。`);
    const fixed = correctedLookup(old)!;
    const today = vocabItemFor(await loadTestDictionary(), { word: simp, syllables: fixed.pinyin.split(' '), now: 1 });
    expect(fixed).toEqual({ ...old, gloss: today.gloss, pinyin: today.pinyin });
    expect(correctedLookup(fixed)).toBeNull();
  });

  it('stays when the page wrote the rarer character, or its sentence says the old meaning was right', () => {
    expect(correctedLookup(looked('钟', '鍾', 'zhong1', 'handleless cup; goblet'))).toBeNull();
    expect(correctedLookup(looked('钟', '鍾', 'zhong1', 'handleless cup; goblet', '他吃了兩鍾酒。'))).toBeNull();
    expect(correctedLookup(looked('钟', '鐘', 'zhong1', 'handleless cup; goblet', '他聽見鐘聲。'))?.gloss).toMatch(/^clock/);
    expect(correctedLookup(looked('云', '云', 'yun2', '(classical) to say', '子云：「学而时习之。」'))).toBeNull();
    expect(correctedLookup(looked('药', '药', 'yao4', 'medicine; drug', '他每天吃药。'))).toBeNull();
  });

  /** Two devices on one Mac: what each sends of its looked-up words. */
  const devices = () => {
    const dir = mkdtempSync(join(tmpdir(), 'dushu-lookups-'));
    dirs.push(dir);
    const server = createSyncStore({ dir });
    const sent: string[] = [];
    return { sent, sync: (store: Awaited<ReturnType<typeof openStore>>) => {
      const s = createSyncer(store, { everyMs: 0, send: (body) => {
        const req = JSON.parse(body);
        sent.push(...req.changes.map((c: { key: string }) => c.key).filter((k: string) => /^l:\d/.test(k)));
        return Promise.resolve(new Response(JSON.stringify(server.exchange(req)), { status: 200 }));
      } });
      syncers.push(s);
      return s;
    } };
  };
  const put = (store: Awaited<ReturnType<typeof openStore>>, r: LookupRow, at = r.last) => store.lookups.log({ ...r }, at);
  const glosses = async (store: Awaited<ReturnType<typeof openStore>>) => Object.fromEntries((await store.lookups.list()).map((r) => [r.id, r.gloss]));

  it('is corrected in the Chinese library only, without a word to the other devices, and stays deleted when one deleted it', async () => {
    const { sent, sync } = devices();
    const [nameA, nameB] = [`la-${Math.random()}`, `lb-${Math.random()}`];
    const a = await openStore(nameA);
    const b = await openStore(nameB);
    for (const [simp, , pinyin, gloss] of WRONG.slice(0, 3)) await put(a, looked(simp, simp, pinyin, gloss, `这里有${simp}。`));
    await put(a, looked('证', '证', 'zheng4', 'to admonish')); // no sentence, so no book either
    const syncA = sync(a);
    const syncB = sync(b);
    await syncA.run(); await syncB.run(); await syncA.run();
    expect(await glosses(b)).toMatchObject({ 药: 'leaf of the iris', 证: 'to admonish' });
    await b.lookups.remove(DAY, '愿');
    await syncB.run();
    void syncA.stop();

    setLangForTests('ja');
    expect(await glosses(await openStore(nameA))).toMatchObject({ 药: 'leaf of the iris' });
    setLangForTests(null);
    const again = await openStore(nameA);
    expect(Object.keys(await glosses(again)).sort()).toEqual(['云', '愿', '药', '证'].sort());
    expect(await glosses(again)).toMatchObject({ 药: expect.stringMatching(/^medicine/), 云: 'cloud', 证: expect.stringMatching(/^certificate/) });
    sent.length = 0;
    await sync(again).run();
    expect(sent).toEqual([]);
    expect(Object.keys(await glosses(again)).sort()).toEqual(['云', '药', '证'].sort());
    await syncB.run(); await sync(again).run();
    expect(sent).toEqual([]);
    expect((await glosses(b))['愿']).toBeUndefined();
  });

  it('is sent, corrected, when it was waiting to be sent, and one looked up again elsewhere that day comes to rest', async () => {
    const { sent, sync } = devices();
    const [nameA, nameB] = [`ma-${Math.random()}`, `mb-${Math.random()}`];
    const b = await openStore(nameB);
    const syncB = sync(b);
    // Kept offline here, with no row in sync yet.
    await put(await openStore(nameA), looked('药', '药', 'yao4', 'leaf of the iris', '他每天吃药。'));
    const a = await openStore(nameA);
    const syncA = sync(a);
    await syncA.run(); await syncB.run();
    expect(sent).toEqual([`l:${DAY}:药`]);
    expect((await glosses(b))['药']).toMatch(/^medicine/);

    // A device from before the fix looks it up again: its copy is the later one, so it is taken as it is, and corrected here on
    // the next opening. Nothing goes back and forth.
    await put(b, looked('药', '药', 'yao4', 'leaf of the iris', '他每天吃药。'), 3000);
    await syncB.run(); await syncA.run();
    expect((await glosses(a))['药']).toBe('leaf of the iris');
    void syncA.stop();
    const again = await openStore(nameA);
    sent.length = 0;
    for (let i = 0; i < 3; i++) { await sync(again).run(); await syncB.run(); }
    expect(sent).toEqual([]);
    expect((await again.lookups.list())[0]).toMatchObject({ gloss: expect.stringMatching(/^medicine/), count: 2, last: 3000 });
  });

  it('comes to rest when the hub’s copy is new and everything goes to it again', async () => {
    const [nameA, nameB] = [`ra-${Math.random()}`, `rb-${Math.random()}`];
    const rows = WRONG.map(([simp, , pinyin, gloss]) => looked(simp, simp, pinyin, gloss, `这里有${simp}。`));
    const first = devices();
    for (const name of [nameA, nameB]) {
      const s = await openStore(name);
      if (name === nameA) for (const r of rows) await put(s, r);
      const syncer = first.sync(s);
      await syncer.run();
      void syncer.stop();
    }
    const a = await openStore(nameA); // corrected
    setLangForTests('ja'); // stands for a version from before the fix: nothing is corrected as it opens
    const b = await openStore(nameB);
    setLangForTests(null);
    const { sent, sync } = devices();
    const [syncA, syncB] = [sync(a), sync(b)];
    for (let i = 0; i < 3; i++) { await syncA.run(); await syncB.run(); }
    sent.length = 0;
    for (let i = 0; i < 3; i++) { await syncA.run(); await syncB.run(); }
    expect(sent).toEqual([]);
    expect(await glosses(a)).toEqual(await glosses(b));
  });
});
