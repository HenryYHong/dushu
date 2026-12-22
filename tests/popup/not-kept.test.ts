// @vitest-environment jsdom
// A device with no room left: the star, the check and the list of looked-up words used to fail without a word. The card says so
// (in the store's own words), and the lookup list says it once.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePopup, openWordPopup } from '../../src/ui/popup/popup';
import { logLookup } from '../../src/ui/popup/lookupLog';
import { setLangForTests } from '../../src/lang/active';
import type { AppContext } from '../../src/types';
import { anchorRect, makeCtx, stubBrowser, tick } from '../reader/helpers';
import { fakeEngine } from '../lang/app/fakeEngine';

const FULL = 'Not enough storage space on this device to save that.';
beforeAll(() => stubBrowser());
afterEach(() => { closePopup(); setLangForTests('zh'); vi.restoreAllMocks(); document.body.innerHTML = ''; });

const click = (sel: string) => document.querySelector<HTMLElement>(sel)!.click();
const key = (k: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const full = () => Promise.reject(new Error(FULL));
function fill(ctx: AppContext): void {
  vi.spyOn(ctx.store.vocab, 'put').mockImplementation(full);
  vi.spyOn(ctx.store.known, 'add').mockImplementation(full);
}

describe.each([['Chinese', '银行'], ['another language', 'casa']])('the word card in %s', (name, word) => {
  it('says when a word could not be saved or marked as known, from the buttons and the keys', async () => {
    if (name !== 'Chinese') setLangForTests('es', fakeEngine('es'));
    const { ctx, toasts } = await makeCtx();
    fill(ctx);
    openWordPopup({ ctx, word, anchor: anchorRect() });
    let said = 0;
    for (const act of [() => click('.pp-save'), () => click('.pp-known'), () => key('s'), () => key('k')]) {
      act();
      said++;
      await vi.waitFor(() => expect(toasts).toHaveLength(said));
    }
    expect(new Set(toasts)).toEqual(new Set([FULL]));
  });
});

describe('the list of looked-up words', () => {
  it('says once that it could not be kept', async () => {
    const { ctx, dict, toasts } = await makeCtx();
    vi.spyOn(ctx.store.lookups, 'log').mockImplementation(full);
    logLookup(ctx, dict, { word: '银行', syllables: ['yin2', 'hang2'] });
    await vi.waitFor(() => expect(toasts).toEqual([FULL]));
    logLookup(ctx, dict, { word: '门口', syllables: ['men2', 'kou3'] });
    await tick(20);
    expect(ctx.store.lookups.log).toHaveBeenCalledTimes(2);
    expect(toasts).toEqual([FULL]);
  });
});
