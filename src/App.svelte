<script lang="ts">
  import './app.css';
  import { tick, untrack } from 'svelte';
  import { app } from './lib/state.svelte';
  import { ui } from './lib/ui.svelte';
  import StatusCard from './lib/components/StatusCard.svelte';
  import TodayCard from './lib/components/TodayCard.svelte';
  import BathCard from './lib/components/BathCard.svelte';
  import NapCard from './lib/components/NapCard.svelte';
  import BathSheet from './lib/components/BathSheet.svelte';
  import ScreenCard from './lib/components/ScreenCard.svelte';
  import SootherCard from './lib/components/SootherCard.svelte';
  import HabitSheet from './lib/components/HabitSheet.svelte';
  import GrowthView from './lib/components/GrowthView.svelte';
  import GrowthSheet from './lib/components/GrowthSheet.svelte';
  import HistoryView from './lib/components/HistoryView.svelte';
  import ActionBar from './lib/components/ActionBar.svelte';
  import TabBar from './lib/components/TabBar.svelte';
  import AsleepSheet from './lib/components/AsleepSheet.svelte';
  import SleepSheet from './lib/components/SleepSheet.svelte';
  import DaySheet from './lib/components/DaySheet.svelte';
  import SettingsSheet from './lib/components/SettingsSheet.svelte';
  import ReportView from './lib/components/ReportView.svelte';
  import SignIn from './lib/components/SignIn.svelte';
  import ConflictDialog from './lib/components/ConflictDialog.svelte';
  import KidSwitch from './lib/components/KidSwitch.svelte';
  import BabyStatusCard from './lib/components/BabyStatusCard.svelte';
  import BabyDayCard from './lib/components/BabyDayCard.svelte';
  import FussyCard from './lib/components/FussyCard.svelte';
  import FeedCard from './lib/components/FeedCard.svelte';
  import FeedSheet from './lib/components/FeedSheet.svelte';
  import BabyHistory from './lib/components/BabyHistory.svelte';
  import BabyActionBar from './lib/components/BabyActionBar.svelte';
  import FeedStrip from './lib/components/FeedStrip.svelte';
  import GuessCard from './lib/components/GuessCard.svelte';
  import TummyCard from './lib/components/TummyCard.svelte';
  import Toast from './lib/components/Toast.svelte';
  import { clockAt, dayLabel, since, tidy } from './lib/format';
  import { BUILD } from './lib/update';
  import { addDays, atMinutes } from './lib/time';
  import { ASSUME } from './lib/engine';

  app.init();

  // A tapped nudge ("When did he wake up?", "Log his nap") opens where that is
  // entered. It comes in the address when the app was closed, or as a message
  // from the service worker when it was already open (public/push-sw.js).
  // The baby's feed and nap nudges open his Feed or Sleep tab.
  type Nudge = {
    kind: 'log_wake' | 'log_nap' | 'log_bed' | 'baby_feed' | 'baby_nap' | 'baby_tummy' | 'screen_check';
    date: string;
  };
  const NUDGES = ['log_wake', 'log_nap', 'log_bed', 'baby_feed', 'baby_nap', 'baby_tummy', 'screen_check'];

  function asNudge(kind: unknown, date: unknown): Nudge | null {
    return typeof kind === 'string' &&
      NUDGES.includes(kind) &&
      typeof date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? { kind: kind as Nudge['kind'], date }
      : null;
  }

  function nudgeFromAddress(): Nudge | null {
    const params = new URLSearchParams(location.search);
    const found = asNudge(params.get('open'), params.get('date'));
    if (found) window.history.replaceState(null, '', location.pathname + location.hash);
    return found;
  }

  let nudge = $state<Nudge | null>(nudgeFromAddress());

  // A one-tap action from outside the app: a button on a notification
  // ("Screen off", "Still on") or a home-screen shortcut (long-press the icon).
  // It comes as ?do= in the address, or as a message from the service worker.
  const DOS = [
    'screen',
    'screen_off',
    'screen_still_on',
    'screen_open',
    'tummy',
    'tummy_start',
    'tummy_done',
    'tummy_open',
    'nurse_done',
    'fussy',
    'feed'
  ] as const;
  type Do = (typeof DOS)[number];
  const asDo = (v: unknown): Do | null => (typeof v === 'string' && (DOS as readonly string[]).includes(v) ? (v as Do) : null);

  function doFromAddress(): Do | null {
    const params = new URLSearchParams(location.search);
    const found = asDo(params.get('do'));
    if (found) window.history.replaceState(null, '', location.pathname + location.hash);
    return found;
  }

  let doing = $state<Do | null>(doFromAddress());

  $effect(() => {
    const found = doing;
    if (!found || !app.ready) return;
    doing = null;
    untrack(() => void runDo(found));
  });

  async function runDo(what: Do) {
    switch (what) {
      case 'screen':
        ui.showKid('toddler', 'habits');
        return app.screen.running ? app.stopHabit('screen') : app.startHabit('screen');
      case 'screen_off':
        ui.showKid('toddler', 'habits');
        return app.stopHabit('screen');
      case 'screen_still_on':
        ui.showKid('toddler', 'habits');
        return app.screenStillOn();
      case 'tummy':
        ui.showKid('baby', 'habits');
        return app.tummy.running ? app.stopTummy() : app.startTummy();
      case 'tummy_start':
        ui.showKid('baby', 'habits');
        return app.startTummy();
      case 'tummy_done':
        ui.showKid('baby', 'habits');
        return app.stopTummy();
      case 'nurse_done':
        ui.showKid('baby', 'feed');
        return app.finishNursing();
      case 'fussy':
        ui.showKid('baby', 'sleep');
        return app.logFussy();
      case 'screen_open':
        return ui.showKid('toddler', 'habits');
      case 'tummy_open':
        return ui.showKid('baby', 'habits');
      case 'feed':
        return ui.showKid('baby', 'feed');
    }
  }

  $effect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      const found = asNudge(e.data?.open?.kind, e.data?.open?.date);
      if (found) nudge = found;
      const act = asDo(e.data?.do);
      if (act) doing = act;
    };
    sw.addEventListener('message', onMessage);
    sw.startMessages();
    return () => sw.removeEventListener('message', onMessage);
  });

  $effect(() => {
    const found = nudge;
    if (!found || !app.ready) return;
    nudge = null;
    untrack(() => void openNudge(found));
  });

  async function openNudge({ kind, date }: Nudge) {
    if (kind === 'baby_feed' || kind === 'baby_nap') return ui.showKid('baby', kind === 'baby_feed' ? 'feed' : 'sleep');
    if (kind === 'baby_tummy') return ui.showKid('baby', 'habits');
    if (kind === 'screen_check') return ui.showKid('toddler', 'habits');
    ui.showKid('toddler', 'sleep');
    const tz = app.settings.time_zone;
    const at = (d: string, min: number) => atMinutes(d, min, tz);
    if (kind === 'log_wake') {
      // Last night, with "Up for the day" filled in as 8 a.m. to adjust; a new night if it was never logged.
      const night = app.sleepsOn(addDays(date, -1)).find((s) => s.kind === 'night');
      const end = night?.woke_at ? null : at(date, ASSUME.wake);
      return ui.fixSleep({ id: night?.id ?? null, kind: 'night', start: at(addDays(date, -1), ASSUME.bed), end });
    }
    if (kind === 'log_bed') {
      // Tonight, from 8:30 p.m. to adjust; the end stays empty while he sleeps.
      const night = app.sleepsOn(date).find((s) => s.kind === 'night');
      return ui.fixSleep({ id: night?.id ?? null, kind: 'night', start: at(date, ASSUME.bed), end: null });
    }
    if (date === app.today) {
      // The Nap card takes today's nap, already filled with the assumed times, and has "He did not nap".
      await tick();
      document.getElementById('nap-card')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    // Tapped on a later day: that day's nap, or a new one in the assumed window.
    const nap = app.napOn(date);
    if (nap) return ui.editSleep(nap.id);
    const win = app.history.assumedNapWindow(date);
    if (!win) return ui.newSleep({ kind: 'nap' });
    ui.fixSleep({ id: null, kind: 'nap', start: at(date, win.start), end: at(date, win.end) });
  }

  // Dim red from the routine until morning, for a dark bedroom.
  $effect(() => {
    if (app.nightLook) document.documentElement.dataset.look = 'night';
    else delete document.documentElement.dataset.look;
  });

  /** Chrome on Android offers this when the app can be installed. */
  type InstallPrompt = Event & { prompt: () => Promise<void> };
  let installEvent = $state<InstallPrompt | null>(null);

  $effect(() => {
    const onPrompt = ((e: Event) => {
      e.preventDefault();
      installEvent = e as InstallPrompt;
    }) as EventListener;
    const onInstalled = () => (installEvent = null);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  });

  async function install() {
    if (!installEvent) return;
    await installEvent.prompt();
    installEvent = null;
  }

  let errorBanner = $state<HTMLElement | null>(null);

  /** "Wed, Dec 3, 4:10 p.m." for a build time */
  const stamp = (iso: string) => `${dayLabel(Date.parse(iso), app.settings.time_zone)}, ${clockAt(Date.parse(iso), app.settings.time_zone)}`;

  /** Sync now sits at the foot of the page and the reason a sync failed is near the top, so show it. */
  async function syncNow() {
    await app.sync();
    await tick();
    errorBanner?.scrollIntoView({ block: 'center' });
  }
</script>

<main>
  <div class="spread">
    <KidSwitch />
    <button class="ghost" onclick={() => (ui.settings = true)}>Settings</button>
  </div>

  {#if installEvent}
    <p class="banner">
      Add Kids to this phone's home screen so it opens like an app.
      <button class="primary" onclick={install}>Install app</button>
    </p>
  {/if}

  {#if app.unsent > 0}
    <p class="banner">
      {app.unsent}
      {app.unsent === 1 ? 'change' : 'changes'} not sent yet.
      {#if !app.syncConfigured}
        This build has no Supabase keys, so nothing leaves this phone.
      {:else if app.syncNeedsSignIn}
        Sign in below to upload them.
      {:else}
        They upload as soon as this phone can.
      {/if}
    </p>
  {/if}

  {#if app.syncError}
    <p class="banner" bind:this={errorBanner}>{app.syncError}</p>
  {/if}

  {#if app.syncNeedsSignIn}
    <SignIn />
  {/if}

  {#if ui.kid === 'baby' && app.babyMissing && app.signedIn}
    <p class="banner">
      Supabase has no row for {app.baby.name} yet, so his entries stay on this phone. Run the newest
      supabase/toddler.sql in the Supabase SQL editor, then Sync now.
    </p>
  {/if}

  {#if ui.kid === 'baby'}
    {#if ui.tab === 'feed'}
      <FeedCard />
    {:else if ui.tab === 'habits'}
      <TummyCard />
    {:else if ui.tab === 'growth'}
      <GrowthView />
    {:else if ui.tab === 'history'}
      <BabyHistory />
    {:else}
      <BabyStatusCard />
      <FeedStrip />
      <GuessCard />
      <BabyDayCard />
      <FussyCard />
    {/if}
  {:else if ui.tab === 'sleep'}
    <StatusCard />
    <NapCard />
    <TodayCard />
  {:else if ui.tab === 'habits'}
    <ScreenCard />
    <SootherCard />
  {:else if ui.tab === 'bath'}
    <BathCard />
  {:else if ui.tab === 'growth'}
    <GrowthView />
  {:else}
    <HistoryView />
  {/if}

  {#if app.signedIn}
    <div class="spread sync-line">
      <p class="muted">
        Synced {app.lastSyncAt ? since(app.now - app.lastSyncAt) : 'not yet'}{app.lastSyncAt &&
        app.now - app.lastSyncAt >= 60_000
          ? ' ago'
          : ''}.
        {#if app.partnerSeenAt}
          The other phone last synced {since(app.now - Date.parse(app.partnerSeenAt))} ago.
        {/if}
      </p>
      <button class="ghost" disabled={app.syncing} onclick={syncNow}>
        {app.syncing ? 'Syncing…' : 'Sync now'}
      </button>
    </div>
  {/if}

  <!-- Which copy of the app this phone runs, to compare the two phones at a glance. -->
  <p class="muted version">
    {tidy(`Version ${stamp(BUILD)}.`)}
    {#if ui.newerBuild}
      {tidy(`A newer one (${stamp(ui.newerBuild)}) is on its way. If it has not arrived in a minute, close the app fully and open it again.`)}
    {/if}
  </p>
</main>

<!-- The sleep buttons on every tab, so bedtime is one tap from anywhere; the tabs under them. -->
<div class="dock no-print">
  <Toast />
  {#if ui.kid === 'baby'}
    <BabyActionBar />
  {:else}
    <ActionBar />
  {/if}
  <TabBar />
</div>

<AsleepSheet />
<SleepSheet />
<DaySheet />
<SettingsSheet />
<BathSheet />
<HabitSheet />
<GrowthSheet />
<FeedSheet />
<ConflictDialog />
<ReportView />
