// Claude through the owner's sync account, or their Mac. The browser holds no key: the account's server (cloud/src/worker.ts,
// the key a Cloudflare secret) or the Mac (scripts/claude-bridge.ts, the key in a file) builds the prompt and streams the answer
// back, the same way (src/translate/claudeServer.ts). A device signed in uses the account, so Claude works anywhere; one that
// is not uses the Mac. This module is the client of both and their availability check.
import { quietLimit, timeLimit } from '../core/timeLimit';
import { bridgeFetch, hasMacBridge } from '../core/macBridge';
import { CLOUD_EVENT, QUESTION_MS, cloudDown, cloudFetch, cloudSession, inTime, missed } from '../core/cloud';
import type { Settings, TranslateRequest, Translator } from '../types';
import { CLAUDE_LIMITS, DEFAULT_CLAUDE_MODEL } from './claudePrompts';
import { langId } from '../lang/active';
import type { LangId } from '../lang/types';
import { answeredInto, targetField } from './targets';
import { tt, ttm } from '../i18n';

export { buildUserMessage, CLAUDE_MODELS, DEFAULT_CLAUDE_MODEL, SYSTEM_PROMPTS } from './claudePrompts';

export interface ClaudeStatus {
  /** The Mac answered. */
  reachable: boolean;
  /** The Mac answered but would not accept this device. */
  denied: boolean;
  /** A key file is set up on the Mac. */
  configured: boolean;
  /** Reachable, configured and under today's limit. */
  ready: boolean;
  problem?: string;
  /** The account is not the owner's: Claude on the owner's key is not for it. */
  ownerOnly?: boolean;
  warning?: string;
  limitMessage?: string;
  usage?: { day: string; requests: number; inputTokens: number; outputTokens: number };
  limits?: { requests: number; inputTokens: number };
}

export interface ClaudeDeps {
  /** A bridge fetch; tests pass a fake. */
  fetch?: (path: string, init?: RequestInit) => Promise<Response>;
  hasBridge?: () => boolean;
  /**
   * The language of the text when it is not the book's: a word card's meanings are in the dictionary's (English, or Chinese in
   * the English library; translate/meanings.ts). The request then names that language, as a book in it would.
   */
  source?: LangId;
}

const DOWN: ClaudeStatus = { reachable: false, denied: false, configured: false, ready: false };

/** Through the account when signed in, else the Mac: a bridge path ('/api/claude/…') sent to whichever holds the key. */
function claudeFetch(path: string, init?: RequestInit): Promise<Response> {
  if (!cloudSession()) return bridgeFetch(path, init);
  return cloudFetch(path.replace(/^\/api\/claude/, '/claude'), init) ?? Promise.reject(new TypeError('Signed out'));
}
const viaAccount = () => !!cloudSession();
/** Whether Claude has somewhere to go: the account (signed in) or the Mac. */
export const hasClaudeRoute = (): boolean => viaAccount() || hasMacBridge();
const STATUS_TTL = 8000;
const BLOCK_MS = 60000;
/** The longest wait with nothing coming, before the answer starts and between two pieces of it. */
export const CLAUDE_QUIET_MS = 45_000;

let cached: { at: number; value: ClaudeStatus } | null = null;
let blocked: { until: number } | null = null;
let resetAt = 0;

/** Forget what was learned (tests, trying again, and after the Mac connection changes). */
export function resetClaudeStatus(): void { cached = null; blocked = null; resetAt = Date.now(); }
// Signing in or out changes where Claude goes, and the connection coming back ends a block for having had none.
globalThis.addEventListener?.(CLOUD_EVENT, resetClaudeStatus);
globalThis.addEventListener?.('online', resetClaudeStatus);

