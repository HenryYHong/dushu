import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetBookTranslations, forgetTranslations, hasBookTranslations, saveTranslations, savedAmong, savedCounts, savedTranslation, translationKey, type SavedTranslation } from '../../src/core/savedTranslations';

const simp = (t: string) => t.replace(/遠/g, '远').replace(/麼/g, '么');
const row = (key: string, more: Partial<SavedTranslation> = {}): SavedTranslation => ({ key, text: 'He left.', by: 'claude', at: 1, ...more });

beforeEach(async () => { for (const l of ['zh', 'es', 'ja'] as const) await forgetTranslations(l); });

describe('the key of a text', () => {
  it('is the same in either Chinese script and whatever the spacing, and another for another language, target or text', () => {
    const k = translationKey('zh', 'en', '他走得很远。', simp);
    expect(translationKey('zh', 'en', '他走得很遠。', simp)).toBe(k);
    expect(translationKey('zh', 'en', '　他走得\n很远。 ', simp)).toBe(k);
    expect(translationKey('zh', 'es', '他走得很远。', simp)).not.toBe(k);
    expect(translationKey('ja', 'en', '他走得很远。', simp)).not.toBe(k);
    expect(translationKey('zh', 'en', '他走得很近。', simp)).not.toBe(k);
  });
  it('is the same where the simplified page writes 着 for the book’s 著, and a translation saved under the key from before is still found', async () => {
    const now = translationKey('zh', 'en', '他看著我。', simp);
    expect(translationKey('zh', 'en', '他看着我。', simp)).toBe(now);
    // Without `simplify` the text is taken as it is: the key the version before gave a text with 著 in it.
    const before = translationKey('zh', 'en', '他看著我。');
    expect(before).not.toBe(now);
    await saveTranslations([row(before)]);
    expect(await savedTranslation(now)).toMatchObject({ text: 'He left.' });
    expect(await savedAmong([now, translationKey('zh', 'en', '他走了。', simp)])).toEqual(new Set([now]));
    // One saved since is the one that counts.
    await saveTranslations([row(now, { text: 'He is looking at me.' })]);
    expect((await savedTranslation(now))!.text).toBe('He is looking at me.');
  });
  it('keeps the spaces between the words of a language that has them, however many there are', () => {
    expect(translationKey('es', 'en', 'Se fue  a\ncasa.')).toBe(translationKey('es', 'en', 'Se fue a casa.'));
    expect(translationKey('es', 'en', 'Se fuea casa.')).not.toBe(translationKey('es', 'en', 'Se fue a casa.'));
  });
  it('never gives two texts one key in a long run of near-identical ones', () => {
    const keys = new Set(Array.from({ length: 20_000 }, (_, i) => translationKey('zh', 'en', `第${i}天。`)));
    expect(keys.size).toBe(20_000);
  });
});

describe('what is kept', () => {
  it('comes back whole, and the newest of two wins', async () => {
    const key = translationKey('zh', 'en', '他走了。');
    expect(await savedTranslation(key)).toBeNull();
    await saveTranslations([row(key, { by: 'chrome' })]);
    await saveTranslations([row(key, { text: 'He has gone.', book: 'b1', unverified: 'a name' })]);
    expect(await savedTranslation(key)).toEqual({ key, text: 'He has gone.', by: 'claude', at: 1, book: 'b1', unverified: 'a name' });
  });
  it('goes with its book, or with its language, and nothing else does', async () => {
    const [a, b, c] = ['一。', '二。', '三。'].map((t) => translationKey('zh', 'en', t));
    const d = translationKey('es', 'en', 'Uno.');
    await saveTranslations([row(a, { book: 'b1' }), row(b, { book: 'b2' }), row(c), row(d, { book: 'e1' })]);
    expect(await savedCounts('zh')).toEqual({ texts: 3, books: 2 });
    expect(await hasBookTranslations('b1')).toBe(true);
    await forgetBookTranslations('b1');
    expect(await hasBookTranslations('b1')).toBe(false);
    expect([...await savedAmong([a, b, c, d])].sort()).toEqual([b, c, d].sort());
    await forgetTranslations('zh');
    expect([...await savedAmong([a, b, c, d])]).toEqual([d]);
    expect(await savedCounts('es')).toEqual({ texts: 1, books: 1 });
  });
  it('says so when nothing can be kept any longer: another tab has a later version of the database', async () => {
    const other = await new Promise<IDBDatabase>((done) => { const req = indexedDB.open('dushu-translations', 2); req.onsuccess = () => done(req.result); });
    await expect(saveTranslations([row(translationKey('zh', 'en', '他走了。'))])).rejects.toThrow('could not keep');
    other.close();
    await new Promise((done) => { indexedDB.deleteDatabase('dushu-translations').onsuccess = done; });
    await saveTranslations([row(translationKey('zh', 'en', '他走了。'))]);
    expect((await savedCounts('zh')).texts).toBe(1);
  });
});
