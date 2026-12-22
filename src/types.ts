// Shared contracts for every Dushu module. ARCHITECTURE.md explains each one.
// Change a type here only together with every module that uses it.

// ------------------------------------------------------------ dictionary ---

/** One CC-CEDICT (or HSK-supplement) sense group: one headword + one reading. */
export interface DictEntry {
  trad: string;
  simp: string;
  /** Numbered pinyin exactly as built: "ni3 hao3", ü not u:/v, tone 5 = neutral. */
  pinyin: string;
  /** Definitions split on "/". Classifier notes stay in here ("CL:個|个[ge4]"). */
  defs: string[];
  /** Where the entry came from (absent = CC-CEDICT). */
  source?: 'cedict' | 'hsk' | 'wiktionary';
  /** A hand-written row from book-words.tsv: it leads its headword's senses. */
  curated?: true;
}

export interface RadicalInfo {
  /** Kangxi radical number, with a trailing ' for simplified forms ("120'"). */
  num: string;
  /** The radical as a Kangxi Radicals block char (⽔) or "" if none. */
  radicalChar: string;
  /** The unified ideograph for the radical (水). */
  char: string;
  /** Strokes beyond the radical. */
  residual: number;
}

export interface CharInfo {
  char: string;
  /** Tone-marked Mandarin readings, most customary first. May be empty for rare chars. */
  readings: string[];
  /** English definition (Unihan kDefinition, else the Wiktionary supplement), may be "". */
  definition: string;
  /** Where `readings`/`definition` came from, for attribution in the popup. */
  source: 'unihan' | 'wiktionary' | 'variant' | 'cedict' | 'none';
  strokes: number | null;
  radical: RadicalInfo | null;
  simplified: string[];
  traditional: string[];
  /** Semantic / Z / specialized-semantic variants. */
  variants: string[];
  /** For CJK compatibility ideographs: the unified ideograph it stands for. */
  compatOf?: string;
  /** Unicode block name ("CJK Unified Ideographs Extension B"). */
  block: string;
}

export interface HskInfo {
  /** HSK 3.0 (2021) band, 1–6, 7 means 7–9: of the reading asked for, or with no reading the word's easiest. */
  hsk3?: number;
  /** Old HSK 2.0 level 1–6, per word (no source grades its readings). */
  hsk2?: number;
  /** Frequency rank from the HSK list (lower = more common). */
  rank?: number;
  /** A reading was asked for and the list grades this word only in others: those, lowest level first (教 jiào: jiāo 1). */
  elsewhere?: { pinyin: string[]; hsk3: number }[];
  /** The list writes this word another way, and this spelling stands for it: 一下 for 一下儿, 好象 for 好像. */
  of?: string;
}

export interface DataMeta {
  built: string;
  unicode: string;
  counts: Record<string, number>;
  sources: { name: string; license: string; url: string }[];
}

