// @vitest-environment jsdom
// Where a word stands in its sentence is logged with the lookup, goes to its flashcard and to other devices, and is the one marked
// in the lists.
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LookupRow } from '../../src/types';
import { logLookup } from '../../src/ui/popup/lookupLog';
import { itemFromLookupRow } from '../../src/ui/popup/saveWord';
import { createLookupsView } from '../../src/ui/vocab/lookups';
import { mergeLookups } from '../../src/core/syncKeys';
import { langVocabItem } from '../../src/lang/words';
import { makeCtx, stubBrowser } from '../reader/helpers';

const LE = '过不了几个月，居然收获了！';
beforeAll(() => stubBrowser());
afterEach(() => { document.body.innerHTML = ''; });

describe('a word’s place in its sentence', () => {
  it('is logged, saved with the flashcard, and marked in Looked up', async () => {
    const { ctx, dict } = await makeCtx();
    logLookup(ctx, dict, { word: '了', syllables: ['le5'], context: { sentence: LE, at: 11, bookId: 'b' } });
    await vi.waitFor(async () => expect(await ctx.store.lookups.list()).toHaveLength(1));
    const [r] = await ctx.store.lookups.list();
    expect(r.context?.at).toBe(11);
    expect(itemFromLookupRow(dict, r).context?.at).toBe(11);
    const view = createLookupsView(ctx);
    document.body.appendChild(view.el);
    await view.refresh();
    expect(view.el.querySelector('.voc-ctx b')!.previousSibling!.textContent).toBe('过不了几个月，居然收获');
  });

  it('is kept for another language’s word too', () => {
    const lu = { surface: 'fue', key: 'ir', entries: [] };
    expect(langVocabItem(lu, { context: { sentence: 'Fue y no fue.', at: 9 } }).context?.at).toBe(9);
  });

  it('two devices’ copies of one lookup, one without the place, merge to the same copy in either order', () => {
    const r = { word: '了', pinyin: 'le5', gloss: 'x', count: 1, first: 1, last: 1, context: { sentence: LE } } as Omit<LookupRow, 'day' | 'id'>;
    const placed: typeof r = { ...r, context: { sentence: LE, at: 11 } };
    expect(mergeLookups(r, placed)).toEqual(mergeLookups(placed, r));
  });
});
