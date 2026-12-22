// The dictionary under the search box of Vocabulary: any word, by its spelling, its reading or its meaning, whether or not it is
// saved. It is the dictionary the reader uses, already on the device, so it works with no connection.
import type { AppContext, DictEntry, VocabItem } from '../../types';
import type { WordEntry } from '../../lang/types';
import { glossQuery, type GlossQuery } from '../../core/dictSearch';
import { activeEngine } from '../../lang/active';
import { shortGlossOf } from '../../lang/words';
import { h, clear } from '../dom';
import { cleanDefinitionText } from '../popup/defs';
import { openWordPopup } from '../popup/popup';
import { glossFor } from '../popup/saveWord';
import { pinyinEl, scriptView, textAttrs } from './render';
import { tt } from '../../i18n';

/** Rows shown at first, and each time more are asked for. */
const PAGE = 12;
const MOST = 60;
/** After the last key, before the dictionary is read: a search costs some tens of milliseconds. */
const WAIT_MS = 160;

interface Row {
  /** The entry itself: the card and the star go by it, since another word may be spelled the same (vino; 面). */
  entry: DictEntry | WordEntry;
  /** As the learner reads it. */
  word: string;
  reading: string;
  gloss: string;
  traditional: boolean;
  /** The traditional spelling, when another row has the same word and reading (面 "face", 面 "noodles" 麵). */
  apart?: string;
}

export interface DictResults {
  el: HTMLElement;
  /** `savedRows`: how many saved words match, listed above: with none, this says when nothing matches at all. */
  update(query: string, savedRows: number): void;
  /** The saved words changed: which rows say Saved. */
  savedChanged(): void;
  /** A setting changed: the same search, drawn again. */
  redraw(): void;
  dispose(): void;
}

/** The short meaning, with the one that was searched for when the short one leaves it out. */
export function glossShowing(short: string, glosses: readonly string[], q: GlossQuery | null): string {
  if (!q || q.re.test(short)) return short;
  const hit = glosses.find((g) => q.re.test(g));
  if (!hit) return short;
  const text = hit.length > 90 ? `${hit.slice(0, 89).trimEnd()}…` : hit;
  return short ? `${short}; ${text}` : text;
}

