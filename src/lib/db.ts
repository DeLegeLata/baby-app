// Local storage. Every write lands here first and shows on screen immediately;
// the outbox (synced = 0) uploads whenever the app can reach Supabase.
import Dexie, { type Table } from 'dexie';
import {
  DEFAULT_SETTINGS,
  SCHEMA_VERSION,
  dayId,
  settingsSchema,
  type Activity,
  type AppSettings,
  type Bath,
  type Child,
  type DayRow,
  type Feed,
  type Growth,
  type Habit,
  type HabitKind,
  type Sleep,
  type SleepKind
} from './model';
import type { DateKey } from './time';

export type Meta = { key: string; value: unknown };

class SleepDb extends Dexie {
  /** the newborn app's feeds and diapers: kept on the phone, no longer shown */
  entries!: Table<Record<string, unknown>, string>;
  meta!: Table<Meta, string>;
  sleeps!: Table<Sleep, string>;
  days!: Table<DayRow, string>;
  baths!: Table<Bath, string>;
  habits!: Table<Habit, string>;
  growth!: Table<Growth, string>;
  /** the baby's feeds */
  feeds!: Table<Feed, string>;

  constructor() {
    super('baby-app');
    this.version(1).stores({
      entries: 'id, kind, started_at, synced, deleted_at, epoch',
      meta: 'key'
    });
    this.version(2).stores({
      sleeps: 'id, kind, asleep_at, synced',
      days: 'id, date, synced'
    });
    this.version(3).stores({
      baths: 'id, at, synced'
    });
    this.version(4).stores({
      habits: 'id, kind, start_at, synced'
    });
    this.version(5).stores({
      growth: 'id, measured_on, synced'
    });
    this.version(6).stores({
      feeds: 'id, start_at, synced'
    });
  }
}

export const db = new SleepDb();

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key);
  return row === undefined ? fallback : (row.value as T);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

// --- Settings and the child ------------------------------------------------------

export async function loadSettings(): Promise<AppSettings> {
  const stored = await getMeta<unknown>('sleep_settings', null);
  const parsed = settingsSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await setMeta('sleep_settings', settingsSchema.parse(settings));
}

export async function loadChild(): Promise<Child> {
  return getMeta<Child>('child', { name: 'Toddler', birth_at: null });
}

export async function saveChild(child: Child): Promise<void> {
  await setMeta('child', child);
}

/** The baby's name and birth date, as last seen (his row in babies, role 'baby'). */
export async function loadBaby(): Promise<Child> {
  return getMeta<Child>('baby', { name: 'Baby', birth_at: null });
}

export async function saveBaby(child: Child): Promise<void> {
  await setMeta('baby', child);
}

// --- Who is logging --------------------------------------------------------------

export type Identity = {
  household_id: string;
  /** the toddler's row in babies */
  child_id: string;
  /** the baby's row in babies (role 'baby') */
  baby_id: string;
  user_id: string;
};

/** Until sign-in, the app works against a household that exists only on this phone. */
export async function identity(): Promise<Identity> {
  let stored = await getMeta<Identity | null>('sleep_identity', null);
  if (!stored) {
    stored = {
      household_id: crypto.randomUUID(),
      child_id: crypto.randomUUID(),
      baby_id: crypto.randomUUID(),
      user_id: 'local'
    };
    await setMeta('sleep_identity', stored);
  } else if (!stored.baby_id) {
    // Saved before the baby joined the app: he gets a phone-only id until sign-in matches his row.
    stored = { ...stored, baby_id: crypto.randomUUID() };
    await setMeta('sleep_identity', stored);
  }
  return stored;
}

// --- Sleeps ------------------------------------------------------------------------

export async function liveSleeps(): Promise<Sleep[]> {
  const rows = await db.sleeps.toArray();
  const start = (s: Sleep) => Date.parse(s.asleep_at ?? s.in_bed_at ?? s.updated_at);
  return rows.filter((s) => !s.deleted_at).sort((a, b) => start(b) - start(a));
}

