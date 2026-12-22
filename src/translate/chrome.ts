// Chrome's built-in on-device Translator API (Chrome 138+ desktop).
// https://developer.chrome.com/docs/ai/translator-api
import type { TranslateRequest, Translator } from '../types';
import { chunkText } from './chunk';
import { isChinese, lang, langId } from '../lang/active';
import { DEFAULT_TARGET, chunkJoiner, targetFor, targetLanguage } from './targets';
import { langName, tt } from '../i18n';

type ChromeAvailability = 'unavailable' | 'downloadable' | 'downloading' | 'available'
  // Names used by earlier Chrome builds.
  | 'no' | 'after-download' | 'readily';

interface ChromeTranslatorInstance {
  translate(text: string, opts?: { signal?: AbortSignal }): Promise<string>;
  translateStreaming?(text: string, opts?: { signal?: AbortSignal }): ReadableStream<string>;
  destroy?(): void;
}

interface ChromeTranslatorStatic {
  availability(opts: { sourceLanguage: string; targetLanguage: string }): Promise<ChromeAvailability>;
  create(opts: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: EventTarget) => void;
    signal?: AbortSignal;
  }): Promise<ChromeTranslatorInstance>;
}

/** The Chrome translator also lets the UI trigger the one-time model download from a click. */
export interface ChromeTranslator extends Translator {
  /** Call from a click handler. Downloads the model if needed; onProgress gets 0–1. */
  prepare(onProgress?: (fraction: number) => void): Promise<void>;
}

/** 'zh' or 'zh-Hant' for Chinese; another language's tag ('ja', 'es') when a book in it is open. */
type Source = string;
/** The language translated into, as Chrome takes it: 'en', 'es', 'zh-Hant' (targets.ts codes are BCP 47). */
type Target = string;
const langs = (sourceLanguage: Source, targetLanguage: Target) => ({ sourceLanguage, targetLanguage });
/** The source a book other than Chinese translates from, or 'zh'. */
const baseSource = (): Source => (isChinese() ? 'zh' : lang().tag);

// Characters that differ between the scripts and are very common. A passage with more of one set than the other
// is in that script (a few shared or mixed-in characters do not matter).
const HANT_ONLY = new Set([...'們這個來說時會對國學為關開見經過還與麼樣體點嗎無從後書長東門問間認識鬥幾師話現當後見該請謝誰聽讓麼歲懷處總過還點樣門']);
const HANS_ONLY = new Set([...'们这个来说时会对国学为关开见经过还与么样体点吗无从后书长东门问间认识斗几师话现当该请谢谁听让岁怀处总']);

/** 'zh-Hant' when the text is mostly traditional characters, else 'zh'. */
export function sourceFor(text: string): Source {
  let hant = 0;
  let hans = 0;
  for (const ch of text.slice(0, 2000)) {
    if (HANT_ONLY.has(ch) && !HANS_ONLY.has(ch)) hant++;
    else if (HANS_ONLY.has(ch) && !HANT_ONLY.has(ch)) hans++;
  }
  return hant > hans ? 'zh-Hant' : 'zh';
}
/** Stay well under the model's input quota. */
const CHUNK = 1000;

function api(): ChromeTranslatorStatic | null {
  const t = (globalThis as { Translator?: ChromeTranslatorStatic }).Translator;
  return t && typeof t.availability === 'function' && typeof t.create === 'function' ? t : null;
}

export function chromeSupported(): boolean { return api() !== null; }

/** The language of the book, named in the app's language ("Chinese", "chinois"). */
function fromName(): string {
  const L = lang();
  return langName(L.id, L.name);
}

/** A language translated into, named in the app's language; English for one not on the list. */
function toName(code: string): string {
  const t = targetLanguage(code) ?? targetLanguage(DEFAULT_TARGET)!;
  // Intl names plain 'zh' "Chinese": the list's simplified Chinese is 'zh-Hans' to it.
  return langName(t.code === 'zh' ? 'zh-Hans' : t.code, t.name);
}

/**
 * The pair a Chrome model translates, as the reader reads it: "Chinese" into English, "Chinese to Filipino" into another
 * language. Settings and the popup both say a pair is missing with it, rather than that the browser has no translator.
 */
export function chromePairName(to: string = DEFAULT_TARGET): string {
  return to === DEFAULT_TARGET ? fromName() : tt('{from} to {to}', { from: fromName(), to: toName(to) });
}

/** Whether Chrome can translate this pair: each pair is its own model (zh to en, zh to fr, es to en are three downloads). */
async function rawAvailability(source: Source, target: Target): Promise<'yes' | 'download' | 'no'> {
  const t = api();
  if (!t) return 'no';
  try {
    // Chrome has been seen never to answer (headless, some profiles): after a few seconds it counts as not available.
    const a = await Promise.race([t.availability(langs(source, target)), new Promise<'unavailable'>((r) => setTimeout(() => r('unavailable'), 4000))]);
    if (a === 'available' || a === 'readily') return 'yes';
    if (a === 'downloadable' || a === 'downloading' || a === 'after-download') return 'download';
    return 'no';
  } catch {
    return 'no';
  }
}

/**
 * One translator per pair, for the whole page: the model for traditional text is a different download from the simplified
 * one, and so is each language translated into ('zh>en' and 'zh>fr' are two instances).
 */