export interface Dictionary {
  /** Exact headword lookup in either script. Input is normalized (compat ideographs, Kangxi radicals) first. */
  lookup(word: string): DictEntry[];
  hasWord(word: string): boolean;
  /** jieba count for segmentation; 0 if unseen. */
  freq(word: string): number;
  /** freq(), or a small floor for a dictionary word the corpus never saw (core/dict.ts UNSEEN_FLOOR); segmentation scores only. */
  segmentFreq?(word: string): number;
  /** Curated words (book-words, scope "book") that count only in a book that uses them: word -> count, both scripts. */
  bookScoped?(): ReadonlyMap<string, number>;
  /** Per-character info for ANY CJK ideograph (all Unicode blocks); null only for non-Han input. */
  char(ch: string): CharInfo | null;
  /**
   * HSK levels of a word. With `pinyin` (numbered, one syllable per character: the reading on screen), hsk3 is the level of
   * that reading on the official list, and is missing when the list grades the word only in other readings (教 jiào).
   */
  hsk(word: string, pinyin?: readonly string[]): HskInfo | null;
  /** Simplified HSK 3.0 words at levels 1..maxLevel (7 = 7–9), each at its easiest reading, for "mark as known" bulk actions. */
  hskWords(maxLevel: number): string[];
  /**
   * Every reading the list gives its own forms at levels 1..maxLevel, with the same-word readings that are another reading,
   * not just another neutral tone (血 xuè beside xiě, not 老婆 lǎopó beside lǎopo).
   */
  hskReadings(maxLevel: number): { word: string; pinyin: string[]; hsk3: number }[];
  /** Dictionary words starting at text[start] (code-unit index), longest first. Always includes the single char if it is Han. */
  wordsAt(text: string, start: number): string[];
  /**
   * Best numbered pinyin for `word` in context, one syllable per code point
   * (non-Han code points get "" ). Handles polyphones (了 le/liǎo, 的, 着, 得, 地 …).
   */
  pinyinFor(word: string, ctx?: {
    prev?: string; next?: string; /** The token after `next` (for 倒了茶 vs 墙倒了). */ after?: string;
    /** `word` as the book spells it, when the reader shows it converted (为 shown, 為 written); same number of code points. */
    orig?: string;
    /** The texts of every token of the paragraph, and the index of this word among them (rules that look further than `next`). */
    line?: readonly string[]; at?: number;
    /** The kind of a token of `line` that the book's lexicon holds, asked in simplified (a place before 为 is a noun). */
    named?: (w: string) => LexiconEntry['kind'] | undefined;
    /** The paragraph's own script (core/text.ts detectScript), worked out when the reading model first asks. */
    script?: () => string;
  }): string[];
  /** Entries for what a learner types: a word (or its start), its pinyin with or without tones, or a meaning. Best first. */
  search?(query: string, limit?: number): DictEntry[];
  toSimplified(text: string): string;
  toTraditional(text: string): string;
  /** Hands pinyinFor the reading model (core/readingModel.ts) once it has loaded; null takes it away. */
  setReadingModel?(model: import('./core/readingModel').ReadingChooser | null): void;
  meta: DataMeta;
}

// ---------------------------------------------------------- segmentation ---

/**
 * 'han' is a Chinese word (core/segment.ts). 'word' is a word of any other language a book is read in (src/lang): the
 * same role, a thing to look up, but no per-character pinyin. Use `isWord` (src/lang/token.ts) to ask "can this be looked up".
 */
export type TokenKind = 'han' | 'word' | 'latin' | 'num' | 'punct' | 'space' | 'other';

/** One piece of a Japanese word for furigana: `rt` is the reading shown over `text` (kanji); kana and letters have none. */
export interface RubyPart { text: string; rt?: string }

export interface Token {
  /** Text exactly as it appears in the source paragraph. */
  text: string;
  /** UTF-16 offsets into the paragraph. */
  start: number;
  end: number;
  kind: TokenKind;
  /** For han tokens: numbered pinyin per code point (same length as [...text]). */
  pinyin?: string[];
  /** True when `text` is a dictionary headword. */
  inDict: boolean;
  // ---- 'word' tokens only (src/lang). ----
  /** The key the word is looked up, saved and marked known under: its dictionary form, folded (LangEngine.normalize). */
  key?: string;
  /** Dictionary form as written (食べる for 食べた, ir for fuimos). */
  lemma?: string;
  /** Japanese: furigana pieces covering `text` exactly. */
  ruby?: RubyPart[];
  /** Japanese: the whole word's reading in hiragana. */
  reading?: string;
  /** Russian: UTF-16 offset inside `text` of the stressed vowel, when it is known and the word has more than one vowel. */
  stress?: number;
  /** A proper noun (a person or place), as the engine could tell. */
  name?: true;
  /**
   * A word of a fixed phrase with a hint of its own (Había una vez "once upon a time"): 'head' for its first word, 'rest' for
   * the others. The reader shows the phrase's hint once, over the head, instead of over every word.
   */
  inPhrase?: 'head' | 'rest';
}

// ----------------------------------------------------------------- books ---

export type BookFormat = 'epub' | 'txt' | 'pdf' | 'html' | 'md' | 'mobi' | 'azw3' | 'paste' | 'sample';
export type Script = 'simplified' | 'traditional' | 'mixed' | 'unknown';

/**
 * A reading the book itself prints over a stretch of its text (Aozora Bunko's 杜子春《とししゅん》): UTF-16 offsets into the
 * block's text, end exclusive. Japanese only for now (import/aozora.ts); the engine takes it over its own guess.
 */
