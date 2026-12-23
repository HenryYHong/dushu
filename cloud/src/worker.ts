// Dushu's sync account online: a device signs in with Google, a passkey or an emailed code and then syncs exactly as it would
// with the owner's Mac (src/core/sync.ts speaks the same exchange). One Durable Object per account holds it (account.ts), so
// its requests run one at a time: per email (a code or Google), or per passkey account. Another holds what they all share:
// the daily counts, the passkey challenges, the owner's invites and the Google nonces already used. Sessions are bearer tokens
// '<account id>.<secret>': only the secret's SHA-256 is stored. Read-aloud and sentence translation for everyone signed in use
// Workers AI, kept together under its free daily allowance (SPEECH_MAX_CHARS, TRANSLATE_NEURONS). A third object, the
// directory, lists the accounts by time zone, so the hourly cron can send review reminders at each person's 6 PM (directory.ts,
// followups.ts, push.ts).
import { verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON, type WebAuthnCredential } from '@simplewebauthn/server';
import { isoBase64URL, isoUint8Array } from '@simplewebauthn/server/helpers';
import { AccountCore, BOOK_CHUNK, CloudError, LimitsCore, OWNER_ONLY_CLAUDE, allowedEmail, normalEmail, type ClaudeLimits, type Invite, type PasskeyRecord, type SignedIn, type Take } from './account';
import { sqlDirectory, sqlLimits, sqlStore, type SqlStorage } from './sqlStore';
import { WHOLE_FROM, claudeClient } from './claude';
import { codeEmail, logMailer, resendMailer, type Mailer } from './mail';
import { DirectoryCore, FOLLOWUP_BATCH } from './directory';
import { EMAIL_GAP_MS, FOLLOWUP_EMAILS, runFollowup, unsubscribePage, type FollowupDeps } from './followups';
import { vapidKeys } from './push';
import { verifyGoogleIdToken } from './google';
import { SYNC_LIMITS, SyncError, syncLang } from '../../src/core/syncExchange';
import { CLAUDE_MODELS, DEFAULT_CLAUDE_MODEL } from '../../src/translate/claudePrompts';
import { describeError, parseTranslateBody, runClaude, targetEcho, type ServerClient } from '../../src/translate/claudeServer';
import { ACCOUNT_TEXT, contextWindow, translateChecked, unverifiedDetail } from '../../src/translate/prompt';
import { wordSenseHint } from '../../src/translate/contextSense';

export interface DurableObjectId { toString(): string }
export interface DurableObjectStub { fetch(input: string, init?: RequestInit): Promise<Response> }
export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  idFromString(id: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}
interface DurableObjectState {
  id: DurableObjectId;
  storage: { sql: SqlStorage; setAlarm(at: number): Promise<void> | void };
}
export interface ExecutionContext { waitUntil(promise: Promise<unknown>): void }

export interface Env {
  ACCOUNTS: DurableObjectNamespace;
  LIMITS: DurableObjectNamespace;
  /**
   * The owner's own private copies (comma-separated origins, such as their Mac's Tailscale address), a Worker setting set with
   * wrangler secret put, never in this repo. Once set, a Tailscale page may use the book relay only if it is one of them.
   */
  BOOK_ORIGINS?: string;
  /** Resend (resend.com) key for the sign-in emails: a secret, never in this repo. */
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  /** Who may sign in (comma separated); everyone when unset. A secret, so no email is in this repo. */
  ALLOWED_EMAILS?: string;
  /** The owners (comma separated): Claude on the owner's key, the larger shares. When unset, ALLOWED_EMAILS. A secret too. */
  OWNER_EMAILS?: string;
  /** The owner's Mac's key (a secret, also in ~/.config/dushu/mac-key on the Mac): with it the Mac signs in to the owner's
   * account by itself, to put the books in its book folder there. Unset: no Mac can. */
  MAC_KEY?: string;
  /** 'log' (local testing only): codes are logged and returned instead of emailed. */
  MAIL_MODE?: string;
  /** Emails sent per day at most, across all accounts. */
  DAILY_EMAILS?: string;
  /** The owner's Anthropic key, for Claude translation through the account: a secret, never in this repo. */
  ANTHROPIC_API_KEY?: string;
  /** Claude requests and input tokens per account per day (the Mac's defaults). */
  CLAUDE_MAX_REQUESTS?: string;
  CLAUDE_MAX_INPUT_TOKENS?: string;
  /** Tests make the Anthropic client; the Worker makes the real one. */
  claudeClient?: (apiKey: string) => ServerClient;
  /** Workers AI (wrangler.toml [ai]), for read-aloud and sentence translation through the account. */
  AI?: { run(model: string, input: Record<string, unknown>, options?: { returnRawResponse?: boolean }): Promise<unknown> };
  /** Characters read aloud per account per day. */
  SPEECH_MAX_CHARS?: string;
  /** Tests send the sign-in emails; the Worker uses MAIL_MODE and RESEND_API_KEY. */
  mailer?: Mailer;
  /** The directory of accounts by time zone, for the follow-ups at each person's 6 PM (directory.ts). */
  DIRECTORY?: DurableObjectNamespace;
  /**
   * The server's Web Push key pair (push.ts vapidKeys: JSON with the base64url public point and private scalar), a secret:
   * node scripts/make-vapid.mjs | npx wrangler secret put VAPID_KEYS. Unset: no push, and reminders go by email only.
   */
  VAPID_KEYS?: string;
  /** The app, as the follow-ups link to it ('https://henryyhong.com/dushu/'), and this server, for the unsubscribe link. */
  APP_URL?: string;
  SYNC_URL?: string;
  /** Follow-up emails a day at most, counted with the sign-in codes (DAILY_EMAILS): the rest of the day is the codes'. */
  FOLLOWUP_EMAILS?: string;
  /** Tests send push messages through this instead of the network. */
  pushFetch?: typeof fetch;
  /**
   * The Google OAuth web client the app signs in with (wrangler.toml [vars]; public, it is in every sign-in address). Its
   * ID tokens must name it. Unset: no Google sign-in (503).
   */
  GOOGLE_CLIENT_ID?: string;
  /** Tests fetch Google's keys through this instead of the network. */
  googleFetch?: typeof fetch;
  /** Accounts made in a day with a passkey and no invite, by everyone together (300 when unset; "0" turns that off). */
  NEW_PASSKEY_ACCOUNTS?: string;
}

const owners = (env: Env) => env.OWNER_EMAILS ?? env.ALLOWED_EMAILS ?? '';

/** The account's voice: MeloTTS on Workers AI, Mandarin (a WAV file, 44.1 kHz). */
const SPEECH_MODEL = '@cf/myshell-ai/melotts';
/**
 * Never billed: Workers AI gives every account 10,000 neurons a day for nothing, shared here by read-aloud and translation.
 * MeloTTS costs about 19 neurons a minute of audio. At 3.5 characters a second (slower than it reads), 48,000 characters is
 * about 230 minutes, 4,300 neurons; with translation's 4,000 (TRANSLATE_NEURONS) the day stays under the free allowance with
 * room to spare. Past it the app reads with the device's voice.
 */
const SPEECH_MAX_CHARS = 48_000;
/** A sentence at most (src/speech/tts.ts sends one at a time, 180 characters or fewer). */
const SPEECH_TEXT = 400;
const speechLimit = (env: Env) => Math.min(SPEECH_MAX_CHARS, Number(env.SPEECH_MAX_CHARS) > 0 ? Number(env.SPEECH_MAX_CHARS) : SPEECH_MAX_CHARS);
/** Everyone but the owners shares two thirds of the day, at most a sixth each (about 38 minutes of listening). */
const SPEECH_OTHERS_CHARS = 32_000;
const SPEECH_SHARE_CHARS = 8_000;

/**
 * Sentence translation for everyone signed in: Qwen3 30B (a mixture of experts, 3B active) on Workers AI, good at Chinese and
 * cheap. A sentence costs about 4 neurons (700 prompt tokens at 4,625 a million, a few dozen out at 30,475 a million), so the
 * day's 4,000 is about 900 sentences, and one reader's 800 about 180. Claude stays the owner's.
 */
const TRANSLATE_MODEL = '@cf/qwen/qwen3-30b-a3b-fp8';
const TRANSLATE_NEURONS = 4_000;
const TRANSLATE_SHARE_NEURONS = 800;
/**
 * "Save translations" (src/ui/library/translateAhead.ts) marks its requests, and they have a day of their own inside
 * everyone's: half of it, the owner's included, with a reader's share counted apart from the one for what they tap. One tap on
 * Save sends hundreds of requests, so without this a few readers left nobody a sentence.
 */
const TRANSLATE_AHEAD_NEURONS = 2_000;
/** Taken before the model runs; the rest of what it used is counted after. */
const TRANSLATE_UPFRONT = 3;

/** Sign-in codes a day from one network (a classroom shares one), and in all (Resend's free plan sends 100 a day). */
const CODES_PER_NETWORK = 40;
/** Wrong sign-in codes a day from one network. */
const WRONG_PER_NETWORK = 20;
/** Accounts started with a passkey from one network a day (a classroom shares one), and passkey sign-ins and invite checks. */
const JOINS_PER_NETWORK = 40;
const PASSKEYS_PER_NETWORK = 300;
/**
 * Accounts made with a passkey and no invite, by everyone in a day (NEW_PASSKEY_ACCOUNTS). Each is a Durable Object with room
 * for 40 MB of records and 200 MB of books, and nothing proves a person is behind it, so the day has a ceiling well above a
 * good day of sign-ups (a few hundred) and far below what would fill the free plan's 5 GB. An invite's accounts are the
 * invite's own count, apart.
 */
