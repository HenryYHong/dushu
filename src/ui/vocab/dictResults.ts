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
  /** As the learner reads it, and every spelling it may be saved under. */
  word: string; spellings: string[];
  reading: string;
  /** The reading for the card, one syllable per character (Chinese). */
  syllables?: string[];
  gloss: string;
  traditional: boolean;
  /** A fixed phrase, looked up as its first word in the phrase. */
  phrase?: boolean;
}

export interface DictResults {
  el: HTMLElement;
  /** `savedRows`: how many saved words match, listed above: with none, this says when nothing matches at all. */
  update(query: string, savedRows: number): void;
  /** The saved words or a setting changed: the same rows, drawn again. */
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

export function createDictResults(ctx: AppContext, isSaved: (spellings: string[]) => boolean): DictResults {
  const el = h('section.voc-dict', { hidden: true, 'aria-label': tt('In the dictionary') });
  let query = '';
  let savedRows = 0;
  let rows: Row[] = [];
  let shown = PAGE;
  let state: 'waiting' | 'found' | 'failed' = 'waiting';
  let timer = 0;
  let turn = 0;

  function chineseRow(e: DictEntry, q: GlossQuery | null): Row {
    const s = ctx.settings.get();
    const dict = ctx.dictSync()!;
    const word = scriptView(s.script, dict).word({ simp: e.simp, trad: e.trad } as VocabItem);
    const syllables = e.pinyin.split(' ');
    return {
      word, spellings: [e.simp, e.trad], reading: e.pinyin, syllables, traditional: word === e.trad && e.trad !== e.simp,
      gloss: glossShowing(glossFor(dict, e.simp, syllables, undefined, [e]), e.defs.map(cleanDefinitionText), q),
    };
  }

  function wordRow(e: WordEntry, q: GlossQuery | null): Row {
    const engine = activeEngine()!;
    return {
      word: e.head, spellings: [e.head], reading: e.reading && e.reading !== e.head ? e.reading : '', traditional: false,
      gloss: glossShowing(shortGlossOf([e], 120), e.senses.flatMap((s) => s.glosses), q),
      phrase: /\s/.test(e.head) && !engine.lookup(e.head).entries.length,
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
      state = 'found';
    } catch (e) {
      if (mine !== turn) return;
      console.error(e);
      rows = [];
      state = 'failed';
    }
    draw();
  }

  function rowEl(r: Row): HTMLElement {
    const s = ctx.settings.get();
    const ta = textAttrs(r.traditional);
    const word = h('span', { class: `voc-word ${ta.cls}`, lang: ta.lang }, r.word);
    const row = h('div', { class: 'voc-row voc-dict-row', role: 'listitem', tabindex: 0, 'aria-label': `${r.word}, ${r.gloss}` },
      h('div.voc-main', null,
        h('div.voc-line', null, word, r.reading ? pinyinEl(r.reading, s.pinyinStyle, s.toneColors, 'voc-py') : null),
        h('div.voc-gloss', null, r.gloss)),
      isSaved(r.spellings) ? h('div.voc-side', null, h('span.chip', null, tt('Saved'))) : null,
    );
    const open = (): void => {
      const [first] = r.word.split(/\s+/);
      try {
        openWordPopup({
          ctx, anchor: word.getBoundingClientRect(),
          ...(r.phrase ? { word: first, context: { sentence: r.word } } : { word: r.word, reading: r.syllables }),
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
      savedRows = saved;
      const next = text.trim();
      if (next === query) { draw(); return; }
      query = next;
      shown = PAGE;
      clearTimeout(timer);
      turn++;
      if (!query) { rows = []; draw(); return; }
      // The last search's rows stay until the new ones are here, so the page does not flicker with every key.
      if (!rows.length) { state = 'waiting'; draw(); }
      timer = window.setTimeout(() => void search(), WAIT_MS);
    },
    redraw() { if (query && rows.length) void search(); },
    dispose() { clearTimeout(timer); turn++; },
  };
}