export interface RubySpan {
  start: number;
  end: number;
  rt: string;
  /** Not printed here: the book prints this reading over the same kanji elsewhere (import/aozora.ts takeAozoraRuby). */
  inferred?: true;
}

export type Block =
  | { t: 'p'; text: string; ruby?: RubySpan[] }
  | { t: 'h'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string; ruby?: RubySpan[] }
  | { t: 'quote'; text: string; ruby?: RubySpan[] }
  | { t: 'img'; asset: string; alt?: string }
  | { t: 'hr' };

export interface Chapter {
  title: string;
  blocks: Block[];
  /** A later part of a chapter too long to keep whole: the text runs on from the part before, so it shows no title. */
  cont?: true;
}

export interface BookMeta {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  script: Script;
  addedAt: number;
  lastOpenedAt?: number;
  chapterCount: number;
  /** Han characters in the whole book. */
  charCount: number;
  /** Han characters before each chapter (length chapterCount), for overall progress %. */
  chapterOffsets: number[];
  /** Asset key of the cover image, if any. */
  cover?: string;
  /** The SHA-256 of the cover the owner's Mac gave this book through the account (core/cloudBooks.ts), once it is shown. */
  coverFrom?: string;
  /** Chapter titles in order (length chapterCount), filled by books.add so the TOC needs no chapter reads. */
  chapterTitles?: string[];
  sourceName?: string;
  /** Free-form provenance (samples: source URL + public-domain note). */
  note?: string;
  /** IMPORT_VERSION of the importer that made the stored chapters; missing = 1. A book from the Mac or a classic made by an
   * older importer is imported again (ui/library/upgrade.ts). */
  importVersion?: number;
  /** What core/bookStyle.ts detectOldSpellings found in the book, by the detector version `v` (ui/reader/oldSpellings.ts). */
  oldSpellings?: { v: number; di: { hits: number; of: number; sure: boolean }; na: { hits: number; of: number; sure: boolean } };
  /**
   * The name check (core/nameCandidates.ts, ui/reader/nameCheck.ts): by its version `v` and the detector version `dv`, whether the
   * "Names in this book?" card was answered, the candidates found, and the dictionary words said not to be names.
   */
  nameCheck?: { v: number; dv: number; asked: boolean; words?: { word: string; count: number; kind: LexiconEntry['kind'] }[]; no?: string[] };
}

/** What an importer returns; the store assigns id/addedAt and saves assets. */
export interface ImportedBook {
  title: string;
  author: string;
  format: BookFormat;
  script: Script;
  chapters: Chapter[];
  /** Images referenced by Block.asset / cover, keyed by asset name (unique within the book). */
  assets: Map<string, Blob>;
  cover?: string;
  sourceName?: string;
  note?: string;
  /** IMPORT_VERSION of the importer that made it (src/import). */
  importVersion?: number;
  /**
   * What the reader should know about this import, worded for the user ("12 characters could not be read and show as �.").
   * The library shows it once when the book is added; it is not stored.
   */
  warnings?: string[];
}

export interface Progress {
  bookId: string;
  chapter: number;
  /** Index of the first block visible at the top of the viewport. */
  block: number;
  /** Pages layout only: UTF-16 offset of the first character on the page, inside `block`. A page often starts mid-paragraph. */
  offset?: number;
  /** 0–1, overall position in the book by Han characters. */
  percent: number;
  updatedAt: number;
}

// ------------------------------------------------------------ vocabulary ---

export interface SrsState {
  /** ms epoch when next due. */
  due: number;
  /** Days. 0 = new / relearning. */
  interval: number;
  ease: number;
  reps: number;
  lapses: number;
  last?: number;
}

/** 0 again, 1 hard, 2 good, 3 easy */
export type Grade = 0 | 1 | 2 | 3;

export interface VocabItem {
  /** Simplified headword; unique key. */
  id: string;
  simp: string;
  trad: string;
  /** Numbered pinyin of the reading the user saved. */
  pinyin: string;
  /** Short gloss shown on cards (first 2–3 definitions). */
  gloss: string;
  /** `at`: where the word stands in the sentence (UTF-16 offset), so a word that is in it twice is marked at the place it was met. */
  context?: { sentence: string; at?: number; bookId?: string; bookTitle?: string; chapter?: number };
  addedAt: number;
  srs: SrsState;
}