export function createDictResults(ctx: AppContext, isSaved: (entry: DictEntry | WordEntry) => boolean): DictResults {
  const el = h('section.voc-dict', { hidden: true, 'aria-label': tt('In the dictionary') });
  let query = '';
  let savedRows = 0;
  let rows: Row[] = [];
  /** Sets the Saved chip of each row on screen. */
  let chips: (() => void)[] = [];
  let shown = PAGE;
  let state: 'waiting' | 'found' | 'failed' = 'waiting';
  let timer = 0;
  let turn = 0;

  function chineseRow(e: DictEntry, q: GlossQuery | null): Row {
    const s = ctx.settings.get();
    const dict = ctx.dictSync()!;
    const word = scriptView(s.script, dict).word({ simp: e.simp, trad: e.trad } as VocabItem);
    return {
      entry: e, word, reading: e.pinyin, traditional: word === e.trad && e.trad !== e.simp,
      gloss: glossShowing(glossFor(dict, e.simp, e.pinyin.split(' '), undefined, [e]), e.defs.map(cleanDefinitionText), q),
    };
  }

  function wordRow(e: WordEntry, q: GlossQuery | null): Row {
    return {
      entry: e, word: e.head, reading: e.reading && e.reading !== e.head ? e.reading : '', traditional: false,
      gloss: glossShowing(shortGlossOf([e], 120), e.senses.flatMap((s) => s.glosses), q),
    };
  }

  async function search(): Promise<void> {
    const mine = ++turn;
    try {
      const dict = await ctx.dict();
      if (mine !== turn) return;
      const q = glossQuery(query);
      const engine = activeEngine();
      rows = engine ? (engine.search?.(query, MOST) ?? []).map((e) => wordRow(e, q)) : (dict.search?.(query, MOST) ?? []).map((e) => chineseRow(e, q));
      if (!engine) tellApart(rows);
      state = 'found';
    } catch (e) {
      if (mine !== turn) return;
      console.error(e);
      rows = [];
      state = 'failed';
    }
    draw();
  }

  function tellApart(all: Row[]): void {
    const seen = new Map<string, Row>();
    for (const r of all) {
      const id = `${r.word} ${r.reading.toLowerCase()}`;
      const other = seen.get(id);
      if (!other) { seen.set(id, r); continue; }
      for (const x of [other, r]) if ('trad' in x.entry && x.entry.trad !== x.word) x.apart = x.entry.trad;
    }
  }

  function rowEl(r: Row): HTMLElement {
    const s = ctx.settings.get();
    const ta = textAttrs(r.traditional);
    const word = h('span', { class: `voc-word ${ta.cls}`, lang: ta.lang }, r.word);
    const side = h('div.voc-side');
    const chip = (): void => { side.replaceChildren(...(isSaved(r.entry) ? [h('span.chip', null, tt('Saved'))] : [])); };
    chip();
    chips.push(chip);
    const row = h('div', { class: 'voc-row voc-dict-row', role: 'listitem', tabindex: 0, 'aria-label': `${r.word}, ${r.gloss}` },
      h('div.voc-main', null,
        h('div.voc-line', null, word, r.reading ? pinyinEl(r.reading, s.pinyinStyle, s.toneColors, 'voc-py') : null,
          r.apart ? h('span.voc-dict-apart.zh.muted', { lang: 'zh-Hant' }, r.apart) : null),
        h('div.voc-gloss', null, r.gloss)),
      side,
    );
    const open = (): void => {
      try {
        openWordPopup({
          ctx, word: r.word, entry: r.entry, reading: 'pinyin' in r.entry ? r.entry.pinyin.split(' ') : undefined,
          anchor: word.getBoundingClientRect(), getAnchor: () => (word.isConnected ? word.getBoundingClientRect() : null),
        });
      } catch (e) {
        console.error(e);
        ctx.toast(tt('Could not open the word card.'));
      }
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e: KeyboardEvent) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); open(); }
    });
    return row;
  }

  function draw(): void {
    clear(el);
    chips = [];
    el.hidden = !query;
    if (!query) return;
    if (!rows.length) {
      // Saved words that match are above: nothing more to say.
      if (state === 'waiting') el.append(h('p.voc-dict-note.muted', { role: 'status' }, tt('Searching…')));
      else {
        if (!savedRows) el.append(h('div.empty', null, tt('Nothing matches "{query}".', { query })));
        if (state === 'failed') el.append(h('p.voc-dict-note.muted', null, tt('The dictionary is not available.')));
      }
      return;
    }
    const list = h('div.voc-list', { role: 'list' }, rows.slice(0, shown).map(rowEl));
    el.append(h('h2.section-title.voc-dict-title', null, tt('In the dictionary')), list);
    if (rows.length <= shown) return;
    const more = h('button.btn.btn-sm.voc-dict-more', { type: 'button', onclick: () => {
      const from = shown;
      shown += PAGE;
      draw();
      // A keyboard goes on from the first new row.
      el.querySelectorAll<HTMLElement>('.voc-dict-row')[from]?.focus({ preventScroll: true });
    } }, tt('Show more'));
    el.append(more);
  }

  return {
    el,
    update(text, saved) {
      const none = !savedRows;
      savedRows = saved;
      const next = text.trim();
      // The same search: only whether there is anything above may have changed. The rows stay as they are, with their focus.
      if (next === query) { if (!rows.length && none !== !saved) draw(); return; }
      query = next;
      shown = PAGE;
      clearTimeout(timer);
      turn++;
      if (!query) { rows = []; draw(); return; }
      // The last search's rows stay until the new ones are here, so the page does not flicker with every key.
      if (!rows.length) { state = 'waiting'; draw(); }
      timer = window.setTimeout(() => void search(), WAIT_MS);
    },
    savedChanged() { for (const set of chips) set(); },
    redraw() { if (query && rows.length) void search(); },
    dispose() { clearTimeout(timer); turn++; },
  };
}
