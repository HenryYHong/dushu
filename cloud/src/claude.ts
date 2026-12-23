// The Worker's own client for Claude: one POST to the Messages API, with as little work per request as there can be.
//
// On the Workers Free plan a request has about 10 ms of CPU time, and Cloudflare ends one that goes past it. The SDK's stream
// (which the Mac uses, scripts/claude-bridge.ts) handles every few words of the answer as an event of its own, keeping the whole
// message up to date at each: a page of a book saved ahead took 12 to 14 ms and was cut off mid-answer, every time, and the app
// could only say that it was waiting for the connection. So a long answer is asked for whole, and read once. A sentence or two
// still comes as it is written, read here by hand, a network chunk at a time.
//
// The request on the wire is the SDK's (tests/cloud/claude-client.test.ts holds the two together), and what goes wrong is
// thrown as the SDK's errors, so claudeServer.ts describeError has one set of words for both.
import Anthropic from '@anthropic-ai/sdk';
import type { ServerClient, ServerStream } from '../../src/translate/claudeServer';

const MESSAGES = 'https://api.anthropic.com/v1/messages?beta=true';
/** The answer to a passage of more characters than this is asked for whole: longer than a sentence or two. */
export const WHOLE_FROM = 300;
/** The longest wait for an answer to begin, and for a whole one to be written. */
const START_MS = 90_000;
const WHOLE_MS = 180_000;
/** Tries after the first, for what passes by itself (busy, a dropped connection), as the SDK does. */
const RETRIES = 2;
const RETRY = new Set([408, 409, 429]);

type Final = Awaited<ReturnType<ServerStream['finalMessage']>>;
type Usage = NonNullable<Final['usage']>;
export interface ClaudeClientOptions {
  /** Ask for the answer in one piece, for a long passage. */
  whole?: boolean;
  /** For tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** How long to wait before trying again: what the server asked for, within reason, or a moment that doubles. */
function pauseFor(res: Response | null, tries: number): number {
  const asked = Number(res?.headers.get('retry-after')) * 1000;
  return asked > 0 && asked <= 8000 ? asked : 500 * 2 ** tries;
}

/** One event of the stream, as far as it is read here. */
interface StreamEvent {
  type?: string;
  message?: { usage?: Usage; stop_reason?: string | null };
  delta?: { type?: string; text?: string; stop_reason?: string | null };
  usage?: Usage;
  error?: { type?: string; message?: string };
}

/** Reads the stream: the text of each network chunk goes to `say` in one piece, and only the events used here are parsed. */
async function readStream(res: Response, say: (text: string) => void, heard: () => void): Promise<Final> {
  if (!res.body) throw new Error('no answer');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let text = '';
  let stop: string | null = null;
  let usage: Usage = {};
  let ended = false;
  try {
    while (!ended) {
      const { done, value } = await reader.read();
      if (done) break;
      heard();
      pending += decoder.decode(value, { stream: true });
      let piece = '';
      let at = 0;
      for (let end: number; (end = pending.indexOf('\n', at)) >= 0; at = end + 1) {
        // What is not used (pings, the start and end of a block, thinking) is not parsed.
        if (!pending.startsWith('data:', at)) continue;
        const line = pending.slice(at + 5, end);
        if (!/"(?:text_delta|message_start|message_delta|message_stop|error)"/.test(line)) continue;
        const event = JSON.parse(line) as StreamEvent;
        if (event.type === 'content_block_delta') piece += event.delta?.type === 'text_delta' ? event.delta.text ?? '' : '';
        else if (event.type === 'message_start') usage = { ...event.message?.usage };
        else if (event.type === 'message_delta') { stop = event.delta?.stop_reason ?? stop; usage = { ...usage, ...event.usage }; }
        else if (event.type === 'message_stop') ended = true;
        else if (event.type === 'error') throw Anthropic.APIError.generate(event.error?.type === 'rate_limit_error' ? 429 : 529, event, undefined, res.headers);
      }
      pending = pending.slice(at);
      if (piece) { text += piece; say(piece); }
    }
  } finally { void reader.cancel().catch(() => {}); }
  if (!ended) throw new Error('the answer broke off');
  return { stop_reason: stop, content: [{ type: 'text', text }], usage };
}

export function claudeClient(apiKey: string, options: ClaudeClientOptions = {}): ServerClient {
  const whole = options.whole ?? false;
  const send = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function post(body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<Response> {
    const { betas, ...rest } = body;
    const init = {
      method: 'POST', signal, body: JSON.stringify(rest),
      headers: {
        'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01',
        ...(Array.isArray(betas) && betas.length ? { 'anthropic-beta': betas.join(',') } : {}),
      },
    };
    for (let tries = 0; ; tries++) {
      let res: Response | null = null;
      try { res = await send(MESSAGES, init); } catch (e) {
        if (signal?.aborted) throw e;
        if (tries >= RETRIES) throw new Anthropic.APIConnectionError({ cause: e instanceof Error ? e : undefined });
      }
      if (res?.ok) return res;
      const again = res?.headers.get('x-should-retry');
      if (res && (tries >= RETRIES || again === 'false' || !(again === 'true' || RETRY.has(res.status) || res.status >= 500))) {
        const text = await res.text().catch(() => '');
        let error: unknown;
        try { error = JSON.parse(text); } catch { /* not the API's own answer */ }
        throw Anthropic.APIError.generate(res.status, error as object | undefined, error ? undefined : text.slice(0, 200), res.headers);
      }
      void res?.body?.cancel().catch(() => {});
      await sleep(pauseFor(res, tries));
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    }
  }

  return {
    beta: { messages: { stream(body, opts) {
      const listeners: ((delta: string) => void)[] = [];
      const say = (text: string) => { if (text) for (const fn of listeners) fn(text); };
      const finalMessage = async (): Promise<Final> => {
        const ctl = new AbortController();
        let late = false;
        const giveUp = () => { late = true; ctl.abort(); };
        const stop = () => ctl.abort();
        if (opts?.signal?.aborted) stop(); else opts?.signal?.addEventListener('abort', stop);
        let timer = setTimeout(giveUp, whole ? WHOLE_MS : START_MS);
        try {
          const res = await post({ ...body, stream: !whole }, ctl.signal);
          if (whole) {
            const message = await res.json() as Final;
            say((message.content ?? []).map((b) => (b.type === 'text' ? b.text ?? '' : '')).join(''));
            return { ...message, content: message.content ?? [] };
          }
          clearTimeout(timer);
          return await readStream(res, say, () => { clearTimeout(timer); timer = setTimeout(giveUp, START_MS); });
        } catch (e) {
          if (late) throw new Anthropic.APIConnectionTimeoutError();
          if (opts?.signal?.aborted || e instanceof Anthropic.APIError) throw e;
          // The answer broke off on the way.
          throw new Anthropic.APIConnectionError({ cause: e instanceof Error ? e : undefined });
        } finally {
          clearTimeout(timer);
          opts?.signal?.removeEventListener('abort', stop);
        }
      };
      return { on: (_event, fn) => { listeners.push(fn); }, finalMessage };
    } } },
  };
}