/** A word looked up in the reader on one local day: one row per word per day, kept for practice (Vocabulary, Looked up). */
export interface LookupRow {
  /** Local day, YYYY-MM-DD. */
  day: string;
  /** Simplified headword. */
  id: string;
  /** The word as it was on the page (either script). */
  word: string;
  /** Numbered pinyin as read on the page. */
  pinyin: string;
  gloss: string;
  /** Times it was looked up that day. */
  count: number;
  first: number;
  last: number;
  context?: VocabItem['context'];
}

/** A bookmarked place in a book: a stored block and offset, like a reading place. */
export interface Bookmark {
  id: string;
  bookId: string;
  chapter: number;
  block: number;
  offset: number;
  /** The first words on the page, to recognize it by. */
  label: string;
  createdAt: number;
  /** The book's sync key (core/syncKeys bookKey), so the bookmark finds the book on another device or after it is added again. */
  bookKey?: string;
}

/** What a store change was about (Store.onChange). */
export type StoreChange = 'vocab' | 'known' | 'books' | 'lookups' | 'bookmarks' | 'fixes';

/**
 * Where a "here only" fix is: a place in the stored book (chapter, block and UTF-16 offset in the block's text, as stored), with up to
 * 8 characters on each side as the book spells them, so the place is found again when the book is imported again (core/fixes.ts).
 */
export interface FixAnchor { chapter: number; block: number; offset: number; before: string; after: string }

/**
 * A reader's correction in one book (core/fixes.ts, ARCHITECTURE.md §4.12). Kept under the book's key, so it comes back when the
 * book is deleted and added again, and synced like bookmarks.
 */
export interface Fix {
  /** The book, what is fixed and where (fixId): the same fix made on two devices is one record. */
  id: string;
  /** The book's sync key (core/syncKeys bookKey); '*' for every book. */
  book: string;
  /** The book's id on this device; the key itself while the book is not here. */
  bookId: string;
  /**
   * word: `word` is one word (a name, a place, a term or the reader's own), everywhere or only `at`; unword: `word` is not one word
   * (a found name, or a word of every book, turned off in this book); cut: tokens that are `word` are cut at `cuts`; reading:
   * tokens that are `word` read `pinyin`; spelling: the book's old spelling `word` (底 for 的, 那 for 哪) is read so (`on`) or not.
   */
  kind: 'word' | 'unword' | 'cut' | 'reading' | 'spelling';
  /** As the book spells it. */
  word: string;
  /** cut: where, in code points from the start of `word` (1 … length - 1), ascending. */
  cuts?: number[];
  /** word, reading: numbered pinyin, one syllable per code point. */
  pinyin?: string;
  /** word: the meaning the reader gave, or the dictionary's for a join. */
  gloss?: string;
  /** word: what kind of word. */
  role?: LexiconEntry['kind'];
  /** Only at this place; absent: everywhere in the book. */
  at?: FixAnchor;
  /** In use (the Corrections list's switch). For spelling: the reader's choice. */
  on: boolean;
  /** When it was made or last changed (ms epoch). */
  t: number;
  /** Places in the book when it was made. */
  n?: number;
}

/** One word's sightings on pages read without looking it up (settings.autoKnown). */
export interface SeenRow {
  word: string;
  /** Pages it was on since it was last looked up. */
  n: number;
  /** Different days among those. */
  days: number;
  /** The last of those days, as a local day number (days since 1970 in local time). */
  lastDay: number;
}

/**
 * Sync bookkeeping: the record `key` ('v:<word>', 'k:<word>', 'p:<book key>', 'l:<day>:<word>' for a looked-up word,
 * 'b:<bookmark id>') as this device last agreed with the Mac.
 */
export interface SyncRow {
  key: string;
  /** When the record last changed, on the device that changed it (ms epoch). */
  at: number;
  /** Hash of the record's contents; '-' when deleted. */
  sig: string;
  /** Changed here and not yet sent to the Mac. */
  dirty?: 1;
  /** A word saved here before this device ever agreed on it with the Mac (see core/sync.ts). */
  fresh?: 1;
  /** A reading place for a book this device does not have yet, applied when the book arrives. */
  held?: unknown;
  /** A saved or looked-up word's signature without the book it names (core/sync.ts bareOf). */
  bare?: string;
}

