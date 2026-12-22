// The Data group: backup export/import and "delete all data".
import type { AppContext, BackupReport } from '../../types';
import { h } from '../dom';
import { icon } from '../icons';
import { confirmDialog } from '../library/dialogs';
import { currentSyncer, setSyncEnabled, withoutSync } from '../../core/sync';
import { group, row } from './controls';
import { isChinese, lang, langId, LANG_KEY } from '../../lang/active';
import { LANG_IDS, LANGS } from '../../lang/registry';
import { LOCAL_ONLY_KEY, TARGET_KEY } from '../../store/settings';
import { ACTIVITY_KEY, dayOf } from '../../core/activity';
import { getPlan, PLAN_KEY } from '../../core/plan';
import { OWNER_KEY, SESSION_KEY, URL_KEY } from '../../core/cloud';
import { DECLINED_KEY, STORE_KEY as MAC_BRIDGE_KEY, connectedMac, isMacOrigin } from '../../core/macBridge';
import { langName, num, tt, ttn, uiLocale } from '../../i18n';
import { notStored, obtainable, savePack, storedCount, type PackFile } from '../../core/offlinePack';
import { canKeepOffline, noteOfflineAsked, offlineFiles, offlineLangs } from '../../core/offlineKeep';
import { forgetTranslations, savedCounts } from '../../core/savedTranslations';
import { keepAwake } from '../../core/keepAwake';
import { bookToSave, forgetAhead } from '../library/keepAhead';
import { chromeSupported, getTranslator } from '../../translate';
import { listChineseVoices, listVoicesFor, voiceLabel } from '../../speech/tts';
import { onIPhoneOrIPad } from '../fullscreen';

/**
 * The backup's file name: the app, the language (a Spanish and a German backup of one day are two files) and the local day,
 * lingupengu-spanish-backup-2026-11-09.json. The file itself still says app: 'dushu', which every backup has (importBackup).
 */
export function backupFileName(d = new Date()): string {
  return `lingupengu-${lang().name.toLowerCase()}-backup-${dayOf(d.getTime())}.json`;
}

/**
 * The keys no single library owns: the reader's language choices and Local only, the reading time and streak, the plan (the
 * languages learned and the goal), the languages used and the last one open, the sign-in and the Mac link. A Chinese "Delete
 * all data" keeps them while another library is on the device, since that library reads them too.
 */
// ui/langSwitch.ts USED_KEY and core/passkey.ts PASSKEY_HERE, which those modules keep to themselves.
const USED_KEY = 'dushu.langs-used.v1';
const PASSKEY_HERE = 'dushu.passkey-here.v1';
export const SHARED_DEVICE_KEYS: readonly string[] = [
  TARGET_KEY, LOCAL_ONLY_KEY, ACTIVITY_KEY, PLAN_KEY, LANG_KEY, USED_KEY,
  SESSION_KEY, OWNER_KEY, URL_KEY, PASSKEY_HERE,
  MAC_BRIDGE_KEY, DECLINED_KEY,
];

/** What the other languages' own keys start with (dushu.ja., dushu.es., …). */
const OTHER_PREFIXES = LANG_IDS.filter((id) => id !== 'zh').map((id) => `dushu.${id}.`);
const otherLibraryKey = (k: string) => OTHER_PREFIXES.some((o) => k.startsWith(o));

/** Whether this device has a library besides Chinese: its keys, a language used, a plan or reading time in another language. */
function otherLibraryHere(keys: string[]): boolean {
  if (keys.some((k) => otherLibraryKey(k) || k === USED_KEY)) return true;
  if (getPlan().langs.some((l) => l !== 'zh')) return true;
  try {
    const act = JSON.parse(localStorage.getItem(ACTIVITY_KEY) ?? 'null') as { days?: Record<string, Record<string, { s?: Record<string, unknown> }>> } | null;
    return Object.values(act?.days ?? {}).some((devices) => Object.values(devices ?? {}).some((d) =>
      Object.entries(d?.s ?? {}).some(([l, n]) => l !== 'zh' && typeof n === 'number' && n > 0)));
  } catch { return false; }
}

