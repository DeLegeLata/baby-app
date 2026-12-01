// Loaded into the generated service worker (vite.config.ts, importScripts).
// Shows the reminders the send-reminders function pushes, and opens the app
// when one is tapped. Some carry buttons (Android shows them; an iPhone shows
// the notification alone, and a tap opens the app at the question).

// Buttons by the reminder's kind (the tag is "<kind>-<date>").
const BUTTONS = {
  screen_check: [
    { action: 'screen_still_on', title: 'Still on' },
    { action: 'screen_off', title: 'Screen off' }
  ],
  baby_tummy: [{ action: 'tummy_start', title: 'Start tummy time' }]
};

function kindOf(tag) {
  const m = /^([a-z_]+)-\d{4}-\d{2}-\d{2}$/.exec(tag || '');
  return m ? m[1] : null;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const kind = kindOf(data.tag);
  event.waitUntil(
    (async () => {
      // The "still on?" question takes the place of the running screen's own notification.
      if (kind === 'screen_check') {
        for (const n of await self.registration.getNotifications({ tag: 'live-screen' })) n.close();
      }
      await self.registration.showNotification(data.title || 'Kids', {
        body: data.body || '',
        tag: data.tag,
        data: { tag: data.tag },
        renotify: Boolean(data.tag),
        requireInteraction: kind === 'screen_check',
        actions: BUTTONS[kind] || [],
        icon: 'icon-192.png',
        badge: 'icon-192.png'
      });
    })()
  );
});

// A nudge to log the wake-up or the nap ("log_nap-2026-11-14") opens the app
// where that is entered; App.svelte does the opening.
function nudgeOf(tag) {
  const m = /^(log_wake|log_nap|log_bed|baby_feed|baby_nap|baby_tummy|screen_check)-(\d{4}-\d{2}-\d{2})$/.exec(tag || '');
  return m ? { kind: m[1], date: m[2] } : null;
}

// Tapping a running screen, tummy spell or feed (not a button) opens its tab.
const LIVE_OPEN = { 'live-screen': null, 'live-tummy': null, 'live-nursing': null };

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const tag = (event.notification.data && event.notification.data.tag) || event.notification.tag;
  const open = nudgeOf(tag);
  const act = event.action || null;
  const live = tag in LIVE_OPEN ? tag : null;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if ('focus' in client) {
          await client.focus();
          if (act) client.postMessage({ do: act });
          else if (open) client.postMessage({ open });
          else if (live) client.postMessage({ do: live === 'live-screen' ? 'screen_open' : live === 'live-tummy' ? 'tummy_open' : 'feed' });
          return;
        }
      }
      const url = new URL(self.registration.scope);
      if (act) url.searchParams.set('do', act);
      else if (open) {
        url.searchParams.set('open', open.kind);
        url.searchParams.set('date', open.date);
      } else if (live) url.searchParams.set('do', live === 'live-screen' ? 'screen_open' : live === 'live-tummy' ? 'tummy_open' : 'feed');
      return self.clients.openWindow(url.href);
    })()
  );
});
