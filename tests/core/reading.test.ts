import { describe, expect, it } from 'vitest';
import { loadTestDictionary } from '../helpers/data';
import { entriesForReading } from '../../src/core/reading';
import { segment } from '../../src/core/segment';
import { glossText } from '../../src/translate/gloss';

describe('entriesForReading', () => {
  it('prefers ordinary same-reading entries while preserving every proper-name sense and source order', async () => {
    const d = await loadTestDictionary();
    const all = d.lookup('波'); const original = [...all];
    const out = entriesForReading(all, ['bo1']);
    expect(out[0].defs.join(' ')).toContain('wave');
    expect(out).toHaveLength(all.length);
    expect(out.flatMap(entry => entry.defs).join(' ')).toContain('Poland');
    expect(all).toEqual(original);
  });
  it('keeps proper-name-only entries and does not let lexical preference override a different spoken reading', async () => {
    const d = await loadTestDictionary();
    expect(entriesForReading(d.lookup('波兰'), ['bo1', 'lan2'])[0].defs.join(' ')).toContain('Poland');
    expect(entriesForReading(d.lookup('说'), ['shui4'])[0].pinyin).toBe('shui4');
  });
  it('leads with the entry for the reading on screen', async () => {
    const d = await loadTestDictionary();
    expect(entriesForReading(d.lookup('说'), ['shuo1'])[0].pinyin).toBe('shuo1');
    expect(entriesForReading(d.lookup('说'), ['shui4'])[0].pinyin).toBe('shui4');
    expect(entriesForReading(d.lookup('了'), ['liao3'])[0].pinyin).toBe('liao3');
    expect(entriesForReading(d.lookup('好'), ['hao4'])[0].pinyin).toBe('hao4');
  });

  it('教 read jiào leads with "to let" and never lists "to teach", which sits under jiāo (the word card)', async () => {
    const d = await loadTestDictionary();
    const jiao4 = entriesForReading(d.lookup('教'), ['jiao4']);
    expect(jiao4[0].pinyin).toBe('jiao4');
    expect(jiao4.filter((e) => e.pinyin === 'jiao4').flatMap((e) => e.defs).join('/')).not.toMatch(/^to teach|\/to teach; to instruct \(as in 教書\)/);
    expect(jiao4[0].defs[0]).toMatch(/^to let/);
    expect(entriesForReading(d.lookup('教'), ['jiao1'])[0].defs[0]).toMatch(/^to teach/);
    expect(entriesForReading(d.lookup('应'), ['ying4'])[0].defs[0]).toMatch(/^to answer/);
  });

  it('matches a sandhi-changed syllable by its base, and keeps every entry', async () => {
    const d = await loadTestDictionary();
    const all = d.lookup('不');
    const out = entriesForReading(all, ['bu2']);
    expect(out[0].pinyin.replace(/\d/g, '')).toBe('bu');
    expect(out).toHaveLength(all.length);
  });

  it('leaves the order alone when nothing matches or there is no reading', async () => {
    const d = await loadTestDictionary();
    const all = d.lookup('说');
    // The entries keep their order (a card may still reorder the lines inside one entry).
    const order = (list: typeof all) => list.map((e) => `${e.trad}|${e.simp}|${e.pinyin}`);
    expect(order(entriesForReading(all, []))).toEqual(order(all));
    expect(order(entriesForReading(all, ['xyz9']))).toEqual(order(all));
  });
});

