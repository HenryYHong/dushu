// The app opens from the copy its worker stored, never a mix of two releases (public/sw.js): the stored page answers at once, on
// a good connection too, and a new release installs with its page and all its code or not at all. Before, a release found on a bad
// connection opened its new page over the old files: a blank app, offline too once the worker had replaced the old copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWorker } from './swHarness';

const url = (p: string) => `https://app.test/${p}`;
const html = (entry: string) => ({ type: 'text/html; charset=utf-8', body: `<!doctype html><script type="module" crossorigin src="./assets/${entry}"></script>` });
const js = (body: string) => ({ type: 'text/javascript', body });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('opening the app', () => {
  it('answers with the stored page at once, without asking the server, on any connection', async () => {
    const sw = loadWorker({ online: true, files: { '/': html('index-NewNew12.js') } });
    sw.stores.set('dushu-app-t', new Map([[url(''), new Response('the stored page', { headers: { 'content-type': 'text/html' } })]]));
    expect(await (await sw.request('', { navigate: true }))!.text()).toBe('the stored page');
    expect(sw.requests).toEqual([]);
    // Nor does the server's page of another release ever take its place.
    await tick();
    expect(await sw.stores.get('dushu-app-t')!.get(url(''))!.clone().text()).toBe('the stored page');
  });

  it('asks the server when the browser cleared the stored page, and stores it again only if it is this build’s', async () => {
    const mine = loadWorker({ online: true, precache: ['assets/index-AbCd1234.js'], files: { '/': html('index-AbCd1234.js') } });
    expect(await (await mine.request('', { navigate: true }))!.text()).toContain('index-AbCd1234.js');
    await vi.waitFor(() => expect(mine.stores.get('dushu-app-t')?.has(url(''))).toBe(true));
    const other = loadWorker({ online: true, precache: ['assets/index-AbCd1234.js'], files: { '/': html('index-NewNew12.js') } });
    expect(await (await other.request('', { navigate: true }))!.text()).toContain('index-NewNew12.js');
    await tick();
    await tick();
    expect(other.stores.get('dushu-app-t')?.has(url(''))).toBeFalsy();
  });
});

describe('a new release', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const settle = async (p: Promise<void>) => {
    const out = p.then(() => 'installed', (e: Error) => e.message);
    await vi.runAllTimersAsync();
    return out;
  };
  const SHELL = ['assets/index-AbCd1234.js', 'assets/reader-EfGh5678.js', 'assets/index-IjKl9012.css', 'icons/icon-192.png'];

  it('does not install when a file of its code will not come, so the version before stays', async () => {
    const sw = loadWorker({ online: true, realAdd: true, precache: SHELL, files: {
      '/': html('index-AbCd1234.js'), '/assets/index-AbCd1234.js': js('new'), '/assets/index-IjKl9012.css': { type: 'text/css', body: 'a{}' },
    } });
    expect(await settle(sw.install())).not.toBe('installed');
    // Asked for more than once before giving up: one dropped request is common on a weak connection.
    expect(sw.requests.filter((u) => u.endsWith('/assets/reader-EfGh5678.js')).length).toBe(3);
  });

  it('goes on from where it stopped: what came is not downloaded again', async () => {
    const files = { '/': html('index-AbCd1234.js'), '/assets/index-AbCd1234.js': js('new'), '/assets/reader-EfGh5678.js': js('reader'), '/assets/index-IjKl9012.css': { type: 'text/css', body: 'a{}' } };
    const sw = loadWorker({ online: true, realAdd: true, precache: SHELL, files });
    sw.stores.set('dushu-app-t', new Map([[url('assets/index-AbCd1234.js'), new Response('new')]]));
    expect(await settle(sw.install())).toBe('installed');
    expect(sw.requests.some((u) => u.endsWith('/assets/index-AbCd1234.js'))).toBe(false);
    // A missing picture does not hold it back: it is stored when first shown.
    expect(sw.stores.get('dushu-app-t')!.has(url('icons/icon-192.png'))).toBe(false);
  });

  it('refuses the page of another build (a server in the middle of a release)', async () => {
    const files = { '/': html('index-Older999.js'), '/assets/index-AbCd1234.js': js('new'), '/assets/reader-EfGh5678.js': js('reader'), '/assets/index-IjKl9012.css': { type: 'text/css', body: 'a{}' } };
    const sw = loadWorker({ online: true, realAdd: true, precache: SHELL, files });
    expect(await settle(sw.install())).toMatch(/another build/);
    expect(sw.stores.get('dushu-app-t')?.has(url(''))).toBeFalsy();
  });
});