const instances = new Map<string, Promise<ChromeTranslatorInstance>>();

/** The language a model translates from, named in the app's language: the book's, or the dictionary's for a word card's meanings. */
const sourceName = (source: Source): string => (source === baseSource() || (isChinese() && source === 'zh-Hant') ? fromName() : toName(source));

function create(source: Source, target: Target, onProgress?: (fraction: number) => void): Promise<ChromeTranslatorInstance> {
  const t = api();
  if (!t) return Promise.reject(new Error(tt('This browser has no built-in translator. Use Chrome 138 or newer on a computer.')));
  const pair = `${source}>${target}`;
  const have = instances.get(pair);
  if (have) return have;
  const p = t.create({
    ...langs(source, target),
    monitor(m) {
      m.addEventListener('downloadprogress', e => onProgress?.((e as Event & { loaded: number }).loaded));
    },
  }).catch((e: unknown) => {
    instances.delete(pair); // let the next click try again
    const name = (e as { name?: string })?.name;
    if (name === 'NotAllowedError') throw new Error(tt('Chrome needs a click to download the translation model. Press the download button in Settings.'));
    if (name === 'NotSupportedError') throw new Error(tt('Chrome cannot translate {from} to {to} on this device.', { from: sourceName(source), to: toName(target) }));
    // Chrome's own message stays as it gave it.
    throw new Error(tt('Chrome could not start its translator: {error}', { error: (e as Error)?.message ?? tt('unknown error') }));
  });
  instances.set(pair, p);
  return p;
}

/** Drops the cached instance (tests, and after a failed download). */
export function resetChromeTranslator(): void {
  for (const p of instances.values()) p.then(i => i.destroy?.()).catch(() => {});
  instances.clear();
}

function aborted(): never {
  throw new DOMException('Translation canceled', 'AbortError');
}

async function translateOne(
  tr: ChromeTranslatorInstance,
  text: string,
  signal: AbortSignal | undefined,
  onPart: ((so: string) => void) | undefined,
): Promise<string> {
  if (onPart && tr.translateStreaming) {
    let acc = '';
    const reader = tr.translateStreaming(text, { signal }).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      acc += value;
      onPart(acc);
    }
    return acc;
  }
  return tr.translate(text, { signal });
}

/**
 * `to`: the language the reader translates into (targets.ts), for availability and the download button, which have no
 * request to read it from. A request says its own: absent is English, as for every other translator, so a popup that asked
 * in English gets English from Chrome too after the choice changed elsewhere. Every instance shares the downloaded models above.
 */
export function createChromeTranslator(to: string = DEFAULT_TARGET): ChromeTranslator {
  const bound = () => targetFor(to, langId());
  return {
    id: 'chrome',
    get label() { return tt('Chrome on-device'); },
    availability: () => rawAvailability(baseSource(), bound()),
    async prepare(onProgress) {
      await create(baseSource(), bound(), onProgress);
    },
    async translate(req: TranslateRequest, opts) {
      const signal = opts?.signal;
      if (signal?.aborted) aborted();
      const target = targetFor(req.to, langId());
      const state = await rawAvailability(baseSource(), target);
      if (state === 'no') throw new Error(tt('Chrome\'s on-device translator is not available here.'));
      // 'download' only works inside a click; create() reports NotAllowedError otherwise.
      // Traditional text uses the zh-Hant model when it is ready; otherwise the plain zh one, as before.
      const source: Source = !isChinese() ? baseSource() : sourceFor(req.text) === 'zh-Hant' && (await rawAvailability('zh-Hant', target)) === 'yes' ? 'zh-Hant' : 'zh';
      const tr = await create(source, target);
      const chunks = chunkText(req.text, CHUNK, lang().spaced);
      // Japanese and Chinese put no space between sentences: 彼は去った。彼は来た。, not 彼は去った。 彼は来た。
      const joiner = chunkJoiner(target);
      let done = '';
      for (const c of chunks) {
        if (signal?.aborted) aborted();
        const prefix = done;
        const part = await translateOne(tr, c, signal, opts?.onDelta
          ? so => opts.onDelta!(prefix + so) : undefined);
        done = prefix ? prefix + joiner + part.trim() : part.trim();
        opts?.onDelta?.(done);
      }
      return done;
    },
  };
}

/** One language pair, whatever the book: what a word card's meanings need (translate/meanings.ts). */
export interface ChromePair {
  availability(): Promise<'yes' | 'download' | 'no'>;
  /** Call from a click handler when availability is 'download'. */
  prepare(onProgress?: (fraction: number) => void): Promise<void>;
  translate(text: string, signal?: AbortSignal): Promise<string>;
}

/**
 * `source` into `target`, both as Chrome takes them ('en', 'zh', 'fr', 'zh-Hant'). A word card's meanings are in the dictionary's
 * language (English, or Chinese in the English library), not the book's, so they need a pair of their own: en>fr for a French
 * reader of Spanish books. It shares the downloaded models and instances above with the sentences.
 */
export function chromePair(source: string, target: string): ChromePair {
  return {
    availability: () => rawAvailability(source, target),
    async prepare(onProgress) { await create(source, target, onProgress); },
    async translate(text, signal) {
      if (signal?.aborted) aborted();
      const tr = await create(source, target);
      return (await tr.translate(text, { signal })).trim();
    },
  };
}
