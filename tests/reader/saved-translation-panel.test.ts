// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/types';
import { DEFAULT_SETTINGS } from '../../src/store/settings';
import { createTranslationPanel, type TranslationPanel } from '../../src/ui/popup/translation';
import { forgetTranslations, savedTranslation, saveTranslations, translationKey } from '../../src/core/savedTranslations';

const calls = vi.hoisted(() => ({ account: vi.fn(), up: true }));
vi.mock('../../src/translate', () => {
  const make = (id: string, label: string) => ({ id, label, availability: async () => (id === 'gloss' || calls.up ? 'yes' : 'no'), translate: id === 'gloss' ? async () => 'word by word' : calls.account });
  const all: Record<string, unknown> = { account: make('account', 'Qwen'), chrome: make('chrome', 'Chrome'), gloss: make('gloss', 'Word by word'), claude: make('claude', 'Claude'), local: make('local', 'Mac') };
  return { getTranslator: (id: string) => all[id], pickTranslator: async () => (calls.up ? all.account : all.gloss), listTranslators: async () => [], translateTarget: () => 'en', chromeSupported: () => false };
});

let panel: TranslationPanel;
const show = (text: string, context?: string) => {
  const ctx = { settings: { get: () => DEFAULT_SETTINGS }, dictSync: () => null, toast: vi.fn() } as unknown as AppContext;
  panel = createTranslationPanel({ ctx, text, context, bookId: 'b1' });
  document.body.append(panel.el);
};
const answer = () => panel.el.querySelector('.pp-tr-text')?.textContent;
const key = (t: string) => translationKey('zh', 'en', t);

beforeEach(async () => { await forgetTranslations('zh'); calls.up = true; calls.account.mockReset().mockResolvedValue('We are going home.'); });
afterEach(() => { panel?.destroy(); document.body.innerHTML = ''; });

describe('the panel and what is kept', () => {
  it('keeps an answer, shows it at once the next time without asking, and asks anew on Translate again', async () => {
    show('我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
    await vi.waitFor(async () => expect(await savedTranslation(key('我们回家。'))).toMatchObject({ by: 'account', book: 'b1' }));
    panel.destroy();
    show('我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
    expect(calls.account).toHaveBeenCalledTimes(1);
    expect(panel.el.textContent).toContain('saved');
    calls.account.mockResolvedValue('We go home.');
    [...panel.el.querySelectorAll('button')].find((b) => b.textContent?.includes('Translate again'))!.click();
    await vi.waitFor(() => expect(answer()).toBe('We go home.'));
  });
  it('with nothing in reach, shows the paragraph’s for a sentence of it, and says it is the whole paragraph', async () => {
    await saveTranslations([{ key: key('天黑了。我们回家。'), text: 'It got dark. We went home.', by: 'account', at: 1 }]);
    calls.up = false;
    show('我们回家。', '天黑了。我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('It got dark. We went home.'));
    expect(panel.el.querySelector('[data-whole]')).not.toBeNull();
  });
  it('with the translator in reach, a sentence gets its own translation, not the paragraph’s', async () => {
    await saveTranslations([{ key: key('天黑了。我们回家。'), text: 'It got dark. We went home.', by: 'account', at: 1 }]);
    show('我们回家。', '天黑了。我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
  });
  it('a small model’s answer is asked for again when a better one is in reach, and used when none is', async () => {
    await saveTranslations([{ key: key('我们回家。'), text: 'We home.', by: 'chrome', at: 1 }]);
    show('我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
    panel.destroy();
    await saveTranslations([{ key: key('我们回家。'), text: 'We home.', by: 'chrome', at: 1 }]);
    calls.up = false;
    show('我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We home.'));
  });
  it('shows it again when Translate again finds nothing in reach, or fails', async () => {
    const again = () => [...panel.el.querySelectorAll('button')].find((b) => b.textContent?.includes('Translate again'))!.click();
    await saveTranslations([{ key: key('我们回家。'), text: 'We are going home.', by: 'account', at: 1 }]);
    show('我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
    calls.up = false;
    again();
    expect(answer()).toBeUndefined();
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
    calls.up = true;
    calls.account.mockRejectedValue(new Error('The connection was lost.'));
    again();
    await vi.waitFor(() => expect(calls.account).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(answer()).toBe('We are going home.'));
  });
  it('keeps an answer that trails off as its text does, and not one that was cut off', async () => {
    calls.account.mockResolvedValue('Er ging …');
    show('他走了……');
    await vi.waitFor(async () => expect(await savedTranslation(key('他走了……'))).toMatchObject({ text: 'Er ging …' }));
    panel.destroy();
    show('他走了。');
    await vi.waitFor(() => expect(answer()).toBe('Er ging …'));
    await new Promise((r) => { setTimeout(r, 20); });
    expect(await savedTranslation(key('他走了。'))).toBeNull();
  });
  it('falls back to what is kept when the request fails', async () => {
    await saveTranslations([{ key: key('我们回家。'), text: 'We home.', by: 'chrome', at: 1 }]);
    calls.account.mockRejectedValue(new Error('The connection was lost.'));
    show('我们回家。');
    await vi.waitFor(() => expect(answer()).toBe('We home.'));
  });
});
