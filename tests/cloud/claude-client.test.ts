// The Worker's own Claude client (cloud/src/claude.ts): it asks as the SDK does, takes a long passage's answer in one piece,
// and names what goes wrong with the SDK's errors.
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WHOLE_FROM, claudeClient, type ClaudeClientOptions } from '../../cloud/src/claude';
import type { Env } from '../../cloud/src/worker';
import { claudeBody, describeError, parseTranslateBody, runClaude, type ParsedRequest, type ServerClient } from '../../src/translate/claudeServer';
import { cloud, signedIn } from './helpers';

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const request = (text = '银行关门了。', model = 'claude-sonnet-5-5'): ParsedRequest => {
  const parsed = parseTranslateBody({ text, mode: 'translate', model });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.request;
};
const sse = (...events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const delta = (text: string) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const START = { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 1 } } };
const OPEN = { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } };
const CLOSE = { type: 'content_block_stop', index: 0 };
const END = [{ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }, { type: 'message_stop' }];
const PING = { type: 'ping' };
const MESSAGE = { id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'The bank ' }, { type: 'text', text: 'is closed.' }], usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 9 } };

/** A stream sent in the pieces given, whatever they cut through. */
function pieces(...parts: Uint8Array[]): Response {
  return new Response(new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
}
const bytes = (s: string) => new TextEncoder().encode(s);

/** Runs one request with a stand-in for the API, and says what was asked, what came and how it ended. */
async function run(answers: (() => Response | Promise<Response>)[], options: ClaudeClientOptions = {}, req = request(), signal = new AbortController().signal) {
  const asked: { url: string; init: RequestInit }[] = [];
  const slept: number[] = [];
  const client = claudeClient('test-key', { sleep: async (ms) => { slept.push(ms); }, ...options, fetch: (async (url: string, init: RequestInit) => {
    asked.push({ url: String(url), init });
    return answers[Math.min(asked.length, answers.length) - 1]();
  }) as typeof fetch });
  const said: string[] = [];
  const result = await runClaude(client, req, 'low', signal, (d) => said.push(d)).catch((e: unknown) => e);
  return { asked, slept, said, result };
}
const failed = (status: number, type = 'overloaded_error', headers: Record<string, string> = {}) => () => new Response(JSON.stringify({ type: 'error', error: { type, message: 'no' } }), { status, headers });

describe('the Worker’s Claude client', () => {
  it('asks as the SDK does', async () => {
    for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
      const req = request(undefined, model);
      const ours = (await run([() => pieces(bytes(sse(START, OPEN, delta('Hi'), CLOSE, ...END)))], {}, req)).asked[0];
      let sdk: { url: string; init: RequestInit } | null = null;
      const theirs = new Anthropic({ apiKey: 'test-key', maxRetries: 0, fetch: (async (url: string, init: RequestInit) => {
        sdk = { url: String(url), init };
        return pieces(bytes(sse(START, OPEN, delta('Hi'), CLOSE, ...END)));
      }) as typeof fetch });
      const seen = await runClaude(theirs as unknown as ServerClient, req, 'low', new AbortController().signal, () => {});
      expect(seen).toMatchObject({ stop: 'end_turn', usage: { input: 120, output: 9 } });
      expect(ours.url).toBe(sdk!.url);
      expect(JSON.parse(String(ours.init.body))).toEqual(JSON.parse(String(sdk!.init.body)));
      const theirHeaders = new Headers(sdk!.init.headers);
      const ourHeaders = new Headers(ours.init.headers);
      for (const name of ['content-type', 'x-api-key', 'anthropic-version', 'anthropic-beta']) expect(ourHeaders.get(name), name).toBe(theirHeaders.get(name));
    }
    expect(claudeBody(request(), 'low').betas).toEqual(['server-side-fallback-2026-07-01']);
  });

  it('takes a long passage’s answer in one piece', async () => {
    const { asked, said, result } = await run([() => Response.json(MESSAGE)], { whole: true });
    expect(JSON.parse(String(asked[0].init.body))).toMatchObject({ stream: false });
    expect(said).toEqual(['The bank is closed.']);
    expect(result).toEqual({ stop: 'end_turn', usage: { input: 120, output: 9 } });
  });

  it('passes a short answer on as it comes, a network chunk at a time, wherever the chunks are cut', async () => {
    const all = bytes(sse(START, OPEN, PING, delta('“Café” '), delta('is '), delta('the ← place.'), CLOSE, ...END));
    const one = await run([() => pieces(all)]);
    expect(one.said).toEqual(['“Café” is the ← place.']);
    expect(one.result).toEqual({ stop: 'end_turn', usage: { input: 120, output: 9 } });
    for (const size of [1, 7, 64]) {
      const cut = Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
      const many = await run([() => pieces(...cut)]);
      expect(many.said.join('')).toBe('“Café” is the ← place.');
      expect(many.result).toEqual(one.result);
    }
  });

  it('says that an answer broke off, or that Claude is busy partway, as trouble that passes', async () => {
    const broke = await run([() => pieces(bytes(sse(START, OPEN, delta('The bank '))))]);
    expect(describeError(broke.result, 'cloud')).toMatchObject({ code: 'upstream_connection' });
    const busy = await run([() => pieces(bytes(sse(START, OPEN, delta('The '), { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })))]);
    expect(describeError(busy.result, 'cloud')).toMatchObject({ code: 'upstream_unavailable' });
  });

  it('tries again when busy or cut off, waits as it is told to, and not for what will not pass', async () => {
    const passes = await run([failed(529), failed(429, 'rate_limit_error', { 'retry-after': '3' }), () => Response.json(MESSAGE)], { whole: true });
    expect(passes.asked).toHaveLength(3);
    expect(passes.slept).toEqual([500, 3000]);
    expect(passes.said).toEqual(['The bank is closed.']);
    const down = await run([() => { throw new TypeError('network'); }], { whole: true });
    expect(down.asked).toHaveLength(3);
    expect(describeError(down.result, 'cloud')).toMatchObject({ code: 'upstream_connection' });
    for (const [status, type, code] of [[401, 'authentication_error', 'upstream_auth'], [403, 'permission_error', 'upstream_permission'], [404, 'not_found_error', 'upstream_model'], [400, 'invalid_request_error', 'upstream_request']] as const) {
      const r = await run([failed(status, type)], { whole: true });
      expect(r.asked).toHaveLength(1);
      expect(describeError(r.result, 'cloud')).toMatchObject({ code });
    }
    const credit = await run([() => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }), { status: 400 })]);
    expect(describeError(credit.result, 'cloud')).toMatchObject({ code: 'credit' });
    const limited = await run([failed(429, 'rate_limit_error')]);
    expect(describeError(limited.result, 'cloud')).toMatchObject({ code: 'rate_limit' });
  });

  it('ends when the reader stops it, and gives up on an answer that never comes', async () => {
    const forever = (signal: () => AbortSignal | null | undefined) => () => new Promise<Response>((_, no) => { signal()?.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError'))); });
    for (const whole of [true, false]) {
      const ctl = new AbortController();
      let inner: AbortSignal | null | undefined;
      const client = claudeClient('k', { whole, fetch: ((_u: string, init: RequestInit) => { inner = init.signal; return forever(() => inner)(); }) as typeof fetch });
      const ended = runClaude(client, request(), 'low', ctl.signal, () => {}).catch((e: unknown) => e);
      ctl.abort();
      expect((await ended as Error).name).toBe('AbortError');
      vi.useFakeTimers();
      const late = runClaude(client, request(), 'low', new AbortController().signal, () => {}).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(181_000);
      expect(describeError(await late, 'cloud')).toMatchObject({ code: 'upstream_timeout' });
      vi.useRealTimers();
    }
  });

  it('is what the account uses: whole for a page saved ahead, with a sign of life while it is written', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const bodies: Record<string, unknown>[] = [];
    let answer = () => {};
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.stream) return pieces(bytes(sse(START, OPEN, delta('Closed.'), CLOSE, ...END)));
      await new Promise<void>((r) => { answer = r; });
      return Response.json(MESSAGE);
    });
    const c = cloud({ OWNER_EMAILS: 'reader@example.com', ANTHROPIC_API_KEY: 'test-key' } as Partial<Env>);
    const token = await signedIn(c);
    const short = await c.post('/claude/translate', { text: '银行关门了。', mode: 'translate' }, token);
    expect((await short.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown)).toEqual([{ type: 'text', text: 'Closed.' }, { type: 'done', stop: 'end_turn', usage: { input: 120, output: 9 } }]);
    const long = await c.post('/claude/translate', { text: '银行关门了。'.repeat(WHOLE_FROM / 6 + 1), mode: 'translate' }, token);
    const text = long.text();
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(31_000);
    answer();
    expect(bodies.map((b) => b.stream)).toEqual([true, false]);
    expect(await text).toBe('\n\n' + JSON.stringify({ type: 'text', text: 'The bank is closed.' }) + '\n' + JSON.stringify({ type: 'done', stop: 'end_turn', usage: { input: 120, output: 9 } }) + '\n');
    expect(vi.getTimerCount()).toBe(0);
  });
});