/**
 * "Added 12 saved words, updated 3 saved words, restored your settings." Each clause is whole, and the list is joined the way
 * the app's language joins one (commas in English, 、 in Chinese).
 */
export function describeReport(r: BackupReport): string {
  const parts: string[] = [];
  if (r.vocab.added) parts.push(ttn(r.vocab.added, 'added {n} saved word', 'added {n} saved words'));
  if (r.vocab.updated) parts.push(ttn(r.vocab.updated, 'updated {n} saved word', 'updated {n} saved words'));
  if (r.known.added) parts.push(ttn(r.known.added, 'added {n} known word', 'added {n} known words'));
  const prog = r.progress.added + r.progress.updated;
  if (prog) parts.push(ttn(prog, 'restored progress for {n} book', 'restored progress for {n} books'));
  if (r.progress.skipped) parts.push(ttn(r.progress.skipped, 'kept existing or unmatched progress for {n} book', 'kept existing or unmatched progress for {n} books'));
  if (r.reviews.added) parts.push(ttn(r.reviews.added, 'added {n} review', 'added {n} reviews'));
  if (r.bookmarks.added) parts.push(ttn(r.bookmarks.added, 'added {n} bookmark', 'added {n} bookmarks'));
  if (r.lookups.added) parts.push(ttn(r.lookups.added, 'added {n} looked-up word', 'added {n} looked-up words'));
  if (r.settings) parts.push(tt('restored your settings'));
  if (!parts.length) return tt('Nothing new in that backup. Everything in it was already here.');
  const text = new Intl.ListFormat(uiLocale(), { style: 'narrow', type: 'conjunction' }).format(parts);
  return tt('{report}.', { report: text[0].toUpperCase() + text.slice(1) });
}

/**
 * Removes books, words, progress, review history and every dushu.* key in localStorage but the other languages' (dushu.<id>.*)
 * and, while another library is here, the keys they share (SHARED_DEVICE_KEYS: the streak, the plan, the sign-in, the Mac
 * link). A reader with Chinese alone loses those too. The Mac's books come back the next time the library reaches the Mac:
 * they are always there. Another language removes only its own library and its own dushu.<id>.* keys: Chinese, the sign-in
 * and the Mac link are not its to touch (lang/active.ts). Either way the library's sync is turned off, so what the account or
 * the Mac keeps of it does not come straight back.
 */
export async function eraseAllData(ctx: AppContext): Promise<void> {
  // A sync under way could bring words back after the wipe: one waiting on the hub's answer when Delete everything is pressed
  // would write it into the empty library. This page's syncer is stopped and waited for (it applies nothing once stopped), and
  // the wipe holds the sync lock, so a sync in another tab ends first and finds its switch off after.
  await currentSyncer()?.stop();
  // And a Save translations job, whose next answer would be kept after the wipe, once none can start by itself.
  forgetAhead();
  await import('../library/translateAhead').then((m) => m.stopFor()).catch(() => {});
  await withoutSync(() => erase(ctx));
}

async function erase(ctx: AppContext): Promise<void> {
  await forgetTranslations(langId());
  if (!isChinese()) {
    await ctx.store.wipe();
    const own = `dushu.${langId()}.`;
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(own)) localStorage.removeItem(k);
    } catch { /* storage blocked: nothing to remove */ }
    // An empty library stays empty: its words and books in the account (or on the Mac) come back only when its sync is turned
    // on again. Its own switch (dushu.<id>.sync.off.v1, written after the keys above went): the Chinese library syncs on.
    setSyncEnabled(false);
    return;
  }
  await ctx.store.wipe();
  // The other languages' libraries are left alone, and so is what they share with Chinese (SHARED_DEVICE_KEYS): the language
  // translated into (taking it would put the Spanish library back on English), the streak and the reading time of every
  // language, the plan, the sign-in and the Mac link. A reader who never opened another language has no other library to keep
  // them for: theirs go with everything else.
  try {
    const keys = Object.keys(localStorage);
    const kept = otherLibraryHere(keys) ? new Set(SHARED_DEVICE_KEYS) : new Set<string>();
    for (const k of keys) {
      if (k.startsWith('dushu.') && !kept.has(k) && !otherLibraryKey(k)) localStorage.removeItem(k);
    }
  } catch { /* storage blocked: nothing to remove */ }
  // An empty device stays empty: the words on the Mac come back only when sync is turned on again.
  setSyncEnabled(false);
}