const NEW_PASSKEY_ACCOUNTS = 300;
const OPEN_ACCOUNTS = 'passkey-accounts';
const openAccounts = (env: Env): number => {
  const n = Number(env.NEW_PASSKEY_ACCOUNTS);
  return env.NEW_PASSKEY_ACCOUNTS !== undefined && env.NEW_PASSKEY_ACCOUNTS.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : NEW_PASSKEY_ACCOUNTS;
};
const NO_MORE_ACCOUNTS = 'LinguPengu has made all the new passkey accounts it can today. Try again tomorrow, or continue with Google or your email.';
/**
 * Google sign-ins from one network a day. Google does the proving and nothing is emailed, so this only keeps one network from
 * making the Worker fetch Google's keys or fill the nonce list. Phones on one carrier often share an address, and a school
 * signs in together, so it is set well above the others.
 */
const GOOGLE_PER_NETWORK = 100;
/** Books one network may fetch from Project Gutenberg through the Worker in a day (gutenbergBook), and the largest one. */
const BOOKS_PER_NETWORK = 200;
const BOOK_MAX_BYTES = 40 * 1024 * 1024;
/**
 * Gutenberg books one network may ask about in a day (gutenbergCheck), past the week each answer is kept: a page of results
 * asks only about the few Gutenberg lists as recordings, and the most read lists are the same for everyone.
 */
const CHECKS_PER_NETWORK = 1000;

/**
 * The network a request came from, as the limits count it: an IPv4 address, or an IPv6 address's /64 (anyone holding one
 * holds all of it). Hashed, so no address is kept.
 */
export async function networkOf(ip: string): Promise<string> {
  let net = ip.trim().toLowerCase();
  if (net.includes(':')) {
    const [head, tail = ''] = net.split('::');
    const a = head ? head.split(':') : [];
    const b = net.includes('::') ? (tail ? tail.split(':') : []) : [];
    const groups = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
    net = groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
  }
  return (await sha256(`dushu-net|${net}`)).slice(0, 32);
}

const claudeLimits = (env: Env): ClaudeLimits => ({
  requests: Number(env.CLAUDE_MAX_REQUESTS) > 0 ? Number(env.CLAUDE_MAX_REQUESTS) : 3000,
  inputTokens: Number(env.CLAUDE_MAX_INPUT_TOKENS) > 0 ? Number(env.CLAUDE_MAX_INPUT_TOKENS) : 3_000_000,
});

const TOKEN = /^([0-9a-f]{64})\.([A-Za-z0-9_-]{43})$/;
const ORIGINS = [/^https:\/\/henryyhong\.com$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net(:\d+)?$/];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function secret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Six digits, every code equally likely. */
function sixDigits(): string {
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < 4_294_000_000) return String(buf[0] % 1_000_000).padStart(6, '0');
  }
}

async function readJson(request: Request, max: number): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get('Content-Length') ?? 0);
  if (length > max) throw new CloudError(413, 'Too much to sync in one request.');
  const text = await request.text();
  if (text.length > max) throw new CloudError(413, 'Too much to sync in one request.');
  let body: unknown;
  try { body = JSON.parse(text || '{}'); } catch { throw new CloudError(400, 'The request was not understood.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CloudError(400, 'The request was not understood.');
  return body as Record<string, unknown>;
}

function mailer(env: Env): Mailer {
  if (env.mailer) return env.mailer;
  if (env.MAIL_MODE === 'log') return logMailer();
  if (!env.RESEND_API_KEY) throw new CloudError(503, 'Sign-in emails are not set up on the sync server yet.');
  return resendMailer(env.RESEND_API_KEY, env.MAIL_FROM || 'LinguPengu <onboarding@resend.dev>');
}

/** Counts against the days shared by every account (the Limits object); false when any is used up. */
async function takeShared(env: Env, items: Take[]): Promise<boolean> {
  const res = await env.LIMITS.get(env.LIMITS.idFromName('global')).fetch('https://limits/take', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
  });
  return res.ok && (await res.json() as { ok?: unknown }).ok === true;
}

