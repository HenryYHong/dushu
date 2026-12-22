// Sentence translation through the sync account, for anyone signed in: Qwen3 on Cloudflare Workers AI (cloud/src/worker.ts
// aiTranslate), free and capped per day so it never leaves the free allowance. The server builds the prompt and runs the same
// checks as the Mac's local model; the browser only sends the passage. Claude stays the owner's (claude.ts).
import { CLOUD_EVENT, cloudFetch, cloudReachable, cloudSession, whileAnswering } from '../core/cloud';
import { timeLimit } from '../core/timeLimit';
import { chunkText } from './chunk';
import type { Settings, TranslateRequest, Translator } from '../types';
import { ACCOUNT_TEXT, cutOff, type TranslateOptions } from './prompt';
import { lang, langId } from '../lang/active';
import type { LangId } from '../lang/types';
import { answeredInto, chunkJoiner, targetField, targetFor } from './targets';
import { tt, uiLocale } from '../i18n';

/** A used-up day or a refusal repeats if asked again soon: Automatic skips this translator for a while. */
const BLOCK_MS = 10 * 60_000;
let blockedUntil = 0;
/** When the free translations for saving ahead come back, once the server has said that today's are used up. */
let aheadBackAt = 0;
/**
 * The longest one answer may take: a passage of ACCOUNT_TEXT with its correction takes about 15 s. A server that is no longer
 * there is given up on much sooner (core/cloud.ts whileAnswering).
 */
export const ACCOUNT_TIMEOUT_MS = 45_000;

/** Forget a failure (tests, and signing in or out). */
export function resetAccountTranslator(): void { blockedUntil = 0; aheadBackAt = 0; }
globalThis.addEventListener?.(CLOUD_EVENT, resetAccountTranslator);