async function wipe(ctx: AppContext): Promise<void> {
  await eraseAllData(ctx);
  // replaceState fires no hashchange: setting the hash would mount the Library (and start a Mac download) just before the reload.
  history.replaceState(null, '', location.pathname + location.search + '#/');
  location.reload();
}

/**
 * "Use offline": saves everything this library can use on the device (core/offlinePack.ts), so it works with no connection
 * (an iPad on a plane), not only the parts opened before. Says how much is saved when Settings opens, and the progress while
 * saving; a second press goes on from where it stopped.
 */
function offlineRow(ctx: AppContext): HTMLElement {
  // This library first, then every other language the reader is learning (the welcome's plan): one press for all of them.
  const langs = offlineLangs();
  const languages = new Intl.ListFormat(uiLocale(), { type: 'conjunction' }).format(langs.map((l) => langName(l, LANGS[l].name)));
  const btn = h('button.btn.btn-sm', { type: 'button' }, icon('download'), tt('Save for offline use')) as HTMLButtonElement;
  const line = h('div.set-help.set-offline-status', { role: 'status', 'aria-live': 'polite' });
  // What a trip needs, one line each: what is here, and for what is not, how to get it.
  const checks = h('ul.set-ready', { 'aria-label': tt('What works with no connection') });
  const showChecks = async (): Promise<void> => {
    const items = await readiness(ctx).catch(() => []);
    const here = checks.contains(document.activeElement);
    checks.replaceChildren(...items.map((it) => h('li', { class: it.ok ? 'set-ready-ok' : 'set-ready-no' },
      icon(it.ok ? 'check' : 'info'), h('span', null, h('b', null, it.name), ' ', it.line),
      // What the dialog saved is counted again, and the button drawn anew keeps the focus the dialog gave back.
      it.save ? h('button.btn.btn-sm', { type: 'button', onclick: () => void it.save!().then(showChecks) }, tt('Save translations')) : null)));
    if (here) checks.querySelector('button')?.focus({ preventScroll: true });
  };
  void showChecks();
  let files: Promise<PackFile[]> | null = null;
  // One that could not be made whole (a list did not come) is made again the next time it is asked for.
  const list = (): Promise<PackFile[]> => (files ??= offlineFiles(ctx).catch((e) => { files = null; throw e; }));
  const mb = (bytes: number) => num(Math.round(bytes / 1e5) / 10);
  const done = tt('Everything for {languages} is saved on this device, so it works with no connection.', { languages });
  const saved = (n: number, total: number) => tt('{n} of {total} files are saved on this device.', { n: num(n), total: num(total) });
  // How much is saved already, when Settings opens.
  void (async () => {
    if (!canKeepOffline()) return;
    try {
      const f = await list();
      const n = await storedCount(f);
      line.textContent = n >= f.length ? done : saved(n, f.length);
    } catch { /* said when the button is pressed */ }
  })();
  btn.addEventListener('click', async () => {
    if (!canKeepOffline()) {
      line.textContent = tt('This browser can’t keep LinguPengu offline yet. On an iPad, add it to the Home Screen from Safari’s Share menu and open it from there; elsewhere, reload the page once.');
      return;
    }
    btn.disabled = true;
    noteOfflineAsked();
    line.textContent = tt('Getting the list of files…');
    // An iPad that locks its screen stops the saving.
    const sleep = keepAwake();
    try {
      const f = await list();
      const r = await savePack(f, (p) => {
        line.textContent = tt('Saving {done} of {total} files ({mb} MB so far)…', { done: num(p.done), total: num(p.total), mb: mb(p.bytes) });
      });
      // What is stored is counted, not what came: a device that is out of space fetches a file and cannot keep it.
      const wanted = obtainable(f);
      const missing = (await notStored(wanted, 3000)).length;
      line.textContent = !missing ? done
        : missing <= r.failed ? tt('Saved, but {n} files could not be fetched. Press again with a better connection to finish.', { n: num(missing) })
        : `${saved(wanted.length - missing, wanted.length)} ${tt('This device may be out of space. Free some up, then press again.')}`;
    } catch {
      line.textContent = tt('Could not save for offline use. Check the connection and press again.');
    } finally {
      sleep();
      btn.disabled = false;
      void showChecks();
    }
  });
  const what = langs.includes('zh')
    ? tt('Saves the dictionary, every classic, the fonts and stroke order for {languages} on this device, so they work with no connection.', { languages })
    : langs.includes('ja')
      ? tt('Saves the dictionary, every classic and the fonts for {languages} on this device, so they work with no connection.', { languages })
      : tt('Saves the dictionary and every classic for {languages} on this device, so they work with no connection.', { languages });
  return h('div.set-offline-row', null,
    row(tt('Use offline'), `${what} ${tt('After that, files that are new are added by themselves whenever you open the app with a connection.')} ${tt('Finding new books and sync still need the internet.')}`, h('div.set-offline', null, btn, line)),
    checks);
}

