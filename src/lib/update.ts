// Keeps both phones on the newest version. A home-screen app on an iPhone only looks
// for a new version when it starts from fully closed, and a downloaded version then
// waits until every copy of the app is gone, which an app parked in the background
// never is. So this looks every time the app comes back on screen (and hourly while it
// stays open), and switches to a downloaded version and reloads as soon as no sheet is
// open and nothing is being typed, so nothing half-entered is lost.
import { ui } from './ui.svelte';

const HOUR = 60 * 60 * 1000;

export function keepUpToDate(): void {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  const busy = () => ui.sheetOpen || !!document.activeElement?.matches('input, textarea, select');

  // The very first install takes control too; only a replacement is a new version.
  let hadController = !!sw.controller;
  let reloading = false;
  sw.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    location.reload();
  });

  const base = import.meta.env.BASE_URL;
  sw.register(`${base}sw.js`, { scope: base })
    .then((reg) => {
      let switching: ReturnType<typeof setInterval> | null = null;
      // A new version is downloaded and waiting: hand over to it once the screen is idle.
      const switchWhenIdle = () => {
        if (!sw.controller || switching) return;
        const tryNow = () => {
          if (busy() || !reg.waiting) return;
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          clearInterval(switching!);
        };
        switching = setInterval(tryNow, 3000);
        tryNow();
      };
      if (reg.waiting) switchWhenIdle();
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        next?.addEventListener('statechange', () => {
          if (next.state === 'installed') switchWhenIdle();
        });
      });

      // No signal just means no check this time.
      const check = () => reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      setInterval(check, HOUR);
    })
    .catch(() => {});
}