/** Asks an account's Durable Object to do `op`. It is told who the owners are, to know whether it is one. */
async function call(env: Env, stub: DurableObjectStub, op: string, body: unknown, token = ''): Promise<Response> {
  return stub.fetch(`https://account/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Secret': token, 'X-Owners': owners(env) }, body: JSON.stringify(body) });
}

function bearer(request: Request, env: Env): { stub: DurableObjectStub; secret: string; id: string } {
  const m = TOKEN.exec((request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, ''));
  if (!m) throw new CloudError(401, 'This device is signed out of sync. Sign in again in Settings.');
  let id: DurableObjectId;
  try { id = env.ACCOUNTS.idFromString(m[1]); } catch { throw new CloudError(401, 'This device is signed out of sync. Sign in again in Settings.'); }
  return { stub: env.ACCOUNTS.get(id), secret: m[2], id: m[1] };
}

const CLAUDE_BEAT_MS = 15_000;

/**
 * Claude through the account: the same request checks, prompt and answer stream as the Mac (src/translate/claudeServer.ts),
 * so the app reads it the same way (NDJSON events: text, then done or error). The free plan's CPU time is why it does not
 * use the SDK's client (claude.ts).
 */
async function claudeTranslate(request: Request, env: Env, ctx: ExecutionContext | undefined): Promise<Response> {
  const { stub, secret: s } = bearer(request, env);
  if (!env.ANTHROPIC_API_KEY) throw new CloudError(503, 'Claude is not set up on the sync server yet.', 'no_key');
  const parsed = parseTranslateBody(await readJson(request, 65536));
  if (!parsed.ok) throw new CloudError(parsed.status, parsed.message, 'bad_request');
  const gate = await call(env, stub, 'claude-start', { limits: claudeLimits(env) }, s);
  if (!gate.ok) return gate;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encode = new TextEncoder();
  const send = (event: object) => writer.write(encode.encode(JSON.stringify(event) + '\n')).catch(() => {});
  const ctl = new AbortController();
  request.signal?.addEventListener?.('abort', () => ctl.abort());
  const client = env.claudeClient?.(env.ANTHROPIC_API_KEY) ?? claudeClient(env.ANTHROPIC_API_KEY, { whole: parsed.request.text.length > WHOLE_FROM });
  // An answer asked for whole takes a while with nothing to show for it, and the app gives up on 45 s of silence
  // (src/translate/claude.ts CLAUDE_QUIET_MS): an empty line, which it passes over, says that this is still at work.
  const beat = setInterval(() => void writer.write(encode.encode('\n')).catch(() => {}), CLAUDE_BEAT_MS);
  const work = (async () => {
    try {
      const r = await runClaude(client, parsed.request, 'low', ctl.signal, (delta) => void send({ type: 'text', text: delta }));
      await call(env, stub, 'claude-used', { input: r.usage.input, output: r.usage.output }, s).catch(() => {});
      await send(r.failure ? { type: 'error', code: r.failure.code, message: r.failure.message } : { type: 'done', stop: r.stop, usage: r.usage, ...targetEcho(parsed.request) });
    } catch (e) {
      if (!ctl.signal.aborted) {
        const f = describeError(e, 'cloud', 'Replace ANTHROPIC_API_KEY on the sync server.');
        await send({ type: 'error', code: f.code, message: f.message });
      }
    } finally {
      clearInterval(beat);
      await writer.close().catch(() => {});
    }
  })();
  ctx?.waitUntil(work);
  return new Response(readable, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/** Read-aloud through the account: one sentence read by Workers AI, counted against the day before it is read. */
async function speech(request: Request, env: Env): Promise<Response> {
  const { stub, secret: s, id } = bearer(request, env);
  if (!env.AI) throw new CloudError(503, 'Read-aloud is not set up on the sync server.', 'no_voice');
  const body = await readJson(request, 8192);
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new CloudError(400, 'There is nothing to read.');
  const chars = [...text].length;
  if (chars > SPEECH_TEXT) throw new CloudError(413, 'That is too long to read at once.');
  const gate = await call(env, stub, 'speech-start', {}, s);
  if (!gate.ok) return gate;
  const { owner } = await gate.json() as { owner?: boolean };
  // The account's day (kept here, by account, so deleting the account does not start it again), everyone's, and everyone
  // else's but the owner's.
  const shared: Take[] = [
    { name: `speech-account:${id}`, n: chars, max: owner ? speechLimit(env) : Math.min(speechLimit(env), SPEECH_SHARE_CHARS) },
    { name: 'speech', n: chars, max: speechLimit(env) },
    ...(owner ? [] : [{ name: 'speech-others', n: chars, max: SPEECH_OTHERS_CHARS }]),
  ];
  if (!await takeShared(env, shared)) {
    throw new CloudError(429, 'Today’s free read-aloud is used up. It resets at midnight (UTC); until then LinguPengu reads with this device’s voice.', 'daily_limit');
  }
  // The model's answer as it comes, { audio: base64 WAV }: decoding megabytes here would take the Worker past the free plan's
  // CPU time, so the device decodes it (src/speech/tts.ts).
  let res: unknown;
  try { res = await env.AI.run(SPEECH_MODEL, { prompt: text, lang: 'zh' }, { returnRawResponse: true }); } catch (e) {
    console.error('LinguPengu speech', e);
    throw new CloudError(502, 'The sync server could not read that aloud. Try again in a moment.', 'voice_failed');
  }
  if (!(res instanceof Response) || !res.ok || !res.body) {
    console.error('LinguPengu speech', res instanceof Response ? res.status : typeof res);
    throw new CloudError(502, 'The sync server could not read that aloud. Try again in a moment.', 'voice_failed');
  }
  return new Response(res.body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

interface QwenAnswer {
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  response?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; neurons?: number };
}

/**
 * Sentence translation through the account: the local model's prompt and checks with names spelled out (src/translate/prompt.ts),
 * answered by Qwen3 on Workers AI with its thinking off. As for the local model, a doubtful name, negation or number is labeled,
 * not asked again: told a negation was missing where 别了 means "left", Qwen3 wrote one in. Counted in neurons against the reader's day and everyone's, which
 * stay under the free allowance.
 */
async function aiTranslate(request: Request, env: Env): Promise<Response> {
  const { stub, secret: s, id } = bearer(request, env);
  if (!env.AI) throw new CloudError(503, 'Translation is not set up on the sync server.', 'no_model');
  const body = await readJson(request, 16384);
  const parsed = parseTranslateBody(body);
  if (!parsed.ok) throw new CloudError(parsed.status, parsed.message, 'bad_request');
  const req = parsed.request;
  const ahead = body.ahead === true;
  if (req.text.length > ACCOUNT_TEXT) throw new CloudError(413, 'That passage is too long to translate at once. Select a shorter one.', 'too_long');
  const gate = await call(env, stub, 'ai-start', {}, s);
  if (!gate.ok) return gate;
  const { owner } = await gate.json() as { owner?: boolean };
  const days = (n: number, max = (m: number) => m): Take[] => [
    ...(ahead ? [
      { name: `translate-ahead-account:${id}`, n, max: max(owner ? TRANSLATE_AHEAD_NEURONS : TRANSLATE_SHARE_NEURONS) },
      { name: 'translate-ahead', n, max: max(TRANSLATE_AHEAD_NEURONS) },
    ] : [{ name: `translate-account:${id}`, n, max: max(owner ? TRANSLATE_NEURONS : TRANSLATE_SHARE_NEURONS) }]),
    { name: 'translate', n, max: max(TRANSLATE_NEURONS) },
  ];
  if (!await takeShared(env, days(TRANSLATE_UPFRONT))) {
    // A code of its own: the app stops saving ahead until tomorrow and goes on translating what is tapped.
    if (ahead) throw new CloudError(429, 'Today’s free translations for saving ahead are used up. They come back at midnight (UTC).', 'ahead_limit');
    throw new CloudError(429, 'Today’s free translations are used up. They come back at midnight (UTC).', 'daily_limit');
  }
  const ai = env.AI;
  let neurons = 0;
  // Into a language other than English (req.to, checked by parseTranslateBody) the answer gets twice the room: 700 tokens were
  // sized for English, and the same sentence in Hindi or Thai takes more tokens. The neurons used are counted either way.
  const maxTokens = req.to ? 1400 : 700;
  const generate = async (system: string, message: string): Promise<string> => {
    let answer: QwenAnswer;
    try {
      // "/no_think" is Qwen3's own switch: an answer at once, without a page of reasoning first.
      answer = await ai.run(TRANSLATE_MODEL, {
        messages: [{ role: 'system', content: system }, { role: 'user', content: `${message}\n/no_think` }],
        max_tokens: maxTokens, temperature: 0,
      }) as QwenAnswer;
    } catch (e) {
      console.error('LinguPengu translate', e);
      throw new CloudError(502, 'The sync server could not translate that. Try again in a moment.', 'model_failed');
    }
    const u = answer.usage ?? {};
    neurons += u.neurons ?? ((u.prompt_tokens ?? 0) * 4625 + (u.completion_tokens ?? 0) * 30475) / 1e6;
    const choice = answer.choices?.[0];
    const text = (choice?.message?.content ?? answer.response ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    return choice?.finish_reason === 'length' && text ? `${text} …` : text;
  };
  // The sense hints read the Chinese dictionary's word list: a passage in another language has none.
  const hint = req.lang ? null : wordSenseHint(req.text, req.context ?? req.text);
  try {
    const result = await translateChecked(
      { ...req, context: contextWindow(req.context ?? req.text, req.text) },
      generate,
      { target: 'local', prompt: { spelling: true }, hints: hint ? { [hint.word]: hint.sense } : undefined },
    );
    if (!result.text) throw new CloudError(502, 'The sync server sent back an empty translation. Try again.', 'empty');
    return json(200, { text: result.text, ...(result.issues.length ? { unverified: unverifiedDetail(result.issues, req.lang) } : {}), ...targetEcho(req) });
  } finally {
    // What the model used past the part taken up front, whatever the outcome: it is spent either way.
    const rest = Math.max(0, Math.ceil(neurons) - TRANSLATE_UPFRONT);
    if (rest) await takeShared(env, days(rest, () => Number.MAX_SAFE_INTEGER)).catch(() => false);
  }
}

async function claudeStatus(request: Request, env: Env): Promise<Response> {
  const { stub, secret: s } = bearer(request, env);
  const res = await call(env, stub, 'claude-status', { limits: claudeLimits(env) }, s);
  if (!res.ok) return res;
  const { usage, limitMessage, owner } = await res.json() as { usage: unknown; limitMessage: string | null; owner: boolean };
  if (!owner) return json(200, { app: 'dushu', configured: false, ownerOnly: true, ready: false, problem: OWNER_ONLY_CLAUDE });
  const configured = !!env.ANTHROPIC_API_KEY;
  return json(200, {
    app: 'dushu', configured, problem: configured ? undefined : 'Claude is not set up on the sync server yet.',
    models: CLAUDE_MODELS.map((m) => ({ id: m.value, label: m.label })), defaultModel: DEFAULT_CLAUDE_MODEL,
    usage, limits: claudeLimits(env), limitReached: limitMessage !== null, limitMessage: limitMessage ?? undefined,
    ready: configured && limitMessage === null,
  });
}

// ---------------------------------------------------------------- passkeys ---

/** Asks the shared object (the Limits Durable Object) to do `op`: a challenge kept or taken, an invite made, checked or used. */
async function shared(env: Env, op: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await env.LIMITS.get(env.LIMITS.idFromName('global')).fetch(`https://limits/${op}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json() as Record<string, unknown>;
  if (!res.ok) throw new CloudError(res.status, typeof data.error === 'string' ? data.error : 'The sync server could not do that.');
  return data;
}

/** Counts one more of `name` from the request's network today, or refuses past `max`. */
async function perNetwork(request: Request, env: Env, name: string, max: number, message: string): Promise<void> {
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip && !await takeShared(env, [{ name: `${name}:${await networkOf(ip)}`, n: 1, max }])) throw new CloudError(429, message);
}

