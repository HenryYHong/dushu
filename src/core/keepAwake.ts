/**
 * Keeps the screen on while something long runs that stops when the screen locks (saving for offline use, translating ahead: an
 * iPad suspends the page). Returns what lets it sleep again. Where the browser has no wake lock, nothing happens.
 */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let over = false;
  const ask = () => {
    if (over || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    navigator.wakeLock?.request('screen').then((l) => { if (over) void l.release().catch(() => {}); else lock = l; }, () => { /* refused (low battery): it can still finish */ });
  };
  // The browser drops the lock when the page is hidden: asked for again as it comes back.
  const onShow = () => { if (document.visibilityState === 'visible') ask(); };
  ask();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onShow);
  return () => {
    over = true;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onShow);
    void lock?.release().catch(() => {});
    lock = null;
  };
}