/** What the Mac says about Claude: reachable, key configured, today's use. Cached for a few seconds. */
export async function fetchClaudeStatus(opts: { signal?: AbortSignal; force?: boolean } & ClaudeDeps = {}): Promise<ClaudeStatus> {
  const bridge = opts.hasBridge ?? hasClaudeRoute;
  if (!bridge()) return DOWN;
  if (opts.force) blocked = null;
  if (!opts.force && cached && Date.now() - cached.at < STATUS_TTL) return cached.value;
  // The account's server did not answer a moment ago (a plane's Wi-Fi with no internet): not asked again on every tap.
  if (!opts.force && !opts.fetch && viaAccount() && cloudDown()) return DOWN;
  const account = viaAccount();
  const since = resetAt;
  // Kept, unless everything was forgotten while it was asked (another account, trying again).
  const keep = (value: ClaudeStatus): ClaudeStatus => {
    if (since === resetAt) cached = { at: Date.now(), value };
    return value;
  };
  const asked = askStatus(opts.fetch ?? claudeFetch, timeLimit(account ? QUESTION_MS : 2500, opts.signal));
  let value: ClaudeStatus | null;
  try {
    // The account's server is waited for a few seconds only, but its answer is kept however late it comes, so the next tap has it.
    value = account ? await inTime(asked) : await asked;
    if (!value) void asked.then(keep, () => {});
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    value = null;
  }
  return keep(value ?? DOWN);
}

/** One request for the status. Rejects when there is no answer. */
async function askStatus(call: NonNullable<ClaudeDeps['fetch']>, signal: AbortSignal): Promise<ClaudeStatus> {
  const response = await call('/api/claude/status', { signal });
  if (response.status === 401) return { ...DOWN, reachable: true, denied: true, problem: tt('This device is signed out of sync. Sign in again to use Claude.') };
  if (response.status === 403) return { ...DOWN, reachable: true, denied: true, problem: tt(MAC_DENIED) };
  if (!response.ok) return DOWN;
  const data = await response.json() as Record<string, any>;
  const configured = data.configured === true;
  return {
    reachable: true, denied: false, configured,
    ready: configured && data.limitReached !== true && !(blocked && Date.now() < blocked.until),
    problem: typeof data.problem === 'string' ? data.problem : undefined,
    ...(data.ownerOnly === true ? { ownerOnly: true } : {}),
    warning: typeof data.warning === 'string' ? data.warning : undefined,
    limitMessage: typeof data.limitMessage === 'string' ? data.limitMessage : undefined,
    usage: data.usage && typeof data.usage === 'object' ? data.usage : undefined,
    limits: data.limits && typeof data.limits === 'object' ? data.limits : undefined,
  };
}

/**
 * Whether Claude was ready the last time anyone asked, without asking again: for a label or a button that has to be drawn
 * at once (the Explain button). The status is checked when a translator is picked, so it is warm by then.
 */
export function claudeReadySync(settings: Pick<Settings, 'localOnly'>, hasBridge: () => boolean = hasClaudeRoute): boolean {
  return !settings.localOnly && hasBridge() && cached?.value.ready === true && !(blocked && Date.now() < blocked.until);
}

/** Errors that will repeat if the same request is sent again soon: automatic mode stops choosing Claude for a minute. */
const STICKY = new Set(['daily_limit', 'no_key', 'upstream_auth', 'upstream_permission', 'upstream_model', 'credit', 'unreachable', 'denied']);
function noteFailure(code: string): void {
  if (!STICKY.has(code)) return;
  blocked = { until: Date.now() + BLOCK_MS };
  cached = null;
}

const NETWORK = ttm('Could not reach your Mac. Keep it awake and connected to Tailscale.');
const NETWORK_ACCOUNT = ttm('Could not reach the sync server. Check this device’s internet connection.');
const MAC_DENIED = ttm('Your Mac did not accept this device. Sign in to Tailscale with the Mac owner\'s account.');

class ClaudeError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'ClaudeError'; }
}

/** Each line of the answer as it comes; `heard` is told of every piece. */
async function readLines(response: Response, heard: () => void, onLine: (line: string) => void): Promise<void> {
  if (!response.body) {
    for (const line of (await response.text()).split('\n')) if (line.trim()) onLine(line);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      heard();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (line.trim()) onLine(line);
      }
      if (done) break;
    }
    if (pending.trim()) onLine(pending);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

