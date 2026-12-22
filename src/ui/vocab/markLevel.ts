// Marks a whole level's words as known: from Vocabulary's Known words, and from a chapter's Words tab.
import type { AppContext } from '../../types';
import { activeEngine, isChinese } from '../../lang/active';
import { levelLabel } from '../../lang/labels';
import { num, tt, ttn } from '../../i18n';
import { confirmDialog } from './confirm';

/** Another language marks its own levels (JLPT N5 up, or A1 up); Chinese keeps HSK 1 to 9. */
export const levelRange = (n: number): string => !isChinese() ? (n === 1 ? levelLabel(1) : tt('{from} to {to}', { from: levelLabel(1), to: levelLabel(n) }))
  : n === 1 ? 'HSK 1' : tt('HSK 1 to {n}', { n: n === 7 ? 9 : n });

/** Asks, then marks the words up to `level` known. `alive`: the screen that asked is still there. */
export async function markLevelKnown(ctx: AppContext, level: number, aidNote: string, alive: () => boolean): Promise<void> {
  const { store } = ctx;
  let dict;
  try { dict = await ctx.dict(); } catch { ctx.toast(tt('The dictionary is not available.')); return; }
  const engine = activeEngine();
  const words = engine ? engine.levelWords(level) : dict.hskWords(level);
  const fresh = words.filter((w) => !store.known.has(w));
  const label = levelRange(level);
  if (!fresh.length) {
    ctx.toast(ttn(words.length, 'All {n} word from {level} are already marked as known.', 'All {n} words from {level} are already marked as known.', { level: label }));
    return;
  }
  const already = words.length - fresh.length;
  const ok = await confirmDialog({
    title: tt('Mark {level} as known?', { level: label }),
    // Whole sentences, one after another.
    body: [
      already
        ? ttn(fresh.length, '{n} word will be added to your known words ({already} already known).', '{n} words will be added to your known words ({already} already known).', { already: num(already) })
        : ttn(fresh.length, '{n} word will be added to your known words.', '{n} words will be added to your known words.'),
      aidNote,
      // Chinese: known words are kept by word, not by reading, so a word goes in at its easiest reading and is known in all.
      engine ? '' : tt('A word read more than one way counts at its easiest reading, and is known in all of them (行 xíng is HSK 1, so 行 háng goes too).'),
      tt('Your saved flashcards are not changed.'),
    ].filter(Boolean).join(' '),
    confirmLabel: tt('Add {n}', { n: num(fresh.length) }),
  });
  if (!ok || !alive()) return;
  await store.known.add(fresh);
  ctx.toast(ttn(fresh.length, 'Marked {n} word as known.', 'Marked {n} words as known.'));
}