/** The page asking, as WebAuthn names it: one of Dushu's own origins, and its host as the passkey's site (the rpID). */
function pageOrigin(request: Request): { origin: string; rpID: string } {
  const origin = request.headers.get('Origin') ?? '';
  if (!ORIGINS.some((r) => r.test(origin))) throw new CloudError(403, 'Passkeys work only on LinguPengu’s own pages.');
  return { origin, rpID: new URL(origin).hostname };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** A person's name as an invited account keeps it: one line, 40 characters at most. */
const personName = (v: unknown) => str(v).replace(/\s+/g, ' ').trim().slice(0, 40);
/** The account's Durable Object id is the passkey's user handle (32 bytes), so a sign-in goes straight to its account. */
const handleOf = (id: string) => isoBase64URL.fromBuffer(isoUint8Array.fromHex(id));

/** What navigator.credentials.create is given: a passkey kept on the device (discoverable), for this site, of `id`'s account. */
function creationOptions(challenge: string, rpID: string, id: string, name: string, exclude: string[] = []) {
  return {
    challenge, timeout: 120_000, attestation: 'none',
    rp: { id: rpID, name: 'LinguPengu' },
    user: { id: handleOf(id), name, displayName: name },
    pubKeyCredParams: [-7, -8, -257].map((alg) => ({ type: 'public-key', alg })),
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
    excludeCredentials: exclude.map((cid) => ({ type: 'public-key', id: cid })),
  };
}

interface Waiting { kind: 'join' | 'signin' | 'add'; origin: string; id?: string; name?: string; invite?: string }

/** The challenge a passkey answered, once, or a 400: an answer comes from the same page that asked, within five minutes. */
async function answered(env: Env, challenge: string, kind: Waiting['kind'], origin: string): Promise<Waiting> {
  const { payload } = await shared(env, 'challenge-take', { challenge }) as { payload: Waiting | null };
  if (!payload || payload.kind !== kind || payload.origin !== origin) throw new CloudError(400, 'That took too long. Try again.', 'stale');
  return payload;
}

/** A new passkey, checked: made for this challenge, on this page, for this site. The record the account keeps of it. */
async function newPasskey(response: unknown, challenge: string, origin: string, rpID: string): Promise<PasskeyRecord> {
  try {
    const v = await verifyRegistrationResponse({ response: response as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
    if (!v.verified) throw new Error('not verified');
    const c = v.registrationInfo.credential;
    return { id: c.id, publicKey: isoBase64URL.fromBuffer(c.publicKey), counter: c.counter, rpID, created: 0, ...(c.transports?.length ? { transports: c.transports } : {}) };
  } catch (e) {
    console.error('LinguPengu passkey', e instanceof Error ? e.message : e);
    throw new CloudError(400, 'That passkey could not be checked. Try again.', 'bad_passkey');
  }
}

/** Passkey sign-in, passkey accounts (on an invite or not) and invites. Null when the path is none of theirs. */
async function passkeyRoute(path: string, request: Request, env: Env): Promise<Response | null> {
  // An invite link, before the person types their name: is it good, and whose is it.
  if (path === '/auth/invite' && request.method === 'POST') {
    await perNetwork(request, env, 'invite', PASSKEYS_PER_NETWORK, 'Too many tries from this network today. Try again tomorrow.');
    const { invite } = await shared(env, 'invite', { token: str((await readJson(request, 4096)).invite) }) as { invite: Invite | null };
    if (!invite) throw new CloudError(404, 'This invite link is not valid anymore. Ask for a new one.', 'bad_invite');
    return json(200, { label: invite.label });
  }

  // A new account, named by the person, made with a passkey on this device: on an invite (counted against the invite), or by
  // anyone with none (counted against everyone's day, OPEN_ACCOUNTS). An invite that is named but no good is refused, as
  // before; only a request that names none is open.
  if (path === '/auth/passkey/join-options' && request.method === 'POST') {
    const { origin, rpID } = pageOrigin(request);
    const body = await readJson(request, 4096);
    const name = personName(body.name);
    if (!name) throw new CloudError(400, 'Type your name.');
    const token = str(body.invite);
    if (token) {
      const { invite } = await shared(env, 'invite', { token }) as { invite: Invite | null };
      if (!invite) throw new CloudError(403, 'This invite link is not valid anymore. Ask for a new one.', 'bad_invite');
    } else if (!await takeShared(env, [{ name: OPEN_ACCOUNTS, n: 0, max: openAccounts(env) - 1 }])) {
      // Asked (n 0) and not counted: the day is counted only when a passkey makes the account (below).
      throw new CloudError(429, NO_MORE_ACCOUNTS, 'daily_limit');
    }
    await perNetwork(request, env, 'join', JOINS_PER_NETWORK, 'Too many accounts were started from this network today. Try again tomorrow.');
    const id = env.ACCOUNTS.idFromName(`passkey:${secret()}`).toString();
    const challenge = secret();
    await shared(env, 'challenge-put', { challenge, payload: { kind: 'join', origin, id, name, invite: token } satisfies Waiting });
    return json(200, creationOptions(challenge, rpID, id, name));
  }
  if (path === '/auth/passkey/join' && request.method === 'POST') {
    const { origin, rpID } = pageOrigin(request);
    const body = await readJson(request, 32768);
    const challenge = str(body.challenge);
    const w = await answered(env, challenge, 'join', origin);
    const key = await newPasskey(body.response, challenge, origin, rpID);
    // Counted only now, with the passkey made: an attempt given up does not use the invite, nor the day's accounts.
    if (w.invite) {
      if ((await shared(env, 'invite-use', { token: w.invite })).ok !== true) throw new CloudError(403, 'This invite link is used up. Ask for a new one.', 'bad_invite');
    } else if (!await takeShared(env, [{ name: OPEN_ACCOUNTS, n: 1, max: openAccounts(env) }])) {
      throw new CloudError(429, NO_MORE_ACCOUNTS, 'daily_limit');
    }
    const s = secret();
    const res = await call(env, env.ACCOUNTS.get(env.ACCOUNTS.idFromString(w.id!)), 'passkey-create', { id: w.id, name: w.name, key, sessionHash: await sha256(s) });
    if (!res.ok) return res;
    return json(200, { token: `${w.id}.${s}`, ...await res.json() as SignedIn });
  }

  // Signing in: any passkey kept on the device for this site; its user handle names the account.
  if (path === '/auth/passkey/options' && request.method === 'POST') {
    const { origin, rpID } = pageOrigin(request);
    await perNetwork(request, env, 'passkey', PASSKEYS_PER_NETWORK, 'Too many passkey sign-ins from this network today. Try again tomorrow.');
    const challenge = secret();
    await shared(env, 'challenge-put', { challenge, payload: { kind: 'signin', origin } satisfies Waiting });
    return json(200, { challenge, rpId: rpID, timeout: 120_000, userVerification: 'preferred', allowCredentials: [] });
  }
  if (path === '/auth/passkey/signin' && request.method === 'POST') {
    const { origin, rpID } = pageOrigin(request);
    const body = await readJson(request, 32768);
    const challenge = str(body.challenge);
    await answered(env, challenge, 'signin', origin);
    const response = body.response as AuthenticationResponseJSON | undefined;
    let id = '';
    try { id = isoUint8Array.toHex(isoBase64URL.toBuffer(str(response?.response?.userHandle))); } catch { /* not ours */ }
    const gone = new CloudError(401, 'This passkey’s account was deleted.', 'no_account');
    if (!/^[0-9a-f]{64}$/.test(id)) throw new CloudError(400, 'That passkey is not one for LinguPengu.', 'bad_passkey');
    let stub: DurableObjectStub;
    try { stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromString(id)); } catch { throw gone; }
    const { key } = await (await call(env, stub, 'passkey-get', { id: str(response?.id) })).json() as { key?: PasskeyRecord | null };
    if (!key) throw gone;
    let counter: number;
    try {
      const credential: WebAuthnCredential = { id: key.id, publicKey: isoBase64URL.toBuffer(key.publicKey), counter: key.counter, ...(key.transports ? { transports: key.transports as WebAuthnCredential['transports'] } : {}) };
      const v = await verifyAuthenticationResponse({ response: response!, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, credential, requireUserVerification: false });
      if (!v.verified) throw new Error('not verified');
      counter = v.authenticationInfo.newCounter;
    } catch (e) {
      console.error('LinguPengu passkey', e instanceof Error ? e.message : e);
      throw new CloudError(401, 'That passkey could not be checked. Try again.', 'bad_passkey');
    }
    const s = secret();
    const res = await call(env, stub, 'passkey-signin', { id: key.id, counter, sessionHash: await sha256(s) });
    if (!res.ok) return res;
    return json(200, { token: `${id}.${s}`, ...await res.json() as SignedIn });
  }

  // A passkey for the account this device is signed in to (the owner's email account, or a friend's on another device).
  if (path === '/me/passkey/options' && request.method === 'POST') {
    const { stub, secret: s, id } = bearer(request, env);
    const { origin, rpID } = pageOrigin(request);
    const res = await call(env, stub, 'passkey-label', {}, s);
    if (!res.ok) return res;
    const { name, ids } = await res.json() as { name: string; ids: string[] };
    const challenge = secret();
    await shared(env, 'challenge-put', { challenge, payload: { kind: 'add', origin, id } satisfies Waiting });
    return json(200, creationOptions(challenge, rpID, id, name, ids));
  }
  if (path === '/me/passkey' && request.method === 'POST') {
    const { stub, secret: s, id } = bearer(request, env);
    const { origin, rpID } = pageOrigin(request);
    const body = await readJson(request, 32768);
    const challenge = str(body.challenge);
    const w = await answered(env, challenge, 'add', origin);
    if (w.id !== id) throw new CloudError(400, 'That took too long. Try again.', 'stale');
    return call(env, stub, 'passkey-add', { key: await newPasskey(body.response, challenge, origin, rpID) }, s);
  }

  // The owner's invite links.
  if (path === '/invites') {
    const { stub, secret: s } = bearer(request, env);
    const who = await call(env, stub, 'who', {}, s);
    if (!who.ok) return who;
    if ((await who.json() as { owner?: boolean }).owner !== true) throw new CloudError(403, 'Only the owner can make invite links.');
    if (request.method === 'GET') return json(200, await shared(env, 'invites', {}));
    if (request.method === 'POST') {
      const body = await readJson(request, 4096);
      return json(200, await shared(env, 'invite-create', { token: secret().slice(0, 24), label: str(body.label), max: Number(body.max) }));
    }
    if (request.method === 'DELETE') return json(200, await shared(env, 'invite-revoke', { token: new URL(request.url).searchParams.get('token') ?? '' }));
    throw new CloudError(405, 'Not allowed.');
  }
  return null;
}

// ------------------------------------------------------------------ Google ---

/**
 * Signs in with Google: { idToken, nonce } from the app, which went to Google in the same window and came back with the token
 * (src/core/google.ts). The token is checked here (google.ts verifyGoogleIdToken: Google's signature, this app's client id,
 * the time, a verified address, the nonce the app made), its nonce is taken once, and the device is signed in to the account
 * an emailed code to that address reaches: the same account, whichever way the person comes. Answered exactly as /auth/verify.
 */
async function googleSignIn(request: Request, env: Env): Promise<Response> {
  const clientId = (env.GOOGLE_CLIENT_ID ?? '').trim();
  if (!clientId) throw new CloudError(503, 'Google sign-in is not set up on the sync server yet. Sign in with your email.', 'no_google');
  // Counted before the token is checked, so a network sending bad tokens runs out too.
  await perNetwork(request, env, 'google', GOOGLE_PER_NETWORK, 'Too many Google sign-ins from this network today. Try again tomorrow, or sign in with your email.');
  const body = await readJson(request, 16384);
  const who = await verifyGoogleIdToken(body.idToken, body.nonce, clientId, { fetch: env.googleFetch });
  if (!allowedEmail(who.email, env.ALLOWED_EMAILS)) throw new CloudError(403, 'That email cannot sign in here.');
  // Once only: the token carries its nonce, so a copy of it would otherwise sign in again for as long as it lasts.
  if ((await shared(env, 'once', { hash: await sha256(`google-nonce|${str(body.nonce)}`) })).ok !== true) {
    throw new CloudError(401, 'That Google sign-in was already used. Try again.', 'used');
  }
  const id = env.ACCOUNTS.idFromName(`email:${who.email}`);
  const s = secret();
  const res = await call(env, env.ACCOUNTS.get(id), 'google', { email: who.email, sub: who.sub, sessionHash: await sha256(s) });
  if (!res.ok) return res;
  const { email: named, created } = await res.json() as { email: string; created?: string };
  return json(200, { token: `${id.toString()}.${s}`, email: named || who.email, ...(created ? { created } : {}) });
}

/**
 * The link at the bottom of every follow-up email (?a=<account id>&t=<its secret>). GET shows a page with one button, so a
 * mail scanner that opens links turns nothing off; POST turns follow-up emails off, from that button or from a mail app's own
 * unsubscribe (RFC 8058: a POST of "List-Unsubscribe=One-Click", answered 200 with no redirect). Sign-in codes keep coming.
 */
async function unsubscribeRoute(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') throw new CloudError(405, 'Not allowed.');
  const q = new URL(request.url).searchParams;
  const a = q.get('a') ?? '';
  const t = q.get('t') ?? '';
  const really = request.method === 'POST';
  // The form's body says nothing the address does not: read (a little of it) and let go.
  if (really) await request.text().catch(() => '');
  let answer = { ok: false, locale: 'en' };
  if (/^[0-9a-f]{64}$/.test(a) && /^[A-Za-z0-9_-]{16,128}$/.test(t)) {
    let stub: DurableObjectStub | null = null;
    try { stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromString(a)); } catch { /* no such account */ }
    const res = stub ? await call(env, stub, 'unsubscribe', { token: t, really }) : null;
    if (res?.ok) answer = await res.json() as typeof answer;
  }
  return new Response(unsubscribePage(answer.locale, !answer.ok ? 'bad' : really ? 'done' : 'ask'), {
    status: answer.ok ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // Nothing outside the page, and the address (with its secret) not passed on as a referrer.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function route(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === '/' && request.method === 'GET') return json(200, { app: 'dushu-sync' });
  const gutenberg = /^\/gutenberg\/([1-9]\d{0,5})$/.exec(path);
  if (gutenberg && request.method === 'GET') {
    return new URL(request.url).searchParams.has('check') ? gutenbergCheck(gutenberg[1], request, env, ctx) : gutenbergBook(gutenberg[1], request, env, ctx);
  }
  const wikisource = /^\/wikisource\/(zh|ja|es|fr|de|it|pt|ru|en)\/([^/]+)$/.exec(path);
  if (wikisource && request.method === 'GET') return wikisourceBook(wikisource[1], wikisource[2], request, env, ctx);
  const aozora = /^\/aozora\/(\d{6})\/(\d{1,7}_\d{1,7}\.html)$/.exec(path);
  if (aozora && request.method === 'GET') return aozoraBook(aozora[1], aozora[2], request, env, ctx);
  const passkeys = await passkeyRoute(path, request, env);
  if (passkeys) return passkeys;

  if (path === '/auth/code' && request.method === 'POST') {
    const email = normalEmail((await readJson(request, 4096)).email);
    if (!email) throw new CloudError(400, 'That does not look like an email address.');
    if (!allowedEmail(email, env.ALLOWED_EMAILS)) throw new CloudError(403, 'That email cannot sign in here.');
    // The account's own limits first (a code sent just now, too many this hour), then the network's and the day's. Anyone may
    // ask for a code, so a network has a limit: it is named by a hash, never kept as it is.
    const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(`email:${email}`));
    const may = await call(env, stub, 'code-check', {});
    if (!may.ok) return may;
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip && !await takeShared(env, [{ name: `net:${await networkOf(ip)}`, n: 1, max: CODES_PER_NETWORK }])) {
      throw new CloudError(429, 'Too many sign-in codes were asked for from this network today. Try again tomorrow.');
    }
    if (!await takeShared(env, [{ name: 'emails', n: 1, max: Number(env.DAILY_EMAILS) || 90 }])) {
      throw new CloudError(429, 'The sync server has sent all the sign-in emails it can today. Try again tomorrow.');
    }
    // The new code replaces the old one only once its email has gone out: a code in the inbox keeps working until then.
    const code = sixDigits();
    try { await mailer(env).send({ to: email, ...codeEmail(code) }); } catch (e) {
      if (e instanceof CloudError) throw e;
      console.error('LinguPengu sync: the sign-in email was not sent', e);
      throw new CloudError(502, 'The sign-in email could not be sent. Try again in a minute.');
    }
    const kept = await call(env, stub, 'code', { email, hash: await sha256(code) });
    if (!kept.ok) return kept;
    return json(200, { ok: true, ...(env.MAIL_MODE === 'log' ? { devCode: code } : {}) });
  }

  if (path === '/auth/verify' && request.method === 'POST') {
    const body = await readJson(request, 4096);
    const email = normalEmail(body.email);
    const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '') : '';
    if (!email || code.length !== 6) throw new CloudError(400, 'Type the six-digit code from the email.');
    // A network that has typed too many wrong codes today is refused (each account also caps its own wrong codes).
    const ip = request.headers.get('CF-Connecting-IP');
    const wrong = ip ? `wrong:${await networkOf(ip)}` : '';
    if (wrong && !await takeShared(env, [{ name: wrong, n: 0, max: WRONG_PER_NETWORK - 1 }])) {
      throw new CloudError(429, 'Too many wrong codes from this network today. Try again tomorrow.');
    }
    const id = env.ACCOUNTS.idFromName(`email:${email}`);
    const s = secret();
    const res = await call(env, env.ACCOUNTS.get(id), 'verify', { codeHash: await sha256(code), sessionHash: await sha256(s) });
    if (res.status === 400 && wrong) await takeShared(env, [{ name: wrong, n: 1, max: Number.MAX_SAFE_INTEGER }]);
    if (!res.ok) return res;
    const { email: named, created } = await res.json() as { email: string; created?: string };
    return json(200, { token: `${id.toString()}.${s}`, email: named || email, ...(created ? { created } : {}) });
  }

  if (path === '/auth/google' && request.method === 'POST') return googleSignIn(request, env);

  if (path === '/auth/mac' && request.method === 'POST') {
    // The owner's Mac, by its key: a session in the first owner's account. The key is compared by hash, in constant time.
    const key = env.MAC_KEY ?? '';
    const given = (request.headers.get('Authorization') ?? '').replace(/^MacKey\s+/i, '');
    const [a, b] = await Promise.all([sha256(given), sha256(key)]);
    let diff = key.length >= 32 && given.length === key.length ? 0 : 1;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    if (diff) throw new CloudError(401, 'This Mac is not linked to the sync server.');
    const email = owners(env).split(',').map(normalEmail).find((e): e is string => !!e);
    if (!email) throw new CloudError(403, 'The sync server has no owner.');
    const id = env.ACCOUNTS.idFromName(`email:${email}`);
    const s = secret();
    const res = await call(env, env.ACCOUNTS.get(id), 'mac-session', { sessionHash: await sha256(s) });
    if (!res.ok) return res;
    const { email: named, created } = await res.json() as { email: string; created?: string };
    return json(200, { token: `${id.toString()}.${s}`, email: named || email, ...(created ? { created } : {}) });
  }

  if (path === '/auth/signout' && request.method === 'POST') {
    const { stub, secret: s } = bearer(request, env);
    return call(env, stub, 'signout', {}, s);
  }
  if (path === '/push/key' && request.method === 'GET') {
    // The public half of the server's key, which the app subscribes with: public, so no sign-in is needed to read it.
    const vapid = await vapidKeys(env.VAPID_KEYS);
    if (!vapid) throw new CloudError(404, 'Reminders on this device are not set up on the sync server yet.', 'no_push');
    return json(200, { key: vapid.publicKey });
  }
  if (path === '/me/reminders') {
    const { stub, secret: s } = bearer(request, env);
    if (request.method === 'GET') return call(env, stub, 'reminders', {}, s);
    if (request.method !== 'POST') throw new CloudError(405, 'Not allowed.');
    const body = await readJson(request, 4096);
    return call(env, stub, 'reminders', { change: 'email' in body ? { email: body.email } : {} }, s);
  }
  if (path === '/me/push' && request.method === 'POST') {
    const { stub, secret: s } = bearer(request, env);
    return call(env, stub, 'push-add', { subscription: (await readJson(request, 8192)).subscription }, s);
  }
  if (path === '/me/push/remove' && request.method === 'POST') {
    const { stub, secret: s } = bearer(request, env);
    return call(env, stub, 'push-remove', { endpoint: (await readJson(request, 8192)).endpoint }, s);
  }
  if (path === '/unsubscribe') return unsubscribeRoute(request, env);
  if (path === '/me/delete' && request.method === 'POST') {
    const { stub, secret: s } = bearer(request, env);
    return call(env, stub, 'delete', {}, s);
  }
  if (path === '/me') {
    const { stub, secret: s } = bearer(request, env);
    if (request.method === 'GET') return call(env, stub, 'me', {}, s);
    if (request.method !== 'POST') throw new CloudError(405, 'Not allowed.');
    return call(env, stub, 'mac', await readJson(request, 4096), s);
  }
  if (path === '/books') {
    const { stub, secret: s } = bearer(request, env);
    // Covers (keys c…) only for an app that reads them: an older one would take a picture for a book. A library other than
    // Chinese names its language (?lang=ja) and gets only its own books; without one, the Chinese books, as before languages.
    if (request.method === 'GET') {
      const q = new URL(request.url).searchParams;
      return call(env, stub, 'books', { covers: q.has('covers'), ...(q.has('lang') ? { lang: q.get('lang') } : {}) }, s);
    }
    if (request.method === 'POST') return call(env, stub, 'book-start', await readJson(request, 4096), s);
    if (request.method === 'DELETE') return call(env, stub, 'book-drop', { key: new URL(request.url).searchParams.get('key') ?? '' }, s);
    throw new CloudError(405, 'Not allowed.');
  }
  if (path === '/books/chunk') {
    const { stub, secret: s } = bearer(request, env);
    const q = new URL(request.url).searchParams;
    const where = `key=${encodeURIComponent(q.get('key') ?? '')}&i=${encodeURIComponent(q.get('i') ?? '')}`;
    if (request.method === 'GET') return stub.fetch(`https://account/chunk-get?${where}`, { method: 'POST', headers: { 'X-Secret': s, 'X-Owners': owners(env) }, body: '{}' });
    if (request.method !== 'PUT') throw new CloudError(405, 'Not allowed.');
    if (Number(request.headers.get('Content-Length') ?? 0) > BOOK_CHUNK) throw new CloudError(413, 'That piece of the book is too large.');
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > BOOK_CHUNK) throw new CloudError(413, 'That piece of the book is too large.');
    const upload = q.get('u') ?? '';
    return stub.fetch(`https://account/chunk-put?${where}&u=${encodeURIComponent(upload)}`, { method: 'POST', headers: { 'X-Secret': s, 'X-Owners': owners(env), 'Content-Type': 'application/octet-stream' }, body: bytes });
  }
  if (path === '/claude/status' && request.method === 'GET') return claudeStatus(request, env);
  if (path === '/claude/translate' && request.method === 'POST') return claudeTranslate(request, env, ctx);
  if (path === '/speech' && request.method === 'POST') return speech(request, env);
  if (path === '/ai/translate' && request.method === 'POST') return aiTranslate(request, env);
  if (path === '/sync') {
    const { stub, secret: s } = bearer(request, env);
    if (request.method === 'GET') return call(env, stub, 'status', {}, s);
    if (request.method !== 'POST') throw new CloudError(405, 'Not allowed.');
    return call(env, stub, 'sync', await readJson(request, SYNC_LIMITS.body), s);
  }
  throw new CloudError(404, 'Not found.');
}