export function createClaudeTranslator(
  settings: Pick<Settings, 'claudeModel' | 'localOnly'>,
  deps: ClaudeDeps = {},
): Translator {
  const call = deps.fetch ?? claudeFetch;
  const bridge = deps.hasBridge ?? hasClaudeRoute;
  const where = () => (deps.fetch ? 'mac' : viaAccount() ? 'account' : 'mac');
  const source = (): LangId => deps.source ?? langId();
  return {
    id: 'claude',
    get label() { return where() === 'account' ? tt('Claude (through your account)') : tt('Claude (through your Mac)'); },
    async availability() {
      if (settings.localOnly || !bridge()) return 'no';
      if (blocked && Date.now() < blocked.until) return 'no';
      return (await fetchClaudeStatus({ fetch: deps.fetch, hasBridge: bridge })).ready ? 'yes' : 'no';
    },
    async translate(req: TranslateRequest, opts) {
      if (settings.localOnly) throw new Error(tt('Local only is on, so this sentence stays on this device. Turn it off in Settings to use Claude.'));
      if (!bridge()) throw new Error(tt('Sign in, or connect this device to your Mac, in Settings to use Claude.'));
      if (req.text.trim().length > CLAUDE_LIMITS.text) throw new Error(tt('That passage is too long for one request. Select a shorter one.'));
      if (opts?.signal?.aborted) throw new DOMException('Translation canceled', 'AbortError');
      const quiet = quietLimit(CLAUDE_QUIET_MS, opts?.signal);
      // No answer, or one that stopped coming. Automatic leaves Claude alone for a while, unless this request is from before
      // the reader tried again or, on the account, before the server answered another one (cloud.ts).
      const unreachable = (): Error => {
        const account = where() === 'account';
        if (account) missed(quiet.since);
        if (quiet.since >= resetAt && (!account || cloudDown())) noteFailure('unreachable');
        return new Error(tt(account ? NETWORK_ACCOUNT : NETWORK));
      };
      let response: Response;
      try {
        response = await call('/api/claude/translate', {
          method: 'POST', signal: quiet.signal,
          headers: { 'Content-Type': 'application/json' },
          // `to` only for a language other than English, so a request into English is the one the Mac has always had.
          body: JSON.stringify({ text: req.text, context: req.context, mode: req.mode, terms: req.terms, ...(source() === 'zh' ? {} : { lang: source() }),
            ...targetField(req.to, source()), model: settings.claudeModel || DEFAULT_CLAUDE_MODEL }),
        });
        quiet.heard();
      } catch (e) {
        quiet.end();
        if (opts?.signal?.aborted) throw e;
        throw unreachable();
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string; code?: string } | null;
        quiet.end();
        if (response.status === 401) {
          noteFailure('denied');
          throw new Error(tt('This device is signed out of sync. Sign in again in Settings to use Claude.'));
        }
        if (response.status === 403) {
          noteFailure('denied');
          throw new Error(tt(MAC_DENIED));
        }
        const code = data?.code ?? 'error';
        // The server's own message stays as it sent it.
        const message = data?.error ?? (where() === 'account'
          ? tt('Claude through your account failed ({status}).', { status: response.status })
          : tt('Claude through your Mac failed ({status}).', { status: response.status }));
        noteFailure(code);
        throw new Error(message);
      }
      let text = '';
      let stop: string | null = null;
      let finished = false;
      let into: unknown;
      try {
        await readLines(response, quiet.heard, line => {
          let event: { type?: string; text?: string; stop?: string | null; message?: string; code?: string; to?: unknown };
          try { event = JSON.parse(line); } catch { return; }
          if (event.type === 'text' && typeof event.text === 'string') { text += event.text; opts?.onDelta?.(text); }
          else if (event.type === 'done') { finished = true; stop = event.stop ?? null; into = event.to; }
          else if (event.type === 'error') throw new ClaudeError(event.message || tt('Claude failed partway through.'), event.code ?? 'error');
        });
      } catch (e) {
        if (e instanceof ClaudeError) { noteFailure(e.code); throw e; }
        if (opts?.signal?.aborted) throw e;
        if (quiet.signal.aborted) throw unreachable();
        throw new Error(tt('The connection to your Mac ended before Claude finished. Try again.'));
      } finally { quiet.end(); }
      if (!finished) throw new Error(tt('The connection to your Mac ended before Claude finished. Try again.'));
      if (!text.trim()) throw new Error(tt('Claude sent back an empty answer. Try again.'));
      const answered = answeredInto(req.to, into, source());
      if (answered) opts?.onInto?.(answered);
      return stop === 'max_tokens' ? text.trim() + ' …' : text.trim();
    },
  };
}
