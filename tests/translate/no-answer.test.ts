// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://henryyhong.com/dushu/#/" }
// Requests with no answer, on Safari (tests/helpers/silence.ts): the app learns once that the sync server is out of reach, a slow
// server is not taken for a dead one, old news says nothing about now, and Claude and MyMemory give up with a message.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/store/settings';
import { cloudDown, cloudFetch, cloudReachable, resetReach } from '../../src/core/cloud';
import { timeLimit } from '../../src/core/timeLimit';
import { pickTranslator } from '../../src/translate';
import { createAccountTranslator, resetAccountTranslator } from '../../src/translate/account';
import { CLAUDE_QUIET_MS, createClaudeTranslator, fetchClaudeStatus, resetClaudeStatus } from '../../src/translate/claude';
import { createMyMemoryTranslator } from '../../src/translate/mymemory';
import { answerAfter, fakeClock, inPieces, silence } from '../helpers/silence';

let server: (path: string, init?: RequestInit) => Promise<Response>;
let asked: string[];
const line = (event: object) => JSON.stringify(event) + '\n';
const ready = () => Response.json({ configured: true, limitReached: false });
const outcome = (p: Promise<unknown>) => {
  const o: { is: string } = { is: 'waiting' };
  p.then((v) => { o.is = String(v); }, (e: Error) => { o.is = `${e.name}: ${e.message}`; });
  return o;
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const he = { text: '他走了。', mode: 'translate' as const };
/** The connection comes back, as the browser tells it. */
const online = () => window.dispatchEvent(new Event('online'));

beforeEach(async () => {
  fakeClock();
  asked = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => { const { pathname } = new URL(url); asked.push(pathname); return server(pathname, init); }));
  localStorage.setItem('dushu.cloud.v1', JSON.stringify({ token: 't0ken', email: 'reader@example.com' }));
  // A line that was quick the last time: how slow it was is remembered through a reset.
  resetReach();
  server = async () => new Response('{}');
  await cloudReachable();
  asked = [];
  resetReach();
  resetAccountTranslator();
  resetClaudeStatus();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });

describe('a connection that dies while reading', () => {
  it('is learned from the first request that runs out of time, not again on every tap', async () => {
    server = async () => new Response('{"text":"He left."}');
    expect(await cloudReachable()).toBe(true);
    server = (_p, init) => silence(init);
    const first = outcome(createAccountTranslator(DEFAULT_SETTINGS).translate(he));
    await wait(10_000);
    expect(first.is).toMatch(/Could not reach the sync server/);
    expect(cloudDown()).toBe(true);
    const before = asked.length;
    expect(await cloudReachable()).toBe(false);
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('gloss');
    expect(asked.length).toBe(before);
  });

  it('gives a translation up within ten seconds of an answered question, tapped or saved ahead', async () => {
    for (const ahead of [false, true]) {
      resetReach();
      server = async () => new Response('{}');
      expect(await cloudReachable()).toBe(true);
      server = (_p, init) => silence(init);
      const t = createAccountTranslator(DEFAULT_SETTINGS, undefined, ahead);
      expect(await t.availability()).toBe('yes'); // it answered a moment ago
      asked = [];
      const sent = t.translate(he, { signal: new AbortController().signal }).catch((e: unknown) => e);
      const o = outcome(sent);
      await wait(9999);
      expect(o.is).toBe('waiting');
      expect(asked).toEqual(['/ai/translate', '/']);
      await wait(1);
      expect(await sent).toMatchObject({ message: 'Could not reach the sync server. Check this device’s internet connection.', wait: 'silent' });
      expect(cloudDown()).toBe(true);
    }
  });

  it('waits for a model that is slow to start on a line that is there, and asks nothing more once it has answered', async () => {
    server = (path, init) => (path === '/ai/translate' ? answerAfter(20_000, init, () => new Response('{"text":"He left."}')) : Promise.resolve(new Response('{}')));
    const sent = outcome(createAccountTranslator(DEFAULT_SETTINGS).translate(he));
    await wait(20_000);
    expect(sent.is).toBe('He left.');
    expect(asked).toEqual(['/ai/translate', '/', '/', '/']);
    await wait(60_000);
    expect(asked).toHaveLength(4);
    expect(cloudDown()).toBe(false);
  });

  it('gives up on a line that dies while the model is thinking, or with half an answer sent', async () => {
    let alive = true;
    for (const begun of [false, true]) {
      alive = true;
      resetReach();
      server = async (path, init) => (!alive ? silence(init) : path === '/' ? new Response('{}') : begun ? inPieces([[0, '{"text":']], init) : silence(init));
      const sent = outcome(createAccountTranslator(DEFAULT_SETTINGS).translate(he));
      await wait(10_000);
      expect(sent.is).toBe('waiting');
      alive = false;
      await wait(6000);
      expect(sent.is).toMatch(/Could not reach the sync server/);
    }
  });

  it('asks nothing for one the reader stopped, and leaves other requests to the account their own time', async () => {
    server = (_p, init) => silence(init);
    const ctl = new AbortController();
    const sent = outcome(createAccountTranslator(DEFAULT_SETTINGS).translate(he, { signal: ctl.signal }));
    const sync = outcome(cloudFetch('/sync', { method: 'POST', signal: timeLimit(20_000) })!);
    await wait(1000);
    ctl.abort();
    await wait(18_000);
    expect(sent.is).toMatch(/^AbortError/);
    expect(asked).toEqual(['/ai/translate', '/sync']);
    expect(sync.is).toBe('waiting');
  });

  it('is not learned from a request the reader stopped', async () => {
    server = (_p, init) => silence(init);
    const ctl = new AbortController();
    const sent = outcome(cloudFetch('/ai/translate', { signal: timeLimit(45_000, ctl.signal) })!);
    ctl.abort();
    await wait(1);
    expect(sent.is).toMatch(/^AbortError/);
    expect(cloudDown()).toBe(false);
  });
});