export async function liveDays(): Promise<DayRow[]> {
  const rows = await db.days.toArray();
  return rows.filter((d) => !d.deleted_at);
}

export async function liveBaths(): Promise<Bath[]> {
  const rows = await db.baths.toArray();
  return rows.filter((b) => !b.deleted_at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export async function liveHabits(): Promise<Habit[]> {
  const rows = await db.habits.toArray();
  return rows.filter((h) => !h.deleted_at).sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at));
}

/** Oldest first, the order the growth charts draw them in. */
export async function liveGrowth(): Promise<Growth[]> {
  const rows = await db.growth.toArray();
  return rows.filter((g) => !g.deleted_at).sort((a, b) => a.measured_on.localeCompare(b.measured_on));
}

/** The baby's feeds, oldest first. */
export async function liveFeeds(): Promise<Feed[]> {
  const rows = await db.feeds.toArray();
  return rows.filter((f) => !f.deleted_at).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
}

export async function unsentCount(): Promise<number> {
  const counts = await Promise.all([
    db.sleeps.where('synced').equals(0).count(),
    db.days.where('synced').equals(0).count(),
    db.baths.where('synced').equals(0).count(),
    db.habits.where('synced').equals(0).count(),
    db.growth.where('synced').equals(0).count(),
    db.feeds.where('synced').equals(0).count()
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

function stamp(who: Identity) {
  return {
    household_id: who.household_id,
    child_id: who.child_id,
    logged_by: who.user_id,
    rev: 1,
    updated_at: new Date().toISOString(),
    deleted_at: null,
    schema_version: SCHEMA_VERSION,
    synced: 0 as const
  };
}

export async function createSleep(
  who: Identity,
  kind: SleepKind,
  fields: Partial<
    Pick<Sleep, 'in_bed_at' | 'asleep_at' | 'woke_at' | 'wakings' | 'place' | 'mood' | 'note' | 'activities' | 'soother'>
  >
): Promise<Sleep> {
  const sleep: Sleep = {
    id: crypto.randomUUID(),
    kind,
    in_bed_at: null,
    asleep_at: null,
    woke_at: null,
    wakings: [],
    place: null,
    mood: null,
    note: null,
    activities: [] as Activity[],
    soother: null,
    ...fields,
    ...stamp(who)
  };
  await db.sleeps.put(sleep);
  return sleep;
}

export async function updateSleep(id: string, changes: Partial<Sleep>): Promise<Sleep | undefined> {
  const current = await db.sleeps.get(id);
  if (!current) return undefined;
  const next: Sleep = {
    ...current,
    ...changes,
    rev: current.rev + 1,
    updated_at: new Date().toISOString(),
    synced: 0
  };
  await db.sleeps.put(next);
  return next;
}

/** Soft delete, so the delete reaches the other phone. */
export async function deleteSleep(id: string): Promise<void> {
  await updateSleep(id, { deleted_at: new Date().toISOString() });
}

// --- Per-date changes ---------------------------------------------------------------

export async function saveDay(
  who: Identity,
  date: DateKey,
  changes: Partial<Pick<DayRow, 'override' | 'off_tag' | 'no_nap' | 'note'>>
): Promise<DayRow> {
  const id = dayId(who.child_id, date);
  const current = await db.days.get(id);
  const next: DayRow = current
    ? {
        ...current,
        ...changes,
        deleted_at: null,
        rev: current.rev + 1,
        updated_at: new Date().toISOString(),
        synced: 0
      }
    : {
        id,
        date,
        override: {},
        off_tag: null,
        no_nap: false,
        note: null,
        ...changes,
        ...stamp(who)
      };
  await db.days.put(next);
  return next;
}

// --- Baths ----------------------------------------------------------------------------

export async function createBath(who: Identity, at: string, note: string | null = null): Promise<Bath> {
  const bath: Bath = { id: crypto.randomUUID(), at, note, ...stamp(who) };
  await db.baths.put(bath);
  return bath;
}

export async function updateBath(id: string, changes: Partial<Bath>): Promise<Bath | undefined> {
  const current = await db.baths.get(id);
  if (!current) return undefined;
  const next: Bath = {
    ...current,
    ...changes,
    rev: current.rev + 1,
    updated_at: new Date().toISOString(),
    synced: 0
  };
  await db.baths.put(next);
  return next;
}

/** Soft delete, so the delete reaches the other phone. */
export async function deleteBath(id: string): Promise<void> {
  await updateBath(id, { deleted_at: new Date().toISOString() });
}

// --- Growth ---------------------------------------------------------------------------

export type GrowthFields = Pick<Growth, 'measured_on' | 'weight_g' | 'height_mm' | 'note'>;

export async function createGrowth(who: Identity, fields: GrowthFields): Promise<Growth> {
  const row: Growth = { id: crypto.randomUUID(), ...fields, ...stamp(who) };
  await db.growth.put(row);
  return row;
}

export async function updateGrowth(id: string, changes: Partial<Growth>): Promise<Growth | undefined> {
  const current = await db.growth.get(id);
  if (!current) return undefined;
  const next: Growth = {
    ...current,
    ...changes,
    rev: current.rev + 1,
    updated_at: new Date().toISOString(),
    synced: 0
  };
  await db.growth.put(next);
  return next;
}

/** Soft delete, so the delete reaches the other phone. */
export async function deleteGrowth(id: string): Promise<void> {
  await updateGrowth(id, { deleted_at: new Date().toISOString() });
}

// --- Screens, the soother and weaning ---------------------------------------------------

export async function createHabit(
  who: Identity,
  kind: HabitKind,
  fields: Pick<Habit, 'start_at'> & Partial<Pick<Habit, 'end_at' | 'stage' | 'note'>>
): Promise<Habit> {
  const habit: Habit = { id: crypto.randomUUID(), kind, end_at: null, stage: null, note: null, checked_at: null, ...fields, ...stamp(who) };
  await db.habits.put(habit);
  return habit;
}

export async function updateHabit(id: string, changes: Partial<Habit>): Promise<Habit | undefined> {
  const current = await db.habits.get(id);
  if (!current) return undefined;
  const next: Habit = {
    ...current,
    ...changes,
    rev: current.rev + 1,
    updated_at: new Date().toISOString(),
    synced: 0
  };
  await db.habits.put(next);
  return next;
}

/** Soft delete, so the delete reaches the other phone. */
export async function deleteHabit(id: string): Promise<void> {
  await updateHabit(id, { deleted_at: new Date().toISOString() });
}

// --- The baby's feeds ---------------------------------------------------------------

export type FeedFields = Partial<
  Pick<Feed, 'end_at' | 'left_sec' | 'right_sec' | 'side' | 'side_since' | 'last_side' | 'bottle_ml' | 'milk' | 'note'>
> &
  Pick<Feed, 'method' | 'start_at'>;

export async function createFeed(who: Identity, fields: FeedFields): Promise<Feed> {
  const feed: Feed = {
    id: crypto.randomUUID(),
    end_at: null,
    left_sec: 0,
    right_sec: 0,
    side: null,
    side_since: null,
    last_side: null,
    bottle_ml: null,
    milk: null,
    note: null,
    ...fields,
    ...stamp(who)
  };
  await db.feeds.put(feed);
  return feed;
}

export async function updateFeed(id: string, changes: Partial<Feed>): Promise<Feed | undefined> {
  const current = await db.feeds.get(id);
  if (!current) return undefined;
  const next: Feed = {
    ...current,
    ...changes,
    rev: current.rev + 1,
    updated_at: new Date().toISOString(),
    synced: 0
  };
  await db.feeds.put(next);
  return next;
}

/** Soft delete, so the delete reaches the other phone. */
export async function deleteFeed(id: string): Promise<void> {
  await updateFeed(id, { deleted_at: new Date().toISOString() });
}
