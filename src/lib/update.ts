// Keeps both phones on the newest version. A home-screen app on an iPhone only looks
// for a new version when it starts from fully closed, and a downloaded version then
// waits until every copy of the app is gone, which an app parked in the background
// never is. So this looks every time the app comes back on screen (and hourly while it
// stays open), and switches to a downloaded version and reloads as soon as no sheet is
// open and nothing is being typed, so nothing half-entered is lost.
//
// It also asks the site which version is newest (version.json, never cached). If this
// phone is behind and no new version has started downloading within 20 seconds, it
// fetches the service worker again under a fresh address, which gets past any stale
// copy. That keeps the same registration, so notifications stay on: unregistering
// would turn them off until someone switched them back on in Settings.
import { ui } from './ui.svelte';

const HOUR = 60 * 60 * 1000;
const GRACE_MS = 20_000;

/** When this copy of the app was built (ISO time). */
export const BUILD = __APP_BUILD__;

async function latestBuild(base: string): Promise<string | null> {
  try {
    const res = await fetch(`${base}version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.build === 'string' ? body.build : null;
  } catch {
    return null;
  }
}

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
          switching = null;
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

      // Behind the site, and nothing on its way: fetch the worker again under a fresh
      // address. Once per newer version while the app stays open.
      let pushedFor: string | null = null;
      const nudgeIfStuck = (latest: string) => {
        if (pushedFor === latest) return;
        pushedFor = latest;
        setTimeout(() => {
          if (reloading || reg.installing || reg.waiting) return;
          sw.register(`${base}sw.js?fresh=${Date.now()}`, { scope: base })
            .then(() => {
              if (reg.waiting) switchWhenIdle();
            })
            .catch(() => {});
        }, GRACE_MS);
      };

      // No signal just means no check this time.
      const check = async () => {
        await reg.update().catch(() => {});
        const latest = await latestBuild(base);
        if (!latest || latest <= BUILD) return;
        ui.newerBuild = latest;
        nudgeIfStuck(latest);
      };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void check();
      });
      setInterval(() => void check(), HOUR);
      void check();
    })
    .catch(() => {});
}
