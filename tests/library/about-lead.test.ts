// @vitest-environment jsdom
// The first lines of About say how to look up a word on the device in hand: with a mouse a double click opens only the word card,
// and a drag across a sentence translates it.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLangForTests } from '../../src/lang/active';
import type { AppContext } from '../../src/types';
import { mount as mountAbout } from '../../src/ui/about/about';

let stop: (() => void) | void;
afterEach(() => { stop?.(); setLangForTests('zh'); vi.unstubAllGlobals(); document.body.replaceChildren(); });

async function lead(touch: boolean): Promise<string> {
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: touch && q === '(hover: none)', addEventListener() {}, removeEventListener() {} }));
  const root = document.body.appendChild(document.createElement('div'));
  stop = await mountAbout(root, {}, { dictSync: () => null, dict: () => new Promise(() => {}) } as unknown as AppContext);
  return root.querySelector('.ab-lead')!.textContent!;
}

describe('the opening lines of About', () => {
  it('Chinese', async () => {
    expect(await lead(false)).toBe('LinguPengu is for reading real books in Chinese. Click any word for its pinyin and meaning, or drag across a sentence to translate it.');
    stop?.();
    document.body.replaceChildren();
    expect(await lead(true)).toBe('LinguPengu is for reading real books in Chinese. Tap a word to see its pinyin and meaning, and tap it twice to translate the whole sentence.');
  });
  it('Spanish', async () => {
    setLangForTests('es');
    expect(await lead(false)).toBe('LinguPengu is for reading real books in Spanish. Click any word for its meaning, or drag across a sentence to translate it.');
  });
});