/** The server counts a day from midnight UTC, which is said in the reader's own time: it is the afternoon in California. */
const nextDay = (): number => (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000;
const usedUp = (backAt: number): string => tt('Today’s free translations are used up. They come back at {time}.',
  { time: new Date(backAt).toLocaleTimeString(uiLocale(), { hour: 'numeric', minute: '2-digit' }) });
/** That nothing more can be saved ahead today, in words for the reader, or null. */
export const aheadUsedUp = (): string | null => (Date.now() < aheadBackAt ? usedUp(aheadBackAt) : null);

/**
 * An error, with what it means for a job that can wait (ui/library/translateAhead.ts). `wait`: the same request may well work in
 * a moment, since no answer came ('silent') or the server was too busy for one ('busy'). `final`: asking again changes nothing.
 */
const failure = (message: string, means: { wait?: 'silent' | 'busy'; final?: boolean } = {}): Error => Object.assign(new Error(message), means);

/**
 * `source`: the language of the text when it is not the book's (a word card's meanings, in the dictionary's language:
 * translate/meanings.ts). The request names it as a book in it would. `ahead`: these requests save a book ahead of time. The
 * server counts them apart, so that one tap on Save cannot spend what tapped sentences need; one from before that ignores it.
 */
export function createAccountTranslator(settings: Pick<Settings, 'localOnly'>, source?: LangId, ahead = false): Translator {
  const from = (): LangId => source ?? langId();
  return {
    id: 'account',
    get label() { return tt('Qwen (through your account)'); },
    async availability() {
      // Out of reach (offline, or a network with no internet) it is not available: Automatic goes on to Chrome, a saved
      // translation or the gloss instead of hanging.
      if (settings.localOnly || !cloudSession() || Date.now() < (ahead ? aheadBackAt : blockedUntil)) return 'no';
      return await cloudReachable() ? 'yes' : 'no';
    },
    async translate(req, opts) {
      if (settings.localOnly) throw new Error(tt('Local only is on, so this sentence stays on this device. Turn it off in Settings to translate it online.'));
      const text = req.text.trim();
      if (text.length <= ACCOUNT_TEXT) {
        const answer = await ask(req, text, opts);
        opts?.onDelta?.(answer);
        return answer;
      }
      // A long paragraph goes in pieces of whole sentences, each with the paragraph around it, one after the other. An
      // explanation is of one passage, so a long one still has to be shortened.
      if (req.mode === 'explain') throw new Error(tt('That passage is too long to translate at once. Select a shorter one.'));
      const joiner = chunkJoiner(targetFor(req.to, from()));
      const spaced = from() === langId() && lang().spaced;
      let done = '';
      let cut = false;
      const add = (part: string) => { done = done ? done + joiner + part : part; opts?.onDelta?.(done); };
      for (const piece of chunkText(text, ACCOUNT_TEXT, spaced)) {
        const part = await ask(req, piece, opts);
        if (!cutOff(part, piece)) { add(part); continue; }
        // Cut off at the model's limit: asked again in two, which have room (a bit over half each, since a cut falls between sentences).
        for (const half of chunkText(piece, Math.ceil(piece.length * 0.6), spaced)) {
          const again = await ask(req, half, opts);
          cut ||= cutOff(again, half);
          add(again);
        }
      }
      // A gap in the middle shows at the end too: that is where whoever keeps a translation looks for one.
      return cut && !cutOff(done, '') ? `${done} …` : done;
    },
  };

  /** One passage of at most ACCOUNT_TEXT characters. */
  async function ask(req: TranslateRequest, text: string, opts?: TranslateOptions): Promise<string> {
    const line = whileAnswering(opts?.signal);
    const sent = cloudFetch('/ai/translate', {
      method: 'POST', signal: timeLimit(ACCOUNT_TIMEOUT_MS, line.signal),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, context: req.context, mode: req.mode, terms: req.terms, ...(from() === 'zh' ? {} : { lang: from() }),
        ...targetField(req.to, from()), ...(ahead ? { ahead: true } : {}) }),
    });
    if (!sent) {
      line.end();
      throw failure(tt('Sign in to translate sentences through your account.'), { final: true });
    }
    let response: Response;
    let data: { text?: string; unverified?: string; error?: string; code?: string; to?: unknown } | null;
    try {
      response = await sent;
      // An answer that breaks off on its way is no answer; a refusal with no reason in it is still one.
      data = await response.json().catch((e: unknown) => { if (response.ok) throw e; return null; });
    } catch (e) {
      if (opts?.signal?.aborted) throw e;
      throw failure(tt('Could not reach the sync server. Check this device’s internet connection.'), { wait: 'silent' });
    } finally {
      line.end();
    }
    if (!response.ok) {
      const { status } = response;
      if (status === 401) throw failure(tt('This device is signed out. Sign in again to translate sentences.'), { final: true });
      // The part for saving ahead can be used up while a tapped sentence still has room; the whole day being used up ends both.
      const aheadOnly = data?.code === 'ahead_limit';
      if ((status === 429 && !aheadOnly) || data?.code === 'no_model') blockedUntil = Date.now() + BLOCK_MS;
      if (aheadOnly || data?.code === 'daily_limit') {
        if (ahead) aheadBackAt = nextDay();
        throw failure(usedUp(nextDay()), { final: true });
      }
      // 'empty': the model had nothing to say to this text, and would not the next time.
      const busy = (status === 429 || status >= 500) && data?.code !== 'empty';
      // The server's own message stays as it sent it.
      throw failure(data?.error ?? tt('Translation through your account failed ({status}).', { status }), data?.code === 'no_model' ? { final: true } : busy ? { wait: 'busy' } : {});
    }
    const answer = data?.text?.trim();
    if (!answer) throw new Error(tt('The sync server sent back an empty translation. Try again.'));
    if (data?.unverified) opts?.onNote?.({ kind: 'unverified', detail: data.unverified });
    const answered = answeredInto(req.to, data?.to, from());
    if (answered) opts?.onInto?.(answered);
    return answer;
  }
}
