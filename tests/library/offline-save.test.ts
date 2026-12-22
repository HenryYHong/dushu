// @vitest-environment jsdom
// "Save for offline use" in Settings says what the device really holds. It used to say "Everything is saved" when the files had
// come and the device had no room to keep them, and a character with no stroke order kept the count short for good.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLangForTests } from '../../src/lang/active';
import { openStore } from '../../src/store';
import { createSettingsStore } from '../../src/store/settings';
import type { AppContext } from '../../src/types';
import { dataGroup } from '../../src/ui/settings/data';

const DONE = 'Everything for Spanish is saved on this device, so it works with no connection.';
const files: Record<string, unknown> = {
  'data/es/sizes.json': { 'entries.tsv.gz': 5, 'forms.tsv.gz': 5 },
  'samples/es/index.json': [{ file: 'platero.md' }],
  'data/es/entries.tsv.gz': 'words', 'data/es/forms.tsv.gz': 'forms', 'samples/es/platero.md': 'text',
};
const pathOf = (url: string) => new URL(url, document.baseURI).pathname.slice(1);
let kept: Set<string>;
let dropped: Set<string>;
let room: number;
let ctx: AppContext;

beforeEach(async () => {
  localStorage.clear();
  setLangForTests('es');
  kept = new Set();
  dropped = new Set();
  room = 99;
  vi.stubGlobal('caches', { match: async (url: string) => (kept.has(pathOf(url)) ? new Response('x') : undefined) });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  // The service worker: it answers with what it fetched, and keeps it while there is room.
  vi.stubGlobal('fetch', async (url: string) => {
    const p = pathOf(url);
    if (dropped.has(p)) throw new TypeError('Failed to fetch');
    if (!(p in files)) return new Response('', { status: 404 });
    if (kept.size < room) kept.add(p);
    return new Response(typeof files[p] === 'string' ? files[p] as string : JSON.stringify(files[p]));
  });
  ctx = { dict: () => new Promise(() => {}), dictSync: () => null, settings: createSettingsStore(), store: await openStore(`off-${Math.random()}`), navigate: () => {}, toast: () => {} };
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  setLangForTests(null);
  document.body.replaceChildren();
});

function open() {
  const el = dataGroup(ctx);
  document.body.replaceChildren(el);
  const btn = el.querySelector<HTMLButtonElement>('.set-offline button')!;
  const line = el.querySelector('.set-offline-status')!;
  return {
    said: () => line.textContent,
    save: async () => { btn.click(); await vi.waitFor(() => expect(btn.disabled).toBe(false), { timeout: 6000 }); return line.textContent; },
  };
}

describe('Save for offline use', () => {
  it('says everything is saved when it is, then and when Settings opens again', async () => {
    expect(await open().save()).toBe(DONE);
    const again = open();
    await vi.waitFor(() => expect(again.said()).toBe(DONE));
  });

  it('says how much is saved, and why, when the device has no room for the rest', async () => {
    room = 3; // the two lists and one more
    expect(await open().save()).toBe('2 of 4 files are saved on this device. This device may be out of space. Free some up, then press again.');
  });

  it('says how many files could not be fetched', async () => {
    dropped.add('data/es/entries.tsv.gz');
    expect(await open().save()).toBe('Saved, but 1 files could not be fetched. Press again with a better connection to finish.');
  });

  it('never counts against a list that came short, and makes the list again on the next press', async () => {
    dropped.add('data/es/sizes.json');
    const s = open();
    expect(await s.save()).toBe('Could not save for offline use. Check the connection and press again.');
    dropped.clear();
    expect(await s.save()).toBe(DONE);
    expect(kept.has('data/es/entries.tsv.gz')).toBe(true);
  });
});
