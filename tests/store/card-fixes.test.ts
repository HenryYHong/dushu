// @vitest-environment jsdom
// Saved words that took a wrong meaning from the dictionary of their day (药 "leaf of the iris") are corrected when the store
// opens (store/cardFixes.ts): the card becomes the one saved today, with its schedule and sentence, and a card that was right
// in its own sentence stays. The correction is each device's own: sync neither sends it nor lets it undo a change made
// elsewhere. The merge is the real one (scripts/sync-bridge.ts), in process.
import 'fake-indexeddb/auto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createSyncer, type Syncer } from '../../src/core/sync';
import { openStore } from '../../src/store';
import { correctedCard } from '../../src/store/cardFixes';
import { vocabItemFor } from '../../src/ui/popup/saveWord';
import { setLangForTests } from '../../src/lang/active';
import type { SrsState, VocabItem } from '../../src/types';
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