interface Ready { ok: boolean; name: string; line: string; /** Opens Save translations; resolves once it is closed. */ save?: () => Promise<void> }

/** What this library has for reading with no connection, beside its files: books, a voice, translations, and a browser that keeps them. */
export async function readiness(ctx: AppContext): Promise<Ready[]> {
  const L = lang();
  const [books, voices, saved, chrome, kept] = await Promise.all([
    ctx.store.books.list(),
    (isChinese() ? listChineseVoices() : listVoicesFor(L.tag)).catch(() => []),
    savedCounts(L.id).catch(() => ({ texts: 0, books: 0 })),
    chromeSupported() ? getTranslator('chrome', ctx.settings.get(), ctx.dictSync()).availability().catch(() => 'no' as const) : 'no' as const,
    navigator.storage?.persisted?.().catch(() => false) ?? false,
  ]);
  const language = langName(L.id, L.name);
  // Only a voice of this device speaks offline: the Mac's and the account's are made elsewhere.
  const book = await bookToSave(ctx, books);
  const save = book && (() => import('../library/translateAhead').then((m) => m.openTranslateAhead(ctx, book)).catch(() => {}));
  // The button is for the book read last: how to do it for another is said where there is another.
  const how = books.length === 1 ? '' : ' ' + tt('To save more, open a book’s menu in the library and choose Save translations.');
  const own = voices.find((v) => v.localService && !/^dushu-/.test(v.voiceURI));
  const out: Ready[] = [
    { ok: books.length > 0, name: tt('Books'), line: books.length ? ttn(books.length, '{n} book on this device.', '{n} books on this device.') : tt('None yet. Add the ones you want to read.') },
    { ok: !!own, name: tt('Voice'), line: own ? voiceLabel(own) : onIPhoneOrIPad()
      ? tt('No {language} voice on this device. Get one in Settings > Accessibility > Read & Speak.', { language })
      : tt('No {language} voice on this device. Get one in your computer’s settings for spoken content.', { language }) },
    chrome === 'yes'
      ? { ok: true, name: tt('Translations'), line: tt('Chrome translates on this device.'), save }
      : { ok: saved.texts > 0, name: tt('Translations'), line: (saved.texts
        ? tt('{texts} saved, from {books}.', { texts: ttn(saved.texts, '{n} paragraph or sentence', '{n} paragraphs and sentences'), books: ttn(saved.books, '{n} book', '{n} books') })
        : tt('None saved yet.')) + how, save },
  ];
  if (typeof navigator.storage?.persisted === 'function') {
    out.push({ ok: kept, name: tt('Storage'), line: kept ? tt('The browser keeps all of this.')
      : onIPhoneOrIPad() ? tt('Safari may clear this if you don’t open it for a week. Add LinguPengu to the Home Screen and open it from there to keep it.')
      : tt('The browser may clear this if it runs low on space.') });
  }
  return out;
}

