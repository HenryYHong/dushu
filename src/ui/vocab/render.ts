// DOM pieces shared by the vocabulary and review screens.
import { formatSyllable, toneOf } from '../../core/pinyin';
import type { AppContext, Dictionary, PinyinStyle, Settings, VocabItem } from '../../types';
import { h } from '../dom';
import { excerpt, splitContext, type WordPlace } from './model';
import { isChinese, lang, langId } from '../../lang/active';
import { savedTranslation, translationKey } from '../../core/savedTranslations';
import { translateTarget } from '../../translate';
import { DEFAULT_TARGET } from '../../translate/targets';

/**
 * The class and language a saved word or its sentence is set with: Chinese text gets the Chinese face (.zh) and zh or
 * zh-Hant; another language its own tag, in the book face of that language.
 */
export function textAttrs(traditional = false): { cls: string; lang: string } {
  return isChinese() ? { cls: 'zh', lang: traditional ? 'zh-Hant' : 'zh' } : { cls: 'lw', lang: lang().tag };
}

/** Numbered pinyin ("ni3 hao3") as spans in the user's style, colored by tone when asked. */
export function pinyinEl(numbered: string, style: PinyinStyle, toneColors: boolean, cls = ''): HTMLElement {
  // Another language's reading (Japanese kana, Russian with its stress marked) is shown as it is.
  if (!isChinese()) return h('span', { class: `lw-reading ${cls}`.trim(), lang: lang().tag }, numbered);
  const el = h('span', { class: `zh-py ${cls}`.trim() });
  numbered.split(/\s+/).filter(Boolean).forEach((syl, i) => {
    if (i) el.appendChild(document.createTextNode(' '));
    el.appendChild(h('span', { class: toneColors ? `tone-${toneOf(syl)}` : '' }, formatSyllable(syl, style)));
  });
  return el;
}

/**
 * A context sentence with the saved word in bold (or marked), shortened around the word. `key`, a saved word's id, finds
 * the word in a form other than its dictionary one (vivía for vivir) when none of `words` is in the sentence. `place`
 * (placeOf) says which one is meant when the sentence has the word twice.
 */
export function contextEl(sentence: string, words: string[], tag: 'b' | 'mark' = 'b', max = 80, key?: string, place?: WordPlace): HTMLElement {
  const parts = splitContext(sentence, words, key, place);
  if (!parts) {
    if ([...sentence].length <= max) return h('span', null, sentence);
    const cut = excerpt({ before: '', match: '', after: sentence }, max);
    return h('span', null, cut.after);
  }
  const p = excerpt(parts, max);
  return h('span', null, p.before, h(tag, null, p.match), p.after);
}

/** Where a saved or looked-up word stood in its sentence, as far as it is known (contextEl). */
export function placeOf(ctx: Pick<AppContext, 'dictSync'>, it: Pick<VocabItem, 'pinyin' | 'context'>): WordPlace {
  return { at: it.context?.at, reading: it.pinyin, dict: ctx.dictSync() };
}

/**
 * Shows saved words and their book sentences in the script the reader is set to, so a card never mixes the two.
 * `original` leaves the book's own script alone (the headword is the one the sentence uses). The dictionary may not have
 * loaded yet; until it has, sentences are shown as saved and `ready` is false so a screen can draw again.
 */
export interface ScriptView {
  ready: boolean;
  word(item: VocabItem): string;
  text(sentence: string): string;
}

export function scriptView(mode: Settings['script'], dict: Pick<Dictionary, 'toSimplified' | 'toTraditional'> | null): ScriptView {
  const convert = (t: string): string => {
    if (!dict || mode === 'original') return t;
    return mode === 'simplified' ? dict.toSimplified(t) : dict.toTraditional(t);
  };
  return {
    ready: mode === 'original' || !!dict,
    text: convert,
    word(item) {
      if (mode === 'simplified') return item.simp;
      if (mode === 'traditional') return item.trad || item.simp;
      // As written: the form that appears in the saved sentence, else the simplified one.
      const s = item.context?.sentence ?? '';
      return item.trad && item.trad !== item.simp && s.includes(item.trad) && !s.includes(item.simp) ? item.trad : item.simp;
    },
  };
}

/**
 * The sentence a word was met in, translated, when that translation was kept on this device (core/savedTranslations.ts). Nothing
 * is asked for here: with none kept the line stays hidden.
 */
export function keptTranslation(ctx: AppContext, sentence: string, cls: string): HTMLElement {
  const el = h(`p.${cls}`, { hidden: true });
  const into = translateTarget(ctx.settings.get());
  const dict = isChinese() ? ctx.dictSync() : null;
  void savedTranslation(translationKey(langId(), into, sentence, dict ? (t) => dict.toSimplified(t) : undefined)).then((kept) => {
    if (!kept) return;
    el.textContent = kept.text;
    if (into !== DEFAULT_TARGET) { el.lang = into; el.dir = 'auto'; }
    el.hidden = false;
  });
  return el;
}
