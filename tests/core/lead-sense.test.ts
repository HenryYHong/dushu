// Which meaning of a Chinese word leads its card, its flashcard and the word-by-word line (core/leadSense.ts). Every line is one
// sentence as the reader cuts it, the word asked about, and how the meaning that leads has to begin.
import { describe, expect, it } from 'vitest';
import { loadTestDictionary } from '../helpers/data';
import { segment } from '../../src/core/segment';
import { entriesForReading, rankEntries } from '../../src/core/reading';
import { leadSense } from '../../src/core/leadSense';
import { glossFor } from '../../src/ui/popup/saveWord';
import { shortGloss } from '../../src/ui/popup/defs';

const dictP = loadTestDictionary();

async function leadIn(text: string, word: string): Promise<string> {
  const d = await dictP;
  const toks = segment(text, d);
  const at = toks.findIndex((t) => t.text === word);
  if (at < 0) return `(cut as ${toks.map((t) => t.text).join('/')})`;
  const around = { prev: toks[at - 1]?.text ?? '', next: toks[at + 1]?.text ?? '' };
  return glossFor(d, word, d.pinyinFor(word, { ...around, line: toks.map((t) => t.text), at }), around);
}

const EVERYDAY: [string, string, RegExp][] = [
  // Words that count.
  ['我买了三本书。', '本', /^classifier for books/], ['这本书很好。', '本', /^classifier for books/], ['桌上有两张纸。', '张', /^classifier for flat/],
  ['前面有一条河。', '条', /^classifier for long/], ['我去过两次北京。', '次', /^classifier for enumerated/], ['他写了一封信。', '封', /^classifier for sealed/],
  ['他有三匹马。', '匹', /^classifier for horses/], ['这是一家公司。', '家', /^classifier for families or businesses/], ['她是一名医生。', '名', /^classifier for people/],
  ['他养了五头牛。', '头', /^classifier for pigs/], ['我的头很疼。', '头', /^head/], ['我选了四门课。', '门', /^classifier for courses/], ['他站在门口，门开着。', '门', /^gate; door/],
  ['他买了两套衣服。', '套', /^classifier for sets/], ['我住了三天。', '天', /^day/], ['现在三点了。', '点', /^\(after a number\) o'clock/], ['脸上起了两点红晕。', '点', /^point; dot/],
  ['二十五号见。', '号', /^number; size; day/], ['他拿着一把刀。', '把', /^classifier for things with a handle/], ['他把书拿走了。', '把', /^\(marks the object/],
  ['我家有四口人。', '口', /^classifier for things with mouths/], ['他喝了两口水。', '口', /^classifier for bites/], ['今天有两节课。', '节', /^classifier for class/],
  ['他还差两块钱。', '块', /money/], ['他吃了两块蛋糕。', '块', /^lump; chunk; piece/], ['今天三十度。', '度', /^degree/], ['买五百克糖。', '克', /^gram/],
  ['他身高一米八。', '米', /^meter/], ['他买了一袋米。', '米', /^uncooked rice/], ['去过两回。', '回', /^classifier for occurrences/], ['有三种颜色。', '种', /^classifier for types/],
  ['他欠一笔钱。', '笔', /sum of money/], ['一股香味。', '股', /^classifier for smoke/], ['这是一项工作。', '项', /^classifier for principles/], ['两百多本书。', '本', /^classifier for books/],
  // Everyday words whose first line in the dictionary is an old or a technical one.
  ['我刚到家。', '刚', /^just/], ['你别走。', '别', /^don't/], ['别说话。', '别', /^don't/], ['那家店很大。', '店', /shop; store/], ['我的卡丢了。', '卡', /card/],
  ['这样行吗？', '行', /^all right/], ['行，我去。', '行', /^all right/], ['公司派他去上海。', '派', /^to send/], ['他把灯关了。', '关', /^to close/], ['我很困。', '困', /^sleepy/],
  ['苹果烂了。', '烂', /^(to rot|rotten)/], ['他挣了很多钱。', '挣', /^to make \(money/], ['他在局里工作。', '局', /^office/], ['台风来了。', '台风', /^typhoon/], ['我要一杯可乐。', '可乐', /cola/],
  ['这件衣服质量很好。', '质量', /^quality/], ['他很厉害。', '厉害', /^amazing/], ['他看了看表。', '表', /^watch/], ['请填这张表。', '表', /^table/], ['鞋带松了。', '松', /^loose/], ['他很帅。', '帅', /^handsome/],
  ['他朝我走来。', '朝', /^facing/], ['他倒不生气。', '倒', /^contrary/], ['他给我倒水。', '倒', /^to pour/], ['他走到我跟前。', '跟前', /^in front of/], ['糟了！', '糟', /^rotten/],
  ['他将离开北京。', '将', /^will/], ['成绩较好。', '较', /relatively/], ['他呆在家里。', '呆', /^to stay/], ['我吃了一碗面。', '面', /^noodles/], ['当他回来的时候，天黑了。', '当', /^when/],
  ['裁判吹了哨。', '裁判', /umpire/], ['他本想去北京。', '本', /^originally/], ['本公司不负责。', '本', /one's own/], ['他理了理头发。', '理', /^to (put in order|tidy up)/],
  // Surnames.
  ['张先生来了。', '张', /^surname Zhang/], ['我姓张。', '张', /^surname Zhang/], ['王老师很好。', '王', /^surname Wang/], ['周先生来了。', '周', /^surname Zhou/],
];

const OLD: [string, string, RegExp][] = [
  ['孔明上表，後主准奏。', '表', /^memorial/], ['皇帝封他为王。', '封', /^to confer/], ['明月松间照。', '松', /^pine/], ['众人望前而行。', '行', /^\(bound form\) to walk/],
  ['玄德與關、張二人商議。', '關', /^surname Guan/], ['玄德與關、張二人商議。', '張', /^surname Zhang/], ['把了關，不許人過關。', '關', /^(mountain pass|to close)/],
  ['阮小二道：「先生。」', '道', /^to say/], ['馬項下懸著首級。', '項', /^back of neck/], ['沒兩盞茶的工夫。', '盞', /^a small cup/], ['兩陣對圓。', '陣', /^disposition of troops/],
  ['高殿帥大怒。', '帥', /commander/], ['一日之計，次後再說。', '次', /^next in sequence/], ['第一回　宴桃園豪傑', '回', /^classifier for literary divisions/],
];

describe('the meaning that leads a Chinese card', () => {
  it.each(EVERYDAY)('%s  %s', async (text, word, lead) => { expect(await leadIn(text, word)).toMatch(lead); });
  it.each(OLD)('in a novel: %s  %s', async (text, word, lead) => { expect(await leadIn(text, word)).toMatch(lead); });

  it('drops no meaning and changes no reading', async () => {
    const d = await dictP;
    const arounds = [undefined, { prev: '三', next: '人' }, { prev: '这', next: '好' }, { prev: '，', next: '。' }, { prev: '不', next: '了' }, { prev: '他', next: '先生' }, { part: true }];
    for (const w of d.hskWords(7)) {
      const entries = d.lookup(w);
      if (!entries.length) continue;
      const before = rankEntries(entries, w);
      const all = before.flatMap((e) => e.defs.map((x) => `${e.trad} ${e.pinyin} ${x}`)).sort();
      for (const a of arounds) {
        const after = leadSense(before, a);
        expect(after.flatMap((e) => e.defs.map((x) => `${e.trad} ${e.pinyin} ${x}`)).sort(), w).toEqual(all);
        expect(after[0].pinyin.toLowerCase(), w).toBe(before[0].pinyin.toLowerCase());
      }
    }
  });

  it('every hand-checked meaning is still in the dictionary', async () => {
    const { RULES } = await import('../../src/core/leadSense');
    const d = await dictP;
    const missing: string[] = [];
    for (const [key, rules] of Object.entries(RULES)) {
      const [word, ...py] = key.split(' ');
      const entries = d.lookup(word).filter((e) => e.simp === word && e.pinyin.toLowerCase() === py.join(' '));
      for (const r of rules) if (!entries.some((e) => (!r.trad || e.trad === r.trad) && e.defs.some((x) => r.lead.test(x)))) missing.push(`${key} ${r.lead}`);
    }
    expect(missing).toEqual([]);
  });

  it('a search result and a character inside a word', async () => {
    const d = await dictP;
    expect(shortGloss(d.lookup('刚'))).toMatch(/^just/);
    expect(shortGloss(d.lookup('台风'))).toMatch(/^typhoon/);
    // 本 in 本来 counts no books, and 别 in 别人 is not "don't".
    expect(entriesForReading(d.lookup('本'), ['ben3'], '本', { part: true })[0].defs[0]).toMatch(/root/);
    expect(entriesForReading(d.lookup('别'), ['bie2'], '别', { part: true })[0].defs[0]).not.toMatch(/^don't/);
    expect(entriesForReading(d.lookup('刚'), ['gang1'], '刚', { part: true })[0].defs[0]).toMatch(/^just/);
  });
});