export function dataGroup(ctx: AppContext): HTMLElement {
  const { store } = ctx;
  const status = h('div.set-test-out', { role: 'status', 'aria-live': 'polite' });
  const say = (msg: string, bad = false) => { status.className = 'set-test-out' + (bad ? ' set-bad' : ' set-good'); status.textContent = msg; };

  const exportBtn = h('button.btn.btn-sm', { type: 'button' }, icon('download'), tt('Export backup')) as HTMLButtonElement;
  exportBtn.addEventListener('click', async () => {
    try {
      const json = await store.exportBackup();
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = h('a', { href: url, download: backupFileName() });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      say(tt('Backup saved to your downloads.'));
    } catch (e) {
      say(e instanceof Error ? e.message : tt('Could not create the backup.'), true);
    }
  });

  const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, 'aria-hidden': 'true', tabindex: -1 }) as HTMLInputElement;
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    try {
      const json = await f.text();
      const report = await store.importBackup(json);
      if (report.settings) ctx.settings.set(report.settings);
      say(describeReport(report));
    } catch (e) {
      say(e instanceof Error ? e.message : tt('That file is not a LinguPengu backup.'), true);
    }
  });
  const importBtn = h('button.btn.btn-sm', { type: 'button', onclick: () => file.click() }, icon('upload'), tt('Import backup'));

  const delBtn = h('button.btn.btn-sm.btn-danger', { type: 'button' }, icon('trash'), tt('Delete all data'));
  const otherLibrary = () => { try { return otherLibraryHere(Object.keys(localStorage)); } catch { return false; } };
  const mac = () => isMacOrigin() || !!connectedMac();
  delBtn.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: tt('Delete all data?'),
      // The Mac's books and copy are named only where there is a Mac: everyone else reads about their account.
      message: isChinese() && otherLibrary()
        ? (mac() ? tt('This removes every Chinese book, word, review record, reading place and setting from this browser, and it can’t be undone. Your other languages, your streak and your sign-in stay as they are. Books from your Mac come back the next time this device reaches it. Sync is turned off for Chinese here, so what your account or your Mac keeps of it stays there until you turn its sync back on.') : tt('This removes every Chinese book, word, review record, reading place and setting from this browser, and it can’t be undone. Your other languages, your streak and your sign-in stay as they are. Sync is turned off for Chinese here, so what your account keeps of it stays there until you turn its sync back on.'))
        : isChinese()
        ? (mac() ? tt('This removes every book, word, review record, reading place and setting from this browser, and it can’t be undone. Books from your Mac come back the next time this device reaches it. Sync is turned off here, so the words kept on your Mac stay there until you turn sync back on.') : tt('This removes every book, word, review record, reading place and setting from this browser, and it can’t be undone. Sync is turned off here, so what your account keeps stays there until you turn sync back on.'))
        : mac() ? tt('This removes every book, word, review record, reading place and setting of your {language} library from this browser, and it can’t be undone. Your other languages stay as they are. Sync is turned off for {language} here, so what your account or your Mac keeps of it stays there until you turn its sync back on.',
          { language: langName(lang().id, lang().name) })
        : tt('This removes every book, word, review record, reading place and setting of your {language} library from this browser, and it can’t be undone. Your other languages stay as they are. Sync is turned off for {language} here, so what your account keeps of it stays there until you turn its sync back on.',
          { language: langName(lang().id, lang().name) }),
      confirmLabel: tt('Delete everything'),
      danger: true,
    });
    if (!ok) return;
    try { await wipe(ctx); } catch (e) { say(e instanceof Error ? e.message : tt('Could not delete the data.'), true); }
  });

  const memoryWarning = store.backend === 'memory'
    ? h('div.set-warn', { role: 'alert' }, tt('This browser is blocking local storage, so your books and words will be lost when you close the tab.'))
    : null;

  return group(tt('Data'), null,
    memoryWarning,
    offlineRow(ctx),
    row(tt('Backup'), tt('Your words, known words, progress, bookmarks, looked-up words, review history and settings. Books are not included, so on another device import the same book files first.')
      + ' ' + tt('It covers this language only. Your reading streak is kept by signing in.'),
      h('div.set-backup', null, h('div.set-btn-row', null, exportBtn, importBtn, file), status)),
    row(tt('Delete all data'), isChinese() ? tt('Removes books, words and settings from this browser.')
      : tt('Removes your {language} books, words and settings from this browser.', { language: langName(lang().id, lang().name) }), delBtn));
}