describe('gloss matches the pinyin it sits beside', () => {
  it('说 in running text is "to speak", not "to persuade"', async () => {
    const d = await loadTestDictionary();
    const said = segment('他说', d).find((t) => t.text === '说')!;
    expect(said.pinyin).toEqual(['shuo1']);
    const g = glossText('他说', d);
    expect(g).toMatch(/说[^·]*shuō[^·]*speak|说[^·]*speak/);
    expect(g).not.toMatch(/persuade/);
  });
  it('a note on how a word is also said (colloquial pr. [nei4], Taiwan pr. [han4]) does not lead the gloss', async () => {
    const d = await loadTestDictionary();
    // Preconditions: CEDICT still ends the first meaning of 那 and 和 with such a note.
    expect(d.lookup('那').find((e) => e.pinyin === 'na4')?.defs[0]).toMatch(/\(colloquial pr\. \[nei4\]\)$/);
    expect(d.lookup('和').flatMap((e) => e.defs)).toContain('(joining two nouns) and; together with; with (Taiwan pr. [han4])');
    const na = entriesForReading(d.lookup('那'), ['na4'])[0];
    expect(na.defs[0]).toBe('(specifier) that; the; those');
    expect(na.defs.at(-1)).toBe('colloquial pr. [nei4]'); // kept, at the end
    const g = glossText('那人和他', d);
    expect(g).toContain('那 (nà): (specifier) that; the; those ·');
    expect(g).toContain('和 (hé): (joining two nouns) and; together with; with ·');
    expect(g).not.toMatch(/pr\. \[/);
  });
});

describe('a simplified character that is two words', () => {
  const lead = async (text: string, word: string) => {
    const d = await loadTestDictionary();
    const tokens = segment(text, d);
    const i = tokens.findIndex((t) => t.text === word);
    expect(i, `${word} is not a word of ${text}`).toBeGreaterThanOrEqual(0);
    const e = entriesForReading(d.lookup(word), tokens[i].pinyin ?? [], word, { prev: tokens[i - 1]?.text, next: tokens[i + 1]?.text })[0];
    return `${e.trad} ${e.defs[0]}`;
  };

  it.each([
    ['药', 'yao4', '藥 medicine; drug'], ['云', 'yun2', '雲 cloud'], ['愿', 'yuan4', '願 to wish; to hope'], ['证', 'zheng4', '證 certificate; proof'],
    ['录', 'lu4', '錄 to record; to copy down'], ['钟', 'zhong1', '鐘 clock; bell'], ['咸', 'xian2', '鹹 salty; salted'], ['坝', 'ba4', '壩 dam; dike; embankment'],
    ['台', 'tai2', '臺 platform; stage; terrace'], ['丑', 'chou3', '醜 ugly'], ['余', 'yu2', '餘 left over; remaining; surplus'], ['辟', 'pi4', '闢 to open up (land or a path)'],
    ['拟', 'ni3', '擬 to plan; to intend'], ['筑', 'zhu4', '築 to build; to construct'], ['帘', 'lian2', '簾 curtain; hanging screen; blind'], ['尸', 'shi1', '屍 corpse; dead body'],
  ])('%s leads with its everyday meaning, not the rare character spelled the same', async (word, pinyin, want) => {
    const d = await loadTestDictionary();
    const e = entriesForReading(d.lookup(word), [pinyin], word)[0];
    expect(`${e.trad} ${e.defs[0]}`).toBe(want);
  });

  it('takes the other word from the words beside it', async () => {
    expect(await lead('子云：「学而时习之。」', '云')).toBe('云 (classical) to say');
    expect(await lead('天上有一片云。', '云')).toBe('雲 cloud');
    expect(await lead('余乃归家。', '余')).toBe('余 (literary) I; me');
    expect(await lead('他走了十余里。', '余')).toMatch(/^餘 left over/);
    expect(await lead('众人咸知其事。', '咸')).toBe('咸 all');
    expect(await lead('这个菜太咸了。', '咸')).toBe('鹹 salty; salted');
    // (丑's own row: "clown; 2nd earthly branch".)
    expect(await lead('子、丑、寅、卯。', '丑')).toBe('丑 clown');
    expect(await lead('他长得很丑。', '丑')).toBe('醜 ugly');
    expect(await lead('他吃了两钟酒。', '钟')).toMatch(/^鍾 handleless cup/);
    expect(await lead('墙上挂着一个钟。', '钟')).toMatch(/^鐘 clock/);
  });

  it('lets a book in traditional characters settle it by the character it writes', async () => {
    const d = await loadTestDictionary();
    // Beside 詩 and 乃 the simplified character would be the other word; 雲 and 餘 cannot be.
    expect(entriesForReading(d.lookup('雲'), ['yun2'], '雲', { prev: '詩', next: '，' })[0].defs[0]).toBe('cloud');
    expect(entriesForReading(d.lookup('餘'), ['yu2'], '餘', { prev: '', next: '乃' })[0].trad).toBe('餘');
    expect(entriesForReading(d.lookup('云'), ['yun2'], '云', { prev: '詩', next: '：' })[0].defs[0]).toBe('(classical) to say');
  });
});
