// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasNoStrokes, strokeDataPossible } from '../../src/core/offlinePack';
import { createStrokeOrder, loadStrokes } from '../../src/ui/popup/writer';

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); document.body.replaceChildren(); });

describe('stroke data', () => {
  it('skips what the data cannot hold', () => {
    expect(strokeDataPossible('字')).toBe(true);
    expect(strokeDataPossible('𠀀')).toBe(false); // above U+FFFF
    expect(strokeDataPossible('豈')).toBe(false); // compatibility ideograph
    expect(strokeDataPossible('㌀')).toBe(false);
  });

  it('remembers a 404 but retries after a network failure', async () => {
    const f = vi.fn(async () => ({ ok: false, status: 404 }));
    vi.stubGlobal('fetch', f);
    await expect(loadStrokes('鑫')).rejects.toThrow();
    await new Promise(r => setTimeout(r, 0));
    await expect(loadStrokes('鑫')).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);

    const g = vi.fn(async () => { throw new TypeError('network'); });
    vi.stubGlobal('fetch', g);
    await expect(loadStrokes('森')).rejects.toThrow();
    await new Promise(r => setTimeout(r, 0));
    await expect(loadStrokes('森')).rejects.toThrow();
    expect(g).toHaveBeenCalledTimes(2);
  });
});

describe('the Stroke order section of a card', () => {
  const card = async (ch: string) => {
    const shown = vi.fn();
    const section = createStrokeOrder(ch, shown);
    document.body.appendChild(section);
    await new Promise((r) => setTimeout(r, 50));
    return { section, shown };
  };

  it('says that a character never saved needs the internet, instead of leaving the section out', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    const { section, shown } = await card('茴');
    expect(section.isConnected && !section.hidden).toBe(true);
    expect(section.textContent).toBe('Stroke orderStroke order for this character needs the internet.');
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('says nothing for a character the data does not have, with no connection later either', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    expect((await card('㝡')).section.isConnected).toBe(false);
    expect(hasNoStrokes('㝡')).toBe(true);
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    expect((await card('㝡')).section.hidden).toBe(true);
  });
});
