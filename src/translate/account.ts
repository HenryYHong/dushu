// Sentence translation through the sync account, for anyone signed in: Qwen3 on Cloudflare Workers AI (cloud/src/worker.ts
// aiTranslate), free and capped per day so it never leaves the free allowance. The server builds the prompt and runs the same
// checks as the Mac's local model; the browser only sends the passage. Claude stays the owner's (claude.ts).
import { CLOUD_EVENT, cloudFetch, cloudReachable, cloudSession } from '../core/cloud';
import { timeLimit } from '../core/timeLimit';
import { chunkText } from './chunk';
import type { Settings, TranslateRequest, Translator } from '../types';
import { ACCOUNT_TEXT, type TranslateOptions } from './prompt';
import { lang, langId } from '../lang/active';
import type { LangId } from '../lang/types';
import { answeredInto, chunkJoiner, targetField, targetFor } from './targets';
import { tt } from '../i18n';

/** A used-up day or a refusal repeats if asked again soon: Automatic skips this translator for a while. */
const BLOCK_MS = 10 * 60_000;
let blockedUntil = 0;
/** The longest one answer may take: a passage of ACCOUNT_TEXT with its correction takes about 15 s. */
export const ACCOUNT_TIMEOUT_MS = 45_000;

/** Forget a failure (tests, and signing in or out). */
export function resetAccountTranslator(): void { blockedUntil = 0; }
globalThis.addEventListener?.(CLOUD_EVENT, resetAccountTranslator);

/**
 * `source`: the language of the text when it is not the book's (a word card's meanings, in the dictionary's language:
 * translate/meanings.ts). The request names it as a book in it would.
 */
export function createAccountTranslator(settings: Pick<Settings, 'localOnly'>, source?: LangId): Translator {
  const from = (): LangId => source ?? langId();
  return {
    id: 'account',
    get label() { return tt('Qwen (through your account)'); },
    async availability() {
      // Out of reach (offline, or a network with no internet) it is not available: Automatic goes on to Chrome, a saved
      // translation or the gloss instead of hanging.
      if (settings.localOnly || !cloudSession() || Date.now() < blockedUntil) return 'no';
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
      let done = '';
      for (const piece of chunkText(text, ACCOUNT_TEXT, from() === langId() && lang().spaced)) {
        const part = await ask(req, piece, opts);
        done = done ? done + joiner + part : part;
        opts?.onDelta?.(done);
      }
      return done;
    },
  };

  /** One passage of at most ACCOUNT_TEXT characters. */
  async function ask(req: TranslateRequest, text: string, opts?: TranslateOptions): Promise<string> {
    const sent = cloudFetch('/ai/translate', {
      method: 'POST', signal: timeLimit(ACCOUNT_TIMEOUT_MS, opts?.signal),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, context: req.context, mode: req.mode, terms: req.terms, ...(from() === 'zh' ? {} : { lang: from() }),
        ...targetField(req.to, from()) }),
    });
    if (!sent) throw new Error(tt('Sign in to translate sentences through your account.'));
    let response: Response;
    try { response = await sent; } catch (e) {
      if (opts?.signal?.aborted) throw e;
      throw new Error(tt('Could not reach the sync server. Check this device’s internet connection.'));
    }
    const data = await response.json().catch(() => null) as { text?: string; unverified?: string; error?: string; code?: string; to?: unknown } | null;
    if (!response.ok) {
      if (response.status === 401) throw new Error(tt('This device is signed out. Sign in again to translate sentences.'));
      if (response.status === 429 || data?.code === 'no_model') blockedUntil = Date.now() + BLOCK_MS;
      // The server's own message stays as it sent it.
      throw new Error(data?.error ?? tt('Translation through your account failed ({status}).', { status: response.status }));
    }
    const answer = data?.text?.trim();
    if (!answer) throw new Error(tt('The sync server sent back an empty translation. Try again.'));
    if (data?.unverified) opts?.onNote?.({ kind: 'unverified', detail: data.unverified });
    const answered = answeredInto(req.to, data?.to, from());
    if (answered) opts?.onInto?.(answered);
    return answer;
  }
}
