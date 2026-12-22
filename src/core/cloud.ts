// The sync account online (cloud/): sign in with a passkey (core/passkey.ts) or an emailed code, and sync from anywhere without
// Tailscale or the Mac. A device signed in syncs with the account instead of the Mac (core/sync.ts). The session is kept in
// this browser only.
import { tt } from '../i18n';
import { OTHER_LANGS } from './syncKeys';
import { CLOUD_URL } from './cloudUrl';

/** The sync server (cloudUrl.ts). Empty: this build has none, and Settings does not offer to sign in. */
export { CLOUD_URL };
/** The device's sign-in, shared by every library on it (a Chinese "Delete all data" keeps it for the others: settings/data.ts). */
export const URL_KEY = 'dushu.cloud.url.v1';
export const SESSION_KEY = 'dushu.cloud.v1';
/** The email of the signed-in account when the server last said it is an owner's (Claude, the Mac settings). */
export const OWNER_KEY = 'dushu.cloud.owner.v1';
/** Fired on window when this device signs in or out. */
export const CLOUD_EVENT = 'dushu:cloud';

/**
 * A device's sign-in. `email` names the account: its email, or 'passkey:<id>' for one made with a passkey on an invite, which
 * has the person's `name` instead. `created` names the account it signed in to (it changes when the account is deleted and
 * made again).
 */
export interface CloudSession { token: string; email: string; name?: string; created?: string }

/** What to call the signed-in account on screen: the person's name, or the email. */
export const accountLabel = (s: CloudSession): string => s.name || s.email;

function storage(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

/** The sync server's origin: a local one set for testing (http on loopback only), else CLOUD_URL, else null. */
export function cloudBase(): string | null {
  try {
    const custom = storage()?.getItem(URL_KEY);
    if (custom && /^(https:\/\/[^/\s]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(custom)) return custom;
  } catch { /* storage blocked */ }
  return CLOUD_URL || null;
}

export function cloudSession(): CloudSession | null {
  try {
    const raw = JSON.parse(storage()?.getItem(SESSION_KEY) ?? 'null') as Partial<CloudSession> | null;
    return raw && typeof raw.token === 'string' && raw.token && typeof raw.email === 'string' && cloudBase()
      ? { token: raw.token, email: raw.email, ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}), ...(typeof raw.created === 'string' && raw.created ? { created: raw.created } : {}) } : null;
  } catch { return null; }
}

function announce(): void {
  try { globalThis.dispatchEvent?.(new Event(CLOUD_EVENT)); } catch { /* no window */ }
}

/** Signs this device out here only (the server already forgot it, or will). */
export function forgetSession(): void {
  try { storage()?.removeItem(SESSION_KEY); storage()?.removeItem(OWNER_KEY); } catch { /* nothing kept */ }
  announce();
}

export async function post(path: string, body: unknown, token?: string): Promise<Response> {
  const base = cloudBase();
  if (!base) throw new Error(tt('This copy of LinguPengu has no sync server.'));
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(tt('Could not reach the sync server. Check this device’s internet connection.'));
  }
  if (!res.ok) {
    const why = await res.json().then((b: { error?: unknown } | null) => b?.error, () => undefined);
    throw Object.assign(new Error(typeof why === 'string' && why.length <= 300 ? why : tt('The sync server answered {status}.', { status: res.status })), { status: res.status });
  }
  return res;
}

/** Emails a six-digit code to `email`. Resolves once it is sent. */
export async function requestCode(email: string): Promise<void> {
  await (await post('/auth/code', { email })).text().catch(() => '');
}

/**
 * Marks this device keeps per account, as 'email|created|…' (created: the account's own id, so a deleted account's marks do
 * not hold for the one made again with the same email), or 'email|…' for a sign-in from before accounts had one.
 */
export function accountMark(s: CloudSession, rest: string): string {
  return s.created ? `${s.email}|${s.created}|${rest}` : `${s.email}|${rest}`;
}
/**
 * The lists of such marks (books put in the account, the Mac copied into it): the Chinese library's and each other language's
 * own (dushu.ja.cloud.books-up.v1 …), all cleared when the account is deleted, whichever library deletes it.
 */
export const MARK_LISTS = ['dushu.cloud.books-up.v1', 'dushu.cloud.mac-copied.v1']
  .flatMap((key) => [key, ...OTHER_LANGS.map((id) => key.replace(/^dushu\./, `dushu.${id}.`))]);

/** Signs this device in with the emailed code. */
export async function signIn(email: string, code: string): Promise<CloudSession> {
  return keepSession(await post('/auth/verify', { email, code }));
}

