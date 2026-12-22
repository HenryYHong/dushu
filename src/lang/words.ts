// Saving and logging words of a language other than Chinese: what a flashcard and a "Looked up" row hold, from the engine's
// lookup (lang/types.ts). The fields are the Chinese ones, read differently: `simp` is the dictionary form, `pinyin` the reading
// (Japanese kana, Russian with its stress marked, else empty), `id` the key every form of the word shares.
import type { Token, VocabItem } from '../types';
import { newSrs } from '../core/srs';
import type { LangEngine, WordEntry, WordLookup } from './types';

/** A short meaning for a card: the first sense's first glosses, without what is in parentheses when that leaves enough. */
export function shortGlossOf(entries: readonly WordEntry[], max = 80): string {
  const e = entries[0];
  if (!e) return '';
  const glosses = e.senses[0]?.glosses ?? [];
  let out = '';
  for (const g of glosses) {
    const next = out ? `${out}; ${g}` : g;
    if (next.length > max && out) break;
    out = next;
  }
  if (out.length <= max) return out;
  // Brackets inside brackets too: "dog (the species Canis familiaris (sometimes…))".
  let plain = out;
  for (let was = ''; was !== plain;) { was = plain; plain = plain.replace(/\s*\([^()]*\)/g, ''); }
  plain = plain.trim();
  return plain.length <= max ? plain : `${plain.slice(0, max - 1).trimEnd()}…`;
}

/** The headword a looked-up word is saved under: the first entry's dictionary form, else the lemma, else the word itself. */
export function headOf(lu: WordLookup, token?: { lemma?: string }): { head: string; reading: string } {
  const e = lu.entries[0];
  if (e) return { head: e.head, reading: e.reading ?? '' };
  return { head: token?.lemma || lu.surface, reading: '' };
}

/** The flashcard for a word of another language. */
export function langVocabItem(lu: WordLookup, input: { token?: { lemma?: string }; context?: VocabItem['context']; ownGloss?: string; now?: number }): VocabItem {
  const now = input.now ?? Date.now();
  const { head, reading } = headOf(lu, input.token);
  const item: VocabItem = {
    id: lu.key || head,
    simp: head,
    trad: head,
    pinyin: reading,
    gloss: input.ownGloss || shortGlossOf(lu.entries, 120) || (lu.name ? 'name' : ''),
    addedAt: now,
    srs: newSrs(now),
  };
  const c = input.context;
  if (c?.sentence) item.context = { sentence: c.sentence, at: c.at, bookId: c.bookId, bookTitle: c.bookTitle, chapter: c.chapter };
  return item;
}

/** Whether a string is worth a "Looked up" row: it has a letter of some script. */
export const hasLetters = (s: string): boolean => /\p{L}/u.test(s);

/** The card of one dictionary entry: it leads, the other words spelled like it follow, and nothing is said of a form or a page. */
export function lookupOfEntry(engine: LangEngine, entry: WordEntry): WordLookup {
  const lu = safeLookup(engine, entry.head);
  const same = (e: WordEntry): boolean => e.head === entry.head && (engine.id !== 'ja'
    || ((e.reading ?? '') === (entry.reading ?? '') && e.senses.some((s) => s.glosses[0] === entry.senses[0]?.glosses[0])));
  const out: WordLookup = {
    surface: entry.head, key: entry.key ?? (engine.keyOf ?? engine.normalize).call(engine, entry.head),
    entries: [entry, ...lu.entries.filter((e) => !same(e))],
  };
  if (lu.chars) out.chars = lu.chars;
  if (entry.sound) out.sound = entry.sound;
  return out;
}

/** The entry a saved word was made from, found again by its spelling, reading and meaning. */
export function entryOfSaved(engine: LangEngine, it: Pick<VocabItem, 'id' | 'simp' | 'pinyin' | 'gloss'>): WordEntry | undefined {
  const all = safeLookup(engine, it.simp).entries.filter((e) => e.head === it.simp);
  const own = all.filter((e) => !it.pinyin || !e.reading || e.reading === it.pinyin);
  // (Two words of one spelling can share an entry under the first one's reading: Russian замо́к "lock" is on the card of за́мок "castle".
  // The meaning then says which it was, and the card keeps the reading it was saved with.)
  for (const e of [...own, ...all.filter((x) => !own.includes(x))]) {
    // With the sense it was saved for first.
    const at = e.senses.findIndex((s) => shortGlossOf([{ ...e, senses: [s] }], 120) === it.gloss);
    if (at >= 0) return { ...e, key: it.id, ...(own.includes(e) ? {} : { reading: it.pinyin }), senses: [e.senses[at], ...e.senses.filter((_, i) => i !== at)] };
  }
  return own[0] && { ...own[0], key: it.id };
}

/** The lookup of a word as the engine sees it, never throwing (a card must open even if one lookup fails). */
export function safeLookup(engine: LangEngine, surface: string, token?: Token, sentence?: string): WordLookup {
  try {
    return engine.lookup(surface, { token, sentence });
  } catch (e) {
    console.error('lookup failed', surface, e);
    return { surface, key: engine.normalize(surface) || surface, entries: [] };
  }
}