export interface SyncApply {
  vocabPut?: VocabItem[];
  vocabDel?: string[];
  knownPut?: { word: string; auto?: true }[];
  knownDel?: string[];
  progressPut?: Progress[];
  /** Merged with the row here (mergeLookups): every device's lookups of a word on a day count. */
  lookupsPut?: LookupRow[];
  lookupsDel?: { day: string; id: string }[];
  bookmarksPut?: Bookmark[];
  bookmarksDel?: string[];
  fixesPut?: Fix[];
  fixesDel?: string[];
  rows?: SyncRow[];
  /** The rows as the syncer last read or wrote them, so a held place changed since is kept (see Store['sync'].write). */
  seen?: ReadonlyMap<string, SyncRow>;
}

export interface ReviewLog {
  id?: number;
  itemId: string;
  grade: Grade;
  at: number;
}

// -------------------------------------------------------------- settings ---

export type PinyinMode = 'off' | 'all' | 'unknown' | 'hsk';
export type PinyinStyle = 'marks' | 'numbers' | 'zhuyin';

export interface Settings {
  theme: 'system' | 'light' | 'sepia' | 'dark';
  fontFamily: 'serif' | 'sans' | 'kai';
  /** Pages layout font size in px. */
  fontSize: number;
  /** Scroll layout font size in px, independent of Pages. */
  scrollFontSize: number;
  lineHeight: number;
  /** Max text column width in px. */
  pageWidth: number;
  /** off | all | words not marked known | words above hskThreshold (or not in HSK). */
  pinyin: PinyinMode;
  hskThreshold: number;
  pinyinStyle: PinyinStyle;
  toneColors: boolean;
  /** Mark 一/不 tone changes (yí gè, bú shì). */
  sandhi: boolean;
  /** Learn known words from reading: a word read past often enough without being looked up is marked known (core/autoKnown.ts). */
  autoKnown: boolean;
  /** Display conversion of the book text. */
  script: 'original' | 'simplified' | 'traditional';
  /** How a single word is looked up. Double-click and drag-select always work. */
  lookupTrigger: 'click' | 'hover';
  paragraphTranslate: boolean;
  translator: 'auto' | 'local' | 'chrome' | 'claude' | 'account' | 'mymemory' | 'gloss';
  /** Sonnet 5.5 (default) or Haiku 5.5, asked through the owner's Mac. The API key lives only on the Mac. */
  claudeModel: string;
  /** Keep every sentence on the Mac: no Claude and no MyMemory, only the local model, on-device Chrome and the dictionary. */
  localOnly: boolean;
  /**
   * The language sentences are translated into, a code from translate/targets.ts ('en' by default). It is the reader's own
   * language, so it follows them into every language's library (store/settings.ts TARGET_KEY).
   */
  translateTo: string;
  /**
   * A word card's meanings in the reader's language (translate/meanings.ts), when that is not the dictionary's: 'auto' translates
   * them at once with Chrome's free on-device translator and offers a button for an online one; 'always' translates them at once
   * with any; 'ask' only from the button; 'never' shows the dictionary as it is. This device's (it depends on what the browser
   * has), so it does not sync.
   */
  translateMeanings: 'auto' | 'always' | 'ask' | 'never';
  /**
   * The flashcards' answer buttons: 'simple' is Forgot or Got it, with no times; 'detailed' is Again, Hard, Good and Easy, each with
   * when the card comes back (Anki's four). This device's, so it does not sync.
   */
  reviewButtons: 'simple' | 'detailed';
  /** Review asks a word that has been learned both ways: by itself, and every other time by its meaning and its sentence with a gap. */
  reviewBothWays: boolean;
  ttsVoice: string;
  ttsRate: number;
  /** scroll = one long column per chapter; pages = paginated like a printed book (Apple Books style). */
  layout: 'scroll' | 'pages';
  /** In pages layout: auto = two pages side by side when the window is wide enough (iPad landscape, desktop). */
  spread: 'auto' | 'single' | 'double';
  /** Page-turn animation in pages layout. */
  pageTurn: 'flip' | 'slide' | 'none';
  /** Covers picked in the book cards' menus, "key:classic,key:modern" by book sync key (core/covers.ts). */
  covers: string;
  /** Russian: mark the stressed vowel of each word (lang/registry.ts `stress`). Absent in Chinese settings, which keep the
   * keys they always had. */
  stress?: boolean;
}