describe('a server that takes 5 seconds to answer', () => {
  beforeEach(() => {
    server = (path, init) => answerAfter(5000, init, () => (path === '/claude/status' ? ready() : new Response('{"text":"He left."}')));
  });

  it('is not waited for on the first tap, and is there for the next one, and after a long pause', async () => {
    const first = outcome(cloudReachable());
    await wait(4000);
    expect(first.is).toBe('false');
    expect(cloudDown()).toBe(true);
    await wait(1000);
    expect(cloudDown()).toBe(false);
    expect(await cloudReachable()).toBe(true);
    // Nothing asked for ten minutes: the line is known to be slow, so the question is waited for.
    await wait(600_000);
    const later = outcome(cloudReachable());
    await wait(5000);
    expect(later.is).toBe('true');
  });

  it('is there when the reader tries again, which forgets what is known', async () => {
    outcome(cloudReachable());
    await wait(6000);
    resetReach();
    const again = outcome(cloudReachable());
    await wait(5000);
    expect(again.is).toBe('true');
  });

  it('is asked for Claude’s status the same way', async () => {
    const first = outcome(pickTranslator(DEFAULT_SETTINGS, null).then((t) => t.id));
    await wait(4001);
    expect(first.is).toBe('gloss');
    await wait(1000);
    expect((await pickTranslator(DEFAULT_SETTINGS, null)).id).toBe('claude');
    // Trying again after the answer was forgotten.
    resetReach();
    resetClaudeStatus();
    const again = outcome(pickTranslator(DEFAULT_SETTINGS, null).then((t) => t.id));
    await wait(5001);
    expect(again.is).toBe('claude');
  });

  it('a question that is never answered ends, and one more is asked after half a minute', async () => {
    server = (_p, init) => silence(init);
    const first = outcome(cloudReachable());
    await wait(16_000);
    expect(first.is).toBe('false');
    expect(await cloudReachable()).toBe(false);
    expect(asked).toEqual(['/']);
    await wait(30_000);
    expect(cloudDown()).toBe(false);
    void cloudReachable();
    expect(asked).toEqual(['/', '/']);
  });
});

describe('old news', () => {
  it.each(['its time is up', 'the connection it was on is gone'])('a request from before the connection came back does not turn the account off again when %s', async (how) => {
    server = (_p, init) => (how === 'its time is up' ? silence(init)
      : new Promise((_, reject) => { setTimeout(() => reject(new TypeError('Load failed')), 20_000); }));
    const sync = outcome(cloudFetch('/sync', { method: 'POST', signal: timeLimit(20_000) })!);
    await wait(10_000);
    online();
    server = async () => new Response('{"text":"He left."}');
    const account = createAccountTranslator(DEFAULT_SETTINGS);
    expect(await account.availability()).toBe('yes');
    expect(await account.translate(he)).toBe('He left.');
    await wait(10_000);
    expect(sync.is).toMatch(/^(AbortError|TypeError)/);
    expect(cloudDown()).toBe(false);
  });

  it('nor does one from before the reader tried again, or a question that was open then', async () => {
    server = (_p, init) => silence(init);
    outcome(cloudFetch('/sync', { method: 'POST', signal: timeLimit(20_000) })!);
    outcome(cloudReachable());
    await wait(2000);
    resetReach();
    await wait(20_000);
    expect(cloudDown()).toBe(false);
  });

  it('a request sent after the last answer does count', async () => {
    server = async () => new Response('{}');
    await cloudReachable();
    server = (_p, init) => silence(init);
    outcome(cloudFetch('/sync', { method: 'POST', signal: timeLimit(20_000) })!);
    await wait(20_000);
    expect(cloudDown()).toBe(true);
  });
});

