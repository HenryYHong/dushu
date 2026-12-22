// A translation block: picks a provider, streams the result, and offers Explain, a provider switcher,
// retry, and the one-time on-device model download. Used by the phrase popup and paragraph translate.
import { glossLanguage } from '../../lang/labels';
import { glossCode } from '../../lang/ownDictionary';
import type { AppContext, Dictionary, Lexicon, Settings, Translator, TranslatorId } from '../../types';
import { chromeSupported, getTranslator, listTranslators, pickTranslator, type ChromeTranslator } from '../../translate';
import { chromePairName } from '../../translate/chrome';
import { DEFAULT_TARGET, targetFor, targetLanguage } from '../../translate/targets';
import { claudeReadySync, fetchClaudeStatus, hasClaudeRoute, resetClaudeStatus, type ClaudeStatus } from '../../translate/claude';
import { cloudBase, cloudDown, cloudSession, isAccountOwner, resetReach } from '../../core/cloud';
import { saveTranslations, savedTranslation, translationKey, type SavedTranslation } from '../../core/savedTranslations';
import { hasMacBridge, isMacOrigin } from '../../core/macBridge';
import { cutOff, type TranslateOptions, type TranslationNote } from '../../translate/prompt';
import { h, clear } from '../dom';
import { isChinese, langId } from '../../lang/active';
import type { LangId } from '../../lang/types';
import { icon } from '../icons';
import { formatSyllable } from '../../core/pinyin';
import { segment } from '../../core/segment';
import { entriesForReading } from '../../core/reading';
import { withNodes } from './defs';
import { langName, num, tt, ttm } from '../../i18n';

/** Claude is the owner's: on the Mac's page, with a Mac connected, or signed in to the owner's account (as in Settings). */
const claudeIsOwners = (): boolean => isMacOrigin() || hasMacBridge() || (!!cloudSession() && isAccountOwner());

export interface TranslationPanelOptions {
  ctx: AppContext;
  text: string;
  /** Surrounding paragraph, passed to the provider as reference. */
  context?: string;
  lexicon?: Lexicon;
  /** Called when the content height may have changed. */
  onResize?: () => void;
  /**
   * The caller lists the words of the text itself (the phrase popup does). An offline word-by-word gloss would
   * then only repeat that list, so the panel says plainly that there is no translation instead.
   */
  hasWordList?: boolean;
  /** The book the text is in: its saved translations go when it is deleted. */
  bookId?: string;
}

/** Translators whose saved answer is shown at once instead of asking again: the best ones. One saved from another (Chrome's small
 * on-device model, MyMemory) is used when nothing better can be reached. */
const WORTH_KEEPING: ReadonlySet<TranslatorId> = new Set(['claude', 'account', 'local']);

export interface TranslationPanel {
  el: HTMLElement;
  /** Cancels any request in flight. */
  destroy(): void;
}

