// Which screen and which sheet are open. Any component can open a sheet.
import type { Sleep, SleepKind } from './model';
import type { DateKey } from './time';

export type SleepDraft = { id: string | null; preset: Partial<Sleep> };

export type Tab = 'sleep' | 'habits' | 'bath' | 'growth' | 'history';

const DISMISSED_KEY = 'dismissed-assumptions';

function readDismissed(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

class Ui {
  /** the tab at the foot of the screen; the app always opens on Sleep */
  tab = $state<Tab>('sleep');
  sleep = $state<SleepDraft | null>(null);
  day = $state<DateKey | null>(null);
  settings = $state(false);
  asleep = $state(false);
  report = $state(false);
  /** the bath sheet: a new earlier bath (id null) or one to edit */
  bath = $state<{ id: string | null } | null>(null);
  /** the screen or soother sheet: a new earlier session (id null) or one to edit */
  habit = $state<{ id: string | null; kind: 'screen' | 'soother' } | null>(null);
  /** the growth sheet: a new measurement (id null) or one to edit */
  growth = $state<{ id: string | null } | null>(null);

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

  /** Edit a sleep; `preset` fills in fields it lacks (an assumed wake-up, say), all still adjustable. */
  editSleep(id: string, preset: Partial<Sleep> = {}) {
    this.sleep = { id, preset };
  }

  newSleep(preset: Partial<Sleep> = {}) {
    this.sleep = { id: null, preset };
  }

  /**
   * Open what the app assumed so the real times can go in: the sleep itself if
   * it exists (with the assumed end filled in), else a new one with the
   * assumed times. `end` null leaves the end empty (he may still be asleep).
   */
  fixSleep(fix: { id: string | null; kind: SleepKind; start: number; end: number | null }) {
    const woke_at = fix.end === null ? null : new Date(fix.end).toISOString();
    if (fix.id) return this.editSleep(fix.id, woke_at ? { woke_at } : {});
    this.newSleep({
      kind: fix.kind,
      place: fix.kind === 'catnap' ? 'car' : 'bed',
      asleep_at: new Date(fix.start).toISOString(),
      woke_at
    });
  }
}

export const ui = new Ui();