describe('Claude, with nothing coming', () => {
  const claude = () => createClaudeTranslator(DEFAULT_SETTINGS);
  const at = (path: string, answer: (init?: RequestInit) => Promise<Response>) => { server = (p, init) => (p === path ? answer(init) : Promise.resolve(ready())); };

  it('gives up after 45 seconds, and Automatic leaves it alone until the reader tries again', async () => {
    at('/claude/translate', silence);
    const t = claude();
    const sent = outcome(t.translate(he, { signal: new AbortController().signal }));
    await wait(CLAUDE_QUIET_MS - 1);
    expect(sent.is).toBe('waiting');
    await wait(1);
    expect(sent.is).toBe('Error: Could not reach the sync server. Check this device’s internet connection.');
    expect(await t.availability()).toBe('no');
    resetReach();
    resetClaudeStatus();
    expect(await t.availability()).toBe('yes');
  });

  it('is waited for as long as pieces keep coming, and given up once they stop', async () => {
    at('/claude/translate', async (init) => inPieces([[0, line({ type: 'text', text: 'He ' })], [40_000, line({ type: 'text', text: 'left' })], [80_000, line({ type: 'text', text: '.' })]], init));
    const seen: string[] = [];
    const t = claude();
    const sent = outcome(t.translate(he, { onDelta: (s) => seen.push(s) }));
    await wait(80_000 + CLAUDE_QUIET_MS - 1);
    expect(seen).toEqual(['He ', 'He left', 'He left.']);
    expect(sent.is).toBe('waiting');
    await wait(1);
    expect(sent.is).toMatch(/^Error: Could not reach the sync server/);
    expect(await t.availability()).toBe('no');
  });

  it('answers a long passage whole, however long it takes', async () => {
    at('/claude/translate', async (init) => inPieces([[30_000, line({ type: 'text', text: 'He left.' })], [60_000, line({ type: 'done', stop: 'end_turn' })]], init, 60_000));
    const sent = outcome(claude().translate(he));
    await wait(60_000);
    expect(sent.is).toBe('He left.');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends quietly when the reader stops it, before the answer or in the middle of it', async () => {
    for (const answer of [silence, async (init?: RequestInit) => inPieces([[0, line({ type: 'text', text: 'He ' })]], init)]) {
      at('/claude/translate', answer);
      const ctl = new AbortController();
      const t = claude();
      const sent = outcome(t.translate(he, { signal: ctl.signal }));
      await wait(1000);
      ctl.abort();
      await wait(1);
      expect(sent.is).toMatch(/^AbortError/);
      expect(await t.availability()).toBe('yes');
    }
  });

  it('is not left alone for a request from before the connection came back', async () => {
    at('/claude/translate', silence);
    const old = outcome(claude().translate(he));
    await wait(40_000);
    online();
    expect((await fetchClaudeStatus()).ready).toBe(true);
    await wait(5000);
    expect(old.is).toMatch(/Could not reach the sync server/);
    expect(await claude().availability()).toBe('yes');
  });
});

describe('MyMemory, with nothing coming', () => {
  it('says that it could not be reached, and ends quietly only when the reader stops it', async () => {
    const t = createMyMemoryTranslator({ fetch: ((_url: string, init?: RequestInit) => silence(init)) as typeof fetch });
    const late = outcome(t.translate(he, { signal: new AbortController().signal }));
    await wait(20_000);
    expect(late.is).toBe('Error: Could not reach MyMemory. Check your connection.');
    const ctl = new AbortController();
    const stopped = outcome(t.translate(he, { signal: ctl.signal }));
    ctl.abort();
    await wait(1);
    expect(stopped.is).toMatch(/^AbortError/);
  });
});
