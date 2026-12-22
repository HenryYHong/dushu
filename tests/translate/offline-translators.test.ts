// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://henryyhong.com/dushu/#/" }
// Offline and signed in: Qwen through the account cannot reach the server, so it is not available, Settings says "Offline"
// instead of "Used up for today", and Automatic goes to a ready Chrome model (never to one that still has to be downloaded,
// which cannot happen offline) or the gloss. The public copy of the app, so no Mac is in play.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/store/settings';
import { createAccountTranslator, resetAccountTranslator } from '../../src/translate/account';
import { DOWN_MS, cloudDown, cloudReachable, resetReach } from '../../src/core/cloud';
import { resetChromeTranslator } from '../../src/translate/chrome';
import { resetClaudeStatus } from '../../src/translate/claude';
import { pickTranslator } from '../../src/translate';
import { autoPick, statusText } from '../../src/ui/settings/translation';

const g = globalThis as { Translator?: unknown };
let online = true;
let reachable = true;
beforeEach(() => {
  online = true;
  reachable = true;
  resetReach();
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  // The sync server answers that it is there (cloudReachable), with no Claude; out of reach, nothing answers.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (reachable) return new Response('{}', { status: new URL(url).pathname === '/' ? 200 : 404 });
    throw new TypeError('Failed to fetch');
  }));
  localStorage.setItem('dushu.cloud.v1', JSON.stringify({ token: 't0ken', email: 'reader@example.com' }));
  resetAccountTranslator();
  resetClaudeStatus();
  resetChromeTranslator();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete g.Translator;
  localStorage.clear();
});
const chrome = (state: string) => { g.Translator = { availability: async () => state, create: async () => ({}) }; };

describe('offline, signed in', () => {
  it('Qwen through the account is not available, and Settings says Offline, not used up', async () => {
    const account = createAccountTranslator(DEFAULT_SETTINGS);
    expect(await account.availability()).toBe('yes');
    online = false;
    expect(await account.availability()).toBe('no');
    expect(statusText('account', 'no')).toEqual({ text: 'Offline', kind: 'off' });
    expect(statusText('mymemory', 'no')).toEqual({ text: 'Offline', kind: 'off' });
    // Local only still says Local only.
    expect(statusText('account', 'no', null, true).text).toBe('Local only is on');
    online = true;
    expect(statusText('account', 'no')).toEqual({ text: 'Used up for today', kind: 'warn' });
  });

  it('Automatic picks a ready Chrome model over the account', async () => {
    chrome('available');
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('account');
    online = false;
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('chrome');
  });

  it('Automatic passes over a Chrome model that still has to be downloaded, and the gloss is used', async () => {
    chrome('downloadable');
    online = false;
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('gloss');
    online = true;
    localStorage.clear();
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('chrome');
    const none = { local: 'no', chrome: 'download', claude: 'no', account: 'no', mymemory: 'no', gloss: 'yes' } as const;
    expect(autoPick({ ...none }, false, false, true)).toBe('gloss');
    expect(autoPick({ ...none }, false, false, false)).toBe('chrome');
  });
});

describe('connected to a network with no internet (navigator.onLine stays true)', () => {
  it('the account counts as out of reach after one question, for half a minute, and Automatic goes on without it', async () => {
    reachable = false;
    chrome('available');
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('chrome');
    expect(cloudDown()).toBe(true);
    const asked = vi.mocked(fetch).mock.calls.length;
    resetClaudeStatus();
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('chrome');
    expect(vi.mocked(fetch).mock.calls.length).toBe(asked);
    // Later it is asked again, and an answer brings it back.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + DOWN_MS + 1);
    reachable = true;
    expect(await cloudReachable()).toBe(true);
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('account');
  });

  it('a request the reader stopped says nothing about the server', async () => {
    expect(await cloudReachable()).toBe(true);
    const ctl = new AbortController();
    vi.stubGlobal('fetch', vi.fn(() => new Promise((_, no) => { ctl.signal.addEventListener('abort', () => no(ctl.signal.reason)); })));
    const sent = createAccountTranslator(DEFAULT_SETTINGS).translate({ text: '他走了。', mode: 'translate' }, { signal: ctl.signal });
    ctl.abort();
    await expect(sent).rejects.toMatchObject({ name: 'AbortError' });
    expect(cloudDown()).toBe(false);
  });
});

describe('a paragraph longer than one request takes', () => {
  it('goes in pieces of whole sentences and comes back whole', async () => {
    const sentence = '他走了很远的路，才走到那个地方。';
    const text = sentence.repeat(90);
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { text: string };
      sent.push(body.text);
      return new Response(JSON.stringify({ text: `Part ${sent.length}.` }));
    }));
    const out = await createAccountTranslator(DEFAULT_SETTINGS).translate({ text, context: text, mode: 'translate' });
    expect(sent.join('')).toBe(text);
    expect(sent.length).toBe(3);
    for (const s of sent) { expect(s.length).toBeLessThanOrEqual(600); expect(s.endsWith('。')).toBe(true); }
    expect(out).toBe('Part 1. Part 2. Part 3.');
  });
  it('asks again in halves for a piece that was cut off, and says so at the end when a half was too', async () => {
    const text = '他走了很远的路，才走到那个地方。'.repeat(70);
    const sent: string[] = [];
    let room = 600;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { text: string };
      sent.push(body.text);
      return new Response(JSON.stringify({ text: sent.length === 1 || body.text.length > room ? `He walked a ve${sent.length} …` : `Part ${sent.length}.` }));
    }));
    const ask = () => createAccountTranslator(DEFAULT_SETTINGS).translate({ text, context: text, mode: 'translate' });
    expect(await ask()).toBe('Part 2. Part 3. Part 4.');
    expect(sent[1] + sent[2]).toBe(sent[0]);
    expect(sent.slice(1).join('')).toBe(text);
    // The first piece's halves have no room either: nobody keeps this for a whole translation.
    sent.length = 0;
    room = 200;
    expect(await ask()).toMatch(/^He walked a ve2 … .* …$/);
  });
});
