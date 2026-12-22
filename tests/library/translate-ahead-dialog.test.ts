// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://henryyhong.com/dushu/#/" }
// "Save translations" from its dialog, with the app's own translators and the sync server in process: what it says when the
// free translations of the day are used up, when the connection goes, and when it stops with the dialog closed.
import 'fake-indexeddb/auto';
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext, BookMeta } from '../../src/types';
import type { Env } from '../../cloud/src/worker';
import { resetReach } from '../../src/core/cloud';
import { forgetBookTranslations, forgetTranslations, hasBookTranslations, savedTranslation } from '../../src/core/savedTranslations';
import { openStore } from '../../src/store';
import { createSettingsStore } from '../../src/store/settings';
import { pickTranslator } from '../../src/translate';
import { resetAccountTranslator } from '../../src/translate/account';
import { createClaudeTranslator, resetClaudeStatus } from '../../src/translate/claude';
import { describeError } from '../../src/translate/claudeServer';
import { openTranslateAhead, pickAhead, planAhead, stopFor, translateAhead, unitOf } from '../../src/ui/library/translateAhead';
import { cloud, signedIn } from '../cloud/helpers';
import { loadTestDictionary } from '../helpers/data';

/** Qwen, answering every line with about as many words as it should have, for `neurons` a request. */
const ai = (neurons: number) => ({
  run: async (_model: string, input: { messages: { content: string }[] }) => {
    const text = /<text>\n([\s\S]*?)\n<\/text>/.exec(input.messages[1].content)![1];
    const content = text.split('\n').map((l) => `${/^\d+\. /.exec(l)?.[0] ?? ''}He walked home ${'and on '.repeat(Math.round(l.length / 4))}.`).join('\n');
    return { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { neurons } };
  },
});

let n = 0;
let ctx: AppContext;
let toast: ReturnType<typeof vi.fn>;
/** The network: false drops every request. */
let up = true;
/** What stands in for the server's answer to a translation, when a test sets it. */
let answer: ((init?: RequestInit) => Promise<Response>) | null = null;
let sent = 0;

async function addBook(paragraphs: number, size = 200): Promise<BookMeta> {
  const own = '山水火木金土日月天地';
  const text = (i: number) => `${own[Math.floor(i / 10)]}${own[i % 10]}${'他慢慢走回家去了'.repeat(size / 8)}`.slice(0, size - 1) + '。';
  return ctx.store.books.add({
    title: `书${++n}`, author: '作者', format: 'txt', script: 'simplified', assets: new Map(),
    chapters: [{ title: '一', blocks: Array.from({ length: paragraphs }, (_, i) => ({ t: 'p' as const, text: text(i) })) }],
  });
}
async function server(env: object, released = false): Promise<void> {
  const c = cloud(env as Partial<Env>, { released: () => released });
  const quiet = vi.spyOn(console, 'log').mockImplementation(() => {});
  const token = await signedIn(c);
  quiet.mockRestore();
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, location.href);
    if (!up) throw new TypeError('Load failed');
    if (pathname === '/ai/translate') { sent++; if (answer) return answer(init); }
    init?.signal?.throwIfAborted();
    return c.call(pathname, { method: init?.method, body: init?.body, headers: Object.fromEntries(new Headers(init?.headers)) });
  });
  localStorage.setItem('dushu.cloud.v1', JSON.stringify({ token, email: 'reader@example.com' }));
}
const fresh = () => { resetReach(); resetClaudeStatus(); resetAccountTranslator(); };

/** Holds the answers to translations back until the function it returns is called. */
function later(response: () => Response): () => void {
  let go = () => {};
  const asked = new Promise<void>((resolve) => { go = resolve; });
  answer = () => asked.then(response);
  return go;
}

const line = () => document.querySelector('.lib-ahead-line')?.textContent ?? '';
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name)!;
const said = (text: string | RegExp) => vi.waitFor(() => expect(line()).toMatch(text), { timeout: 5000, interval: 5 });
const open = async (book: BookMeta) => { const closed = openTranslateAhead(ctx, book, book.title); await said(/to translate|saved on this device|used up|stopped|reached now|No |translated/); return closed; };
const close = () => button('Close').click();