export interface SettingsStore {
  get(): Settings;
  set(patch: Partial<Settings>): void;
  /** Returns an unsubscribe function. Called after every set(). */
  subscribe(fn: (s: Settings, changed: (keyof Settings)[]) => void): () => void;
  /**
   * When the current value of a setting was chosen (ms epoch), for one that another library can choose while this one is
   * closed (translateTo). Sync stamps the change with it, not with the time it noticed it, so a choice made days ago in
   * the Spanish library does not beat one made since on another device. Undefined when not known.
   */
  chosenAt?(name: keyof Settings): number | undefined;
}

// --------------------------------------------------------------- lexicon ---

/**
 * Words the dictionary lacks but a book needs: character names (郭靖, 黄蓉, 王熙凤), places, martial-arts terms,
 * detected automatically per book, plus words the user adds. They take part in segmentation and lookup.
 */
export interface LexiconEntry {
  /** As written in the book (either script). */
  word: string;
  /** Numbered pinyin, one syllable per code point ("guo1 jing4"). */
  pinyin: string;
  /** Short English gloss ("name (person)", or the user's text). */
  gloss: string;
  kind: 'name' | 'place' | 'term' | 'user';
  /** Occurrences in the book, for detected entries. */
  count?: number;
  /** false = the user rejected a detected entry; kept so detection does not bring it back. */
  enabled: boolean;
  /** 'auto' = detected; 'user' = added or edited by the user (never overwritten by re-detection). */
  origin: 'auto' | 'user';
}

export interface Lexicon {
  has(word: string): boolean;
  get(word: string): LexiconEntry | undefined;
  /** Enabled entries only. */
  entries(): LexiconEntry[];
  /** Longest enabled entry, in code points (0 when empty). */
  maxLen: number;
  /**
   * The reader's fixes of the book that act after the cut (cuts, readings, joined words, the places of "here only" ones), in
   * use: core/fixes.ts applies them (withFixes puts them here; lexiconInScript keeps them).
   */
  fixes?: readonly Fix[];
  /** The book's old spellings the readings follow (core/bookStyle.ts withOldSpellings); none when absent. */
  spellings?: OldSpellings;
}

/**
 * Spellings of the 1920s that a book may use throughout (core/bookStyle.ts): `di`, 底 written for the particle 的 (我底书);
 * `na`, 那 written for 哪 in questions (那里去呢？).
 */
export interface OldSpellings {
  di: boolean;
  na: boolean;
  /** The reader said this book's 那 is written as meant (the switch turned off): 那 is never read nǎ, not even by the rules for the old novels. */
  naAsWritten?: boolean;
}

// ----------------------------------------------------------------- store ---

/** What a backup import did, so the UI can say "Added 12 words, updated 3". */
export interface BackupReport {
  vocab: { added: number; updated: number; skipped: number };
  known: { added: number };
  progress: { added: number; updated: number; skipped: number };
  reviews: { added: number };
  /** Bookmarks and looked-up words (the Vocabulary's Looked up list) new to this device. */
  bookmarks: { added: number };
  lookups: { added: number };
  /** The backup's settings (validated, no API key). The caller applies them with settings.set(). */
  settings?: Partial<Settings>;
}