/**
 * A body read up to `max` bytes and no further: Gutenberg says its length, ws-export sends its EPUB in chunks without one, so
 * the count is kept as it arrives and the stream let go of as soon as it passes the limit.
 */
async function readCapped(res: Response, max: number): Promise<ArrayBuffer> {
  const tooLarge = () => new CloudError(413, 'That book is too large to add.');
  if (Number(res.headers.get('Content-Length')) > max) { await res.body?.cancel().catch(() => {}); throw tooLarge(); }
  if (!res.body) return new ArrayBuffer(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); throw tooLarge(); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out.buffer;
}

/** An EPUB is a zip: anything else (an error page) is not a book. */
const isZip = (bytes: ArrayBuffer): boolean => { const b = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength)); return b[0] === 0x50 && b[1] === 0x4b; };

/**
 * Books are fetched for LinguPengu's own pages only. The Origin check only stops a page elsewhere from using this relay in a
 * browser: a script can send any Origin. The real limits are the per-network counts and the week each answer stays in the
 * cache. A Tailscale page counts only when it is one of BOOK_ORIGINS (a Worker setting, never in the source, naming the owner's
 * own copy) once that is set.
 */
function ownBookPage(request: Request, env: Env): void {
  const origin = request.headers.get('Origin') ?? '';
  const own = (env.BOOK_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  const tailnet = /\.ts\.net(?::\d+)?$/.test(origin);
  if (!ORIGINS.some((r) => r.test(origin)) || (tailnet && own.length && !own.includes(origin))) {
    throw new CloudError(403, 'Books are fetched for LinguPengu’s own pages only.');
  }
}

/** The Worker's cache (none in tests or `wrangler dev` without one). */
const bookCache = (): Cache | undefined => (typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default);

async function keepFor(cache: Cache, key: Request, res: Response, ctx: ExecutionContext | undefined): Promise<void> {
  const put = cache.put(key, res.clone());
  if (ctx) ctx.waitUntil(put); else await put;
}

/** One more book from the request's network today, or a refusal past BOOKS_PER_NETWORK. */
const takeBook = (request: Request, env: Env): Promise<void> =>
  perNetwork(request, env, 'books', BOOKS_PER_NETWORK, 'Too many books were added from this network today. Try again tomorrow.');

const RELAY_HEADERS = { 'User-Agent': 'LinguPengu-sync/0.1 (personal reading app)' };
const WEEK = 'public, max-age=604800';

/**
 * Fetches one book for a source below: the origin check, the per-network limit, the size cap, the check that it is a book of the
 * source's kind and the week in the Worker's cache are the same for all of them.
 */
async function relayEpub(cacheKey: string, urls: string[], request: Request, env: Env, ctx: ExecutionContext | undefined, missing: string,
  kind: { isBook: (bytes: ArrayBuffer) => boolean; type: string } = { isBook: isZip, type: 'application/epub+zip' }): Promise<Response> {
  ownBookPage(request, env);
  const cache = bookCache();
  const key = new Request(cacheKey);
  const hit = await cache?.match(key);
  if (hit) return hit;
  await takeBook(request, env);
  for (const url of urls) {
    const res = await fetch(url, { headers: RELAY_HEADERS });
    if (!res.ok) continue;
    const bytes = await readCapped(res, BOOK_MAX_BYTES);
    if (!kind.isBook(bytes)) continue;
    const out = new Response(bytes, { headers: { 'Content-Type': kind.type, 'Cache-Control': WEEK } });
    if (cache) await keepFor(cache, key, out, ctx);
    return out;
  }
  throw new CloudError(404, missing);
}

/**
 * A work on Wikisource in a reading language, as Wikisource's own exporter (ws-export) makes it an EPUB with its parts as
 * chapters (ui/library/findBooks.ts). The exporter does not let a page read it, so the Worker does: only that host, only the
 * nine languages, a page title and nothing else.
 */
async function wikisourceBook(lang: string, encoded: string, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  let title: string;
  try { title = decodeURIComponent(encoded); } catch { throw new CloudError(400, 'That is not a Wikisource page.'); }
  title = title.normalize('NFC').trim();
  if (!title || title.length > 200 || /[\u0000-\u001f\u007f#<>[\]{}|]/.test(title)) throw new CloudError(400, 'That is not a Wikisource page.');
  const page = encodeURIComponent(title.replace(/ /g, '_'));
  return relayEpub(`https://wikisource.books/${lang}/${page}.epub`, [`https://ws-export.wmcloud.org/?format=epub&lang=${lang}&page=${page}`],
    request, env, ctx, 'Wikisource could not make an EPUB of that page.');
}

/**
 * A work of Aozora Bunko (青空文庫), Japan's library of works out of copyright, as its XHTML page (Shift_JIS, with the readings
 * it prints as <ruby>): the card and file name from its catalog (public/data/ja/aozora.tsv.gz), and nothing else. Its pages do
 * not let a page read them, so the Worker does. Only a page that is one of Aozora's works (its DC publisher) is passed on.
 */
async function aozoraBook(card: string, file: string, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const isWork = (bytes: ArrayBuffer) => {
    // Shift_JIS keeps ASCII as it is, so the markup can be looked at as Latin-1.
    const head = new TextDecoder('latin1').decode(new Uint8Array(bytes, 0, Math.min(4096, bytes.byteLength)));
    return /<html[\s>]/i.test(head) && /name="DC\.Publisher"/i.test(head);
  };
  return relayEpub(`https://aozora.books/${card}/${file}`, [`https://www.aozora.gr.jp/cards/${card}/files/${file}`], request, env, ctx,
    'Aozora Bunko has no page for that work.', { isBook: isWork, type: 'text/html' });
}

/**
 * A public-domain book from Project Gutenberg, by its number (ui/library/findBooks.ts). Gutenberg's search answers a page
 * directly, but its files do not let a page read them, so the Worker fetches the EPUB for LinguPengu's own pages: only a book
 * number, only from gutenberg.org, each kept a week in the Worker's cache, and a few hundred a day from one network. Nothing
 * about the reader is kept or passed on. A book too large with its pictures comes as the plain EPUB; one with no EPUB at all
 * answers 404 with the code 'no-epub', which the dialog shows and does not offer again.
 */
async function gutenbergBook(id: string, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  ownBookPage(request, env);
  const cache = bookCache();
  const keys = gutenbergKeys(id);
  const hit = await cache?.match(keys.book);
  if (hit) return hit;
  // A book Gutenberg has no EPUB of (most are its recordings) is remembered for a week, so asking again costs it nothing.
  const known = await cache?.match(keys.check);
  if (known && (await known.json().catch(() => null) as { epub?: unknown } | null)?.epub === false) throw new CloudError(404, NO_EPUB, 'no-epub');
  const files = gutenbergFiles(id);
  const plain = files.length - 1;
  let counted = false;
  let tooLarge = false;
  // Every file answered "not here": then the book has none, and that is remembered.
  let sure = true;
  for (let i = 0; i < files.length; i++) {
    const res = await fetch(files[i], { headers: RELAY_HEADERS });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if (res.status !== 404 && res.status !== 410) sure = false;
      continue;
    }
    // The network's day counts a book found, never one Gutenberg does not have.
    if (!counted) {
      counted = true;
      try { await takeBook(request, env); } catch (e) { await res.body?.cancel().catch(() => {}); throw e; }
    }
    let bytes: ArrayBuffer;
    try { bytes = await readCapped(res, BOOK_MAX_BYTES); } catch (e) {
      if (!(e instanceof CloudError) || e.status !== 413) throw e;
      // Too large with its pictures: the plain EPUB has the same text, and -images.epub the same pictures, so the plain one next.
      tooLarge = true;
      if (i < plain) i = plain - 1;
      continue;
    }
    if (!isZip(bytes)) { sure = false; continue; }
    const out = new Response(bytes, { headers: { 'Content-Type': 'application/epub+zip', 'Cache-Control': WEEK } });
    if (cache) await keepFor(cache, keys.book, out, ctx);
    return out;
  }
  if (tooLarge) throw new CloudError(413, 'That book is too large to add.');
  if (!sure) throw new CloudError(502, 'Project Gutenberg did not send the book. Try again in a moment.');
  if (cache) await keepFor(cache, keys.check, checkAnswer(false), ctx);
  throw new CloudError(404, NO_EPUB, 'no-epub');
}

/** What a book with no EPUB is: on Gutenberg, nearly always one of its recordings (an audiobook). */
const NO_EPUB = 'Project Gutenberg has no text of this book to read. It is probably an audiobook.';
/** The EPUB 3 with its pictures (and cover) first, then the older one with pictures, then the plain one. */
const gutenbergFiles = (id: string): string[] =>
  [`pg${id}-images-3.epub`, `pg${id}-images.epub`, `pg${id}.epub`].map((f) => `https://www.gutenberg.org/cache/epub/${id}/${f}`);
const gutenbergKeys = (id: string) => ({ book: new Request(`https://gutenberg.books/${id}.epub`), check: new Request(`https://gutenberg.books/${id}.check`) });
const checkAnswer = (epub: boolean): Response =>
  new Response(JSON.stringify({ epub }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': WEEK } });

/**
 * Whether Gutenberg has an EPUB of a book, without fetching it: {"epub": true|false}. Find a book asks about the books Gutenberg
 * lists as recordings (most have no text, a few do), so a book that cannot be added is never offered. By HEAD, kept a week, and
 * not counted against the books a network may add.
 */
async function gutenbergCheck(id: string, request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  ownBookPage(request, env);
  const cache = bookCache();
  const keys = gutenbergKeys(id);
  const hit = await cache?.match(keys.check);
  if (hit) return hit;
  const kept = await cache?.match(keys.book);
  if (kept) {
    await kept.body?.cancel().catch(() => {});
    return checkAnswer(true);
  }
  await perNetwork(request, env, 'book-checks', CHECKS_PER_NETWORK, 'Too many books were looked up from this network today. Try again tomorrow.');
  let sure = true;
  let epub = false;
  for (const url of gutenbergFiles(id)) {
    const res = await fetch(url, { method: 'HEAD', headers: RELAY_HEADERS });
    await res.body?.cancel().catch(() => {});
    if (res.ok) { epub = true; break; }
    if (res.status !== 404 && res.status !== 410) sure = false;
  }
  if (!epub && !sure) throw new CloudError(502, 'Project Gutenberg did not answer. Try again in a moment.');
  const out = checkAnswer(epub);
  if (cache) await keepFor(cache, keys.check, out, ctx);
  return out;
}

function failure(e: unknown): Response {
  if (e instanceof CloudError) return json(e.status, { error: e.message, ...(e.code ? { code: e.code } : {}) });
  if (e instanceof SyncError) return json(e.status, { error: e.message });
  console.error('LinguPengu sync', e);
  return json(500, { error: 'The sync server could not do that. Try again in a minute.' });
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const origin = request.headers.get('Origin') ?? '';
    const cors: Record<string, string> = ORIGINS.some((r) => r.test(origin))
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
      : { Vary: 'Origin' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res: Response;
    try { res = await route(request, env, ctx); } catch (e) { res = failure(e); }
    // A Durable Object's answer has fixed headers: copied into one that can carry CORS.
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    out.headers.set('Cache-Control', 'no-store');
    return out;
  },

  /** The hourly cron (wrangler.toml [triggers]): the directory queues whoever's 6 PM it is, and its alarm does the rest. */
  async scheduled(controller: { scheduledTime?: number }, env: Env): Promise<void> {
    if (!env.DIRECTORY) return;
    const res = await directoryStub(env.DIRECTORY).fetch('https://directory/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ now: controller.scheduledTime ?? Date.now() }),
    });
    await res.body?.cancel().catch(() => {});
  },
};

const directoryStub = (ns: DurableObjectNamespace) => ns.get(ns.idFromName('directory'));

/** Asks the directory to do `op` (put, drop, run); false when there is none or it failed. */
async function directory(env: Env, op: 'put' | 'drop', body: Record<string, unknown>): Promise<boolean> {
  if (!env.DIRECTORY) return false;
  try {
    const res = await directoryStub(env.DIRECTORY).fetch(`https://directory/${op}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch (e) {
    console.error('LinguPengu directory', e instanceof Error ? e.message : e);
    return false;
  }
}

/** What an account's Durable Object reaches beyond itself: its own id and the Worker's settings (the directory, the shared
 * days, mail and push). Tests pass the same, with everything in memory. Without it (an older test), the account is on its own. */
export interface AccountDeps { self: string; env: Env }

/** Tells the directory this account is here, in its zone, when it needs telling (AccountCore directoryNote). Never fails the request. */
async function tellDirectory(core: AccountCore, deps: AccountDeps | undefined, now: number, force: boolean): Promise<void> {
  if (!deps?.env.DIRECTORY) return;
  const note = core.directoryNote(now, force);
  if (note && await directory(deps.env, 'put', { id: deps.self, tz: note.tz })) core.directoryTold(note.tz, now);
}

/** What a follow-up needs from the Worker's settings (followups.ts FollowupDeps). */
function followupDeps(deps: AccountDeps): FollowupDeps {
  const { env } = deps;
  const daily = Number(env.DAILY_EMAILS) || 90;
  const set = env.FOLLOWUP_EMAILS ? Number(env.FOLLOWUP_EMAILS) : NaN;
  // Never more than the day's whole count; "0" turns follow-up emails off for everyone (push still goes).
  const share = Math.min(daily, set >= 0 ? set : FOLLOWUP_EMAILS);
  return {
    self: deps.self,
    appUrl: env.APP_URL || 'https://henryyhong.com/dushu/',
    syncUrl: (env.SYNC_URL || 'https://dushu-sync.henryhong.workers.dev').replace(/\/+$/, ''),
    // The same count as the sign-in codes ('emails'), with a lower ceiling: follow-ups stop at `share`, codes go on to `daily`.
    takeEmail: () => takeShared(env, [{ name: 'emails', n: 1, max: share }]).catch(() => false),
    mailer: () => mailer(env),
    vapid: () => vapidKeys(env.VAPID_KEYS),
    fetch: env.pushFetch,
  };
}

/** What an account's Durable Object does with a request from the Worker. Apart from the class so tests can run it in memory. */
export async function accountRequest(core: AccountCore, request: Request, deps?: AccountDeps): Promise<Response> {
  try {
    const url = new URL(request.url);
    const op = url.pathname.slice(1);
    // A piece of a book is bytes; everything else is JSON. Both are read before the account is touched.
    const bytes = op === 'chunk-put' ? new Uint8Array(await request.arrayBuffer()) : null;
    const body = bytes ? {} : await request.json() as Record<string, unknown>;
    const key = url.searchParams.get('key') ?? '';
    const index = Number(url.searchParams.get('i'));
    const now = Date.now();
    const token = request.headers.get('X-Secret') ?? '';
    // Hashed before the account is touched, so each operation below runs whole, as one transaction.
    const session = token ? await sha256(token) : '';
    // After the last await: from here each operation runs to its end before another request reaches this account, so the
    // owners it is told are the ones it answers with. A few then reach outside (telling the directory, a follow-up's mail and
    // push) once the account's part is done; what they write back after (directoryTold, pushAnswers, followupSent) does not
    // depend on the owners, and checks the account is still the one it read.
    core.setOwners(request.headers.get('X-Owners') ?? '');
    switch (op) {
      case 'code-check': core.checkCode(now); return json(200, { ok: true });
      case 'code': core.storeCode(str(body.email), str(body.hash), now); return json(200, { ok: true });
      case 'verify': {
        const signedIn = core.verify(str(body.codeHash), str(body.sessionHash), now);
        await tellDirectory(core, deps, now, true);
        return json(200, signedIn);
      }
      case 'google': {
        // Like a code's sign-in: the directory hears of the account at once.
        const signedIn = core.googleSignIn(str(body.email), str(body.sub), str(body.sessionHash), now);
        await tellDirectory(core, deps, now, true);
        return json(200, signedIn);
      }
      case 'mac-session': return json(200, core.macSession(str(body.sessionHash), now));
      case 'me': return json(200, core.me(session, now));
      case 'mac': return json(200, core.setMac(session, str(body.mac), now));
      case 'signout': core.signOut(session); return json(200, { ok: true });
      case 'status': return json(200, core.status(session, now));
      case 'sync': {
        const reply = core.sync(session, body, now);
        await tellDirectory(core, deps, now, false);
        return json(200, reply);
      }
      case 'reminders': return json(200, core.reminders(session, now, (body.change ?? {}) as { email?: unknown }));
      case 'push-add': return json(200, core.addPush(session, body.subscription, now));
      case 'push-remove': return json(200, core.removePush(session, body.endpoint, now));
      // From the unsubscribe link: no session, the link's secret is the check.
      case 'unsubscribe': return json(200, core.unsubscribe(str(body.token), body.really === true));
      // From the directory's run. { drop: true } tells it to forget this account (signed out everywhere, or deleted) until it
      // signs in again.
      case 'followup': return json(200, deps ? await runFollowup(core, followupDeps(deps), now) : { sent: null });
      case 'books': {
        // A language's list comes named ({ lang, books }), so its library can tell this Worker from one before languages, which
        // answers every request with its Chinese books as a bare list.
        const lang = syncLang(body.lang);
        const books = core.listBooks(session, now, body.covers === true, lang);
        return json(200, lang ? { lang, books } : books);
      }
      case 'book-start': return json(200, core.startBook(session, body, now));
      case 'book-drop': core.dropBook(session, str(body.key), now); return json(200, { ok: true });
      case 'chunk-put': return json(200, core.putBookChunk(session, key, index, bytes!, now, url.searchParams.get('u') ?? ''));
      case 'claude-status': return json(200, core.claudeStatus(session, body.limits as ClaudeLimits, now));
      case 'claude-start': core.claudeStart(session, body.limits as ClaudeLimits, now); return json(200, { ok: true });
      case 'claude-used': core.claudeUsed(session, Number(body.input), Number(body.output), now); return json(200, { ok: true });
      case 'speech-start': return json(200, core.speechStart(session, now));
      // Read-aloud, translation and invites ask the same thing: signed in, and whether this is an owner.
      case 'ai-start': case 'who': return json(200, core.speechStart(session, now));
      case 'passkey-create': {
        const signedIn = core.createWithPasskey(str(body.id), str(body.name), body.key, str(body.sessionHash), now);
        await tellDirectory(core, deps, now, true);
        return json(200, signedIn);
      }
      case 'passkey-get': return json(200, { key: core.passkeyFor(str(body.id)) });
      case 'passkey-signin': {
        const signedIn = core.passkeySignIn(str(body.id), Number(body.counter), str(body.sessionHash), now);
        await tellDirectory(core, deps, now, true);
        return json(200, signedIn);
      }
      case 'passkey-label': return json(200, core.passkeyLabel(session, now));
      case 'passkey-add': core.addPasskey(session, body.key, now); return json(200, { ok: true });
      case 'delete': {
        core.deleteAccount(session, now);
        if (deps) await directory(deps.env, 'drop', { id: deps.self });
        return json(200, { ok: true });
      }
      case 'chunk-get': return new Response(core.getBookChunk(session, key, index, now) as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
      default: return json(404, { error: 'Not found.' });
    }
  } catch (e) { return failure(e); }
}

/** One sync account (one email). */
export class Account {
  private readonly core: AccountCore;
  private readonly deps: AccountDeps;
  constructor(state: DurableObjectState, env: Env) {
    this.core = new AccountCore(sqlStore(state.storage.sql));
    this.deps = { self: state.id.toString(), env };
  }

  fetch(request: Request): Promise<Response> {
    return accountRequest(this.core, request, this.deps);
  }
}

/** What the Limits object does with a request from the Worker. Apart from the class so tests can run it in memory. */
export async function limitsRequest(core: LimitsCore, request: Request): Promise<Response> {
  try {
    const op = new URL(request.url).pathname.slice(1);
    const body = await request.json() as Record<string, unknown>;
    const now = Date.now();
    switch (op) {
      case 'challenge-put': core.putChallenge(str(body.challenge), body.payload, now); return json(200, { ok: true });
      case 'challenge-take': return json(200, { payload: core.takeChallenge(str(body.challenge), now) });
      case 'invite-create': return json(200, { invite: core.createInvite(str(body.token), str(body.label), Number(body.max), now) });
      case 'invites': return json(200, { invites: core.invites() });
      case 'invite': return json(200, { invite: core.invite(str(body.token)) });
      case 'invite-use': return json(200, { ok: core.useInvite(str(body.token)) });
      case 'invite-revoke': core.revokeInvite(str(body.token)); return json(200, { ok: true });
      case 'once': return json(200, { ok: core.takeOnce(str(body.hash), now) });
      default: {
        const items = body.items;
        const ok = Array.isArray(items) && items.every((t) => t && typeof t.name === 'string' && typeof t.n === 'number' && typeof t.max === 'number')
          && core.take(items as Take[], now);
        return json(200, { ok });
      }
    }
  } catch (e) { return failure(e); }
}

/**
 * What every account shares: the days (sign-in emails, the email service's free allowance; read-aloud and translation, Workers
 * AI's; sign-ins from each network; passkey accounts made without an invite), the passkey challenges waiting for an answer,
 * the owner's invite links, and the Google nonces already used.
 */
export class Limits {
  private readonly core: LimitsCore;
  constructor(state: DurableObjectState) {
    this.core = new LimitsCore(sqlLimits(state.storage.sql));
  }

  fetch(request: Request): Promise<Response> {
    return limitsRequest(this.core, request);
  }
}

/** How the directory sets its next alarm: the Durable Object's own, or a test's. */
export type ArmAlarm = (at: number) => Promise<void> | void;

/** What the directory object does with a request from the Worker or an account. Apart from the class so tests can run it in memory. */
export async function directoryRequest(core: DirectoryCore, request: Request, arm: ArmAlarm): Promise<Response> {
  try {
    const op = new URL(request.url).pathname.slice(1);
    const body = await request.json() as Record<string, unknown>;
    switch (op) {
      case 'put': core.put(str(body.id), str(body.tz)); return json(200, { ok: true });
      case 'drop': core.drop(str(body.id)); return json(200, { ok: true });
      case 'run': {
        const now = typeof body.now === 'number' && Number.isFinite(body.now) ? body.now : Date.now();
        const queued = core.run(now);
        if (core.pending()) await arm(Date.now());
        return json(200, { queued, pending: core.pending() });
      }
      default: return json(404, { error: 'Not found.' });
    }
  } catch (e) { return failure(e); }
}

/**
 * One alarm of the directory: the next FOLLOWUP_BATCH queued accounts each do their follow-up (in their own Durable Object, one
 * after another), and the alarm is set again while any are left. An account that does not answer is left until tomorrow, never
 * retried in a loop.
 *
 * The batch leaves the queue before any account is asked. An account notes what it sent only after the push service or Resend
 * took it, so one cut off in between (a deploy resets every object; an alarm that runs too long is stopped) has sent without
 * noting it. Cloudflare runs a stopped alarm again, and with the batch still queued it would ask those accounts again, and they
 * would send again. Taken off first, a cut-off batch is simply skipped until tomorrow: a reminder a day late, never two.
 *
 * One account at a time, with EMAIL_GAP_MS after each that sent an email: Resend's API takes a couple of requests a second,
 * and a batch asked all at once would send its emails together, most of them refused (each still counted against the day).
 */
export async function directoryAlarm(core: DirectoryCore, env: Env, arm: ArmAlarm, pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))): Promise<void> {
  const ids = core.next(FOLLOWUP_BATCH);
  core.done(ids);
  const now = Date.now();
  for (const id of ids) {
    let stub: DurableObjectStub;
    try { stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromString(id)); } catch { core.drop(id); continue; }
    try {
      const res = await call(env, stub, 'followup', { now });
      const result = await res.json().catch(() => null) as { drop?: unknown; sent?: unknown } | null;
      if (res.ok && result?.drop === true) core.drop(id);
      if (res.ok && (result?.sent === 'welcome' || result?.sent === 'email')) await pause(EMAIL_GAP_MS);
    } catch (e) {
      console.error('LinguPengu follow-up', e instanceof Error ? e.message : e);
    }
  }
  if (core.pending()) await arm(Date.now() + 1000);
}

/** The directory of accounts by time zone (directory.ts): one, idFromName('directory'). */
export class Directory {
  private readonly core: DirectoryCore;
  private readonly arm: ArmAlarm;
  constructor(state: DurableObjectState, private readonly env: Env) {
    this.core = new DirectoryCore(sqlDirectory(state.storage.sql));
    this.arm = (at) => state.storage.setAlarm(at);
  }

  fetch(request: Request): Promise<Response> {
    return directoryRequest(this.core, request, this.arm);
  }

  alarm(): Promise<void> {
    return directoryAlarm(this.core, this.env, this.arm);
  }
}