beforeEach(async () => {
  localStorage.clear();
  up = true; answer = null; sent = 0;
  fresh();
  await forgetTranslations('zh');
  const dict = await loadTestDictionary();
  toast = vi.fn();
  ctx = { dict: async () => dict, dictSync: () => dict, settings: createSettingsStore(), store: await openStore(`ahead-${++n}`), navigate() {}, toast } as unknown as AppContext;
});
afterEach(async () => {
  // The job lives on past its dialog: the next test starts with neither.
  document.querySelectorAll('dialog').forEach((d) => d.dispatchEvent(new Event('cancel', { cancelable: true })));
  for (const book of await ctx.store.books.list()) await stopFor(book.id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('when the day’s free translations are used up', () => {
  // The Worker that is live now does not know that these requests are marked.
  it.each([['the server that counts them apart', false], ['the server from before', true]])('says so and when they come back, also when it is opened again (%s)', async (_which, released) => {
    await server({ AI: ai(40) }, released);
    const book = await addBook(100);
    void open(book);
    // A day covers about 17,000 characters.
    await said('100 paragraphs to translate, with Qwen (through your account). A day’s free allowance covers about 90 of these paragraphs. What is done is kept, and the rest goes on by itself the next day, while LinguPengu is open.');
    button('Save').click();
    // 20 requests of 40 neurons, two paragraphs in each.
    await said(/^It stopped: Today’s free translations are used up\. They come back at \d+:\d\d [AP]M\. 40 are saved already\. In the queue\. It goes on by itself later, while LinguPengu is open and online\.$/);
    expect(sent).toBeLessThanOrEqual(22);
    close();
    void open(book);
    await said(/^Today’s free translations are used up\. They come back at \d+:\d\d [AP]M\. 40 are saved already\. In the queue\./);
    // It has its turn: there is nothing to press.
    expect(document.querySelector<HTMLButtonElement>('dialog .btn-primary')!.hidden).toBe(true);
    close();
    // What is tapped still has its own share, on the server that has one for it.
    const tapped = await pickTranslator(ctx.settings.get(), await ctx.dict());
    expect(tapped.id).toBe(released ? 'gloss' : 'account');
    if (!released) expect(await tapped.translate({ text: '他走回家去了。', mode: 'translate' })).toContain('He walked home');
    // The next day it goes on.
    const tomorrow = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000 + 1;
    vi.spyOn(Date, 'now').mockReturnValue(tomorrow);
    resetReach();
    void open(book);
    await said(/^60 paragraphs to translate, with Qwen/);
    expect(button('Save').disabled).toBe(false);
  });
  it('goes on with Chrome’s own model where there is one', async () => {
    await server({ AI: ai(900) });
    vi.stubGlobal('Translator', { availability: async () => 'available', create: async () => ({ translate: async () => 'He left.' }) });
    const [settings, dict] = [ctx.settings.get(), await ctx.dict()];
    const first = await pickAhead(settings, dict);
    expect(first.id).toBe('account');
    await first.translate({ text: '他走了。', mode: 'translate' });
    await expect(first.translate({ text: '他走了。', mode: 'translate' })).rejects.toThrow('used up');
    expect((await pickAhead(settings, dict)).id).toBe('chrome');
    expect((await pickTranslator(settings, dict)).id).toBe('account');
  });
  it('asks a reader who is signed out to connect and sign in', async () => {
    await server({});
    localStorage.removeItem('dushu.cloud.v1');
    void open(await addBook(3));
    await said('No sentence translator can be reached now. Connect to the internet and sign in, then try again.');
  });
});

describe('when the connection goes', () => {
  const lose = async (book: BookMeta) => {
    void open(book);
    await said('to translate');
    up = false;
    button('Save').click();
    await said(/^Waiting for the connection\. 0 of 9 paragraphs are saved, and it goes on by itself\.$/);
  };
  it('says that it is waiting, and goes on by itself when the device is online again', async () => {
    await server({ AI: ai(4) });
    await lose(await addBook(9));
    up = true;
    window.dispatchEvent(new Event('online'));
    await said('Everything here is saved on this device.');
  });
  it('Stop ends the wait at once', async () => {
    await server({ AI: ai(4) });
    await lose(await addBook(9));
    button('Stop').click();
    await said(/^Stopped\. What was done is kept\. (No sentence translator|9 paragraphs)/);
  });
  it('ends when the device is signed out meanwhile, and says that', async () => {
    await server({ AI: ai(4) });
    answer = async () => new Response(JSON.stringify({ error: 'Sign in again.', code: 'unauthorized' }), { status: 401 });
    void open(await addBook(9));
    await said('to translate');
    button('Save').click();
    await said('It stopped: This device is signed out. Sign in again to translate sentences.');
  });
});

describe('with the dialog closed', () => {
  it('a job that failed is told for a minute, and again in its own book’s dialog, once', async () => {
    await server({ AI: ai(900) });
    const [book, other] = [await addBook(9), await addBook(3)];
    void open(book);
    await said('to translate');
    button('Save').click();
    close();
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toMatch(new RegExp(`^Saving translations of “${book.title}” stopped: Today’s free translations are used up`));
    expect(toast.mock.calls[0][1]).toEqual({ ms: 60_000 });
    void open(other);
    await said(/^Today’s free/);
    close();
    void open(book);
    await said(/^It stopped: Today’s free/);
    close();
    void open(book);
    await said(/^Today’s free/);
  });
  it('one that missed paragraphs does not say that all of them are saved', async () => {
    await server({ AI: ai(4) });
    answer = async () => new Response(JSON.stringify({ text: '' }));
    const book = await addBook(1);
    void open(book);
    await said('to translate');
    button('Save').click();
    close();
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0]).toBe(`“${book.title}”: Done, but 1 paragraph could not be translated.`);
  });
  it('another book’s dialog names the book whose job stopped', async () => {
    await server({ AI: ai(4) });
    const [book, other] = [await addBook(9), await addBook(3)];
    const reply = later(() => new Response(JSON.stringify({ error: 'Used up.', code: 'daily_limit' }), { status: 429 }));
    void open(book);
    await said('to translate');
    button('Save').click();
    close();
    void openTranslateAhead(ctx, other, other.title);
    await said(/^3 paragraphs to translate/);
    await vi.waitFor(() => expect(document.querySelector('.lib-ahead-queue')!.textContent).toBe(`${book.title}0 of 9 paragraphs`));
    await vi.waitFor(() => expect(sent).toBeGreaterThan(0));
    reply();
    await said(new RegExp(`^Saving translations of “${book.title}” stopped: Today’s free translations are used up`));
  });
  it('a deleted book’s job ends, and stores nothing after that', async () => {
    await server({ AI: ai(4) });
    const book = await addBook(9);
    const reply = later(() => new Response(JSON.stringify({ text: '1. He left.\n2. He left.' })));
    void open(book);
    await said('to translate');
    button('Save').click();
    close();
    await vi.waitFor(() => expect(sent).toBeGreaterThan(0));
    const ended = stopFor(book.id);
    reply();
    await ended;
    await forgetBookTranslations(book.id);
    const asked = sent;
    await new Promise((r) => { setTimeout(r, 30); });
    expect(sent).toBe(asked);
    expect(await hasBookTranslations(book.id)).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('the language', () => {
  it('is the one the plan was made in, whatever is chosen before the job begins', async () => {
    await server({ AI: ai(4) });
    const bodies: { to?: string }[] = [];
    answer = async (init) => { bodies.push(JSON.parse(String(init!.body))); return new Response(JSON.stringify({ text: 'He left.' })); };
    const book = await addBook(1);
    void open(book);
    await said('to translate');
    button('Save').click();
    ctx.settings.set({ translateTo: 'fr' });
    await vi.waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    expect(bodies[0].to).toBeUndefined();
    await vi.waitFor(async () => expect(await hasBookTranslations(book.id)).toBe(true));
    ctx.settings.set({ translateTo: 'en' });
    const { todo, saved, into } = await planAhead(ctx, book, 0, 1, await ctx.dict());
    expect([todo.length, saved, into]).toEqual([0, 1, 'en']);
  });
});

describe('Claude', () => {
  /** A short job with the app's own Claude translator, whose `fail`-th request fails with `how`. */
  const job = async (how: () => Response | Promise<Response>, fail = 2) => {
    localStorage.setItem('dushu.cloud.v1', JSON.stringify({ token: 't', email: 'reader@example.com' }));
    let asked = 0;
    let waited = 0;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (/status$/.test(input)) return new Response(JSON.stringify({ configured: true }));
      if (!/translate$/.test(input)) return new Response('{}');
      if (++asked === fail) return how();
      const { text } = JSON.parse(String(init!.body)) as { text: string };
      return new Response(`${JSON.stringify({ type: 'text', text: text.split('\n').map((l) => `${/^\d+\. /.exec(l)?.[0] ?? ''}He left.`).join('\n') })}\n${JSON.stringify({ type: 'done', stop: 'end_turn' })}\n`);
    });
    fresh();
    const todo = Array.from({ length: 6 }, (_, i) => unitOf(`${i}他走了${'很远'.repeat(500)}。`, (t) => `zh:en:${t}`));
    const end = await translateAhead(todo, createClaudeTranslator(ctx.settings.get()), {
      bookId: 'b', to: 'en', signal: new AbortController().signal, waits: [1, 1, 1], onProgress: (p) => { if (p.waiting) waited++; },
    });
    return { ...end, asked, waited: waited > 0, first: await savedTranslation(todo[0].key) };
  };
  it('waits for a request that got no answer, or broke off, and for one that Claude was too busy for', async () => {
    const broken = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"type":"text","text":"He"}\n')); setTimeout(() => c.error(new TypeError('Load failed')), 1); } }));
    const said = (e: unknown, home: 'mac' | 'cloud') => { const f = describeError(e, home); return () => new Response(JSON.stringify({ code: f.code, error: f.message }), { status: f.status }); };
    const api = (status: number) => Anthropic.APIError.generate(status, {}, 'x', new Headers());
    const failures: Record<string, () => Response | Promise<Response>> = {
      'no answer': () => Promise.reject(new TypeError('Load failed')),
      'a broken answer': broken,
      'half an answer': () => new Response('{"type":"text","text":"He"}\n'),
      'the Mac is busy': () => new Response(JSON.stringify({ code: 'busy', error: 'Your Mac is already translating several passages. Try again in a moment.' }), { status: 429 }),
      'an error partway': () => new Response('{"type":"error","code":"upstream_unavailable","message":"Claude is having trouble right now."}\n'),
      'a rate limit': said(api(429), 'cloud'),
      'an overloaded service': said(api(529), 'cloud'),
      'a slow answer': said(new Anthropic.APIConnectionTimeoutError(), 'cloud'),
      'no way to Claude': said(new Anthropic.APIConnectionError({ message: 'x' }), 'cloud'),
      'no way to Claude from the Mac': said(new Anthropic.APIConnectionError({ message: 'x' }), 'mac'),
    };
    for (const [name, how] of Object.entries(failures)) {
      expect(await job(how), name).toMatchObject({ state: 'done', done: 6, missed: 0, asked: 7, waited: true });
      await forgetTranslations('zh');
    }
  });
  it('ends at once when its key has no money left', async () => {
    expect(await job(() => new Response(JSON.stringify({ code: 'credit', error: 'Out of credit.' }), { status: 402 }), 1)).toMatchObject({ state: 'failed', reason: 'Out of credit.', waited: false });
  });
});