/** Keeps the sign-in the sync server answered with (a code, or a passkey): this device is signed in. */
export async function keepSession(res: Response): Promise<CloudSession> {
  const data = await res.json().catch(() => null) as Partial<CloudSession> | null;
  if (!data || typeof data.token !== 'string' || typeof data.email !== 'string') throw new Error(tt('The sync server sent an answer LinguPengu did not understand.'));
  const session: CloudSession = { token: data.token, email: data.email, ...(typeof data.name === 'string' && data.name ? { name: data.name } : {}),
    ...(typeof data.created === 'string' && data.created ? { created: data.created } : {}) };
  try { storage()?.setItem(SESSION_KEY, JSON.stringify(session)); } catch { throw new Error(tt('This browser would not keep the sign-in. Allow site data for LinguPengu and try again.')); }
  announce();
  return session;
}

/** Signs this device out (the other devices stay signed in). */
export async function signOut(): Promise<void> {
  const s = cloudSession();
  forgetSession();
  if (s) await post('/auth/signout', {}, s.token).then((r) => r.text(), () => '').catch(() => '');
}

/**
 * The signed-in account: its email, whether it is an owner's (remembered for isAccountOwner), and its Mac's private address
 * when a device on the Mac told it (cloudLink.ts).
 */
export async function accountInfo(): Promise<{ email: string; owner: boolean; mac?: string } | null> {
  const res = await cloudFetch('/me', { signal: AbortSignal.timeout(15_000) });
  if (!res) return null;
  if (res.status === 401) { forgetSession(); return null; }
  if (!res.ok) throw new Error(tt('The sync server answered {status}.', { status: res.status }));
  const data = await res.json() as { email?: unknown; owner?: unknown; mac?: unknown };
  const email = typeof data.email === 'string' ? data.email : '';
  const owner = data.owner === true;
  try {
    const was = isAccountOwner();
    if (owner) storage()?.setItem(OWNER_KEY, cloudSession()?.email ?? email); else storage()?.removeItem(OWNER_KEY);
    if (was !== owner) announce();
  } catch { /* asked again next time */ }
  return { email, owner, ...(typeof data.mac === 'string' ? { mac: data.mac } : {}) };
}

/** Whether the signed-in account is an owner's, as the server last said: someone else's sees no Mac or Claude settings. */
export function isAccountOwner(): boolean {
  const s = cloudSession();
  try { return !!s && storage()?.getItem(OWNER_KEY) === s.email; } catch { return false; }
}

/** Deletes the account on the server, then signs this device out. What is on this device stays on it. */
export async function deleteAccount(): Promise<void> {
  const s = cloudSession();
  if (!s) return;
  await (await post('/me/delete', {}, s.token)).text().catch(() => '');
  // What this device put in the old account says nothing about a new one made with the same email.
  for (const key of MARK_LISTS) {
    try {
      const list = JSON.parse(storage()?.getItem(key) ?? '[]') as unknown;
      if (Array.isArray(list)) storage()?.setItem(key, JSON.stringify(list.filter((m) => typeof m === 'string' && !m.startsWith(`${s.email}|`))));
    } catch { /* nothing kept */ }
  }
  forgetSession();
}

/** Tells the account where its Mac is, so the owner's other devices can reach it for their books. */
export async function shareMac(mac: string): Promise<void> {
  const s = cloudSession();
  if (s) await post('/me', { mac }, s.token);
}