/** Dictionary senses marked as older or regional usage: the ones a modern default most often gets wrong in an old book. */
const TAGGED_SENSE = /^\((?:archaic|dialect|literary|storytelling|old|dated|Wu dialect|Cantonese)\b/i;

/**
 * Match the displayed script, and keep the prompt's name glossary bounded. With `tagged`, words the dictionary marks as
 * archaic, literary, storytelling or dialect (却说, 只见, 恁地, 洒家, 俺) are included with those senses, whatever their frequency.
 */
const PERSON_NAME = new RegExp(String.raw`^([A-Z][a-z']+(?:[ -][A-Z]?[a-z']+){0,3})(?: \((?:c\. )?\d{0,4}(?: BC)?\s*[-–]|, (?:the |a |an )?(?:[\w-]+ ){0,4}(?:protagonist|antihero|hero|heroine|character|friend|wife|husband|son|daughter|mother|father|brother|sister|poet|writer|author|novelist|general|emperor|empress|king|queen|prince|princess|minister|official|scholar|philosopher|monk|painter|statesman|founder|warlord|concubine|maid|servant)\b)`);
const NOT_A_PERSON = /\b(?:Dynasty|War|Period|Kingdom|Empire|Republic|River|Mountains?|Lake|Province|County|District|City)\b/;
const squashName = (s: string) => s.toLowerCase().replace(/u:/g, 'u').replace(/ü/g, 'u').replace(/[\s'’\-]/g, '');

/** The English name a dictionary definition gives a person or a character ("Kong Yiji, protagonist of…", "Li Bai (701-762), …"), or null. */
export function personName(def: string): string | null {
  const m = PERSON_NAME.exec(def);
  return m && !NOT_A_PERSON.test(m[1]) ? m[1] : null;
}

export function translationTerms(text: string, lexicon?: Lexicon, dict?: Dictionary | null, options: { tagged?: boolean } = {}) {
  const seen = new Set<string>();
  const terms = (lexicon?.entries() || []).flatMap(entry => {
    const variants = [...new Set([entry.word, dict?.toSimplified(entry.word) || entry.word, dict?.toTraditional(entry.word) || entry.word])];
    return variants.filter(word => text.includes(word) && !seen.has(word)).map(word => {
      seen.add(word);
      return { word, pinyin: entry.pinyin.slice(0, 80), gloss: entry.gloss.slice(0, 160),
        kind: (entry.kind === 'name' || entry.kind === 'place' || /^name\b/i.test(entry.gloss) ? 'name' : 'term') as 'name' | 'term' | 'idiom' };
    });
  }).slice(0, 12);
  // Rare compounds and idioms are where generic translation most often invents a meaning or reading.
  // Send unambiguous dictionary entries as reference, without treating ordinary first senses as context facts.
  if (dict) {
    const candidates = [];
    for (const token of segment(text.slice(0, 6000), dict, lexicon)) {
      if (token.kind === 'han' && token.inDict) {
        const word = token.text;
        if (seen.has(word)) continue;
        const entries = dict.lookup(word);
        // Only a word whose leading sense is the older usage (not 备 or 座, which merely have a rare tagged sense).
        const lead = options.tagged && !([...word].length === 1 && dict.hsk(dict.toSimplified(word))) ? entriesForReading(entries, token.pinyin ?? []).filter(entry => TAGGED_SENSE.test(entry.defs[0] ?? '')) : [];
        const taggedSenses = [...new Set(lead.flatMap(entry => entry.defs.filter(def => TAGGED_SENSE.test(def))))];
        if (taggedSenses.length) {
          seen.add(word);
          candidates.push({ word, pinyin: entries[0].pinyin.slice(0, 80), gloss: taggedSenses.slice(0, 2).join('; ').slice(0, 160), kind: 'term' as const, rank: -0.5 });
          continue;
        }
        if ([...word].length < 2 || entries.length !== 1) continue;
        const entry = entries[0];
        // A proper noun the dictionary describes as a person or a character (孔乙己, 林黛玉, 张飞) is a name the book's scan leaves
        // to the dictionary: it goes in, spelled as the dictionary spells it (a foreign one by its English name).
        const person = /^[A-Z]/.test(entry.pinyin) ? personName(entry.defs[0] ?? '') : null;
        if (person) {
          seen.add(word);
          const chinese = squashName(person) === squashName(entry.pinyin.replace(/[1-5]/g, ''));
          candidates.push({ word, pinyin: entry.pinyin.slice(0, 80), gloss: person, kind: chinese ? 'name' as const : 'term' as const, rank: -2 });
          continue;
        }
        // Any other proper noun stays out: a place or an era may be a plain phrase here (千山 is also "a thousand mountains").
        if (/^[A-Z]/.test(entry.pinyin)) continue;
        const idiom = entry.defs.some(def => /\bidiom\b/.test(def));
        const frequency = dict.freq(word);
        if (!idiom && (dict.hsk(word) || frequency > 20)) continue;
        seen.add(word);
        const figurative = idiom ? entry.defs.filter(def => /^fig\./.test(def)) : [];
        candidates.push({ word, pinyin: entry.pinyin.slice(0, 80), gloss: (figurative.length ? figurative : entry.defs.filter(def => !/^CL:/.test(def))).join('; ').slice(0, 160),
          kind: idiom ? 'idiom' as const : 'term' as const, rank: idiom ? -1 : frequency });
      }
    }
    terms.push(...candidates.sort((a, b) => a.rank - b.rank || b.word.length - a.word.length).slice(0, 12 - terms.length)
      .map(({ word, pinyin, gloss, kind }) => ({ word, pinyin, gloss, kind })));
  }
  return terms;
}

/** Why each translator cannot run, and what it does when it can (shown with tt). */
const NOTES: Record<TranslatorId, { no: string; yes: string }> = {
  local: { no: ttm('Keep your Mac awake with Ollama and the private connection running'), yes: ttm('Processed on your Mac; no cloud translation service') },
  chrome: { no: ttm('Not available in this browser'), yes: ttm('On this device') },
  claude: { no: ttm('Needs your Mac with a Claude key on it'), yes: ttm('Through your Mac') },
  account: { no: ttm('Sign in to use it'), yes: ttm('Through your account') },
  mymemory: { no: ttm('Not available'), yes: ttm('Sends the text to MyMemory') },
  gloss: { no: ttm('Not available'), yes: ttm('Offline, word by word') },
};

/** The language the dictionaries explain words in (glossLanguage), named in the app's language. */
const glossName = (): string => langName(glossCode(langId()), glossLanguage());

/** Tiny safe formatter for model output: paragraphs, "- " bullets and **bold**. No HTML is ever parsed. */
export function renderRichText(text: string): HTMLElement {
  const root = h('div.pp-rich');
  let list: HTMLUListElement | null = null;
  const newList = () => h('ul.pp-rich-list') as HTMLUListElement;
  const inline = (parent: HTMLElement, s: string) => {
    s.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
      if (/^\*\*[^*]+\*\*$/.test(part)) parent.appendChild(h('strong', null, part.slice(2, -2)));
      else if (part) parent.appendChild(document.createTextNode(part));
    });
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) { list = null; continue; }
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) { list = newList(); root.appendChild(list); }
      const li = h('li');
      inline(li, bullet[1]);
      list.appendChild(li);
    } else {
      list = null;
      const p = h('p');
      inline(p, line.replace(/^#+\s*/, ''));
      root.appendChild(p);
    }
  }
  return root;
}

