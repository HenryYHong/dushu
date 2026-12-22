// Saved words whose meaning was wrong in the dictionary they were saved from. A card keeps the meaning and the traditional
// spelling it was saved with, so a dictionary fix alone would leave "药: leaf of the iris" in Review for good. The store
// corrects such cards when it opens.
import type { SyncRow, VocabItem } from '../types';
import { isOtherWord } from '../core/reading';
import { canonical, hash } from '../core/syncKeys';

interface CardFix {
  /** How the wrong meaning began: a card with any other (the reader's own book's, another reading's) is left alone. */
  was: string;
  /** What a card saved today has. */
  trad: string;
  gloss: string;
  pinyin?: string;
}

const CARD_FIXES: Readonly<Record<string, CardFix>> = {
  药: { was: 'leaf of the iris', trad: '藥', gloss: 'medicine; drug; a powder or chemical with some use; to poison' },
  云: { was: '(classical) to say', trad: '雲', gloss: 'cloud' },
  愿: { was: 'honest and prudent', trad: '願', gloss: 'to wish; to hope; to be willing; a wish; a vow' },
  证: { was: 'to admonish', trad: '證', gloss: 'certificate; proof; to prove; to confirm' },
  录: { was: 'to carve wood', trad: '錄', gloss: 'to record; to copy down; a record; to hire; to admit' },
  钟: { was: 'handleless cup', trad: '鐘', gloss: "clock; bell; o'clock; an amount of time" },
  咸: { was: 'all; everyone', trad: '鹹', gloss: 'salty; salted' },
  坝: { was: '(used in place names) plain', trad: '壩', gloss: 'dam; dike; embankment' },
  台: { was: '(classical) you', trad: '臺', gloss: 'platform; stage; terrace; a stand; a support; a (radio or TV) station' },
  丑: { was: 'clown; 2nd earthly branch', trad: '醜', gloss: 'ugly; shameful; disgraceful' },
  余: { was: '(literary) I; me', trad: '餘', gloss: 'left over; remaining; surplus; (after a number) more than; after; beyond' },
  辟: { was: 'penal law', trad: '闢', gloss: 'to open up (land or a path); to refute; to dispel (a rumor); penetrating; incisive' },
  拟: { was: 'doubtful; suspicious', trad: '擬', gloss: 'to plan; to intend; to draft; to draw up; to imitate' },
  筑: { was: 'five-string lute', trad: '築', gloss: 'to build; to construct' },
  帘: { was: 'flag used as a shop sign', trad: '簾', gloss: 'curtain; hanging screen; blind' },
  尸: { was: '(literary) person representing the deceased', trad: '屍', gloss: 'corpse; dead body' },
  松散: { was: 'to relax; loose', trad: '鬆散', gloss: 'loose; not tight; loosely organized; slack', pinyin: 'song1 san3' },
};

/**
 * Whether the card's sentence shows that its old meaning was right after all: 诗云 "the poem says", 余乃 "I then", 咸知 "all
 * know", 松散些 "to relax a little", or a page that wrote the rarer traditional character itself (鍾, 証). Only the letters
 * beside the word are known here, not how the page was cut, so one and two of them are tried: in doubt the card stays.
 */
function rightInItsSentence(card: VocabItem): boolean {
  const sentence = card.context?.sentence ?? '';
  const word = [card.simp, card.trad].find((w) => w && sentence.includes(w));
  if (!word) return false;
  if (word !== card.simp) return card.trad !== CARD_FIXES[card.simp].trad;
  const at = card.context?.at !== undefined && sentence.startsWith(word, card.context.at) ? card.context.at : sentence.indexOf(word);
  const after = sentence.slice(at + word.length);
  if (word === '松散') return /^(些|一下|松散)/.test(after);
  return [1, 2].some((n) => isOtherWord(word, { prev: sentence.slice(Math.max(0, at - n), at), next: after.slice(0, n) }));
}

/** The card as it would be saved today, or null when it is right as it is. */
export function correctedCard(card: VocabItem): VocabItem | null {
  const fix = Object.hasOwn(CARD_FIXES, card.simp) ? CARD_FIXES[card.simp] : undefined;
  if (!fix || !card.gloss.startsWith(fix.was) || rightInItsSentence(card)) return null;
  return { ...card, trad: fix.trad, gloss: fix.gloss, ...(fix.pinyin ? { pinyin: fix.pinyin } : {}) };
}

/** A card's signature without its book, as sync keeps it on the card's row (core/sync.ts bareOf). */
const bareOf = (card: VocabItem) => hash(canonical(card.context ? { ...card, context: { ...card.context, bookId: undefined } } : card));

/**
 * The writes that correct the saved words. Each device corrects its own, so a correction must not go to sync as a change made
 * now: that would undo a review or a deletion made meanwhile on another device. The card's sync row gets the corrected card's
 * signature with it, and sync sees nothing to send. (A row from before rows kept that signature waits until a sync adds it.)
 */
export function correctedCards(cards: readonly VocabItem[], rows: ReadonlyMap<string, SyncRow>) {
  const ops: ({ op: 'put'; table: 'vocab'; value: VocabItem } | { op: 'put'; table: 'sync'; value: SyncRow })[] = [];
  for (const card of cards) {
    const value = correctedCard(card);
    const row = rows.get(`v:${card.id}`);
    if (!value || (row && row.bare === undefined)) continue;
    ops.push({ op: 'put', table: 'vocab', value });
    if (row?.bare === bareOf(card)) ops.push({ op: 'put', table: 'sync', value: { ...row, bare: bareOf(value) } });
  }
  return ops;
}