export interface Store {
  /** 'idb' normally; 'memory' when IndexedDB was unavailable (data is lost on reload). */
  readonly backend: 'idb' | 'memory';
  books: {
    list(): Promise<BookMeta[]>;
    get(id: string): Promise<BookMeta | undefined>;
    chapter(id: string, index: number): Promise<Chapter | undefined>;
    add(book: ImportedBook): Promise<BookMeta>;
    update(id: string, patch: Partial<BookMeta>): Promise<void>;
    /** Put a new import of the same book in place of the stored one: same id, name and history, the reading place moved to
     * the same character. */
    replace(id: string, book: ImportedBook): Promise<BookMeta>;
    remove(id: string): Promise<void>;
    /** Object URL for an asset (cached per session; caller must not revoke). */
    assetUrl(bookId: string, asset: string): Promise<string | undefined>;
    /** An asset's bytes (an image the book has), for keeping the book in the sync account (core/cloudBooks.ts). */
    asset(bookId: string, asset: string): Promise<Blob | undefined>;
    /** Shows `image` as the book's cover from now on, noting where it came from (`from`, the image's digest). */
    setCover(id: string, image: Blob, from: string): Promise<void>;
  };
  progress: {
    get(bookId: string): Promise<Progress | undefined>;
    set(p: Progress): Promise<void>;
  };
  vocab: {
    list(): Promise<VocabItem[]>;
    get(id: string): Promise<VocabItem | undefined>;
    put(item: VocabItem): Promise<void>;
    remove(id: string): Promise<void>;
    due(now: number): Promise<VocabItem[]>;
    /**
     * Synchronous membership, kept in memory. Accepts either script. `exact`: this very word, not another with the same dictionary form
     * (Italian porta "door" beside portare "to bring"): what a star or a check acts on.
     */
    has(word: string, exact?: boolean): boolean;
    review(id: string, grade: Grade, now: number): Promise<VocabItem>;
    logs(): Promise<ReviewLog[]>;
  };
  /**
   * Takes back a review made here: the word has its schedule from before it again (`before`; null when that answer saved the
   * word, which then goes), and the answer leaves the log. False, with nothing changed, when the word is no longer as that
   * review left it (`after`): it was reviewed or removed since, in another tab or on another device, and the later change stands.
   */
  undoReview(after: VocabItem, before: SrsState | null): Promise<boolean>;
  known: {
    /** Synchronous; accepts simplified or traditional. `exact` as in vocab.has. */
    has(word: string, exact?: boolean): boolean;
    /**
     * Marks words known. `auto` = learned from reading (settings.autoKnown): it never replaces a word the person marked
     * themselves, while a plain add turns a learned word into one the person marked.
     */
    add(words: string[], opts?: { auto?: boolean }): Promise<void>;
    remove(words: string[]): Promise<void>;
    all(): string[];
    count(): number;
    /** Synchronous: true when the word is known only because reading marked it (accepts either script). */
    isAuto(word: string): boolean;
    /** How many known words reading marked. */
    autoCount(): number;
  };
  /** Words looked up in the reader, one row per word per day. Synced through the Mac (core/sync.ts). */
  lookups: {
    /** Counts a lookup of `row.id` on `row.day` (adds the row, or bumps its count and last time). */
    log(row: Omit<LookupRow, 'count' | 'first' | 'last'>, at: number): Promise<void>;
    list(): Promise<LookupRow[]>;
    remove(day: string, id: string): Promise<void>;
  };
  /** Bookmarked places. Synced through the Mac (core/sync.ts). */
  bookmarks: {
    list(bookId?: string): Promise<Bookmark[]>;
    put(b: Bookmark): Promise<void>;
    remove(id: string): Promise<void>;
  };
  /**
   * The reader's corrections (core/fixes.ts). Kept when their book is deleted (they come back with it) and synced like bookmarks.
   * `adopt` moves the user's own rows of the book's lexicon (and of '*') into fixes, once, in one transaction.
   */
  fixes: {
    list(): Promise<Fix[]>;
    put(fixes: Fix[]): Promise<void>;
    remove(ids: string[]): Promise<void>;
    adopt(bookId: string, bookKey: string): Promise<number>;
  };
  /** Sightings per word for settings.autoKnown. Disposable: a wipe clears it, nothing syncs it. */
  seen: {
    get(words: string[]): Promise<SeenRow[]>;
    put(rows: SeenRow[]): Promise<void>;
    remove(words: string[]): Promise<void>;
    clear(): Promise<void>;
  };
  /** The sync bookkeeping (core/sync.ts). Nothing else reads or writes it. */
  sync: {
    rows(): Promise<SyncRow[]>;
    /**
     * Writes sync rows. With `seen` (the rows as the caller last read or wrote them), a place row keeps the held place stored
     * now when it is no longer the one in `seen`: a book deleted or added again since changed it, and that stands.
     */
    write(put: SyncRow[], del?: string[], seen?: ReadonlyMap<string, SyncRow>): Promise<void>;
    /**
     * Saves what came from another device, together with the sync rows that record it, in one transaction. Open screens
     * hear it as a remote change (info.remote), the same as a save in another tab.
     */
    apply(change: SyncApply): Promise<void>;
  };
  /**
   * Per-scope lexicon rows. scope = a bookId for that book's names/terms, or '*' for the user's own words
   * that apply to every book. `detected(scope)` is true once automatic detection has run for that book.
   */
  lexicon: {
    get(scope: string): Promise<LexiconEntry[]>;
    /** Replace every 'auto' row of the scope (user rows are kept) and mark the scope detected. */
    putDetected(scope: string, entries: LexiconEntry[], version?: number): Promise<void>;
    upsert(scope: string, entry: LexiconEntry): Promise<void>;
    remove(scope: string, word: string): Promise<void>;
    /** True once detection has run for the scope with a detector at least as new as `minVersion`. */
    detected(scope: string, minVersion?: number): Promise<boolean>;
  };
  /** Everything except book contents, as JSON (for backup). */
  exportBackup(): Promise<string>;
  /** Merges a backup (newer wins). Settings are returned, never applied by the store. */
  importBackup(json: string): Promise<BackupReport>;
  /** Deletes every book, word, progress record and review log. */
  wipe(): Promise<void>;
  /**
   * Fires on any vocab/known/books change so open screens can refresh. `info.remote` is true when another tab made the
   * change (the store has already reloaded what it keeps in memory by then).
   */
  onChange(fn: (what: StoreChange, info?: { remote: boolean }) => void): () => void;
  /**
   * Called by main.ts once the dictionary loads (dict.toSimplified). vocab.has / known.has then
   * also match a word written in the other script. Before that, matching is exact.
   */
  setNormalizer(fn: (word: string) => string): void;
}

