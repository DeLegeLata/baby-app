// Which screen and which sheet are open. Any component can open a sheet.
import type { FeedMethod, Sleep, SleepKind } from './model';
import type { DateKey } from './time';

/** `baby` when the sleep is the baby's. */
export type SleepDraft = { id: string | null; preset: Partial<Sleep>; baby?: boolean };

export type Tab = 'sleep' | 'habits' | 'bath' | 'feed' | 'growth' | 'history';

/** Which child the screen shows. Each phone remembers its own. */
export type Kid = 'toddler' | 'baby';
const KID_KEY = 'shown-child';

/** The tabs each child has, in order. */
export const TABS: Record<Kid, Tab[]> = {
  toddler: ['sleep', 'habits', 'bath', 'growth', 'history'],
  baby: ['sleep', 'feed', 'habits', 'growth', 'history']
};

function readKid(): Kid {
  try {
    return localStorage.getItem(KID_KEY) === 'baby' ? 'baby' : 'toddler';
  } catch {
    return 'toddler';
  }
}

const DISMISSED_KEY = 'dismissed-assumptions';

function readDismissed(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The strip that follows a one-tap log: Undo for a wrong tap, and "earlier"
 * for a late one. `earlier.at` is the time the tap logged; `floor` the time it
 * cannot go before (the sleep's start, say).
 */
export type Toast = {
  id: number;
  text: string;
  undo?: () => Promise<unknown>;
  earlier?: { at: number; floor: number; set: (ms: number) => Promise<unknown> };
  /** minutes earlier already chosen */
  shifted?: number;
};

/** How long the strip stays, in milliseconds. */
export const TOAST_MS = 15_000;

class Ui {
  /** the undo strip, while it shows */
  toast = $state<Toast | null>(null);
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  tell(toast: Omit<Toast, 'id'>) {
    const id = Date.now();
    this.toast = { ...toast, id };
    this.keepToast();
  }

  /** Restart the strip's clock (after a tap on it). */
  keepToast() {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    const id = this.toast?.id;
    this.toastTimer = setTimeout(() => {
      if (this.toast?.id === id) this.toast = null;
    }, TOAST_MS);
  }

  /** the tab at the foot of the screen; the app always opens on Sleep */
  tab = $state<Tab>('sleep');
  /** the child on screen */
  kid = $state<Kid>(readKid());
  /** the baby's "Fell asleep" sheet */
  babyAsleep = $state(false);
  /** the feed sheet: a new earlier feed (id null) or one to edit; topUp opens it as a top-up bottle with the suggestion */
  feed = $state<{ id: string | null; method: FeedMethod; ml?: number; topUp?: boolean } | null>(null);
  sleep = $state<SleepDraft | null>(null);
  day = $state<DateKey | null>(null);
  settings = $state(false);
  asleep = $state(false);
  report = $state(false);
  /** the bath sheet: a new earlier bath (id null) or one to edit */
  bath = $state<{ id: string | null } | null>(null);
  /** the screen or soother sheet: a new earlier session (id null) or one to edit */
  habit = $state<{ id: string | null; kind: 'screen' | 'soother' | 'tummy' | 'fussy' } | null>(null);
  /** the growth sheet: a new measurement (id null) or one to edit */
  growth = $state<{ id: string | null } | null>(null);
  /** a newer version the site has that this phone has not switched to yet (its build time) */
  newerBuild = $state<string | null>(null);

  /** whether any sheet is open: a new version waits until it closes, so nothing half-entered is lost */
  get sheetOpen(): boolean {
    return !!(
      this.babyAsleep ||
      this.feed ||
      this.sleep ||
      this.day ||
      this.settings ||
      this.asleep ||
      this.report ||
      this.bath ||
      this.habit ||
      this.growth
    );
  }

  /**
   * "Set the real time" notes put away on this phone: the assumed time stands
   * and nothing is stored, so the learning still never sees it.
   */
  dismissed = $state<string[]>(readDismissed());

  dismiss(key: string) {
    if (this.dismissed.includes(key)) return;
    this.dismissed = [...this.dismissed, key].slice(-200);
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(this.dismissed));
    } catch {
      // Private mode or full storage: it stays put away until the app reloads.
    }
  }

  isDismissed(key: string) {
    return this.dismissed.includes(key);
  }

  /** Show a child; a tab he does not have goes back to Sleep. */
  showKid(kid: Kid, tab?: Tab) {
    this.kid = kid;
    this.tab = tab ?? (TABS[kid].includes(this.tab) ? this.tab : 'sleep');
    try {
      localStorage.setItem(KID_KEY, kid);
    } catch {
      // Private mode: it opens on the toddler next time.
    }
  }

  /** Edit a sleep; `preset` fills in fields it lacks (an assumed wake-up, say), all still adjustable. */
  editSleep(id: string, preset: Partial<Sleep> = {}, baby = false) {
    this.sleep = { id, preset, baby };
  }

  newSleep(preset: Partial<Sleep> = {}, baby = false) {
    this.sleep = { id: null, preset, baby };
  }

  /**
   * Open what the app assumed so the real times can go in: the sleep itself if
   * it exists (with the assumed end filled in), else a new one with the
   * assumed times. `end` null leaves the end empty (he may still be asleep).
   */
  fixSleep(fix: { id: string | null; kind: SleepKind; start: number; end: number | null }, baby = false) {
    const woke_at = fix.end === null ? null : new Date(fix.end).toISOString();
    if (fix.id) return this.editSleep(fix.id, woke_at ? { woke_at } : {}, baby);
    this.newSleep(
      {
        kind: fix.kind,
        place: fix.kind === 'catnap' ? 'car' : 'bed',
        asleep_at: new Date(fix.start).toISOString(),
        woke_at
      },
      baby
    );
  }

  /**
   * One of the baby's sleeps as the app shows it, guessed parts and all, opened
   * so the real times can go in: a made-up sleep as a new one with its times
   * filled in, a logged one with its guessed parts filled in.
   */
  fixBabySleep(s: Partial<Sleep> & { id: string; kind: SleepKind; guess?: { made?: boolean } }) {
    const fields: Partial<Sleep> = {};
    for (const key of ['in_bed_at', 'asleep_at', 'woke_at', 'wakings'] as const) {
      if (s[key] !== undefined) (fields as Record<string, unknown>)[key] = s[key];
    }
    if (s.guess?.made) return this.newSleep({ kind: s.kind, place: 'bed', ...fields }, true);
    this.editSleep(s.id, fields, true);
  }
}

export const ui = new Ui();
