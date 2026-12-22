// Stroke-order animation with hanzi-writer. The stroke data comes from jsdelivr on demand, cached for the session, and by the
// service worker for good (sw.js, so a character opened once works offline). For a character the data does not cover the section
// stays hidden; one that was never stored says, with no connection, that it needs the internet.
import { h } from '../dom';
import { icon } from '../icons';
import { tt } from '../../i18n';
import { hasNoStrokes, noteNoStrokes, strokeDataPossible, strokesUrl } from '../../core/offlinePack';

const cache = new Map<string, Promise<unknown>>();

export function loadStrokes(ch: string): Promise<unknown> {
  let p = cache.get(ch);
  if (!p) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    p = fetch(strokesUrl(ch), { signal: ctl.signal })
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .finally(() => clearTimeout(timer));
    // A 404 is remembered (the data does not have the character); a network failure is retried on the next open.
    p.catch((e: Error) => { if (e.message === '404') noteNoStrokes(ch); else cache.delete(ch); });
    cache.set(ch, p);
  }
  return p;
}

/**
 * Returns a hidden section that fills in and shows itself once the strokes load, or once it is known that they need the
 * internet. `onShown` runs then, so the popup can re-measure.
 */
export function createStrokeOrder(ch: string, onShown: () => void): HTMLElement {
  const box = h('div.pp-stroke-box');
  const section = h('section.pp-stroke', { hidden: true }, h('span.pp-section', null, tt('Stroke order')), box);
  // Offline too: the service worker keeps the strokes of every character opened before, or saved for offline use.
  if (!strokeDataPossible(ch) || hasNoStrokes(ch)) return section;

  void (async () => {
    const got = await Promise.all([import('hanzi-writer'), loadStrokes(ch)]).catch((e: Error) => e);
    if (!section.isConnected) return;
    if (got instanceof Error) {
      if (got.message === '404') { section.remove(); return; } // no data for this character: say nothing
      box.replaceWith(h('p.pp-note.pp-note-quiet', null, tt('Stroke order for this character needs the internet.')));
      section.hidden = false;
      onShown();
      return;
    }
    try {
      const [mod, data] = got;
      const HanziWriter = mod.default;
      const style = getComputedStyle(document.documentElement);
      const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
      section.hidden = false;
      const writer = HanziWriter.create(box, ch, {
        width: 128,
        height: 128,
        padding: 6,
        strokeColor: color('--text', '#222'),
        outlineColor: color('--border', '#ddd'),
        radicalColor: color('--accent', '#b8402e'),
        strokeAnimationSpeed: 1.2,
        delayBetweenStrokes: 220,
        charDataLoader: (_c: string, onComplete: (d: never) => void) => onComplete(data as never),
      });
      const replay = h('button.btn.btn-sm.btn-ghost', { onclick: () => { void writer.animateCharacter(); } }, icon('refresh'), tt('Replay'));
      section.appendChild(replay);
      void writer.animateCharacter();
      onShown();
    } catch {
      section.remove(); // data it cannot draw: say nothing
    }
  })();
  return section;
}