// ------------------------------------------------------------ translate ---

export type TranslatorId = 'local' | 'chrome' | 'claude' | 'account' | 'mymemory' | 'gloss';

export interface TranslateRequest {
  text: string;
  /** Surrounding paragraph, for better translations of fragments. */
  context?: string;
  /** Book-specific readings/glosses, as reference data for names and specialist terms. */
  terms?: { word: string; pinyin: string; gloss: string; kind?: 'name' | 'term' | 'idiom' }[];
  /** translate = the translation only; explain = translation + short notes on words and grammar. */
  mode: 'translate' | 'explain';
  /** The language of `text` when it is not Chinese (src/lang): the prompt and the checks follow it. */
  lang?: 'ja' | 'es' | 'fr' | 'de' | 'it' | 'pt' | 'ru' | 'en';
  /**
   * The language to translate into (translate/targets.ts), absent for English: a request into English is byte for byte the
   * one sent before the reader could choose. A code that is not listed, or is the book's own language, means English.
   */
  to?: string;
}

export interface Translator {
  id: TranslatorId;
  label: string;
  /** 'yes' ready now, 'download' needs a one-time model download on user gesture, 'no' unusable. */
  availability(): Promise<'yes' | 'download' | 'no'>;
  /**
   * Streams partial output to onDelta (full text so far) when the provider supports it. `onInto` is called when the answer is
   * not in the language asked for: a Mac or sync server from before the choice existed ignores `to` and answers in English.
   */
  translate(
    req: TranslateRequest,
    opts?: {
      signal?: AbortSignal; onDelta?: (soFar: string) => void; onNote?: (note: { kind: 'unverified'; detail: string }) => void;
      onInto?: (code: string) => void;
    },
  ): Promise<string>;
}

// --------------------------------------------------------------- app shell ---

export interface AppContext {
  /** Resolves once data files are parsed; cached. */
  dict(): Promise<Dictionary>;
  /** Present after dict() resolves; screens that render text may assume it in event handlers. */
  dictSync(): Dictionary | null;
  settings: SettingsStore;
  store: Store;
  navigate(hash: string): void;
  toast(message: string, opts?: { action?: { label: string; run: () => void }; ms?: number }): void;
}

/** Every screen module exports `mount`. Returning a function = cleanup on route change. */
export type MountFn = (
  root: HTMLElement,
  params: Record<string, string>,
  ctx: AppContext,
) => void | (() => void) | Promise<void | (() => void)>;