/** fetch for a sync server path, signed in; null when this device is not signed in. */
export function cloudFetch(path: string, init: RequestInit = {}): Promise<Response> | null {
  const s = cloudSession();
  const base = cloudBase();
  if (!s || !base) return null;
  const at = Date.now();
  const sent = fetch(`${base}${path}`, { ...init, credentials: 'omit', headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${s.token}` } });
  sent.then(heard, (e) => notHeard(e, at, init.signal));
  return sent;
}

// ------------------------------------------------------------- reach ---
// Whether the sync server can be reached now. navigator.onLine says only that there is a network: on a plane's Wi-Fi with no
// internet, behind a hotel's sign-in page, or where the server is blocked, it stays true while every request hangs. So what
// asks the account for something the device can do another way (a translation, reading aloud) asks here first, and goes on
// without it after a few seconds, once, rather than on every tap.

/** How long the server counts as out of reach after a request it did not answer, before it is tried again. */
export const DOWN_MS = 30_000;
/** How long one answer counts as "it can be reached", with no question of its own. */
const UP_MS = 120_000;
/** How long the one asking a small question waits for its answer; on a line known to be slow, longer (inTime). */
export const REACH_TIMEOUT_MS = 4000;
/** How long the question itself goes on: an answer that comes late still says that the server is there. */
export const QUESTION_MS = 15_000;
let heardAt = 0;
let missedAt = 0;
let resetAt = 0;
let asking: Promise<boolean> | null = null;
/** How long the last small question that was answered took. */
let took = 0;

function heard(): void { heardAt = Date.now(); missedAt = 0; }
/**
 * What was asked at `sentAt` got no answer. One asked before the server last answered, or before the connection came back
 * (resetReach), is old news and says nothing about now.
 */
export function missed(sentAt: number): void { if (sentAt >= heardAt && sentAt >= resetAt) missedAt = Date.now(); }
/**
 * A request that failed. One the app itself stopped (Stop, another word tapped) says nothing about the server; one that ran out
 * of time does, and Safari calls both AbortError, so the signal's reason tells them apart.
 */
function notHeard(e: unknown, sentAt: number, signal?: AbortSignal | null): void {
  const name = (x: unknown) => (x as { name?: string } | null | undefined)?.name;
  if (name(e) !== 'AbortError' || name(signal?.reason) === 'TimeoutError') missed(sentAt);
}

/** Forget what is known (tests, trying again, and the connection coming back). */
export function resetReach(): void { heardAt = 0; missedAt = 0; asking = null; resetAt = Date.now(); }
globalThis.addEventListener?.('online', resetReach);
globalThis.addEventListener?.(CLOUD_EVENT, resetReach);

/** Whether the sync server is known to be out of reach: there is no network, or a request in the last half minute got no answer. */
export function cloudDown(now = Date.now()): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return missedAt > heardAt && now - missedAt < DOWN_MS;
}

/**
 * The answer to a small question to the sync server, or null when it does not come within 4 s: the server then counts as out
 * of reach until the answer comes after all. A line whose last answer took longer than that is slow, not gone, and is waited
 * for half as long again as it took.
 */
export function inTime<T>(answer: Promise<T>): Promise<T | null> {
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { missed(sentAt); resolve(null); }, Math.min(QUESTION_MS, Math.max(REACH_TIMEOUT_MS, took * 1.5)));
    answer.then((a) => { took = Date.now() - sentAt; resolve(a); }, reject).finally(() => clearTimeout(timer));
  });
}

/** Whether the sync server answers: what is known from the last two minutes, else one small question (inTime). */
export function cloudReachable(): Promise<boolean> {
  if (cloudDown()) return Promise.resolve(false);
  if (heardAt && Date.now() - heardAt < UP_MS) return Promise.resolve(true);
  return question();
}

/** One small question, whatever is known, shared by all who ask while it is open. */
function question(): Promise<boolean> {
  const base = cloudBase();
  if (!base) return Promise.resolve(false);
  if (!asking) {
    const mine = ask(base).finally(() => { if (asking === mine) asking = null; });
    asking = mine;
  }
  return asking;
}

async function ask(base: string): Promise<boolean> {
  const at = Date.now();
  const signal = AbortSignal.timeout(QUESTION_MS);
  // no-cors: any answer at all will do, and nothing of it is read.
  const answer = fetch(`${base}/`, { mode: 'no-cors', credentials: 'omit', signal });
  answer.then(heard, (e) => notHeard(e, at, signal));
  // Another request may have been answered while this one waited.
  try { return await inTime(answer) !== null || heardAt >= at; } catch { return false; }
}

/** How long a request goes with nothing heard before the server is asked whether it is still there. */
export const SILENCE_MS = 6000;

/**
 * A signal for a request that may rightly take long (a translation), which `signal` (when given) can also stop. A connection that
 * dies just after an answer (a tunnel, hotel Wi-Fi) looks like a model that is slow to start, so while nothing comes, the small
 * question is asked: a server that answers it is waited for, and one that does not is given up on, as a request that ran out of
 * time. `end` when the request is over.
 */
export function whileAnswering(signal?: AbortSignal | null): { signal: AbortSignal; end(): void } {
  const both = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const end = () => { over = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); };
  const stop = () => { end(); both.abort(signal?.reason); };
  const watch = () => {
    timer = setTimeout(() => void question().then((there) => {
      if (over) return;
      if (there) { watch(); return; }
      end();
      both.abort(new DOMException('no answer', 'TimeoutError'));
    }), SILENCE_MS);
  };
  if (signal?.aborted) stop();
  else {
    signal?.addEventListener('abort', stop);
    watch();
  }
  return { signal: both.signal, end };
}
