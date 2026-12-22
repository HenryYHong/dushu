// MyMemory free translation API. Sends the selected text to a third party, so the user opts in.
// CORS: the API answers with `access-control-allow-origin: *` (checked with curl), so browsers can call it.
// Never add the `de=` email parameter.
import type { TranslateRequest, Translator } from '../types';
import { timeLimit } from '../core/timeLimit';
import { chunkText } from './chunk';
import { isChinese, lang, langId } from '../lang/active';
import { chunkJoiner, targetFor, targetLanguage } from './targets';
import { tt, ttm } from '../i18n';

const ENDPOINT = 'https://api.mymemory.translated.net/get';
const MAX_CHUNK = 500;

export const QUOTA_MESSAGE = ttm('MyMemory\'s free daily limit is used up. Try again tomorrow, or pick a different translator in Settings.');

interface MyMemoryReply {
  responseData?: { translatedText?: string };
  quotaFinished?: boolean;
  responseStatus?: number | string;
  responseDetails?: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ENTITIES[name.toLowerCase()] ?? m;
  });
}

/** The book's language as MyMemory spells it. */
const bookSource = (): string => (isChinese() ? 'zh-CN' : lang().tag);

/** A targets.ts code as MyMemory spells it (zh-CN, zh-TW). */
const myMemoryCode = (code: string): string => targetLanguage(code)?.mymemory ?? code;

async function translateChunk(
  chunk: string,
  from: string,
  to: string,
  signal: AbortSignal | undefined,
  fetchFn: typeof fetch,
): Promise<string> {
  const url = `${ENDPOINT}?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
  let res: Response;
  try {
    res = await fetchFn(url, { signal: timeLimit(20_000, signal) });
  } catch (e) {
    // Only the reader's own stop: Safari names a request that ran out of time AbortError too.
    if (signal?.aborted) throw e;
    throw new Error(tt('Could not reach MyMemory. Check your connection.'));
  }
  if (res.status === 429) throw new Error(tt(QUOTA_MESSAGE));
  let body: MyMemoryReply;
  try {
    body = await res.json();
  } catch {
    throw new Error(tt('MyMemory sent a reply that could not be read (HTTP {status}).', { status: res.status }));
  }
  const text = body.responseData?.translatedText ?? '';
  const status = Number(body.responseStatus ?? res.status);
  if (body.quotaFinished || status === 429 || /MYMEMORY WARNING/i.test(text) || /used all available free/i.test(body.responseDetails ?? '')) {
    throw new Error(tt(QUOTA_MESSAGE));
  }
  if (status !== 200 || !res.ok) {
    // MyMemory's own reason stays as it sent it.
    throw new Error(tt('MyMemory could not translate this: {reason}', { reason: body.responseDetails || tt('error {status}', { status }) }));
  }
  return decodeEntities(text).trim();
}

export function createMyMemoryTranslator(deps: { fetch?: typeof fetch } = {}): Translator {
  const fetchFn = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return {
    id: 'mymemory',
    get label() { return tt('MyMemory (online, free)'); },
    async availability() {
      return typeof navigator !== 'undefined' && navigator.onLine === false ? 'no' : 'yes';
    },
    async translate(req: TranslateRequest, opts) {
      // The pair's target: 'en' unless the request names another listed language (MyMemory spells Chinese zh-CN and zh-TW).
      const target = targetLanguage(targetFor(req.to, langId()))!;
      const to = target.mymemory ?? target.code;
      // Japanese and Chinese put no space between sentences, so neither between chunks (chunkJoiner).
      const joiner = chunkJoiner(target.code);
      const parts: string[] = [];
      for (const chunk of chunkText(req.text, MAX_CHUNK, lang().spaced)) {
        if (opts?.signal?.aborted) throw new DOMException('Translation canceled', 'AbortError');
        parts.push(await translateChunk(chunk, bookSource(), to, opts?.signal, fetchFn));
        opts?.onDelta?.(parts.join(joiner));
      }
      return parts.join(joiner);
    },
  };
}

/**
 * One short text from `from` into `to` (targets.ts codes: 'en', 'zh', 'fr'), whatever the book: a word card's meaning, which is in
 * the dictionary's language (translate/meanings.ts). At most MAX_CHUNK characters; the caller sends each meaning on its own.
 */
export function myMemoryText(text: string, from: string, to: string, opts: { signal?: AbortSignal; fetch?: typeof fetch } = {}): Promise<string> {
  const fetchFn = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return translateChunk(text.slice(0, MAX_CHUNK), myMemoryCode(from), myMemoryCode(to), opts.signal, fetchFn);
}