export function createTranslationPanel(o: TranslationPanelOptions): TranslationPanel {
  const { ctx } = o;
  // The language this panel translates into, for its whole life: a choice made in Settings meanwhile shows on the next one.
  const to = targetFor(ctx.settings.get().translateTo, langId());
  const into = to === DEFAULT_TARGET ? null : targetLanguage(to)!;
  /**
   * The settings this panel's translators are made from: the current ones, with the panel's language. Made from the current
   * ones alone, a choice of French made in another tab (or brought by sync) while an English panel is open gave Chrome French
   * (its pair, its availability) and left MyMemory and Claude in English, under one "Translation" header.
   */
  const settingsHere = (): Settings => ({ ...ctx.settings.get(), translateTo: to });
  /**
   * Why a translator cannot run, for the error and the provider menu, as things stand now (Settings' chips say the same).
   * Chrome with a translator that lacks this pair names the pair (Not available for Chinese to Filipino), so the reader picks
   * another language or provider, not another browser. Offline, the online ones say so rather than asking for a sign-in.
   */
  const unavailable = (id: TranslatorId, claude: ClaudeStatus | null = null): string => {
    if (id === 'chrome') return chromeSupported() ? tt('Not available for {pair}', { pair: chromePairName(to) }) : tt(NOTES.chrome.no);
    const online = id === 'account' || id === 'mymemory' || id === 'claude';
    if (online && typeof navigator !== 'undefined' && navigator.onLine === false) return tt('You are offline');
    if (online && ctx.settings.get().localOnly) return tt('Local only is on');
    if (id === 'account') return !cloudSession() ? tt(NOTES.account.no) : cloudDown() ? tt('The sync server did not answer') : tt('Used up for today');
    if (id === 'claude') {
      const account = !!cloudSession();
      if (!hasClaudeRoute()) return tt('Sign in, or connect this device to your Mac');
      if (claude?.denied) return account ? tt('This device is signed out') : tt('Your Mac did not accept this device');
      if (claude && !claude.reachable) return account ? tt('The sync server did not answer') : tt('Your Mac did not answer');
      if (claude?.ownerOnly) return tt('Only for the owner');
      if (claude && !claude.configured) return tt('No Claude key is set up');
      if (claude?.limitMessage) return tt('Today’s limit is used up');
    }
    return tt(NOTES[id].no);
  };
  /** The note under an available translator: Claude goes through the account when signed in. */
  const ready = (id: TranslatorId): string => (id === 'claude' && cloudSession() ? tt('Through your account') : tt(NOTES[id].yes));
  /** Claude's last known status, for a note: cached by the availability check just made, so this asks nothing more. */
  const claudeNow = (): Promise<ClaudeStatus | null> => fetchClaudeStatus().catch(() => null);
  const label = h('span.pp-tr-provider');
  /** "Spanish translation", or just "Translation" for English (the default, as before the choice). */
  const heading = (t: { code: string; name: string } | undefined) =>
    t ? tt('{language} translation', { language: langName(t.code, t.name) }) : tt('Translation');
  const section = h('span.pp-section', null, heading(into ?? undefined));
  const body = h('div.pp-tr-body', { 'aria-live': 'polite', 'aria-atomic': 'false', 'aria-busy': 'false' });
  const actions = h('div.pp-tr-actions');
  const menuHost = h('div.pp-tr-menuhost');
  const el = h('section.pp-tr', null,
    h('div.pp-tr-head', null, section, label),
    body, actions, menuHost);
  /**
   * Marks a translation's language, so it is read aloud and drawn as that language (Japanese kanji, Arabic right to left).
   * `code`: the language the answer is in, the panel's unless the server behind it answered in another (onInto).
   */
  const tagged = (node: HTMLElement, code: string = to): HTMLElement => {
    const t = code === DEFAULT_TARGET ? undefined : targetLanguage(code);
    if (t) { node.lang = t.code; if (t.rtl) node.dir = 'rtl'; else node.removeAttribute('dir'); }
    else { node.removeAttribute('lang'); node.removeAttribute('dir'); }
    return node;
  };

  /** Signed in and on a network, but the sync server has not answered: worth trying again, unlike being offline. */
  const cloudSilent = (): boolean => !!cloudSession() && !(typeof navigator !== 'undefined' && navigator.onLine === false) && cloudDown();
  let abort: AbortController | null = null;
  let seq = 0;
  let current: Translator | null = null;
  let lastMode: 'translate' | 'explain' = 'translate';
  let destroyed = false;
  let busy = false;
  /** Screen readers wait for the whole answer while it streams (aria-busy), then read it once. */
  const setBusy = (b: boolean) => { busy = b; body.setAttribute('aria-busy', String(b)); };
  let resultText = '';
  let localReady = false;
  let plainResult: { text: string; provider: Translator; into: string } | null = null;
  let retryAction: (() => void) | null = null;
  const changed = () => { if (!destroyed) o.onResize?.(); };
  /** The answer on screen was kept from an earlier time: "Translate again" asks for a new one. */
  let fromSaved = false;
  const keyOf = (text: string) => {
    const dict = isChinese() ? ctx.dictSync() : null;
    return translationKey(langId(), to, text, dict ? (s) => dict.toSimplified(s) : undefined);
  };

  const setLabel = (t: Translator | null, code: string = to) => {
    label.textContent = t ? t.label : '';
    // The gloss is English whatever the choice, so it is not called a Spanish translation.
    const lang = code === DEFAULT_TARGET ? undefined : targetLanguage(code);
    section.textContent = heading(t?.id !== 'gloss' ? lang : undefined);
  };

  function appendReferences(t: Translator): void {
    if (t.id === 'gloss') {
      // The dictionaries only give English, whatever language the reader translates into.
      body.appendChild(h('p.pp-tr-note', null, into ? tt('A word-by-word gloss in {language}, not a real translation. The first meanings may be wrong here.', { language: glossName() })
        : tt('A word-by-word gloss, not a real translation. The first meanings may be wrong here.')));
      return;
    }
    body.appendChild(h('p.pp-tr-note', null, tt('Machine translation. Check rare or odd words against the list below.')));
    const references = translationTerms(o.text, o.lexicon, ctx.dictSync(), { tagged: true });
    if (!references.length) return;
    const list = h('dl.pp-tr-references');
    for (const term of references) list.append(
      h('dt', null, h('span.zh', null, term.word), ' · ', term.pinyin.split(/\s+/).map(s => formatSyllable(s.toLowerCase(), ctx.settings.get().pinyinStyle)).join(' ')),
      h('dd', null, term.gloss));
    body.appendChild(h('details.pp-tr-reference-box', null, h('summary', null, tt('Check reference terms')), list));
  }

  const showError = (message: string, retry: (() => void) | null, extra?: Node) => {
    setBusy(false);
    resultText = '';
    clear(body);
    body.appendChild(h('p.pp-tr-error', null, message));
    if (extra) body.appendChild(extra);
    renderActions(retry);
    changed();
  };

  /**
   * A translation kept on this device. `whole`: it is the paragraph's, for a sentence of it that has none of its own: with no
   * connection the paragraph's still says what the sentence means.
   */
  function showSaved(row: SavedTranslation, whole: boolean): void {
    const t = getTranslator(row.by, settingsHere(), ctx.dictSync());
    current = t;
    fromSaved = true;
    lastMode = 'translate';
    setLabel(t);
    label.textContent = tt('{provider}, saved', { provider: t.label });
    setBusy(false);
    resultText = row.text;
    if (!whole) plainResult = { text: row.text, provider: t, into: to };
    clear(body);
    if (whole) body.appendChild(h('p.pp-tr-note', { 'data-whole': '' }, tt('The whole paragraph, translated earlier:')));
    body.appendChild(tagged(h('div.pp-tr-text', null, row.text)));
    if (row.unverified) body.appendChild(h('p.pp-tr-note', { 'data-unverified': '' }, tt('Unverified: {detail}. Check the reference words below.', { detail: row.unverified })));
    appendReferences(t);
    renderActions(null);
    changed();
    // Explain asks Claude when Claude is ready, which only its status says: asked now, as nothing was asked to show this.
    if (!settingsHere().localOnly && hasClaudeRoute() && !cloudDown()) {
      const mine = seq;
      void claudeNow().then(() => { if (mine === seq && !destroyed && !busy) { renderActions(retryAction); changed(); } });
    }
  }
  /** What is kept of this text, or of the paragraph it is in. */
  async function keptHere(): Promise<{ row: SavedTranslation; whole: boolean } | null> {
    const own = await savedTranslation(keyOf(o.text));
    if (own) return { row: own, whole: false };
    const around = o.context && keyOf(o.context) !== keyOf(o.text) ? await savedTranslation(keyOf(o.context)) : null;
    return around ? { row: around, whole: true } : null;
  }

  /**
   * `again`: asked for by the reader, so what is known of the connection is asked anew, and a kept answer is used only when
   * nothing better comes.
   */
  async function run(id: TranslatorId | null, mode: 'translate' | 'explain', again = false): Promise<void> {
    if (destroyed) return;
    if (again) { resetReach(); resetClaudeStatus(); }
    fromSaved = false;
    abort?.abort();
    const mine = ++seq;
    const ctl = (abort = new AbortController());
    lastMode = mode;
    el.classList.remove('pp-tr-quiet');
    setBusy(true);
    resultText = '';
    clear(body);
    body.appendChild(h('div.pp-tr-loading', null, h('span.app-spinner'), mode === 'explain' ? tt('Explaining…') : tt('Translating…')));
    renderActions(null);
    menuHost.hidden = true;
    changed();

    const settings = settingsHere();
    const dict = ctx.dictSync();
    // Kept from an earlier time (or translated ahead for a trip): shown at once, with nothing asked. Only when the panel picks
    // the translator itself, and the one that wrote it is the one chosen in Settings, or among the best under Automatic.
    const kept = id === null && mode === 'translate' && settings.translator !== 'gloss' ? await keptHere() : null;
    if (mine !== seq) return;
    if (kept && !again && !kept.whole && (settings.translator === 'auto' ? WORTH_KEEPING.has(kept.row.by) : settings.translator === kept.row.by)) {
      showSaved(kept.row, false);
      return;
    }
    let t: Translator;
    try {
      t = id ? getTranslator(id, settings, dict) : await pickTranslator(settings, dict);
    } catch (e) {
      if (mine === seq) showError((e as Error).message, () => void run(id, mode, true));
      return;
    }
    if (mine !== seq) return;
    if (kept && t.id === 'gloss') { showSaved(kept.row, kept.whole); return; }
    current = t;
    setLabel(t);

    if (t.id === 'gloss' && o.hasWordList) { showNoTranslation(id === null && settings.translator === 'auto'); return; }

    let availability: 'yes' | 'download' | 'no';
    try { availability = await t.availability(); } catch { availability = 'no'; }
    if (mine !== seq) return;
    if (kept && availability !== 'yes') { showSaved(kept.row, kept.whole); return; }
    if (availability === 'no') {
      const claude = t.id === 'claude' ? await claudeNow() : null;
      if (mine !== seq) return;
      showError(tt('{provider} is not available. {reason}.', { provider: t.label, reason: unavailable(t.id, claude) }),
        (t.id === 'account' || t.id === 'claude') && cloudSilent() ? () => void run(id, mode, true) : null);
      return;
    }
    if (availability === 'download') { showDownload(t as ChromeTranslator, mode, id === null, mine); return; }

    // The gloss is English whatever the choice; any other translator answers in the chosen language.
    const text = t.id === 'gloss' ? h('div.pp-tr-text') : tagged(h('div.pp-tr-text'));
    // "Translating…" stays until there is something to read: the account sends its answer whole, after some seconds.
    const paint = (s: string) => {
      if (mine !== seq) return;
      if (text.parentNode !== body) { clear(body); body.appendChild(text); }
      resultText = s;
      if (mode === 'explain') { clear(text); text.appendChild(renderRichText(s)); } else text.textContent = s;
      changed();
    };
    let note: TranslationNote | null = null;
    // The language the answer came back in: the panel's, unless a server from before the choice answered in English.
    let answered = to;
    try {
      const options: TranslateOptions = { signal: ctl.signal, onDelta: paint, onNote: n => { note = n; }, onInto: code => { answered = code; } };
      const final = await t.translate(
        { text: o.text, context: o.context, mode,
          terms: translationTerms(o.text, o.lexicon, dict, { tagged: true }),
          // Every translator learns the book's language here (a request without one is Chinese, as before languages), and
          // the language to translate into (a request without one is English, as before the choice).
          ...(isChinese() ? {} : { lang: langId() as Exclude<LangId, 'zh'> }), ...(into ? { to } : {}) },
        options,
      );
      if (mine !== seq) return;
      if (answered !== to) { tagged(text, answered); setLabel(t, answered); }
      paint(final);
      setBusy(false);
      if (mode === 'translate') plainResult = { text: final, provider: t, into: answered };
      // Kept for the next time this is asked, with a connection or without. (A gloss needs no keeping, and an answer cut off at
      // the model's limit, or in another language, is not the translation.)
      if (mode === 'translate' && t.id !== 'gloss' && answered === to && final.trim() && !cutOff(final, o.text)) {
        void saveTranslations([{ key: keyOf(o.text), text: final, by: t.id, at: Date.now(), ...(o.bookId ? { book: o.bookId } : {}),
          ...(note ? { unverified: (note as TranslationNote).detail } : {}) }]).catch(() => { /* out of room: shown all the same */ });
      }
      if (into && answered !== to) {
        const got = targetLanguage(answered);
        body.appendChild(h('p.pp-tr-note', { 'data-other-language': '' },
          tt('This answer is in {answered}. The server that made it needs an update to translate into {language}.', {
            answered: got ? langName(got.code, got.name) : langName('en', 'English'), language: langName(into.code, into.name) })));
      }
      // The checks could not confirm every detail: say so plainly instead of presenting a confident answer.
      if (note) body.appendChild(h('p.pp-tr-note', { 'data-unverified': '' }, tt('Unverified: {detail}. Check the reference words below.', { detail: (note as TranslationNote).detail })));
      appendReferences(t);
      renderActions(null);
    } catch (e) {
      if (mine !== seq || (e as { name?: string }).name === 'AbortError') return;
      if (kept) { showSaved(kept.row, kept.whole); return; }
      showError((e as Error).message || tt('Translation failed.'), () => void run(id, mode, true));
    }
  }

  /**
   * No real translator is reachable. The caller already lists every word with its meaning, so repeating those
   * glosses here as a "translation" would only say the same thing twice (with the same lead senses). One quiet line.
   */
  function showNoTranslation(automatic: boolean) {
    setBusy(false);
    resultText = '';
    el.classList.add('pp-tr-quiet');
    clear(body);
    // Straight to the translators, which wait folded under Translation's "More settings".
    const settings = h('a.pp-tr-link', { href: '#/settings?open=translation' }, tt('Settings'));
    const noTranslator = typeof (globalThis as { Translator?: unknown }).Translator === 'undefined';
    let retry: (() => void) | null = null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      // Offline (an iPad on a plane): only the device can translate, and this one cannot, and no translation of this was saved.
      // Nothing to sign in to.
      body.appendChild(h('p', null, tt('You are offline, so whole sentences cannot be translated here. Word by word is below.')));
    } else if (automatic && !ctx.settings.get().localOnly && cloudSilent()) {
      // A network whose internet is slow, blocked or missing: the next try may well get through.
      body.appendChild(h('p', null, tt('{provider} is not available. {reason}.', { provider: getTranslator('account', settingsHere(), ctx.dictSync()).label, reason: tt('The sync server did not answer') })));
      retry = () => void run(null, 'translate', true);
    } else if (automatic && cloudBase() && !cloudSession() && !ctx.settings.get().localOnly) {
      // Accounts are by invite: sign-in is offered to someone who has one, never pitched to every visitor as open.
      const signIn = h('button.pp-tr-link', { type: 'button', onclick: () => void import('../signIn').then((m) => m.openSignIn()) }, tt('Sign in'));
      body.appendChild(h('p', null, withNodes(tt('This browser has no sentence translator. Word by word is below. Have an account? {signIn} to translate whole sentences.'), { signIn })));
    } else if (automatic) {
      body.appendChild(h('p', null, withNodes(noTranslator
        ? tt('No sentence translator is available right now. Safari and iPadOS have no on-device translator. See {settings}.')
        : tt('No sentence translator is available right now. See {settings}.'), { settings })));
    } else {
      body.appendChild(h('p', null, withNodes(tt('Translation is set to word by word. Pick another below or in {settings}.'), { settings })));
    }
    renderActions(retry);
    changed();
  }

  function showDownload(t: ChromeTranslator, mode: 'translate' | 'explain', withGloss: boolean, mine: number) {
    setBusy(false);
    clear(body);
    const status = h('span.pp-muted');
    const btn = h('button.btn.btn-primary.btn-sm', {
      onclick: async () => {
        btn.disabled = true;
        status.textContent = tt('Downloading…');
        try {
          await t.prepare((f) => { status.textContent = tt('Downloading {percent}%', { percent: num(Math.round(f * 100)) }); });
          void run('chrome', mode);
        } catch (e) {
          btn.disabled = false;
          status.textContent = (e as Error).message || tt('Download failed.');
          changed();
        }
      },
    }, icon('download'), tt('Download on-device translation')) as HTMLButtonElement;
    body.append(
      h('p.pp-tr-note', null, tt('Chrome can translate on this device without sending text anywhere. It needs a one-time model download.')),
      h('div.pp-tr-dl', null, btn, status),
    );
    renderActions(null);
    changed();
    if (!withGloss || o.hasWordList) return;
    // Until the model is downloaded, still give a word-by-word gloss so the popup is never empty.
    const gloss = getTranslator('gloss', settingsHere(), ctx.dictSync());
    void gloss.translate({ text: o.text, mode: 'translate' }).then((g) => {
      if (mine !== seq || destroyed || !g) return;
      resultText = g;
      body.append(h('p.pp-tr-note', null, into ? tt('Word by word in {language}, in the meantime:', { language: glossName() }) : tt('Word by word, in the meantime:')), h('div.pp-tr-text', null, g));
      renderActions(retryAction);
      changed();
    }, () => { /* the gloss is a bonus */ });
  }

  function renderActions(retry: (() => void) | null) {
    retryAction = retry;
    clear(actions);
    actions.hidden = false;
    const hasClaude = claudeReadySync(ctx.settings.get());
    if (busy) {
      actions.appendChild(h('button.btn.btn-sm', {
        'aria-label': lastMode === 'explain' ? tt('Stop explanation') : tt('Stop translation'),
        onclick: () => {
          abort?.abort();
          seq++;
          setBusy(false);
          if (!resultText) clear(body);
          body.appendChild(h('p.pp-tr-note', null, tt('Stopped.')));
          renderActions(() => void run(current?.id ?? null, lastMode));
          changed();
        },
      }, icon('stop'), tt('Stop')));
    }
    if (retry) actions.appendChild(h('button.btn.btn-sm', { onclick: retry }, icon('refresh'), tt('Try again')));
    // A kept answer can be asked for anew, unless nothing can be reached to ask.
    else if (fromSaved && !busy && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
      actions.appendChild(h('button.btn.btn-sm', { onclick: () => void run(null, 'translate', true) }, icon('refresh'), tt('Translate again')));
    }
    // Explained by whichever model translated it (the Mac's, or Qwen through the account), else Claude, else the Mac's model.
    // A kept translation says nothing about whether its translator can be reached now.
    const itself = current?.id === 'local' ? localReady || !fromSaved
      : current?.id === 'account' && (!fromSaved || !!cloudSession()) && !cloudDown();
    const explainer = itself ? current!.id : hasClaude ? 'claude' : 'local';
    if (!busy && (itself || hasClaude || localReady) && lastMode === 'translate') {
      actions.appendChild(h('button.btn.btn-sm', { onclick: () => void run(explainer, 'explain'), title: tt('Translation plus notes on words and grammar') },
        icon('sparkle'), tt('Explain')));
    }
    if (lastMode === 'explain') {
      actions.appendChild(h('button.btn.btn-sm', { onclick: () => {
        if (!plainResult) { void run(current?.id ?? null, 'translate'); return; }
        abort?.abort();
        seq++;
        setBusy(false);
        lastMode = 'translate';
        current = plainResult.provider;
        resultText = plainResult.text;
        setLabel(current, plainResult.into);
        clear(body);
        body.appendChild(current.id === 'gloss' ? h('div.pp-tr-text', null, resultText) : tagged(h('div.pp-tr-text', null, resultText), plainResult.into));
        appendReferences(current);
        renderActions(null);
        changed();
      } }, tt('Plain translation')));
    }
    if (!busy && resultText.trim()) actions.appendChild(h('button.btn.btn-sm', {
      onclick: async () => {
        try { await navigator.clipboard.writeText(resultText); ctx.toast(tt('Translation copied')); }
        catch { ctx.toast(tt('Select the translation and use Copy.')); }
      },
    }, icon('copy'), tt('Copy translation')));
    actions.appendChild(h('button.btn.btn-sm.btn-ghost', { onclick: () => void toggleMenu(), 'aria-haspopup': 'menu' },
      tt('Try another provider'), icon('chevronDown')));
  }

  async function toggleMenu() {
    if (!menuHost.hidden && menuHost.childElementCount) { menuHost.hidden = true; changed(); return; }
    clear(menuHost);
    menuHost.hidden = false;
    menuHost.appendChild(h('div.pp-muted', null, tt('Checking…')));
    changed();
    const list = await listTranslators(settingsHere(), ctx.dictSync());
    const claude = await claudeNow();
    if (destroyed || menuHost.hidden) return;
    clear(menuHost);
    // Only what can work on this device: the model on the Mac needs the Mac, and Claude a Mac or the owner's account. The
    // one in use always stays. What is ready comes first, so MyMemory and the gloss are not pushed below the fold.
    const rank = { yes: 0, download: 1, no: 2 } as const;
    const rows = list
      .filter(({ translator: t }) => t.id === current?.id
        || !((t.id === 'local' && !hasMacBridge()) || (t.id === 'claude' && (!claudeIsOwners() || claude?.ownerOnly))))
      .sort((a, b) => rank[a.availability] - rank[b.availability]);
    const menu = h('div.pp-menu', { role: 'menu' });
    for (const { translator, availability } of rows) {
      const note = availability === 'no' ? unavailable(translator.id, claude)
        : availability === 'download' ? tt('Needs a one-time download')
        : ready(translator.id);
      const item = h('button.pp-menu-item', {
        role: 'menuitem',
        disabled: availability === 'no',
        onclick: () => { menuHost.hidden = true; void run(translator.id, 'translate'); },
      }, h('span.pp-menu-name', null, translator.label), h('span.pp-menu-note', null, note));
      if (translator.id === current?.id) item.setAttribute('aria-current', 'true');
      menu.appendChild(item);
    }
    menuHost.appendChild(menu);
    changed();
    // The list can be taller than what is left of the popup: bring it into view inside the popup's own scroll box.
    requestAnimationFrame(() => { if (!destroyed && typeof menu.scrollIntoView === 'function') menu.scrollIntoView({ block: 'nearest' }); });
  }

  void getTranslator('local', settingsHere(), ctx.dictSync()).availability().then(availability => {
    if (destroyed) return;
    localReady = availability === 'yes';
    if (localReady) { renderActions(retryAction); changed(); }
  }, () => {});
  void run(null, 'translate');
  return {
    el,
    destroy() {
      destroyed = true;
      seq++;
      abort?.abort();
    },
  };
}
