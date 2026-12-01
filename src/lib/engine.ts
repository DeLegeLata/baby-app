// The sleep engine: what the logged sleeps say about his usual day, and what
// that means for tonight's bedtime and tomorrow's wake-up. Pure functions over
// plain data, free of browser APIs, so the tests drive every rule and the
// numbers can be tuned in one place.
//
// How a bedtime is reached:
//  1. Start from his usual bedtime. Until there is history this is the starting
//     point from Settings; each logged day then pulls it towards what he really
//     does, recent days counting most (half weight after a week, 28 days kept).
//  2. Adjust for today's nap: a nap that ends earlier or later than usual moves
//     bedtime by half the difference, a short day of sleep brings it earlier,
//     no nap brings it earlier still, and a late catnap pushes it a little later.
//  3. Ease across a daylight-saving change in 15-minute steps.
//  4. Respect the schedule: never past the latest bedtime, early enough for his
//     usual night before tomorrow's must-be-up, and clear of no-sleep windows.
//     Every adjustment is written down, so the screen can say why.
import { clock12, clockAt, dur, tidy, weekdayName } from './format';
import {
  ACTIVITIES,
  ACTIVITY_LABEL,
  type Activity,
  type AppSettings,
  type Bath,
  type DayRow,
  type OffTag,
  type Sleep,
  type SleepKind
} from './model';
import {
  DAY_MIN,
  HOUR,
  MINUTE,
  addDays,
  ageInMonths,
  atMinutes,
  dateKey,
  daysBetween,
  isoWeekday,
  minutesOf,
  parseClock,
  toMs,
  utcOffsetMin,
  type DateKey
} from './time';

// --- Tunable numbers ------------------------------------------------------------

export const TUNING = {
  /** days of history used, and the half-life of a day's weight */
  historyDays: 28,
  halfLifeDays: 7,
  /** how many days' worth of weight the starting point carries */
  priorWeight: 2,
  /** bedtime moves by this share of the difference in nap end time */
  napEndShare: 0.5,
  /** and earlier by this share of any shortfall in day sleep */
  shortNapShare: 0.25,
  /** with no nap at all: half the usual nap, at most 90 min earlier */
  noNapShare: 0.5,
  noNapMaxMin: 90,
  /** a catnap after the nap pushes bedtime later by half its length, up to 30 min of it */
  lateCatnapShare: 0.5,
  lateCatnapCapMin: 30,
  /** a home-day nap not logged this long after the window ends is taken as had, and one left running as over */
  napGraceMin: 60,
  /** a nap left running is taken as over at the end of the nap window, or this long after he fell asleep if later */
  napAssumeMin: 60,
  /** and a catnap this long after */
  catnapAssumeMin: 30,
  /** the suggested home-day nap starts earlier or later by this share of how early or late he got up */
  napWakeShare: 0.5,
  /** by at most this much either way */
  napShiftMaxMin: 60,
  /** and it is never suggested shorter than this */
  napMinMin: 60,
  /** what his own nights say about the nap: the days looked at, and the half-life of a day's weight */
  napOwnDays: 56,
  napOwnHalfLifeDays: 28,
  /** days with a nap, a time in bed and a time asleep before his nights say anything */
  napOwnMinDays: 10,
  /** and how much the nap end must vary across them (a spread, in minutes) */
  napOwnMinSpreadMin: 10,
  /** the least link that counts: minutes longer to fall asleep per minute later the nap ends */
  napOwnMinSlope: 0.1,
  /** a wait at bedtime this short needs no change to the nap */
  napWaitTargetMin: 20,
  /** the most his own nights move the nap earlier */
  napOwnShiftMaxMin: 30,
  /** half-width of the bedtime window, from his day-to-day spread */
  windowMinMin: 10,
  windowMaxMin: 25,
  windowDefaultMin: 15,
  wakeWindowMin: 10,
  /** the clock-change plan moves bedtime in steps of this size */
  dstStepMin: 15
} as const;

/**
 * The day the app falls back on when nothing is logged, in minutes from
 * midnight: up at 8 a.m., a home-day nap from 12:30 to 3 p.m., asleep by
 * 8:30 p.m. (Daycare naps keep the daycare window from Settings.) A night
 * nobody ended is taken as over at the wake time once `nightGraceMin` has
 * passed, so a missed "Up for the day" never leaves him asleep for days.
 */
export const ASSUME = {
  wake: 8 * 60,
  napStart: 12 * 60 + 30,
  napEnd: 15 * 60,
  bed: 20 * 60 + 30,
  nightGraceMin: 120,
  /** an "up since" older than this is not believed: he slept, so today's assumed wake is taken */
  maxAwakeH: 16
} as const;

// --- Inputs --------------------------------------------------------------------

export type SleepLike = Pick<
  Sleep,
  'id' | 'kind' | 'in_bed_at' | 'asleep_at' | 'woke_at' | 'wakings' | 'deleted_at'
> &
  Partial<Pick<Sleep, 'place' | 'mood' | 'note' | 'activities' | 'soother'>>;

export type BathLike = Pick<Bath, 'id' | 'at' | 'deleted_at'> & Partial<Pick<Bath, 'note'>>;

export type DayLike = Pick<DayRow, 'date' | 'override' | 'off_tag' | 'no_nap' | 'deleted_at'> &
  Partial<Pick<DayRow, 'note'>>;

export type EngineInput = {
  sleeps: SleepLike[];
  days: DayLike[];
  baths?: BathLike[];
  settings: AppSettings;
  birth_at: string | null;
  now: number;
};

// --- Basic facts about a sleep ---------------------------------------------------

export function startMs(s: SleepLike): number | null {
  const at = s.asleep_at ?? s.in_bed_at;
  return at ? toMs(at) : null;
}

function live(sleeps: SleepLike[]): SleepLike[] {
  return sleeps
    .filter((s) => !s.deleted_at && startMs(s) !== null)
    .sort((a, b) => startMs(a)! - startMs(b)!);
}

/**
 * The date a sleep belongs to. A night belongs to the evening it started, even
 * if he only went down after midnight; naps belong to the day they are in.
 */
export function dayOf(s: SleepLike, timeZone: string): DateKey {
  const at = startMs(s)!;
  return s.kind === 'night' ? dateKey(at - 12 * HOUR, timeZone) : dateKey(at, timeZone);
}

/**
 * Minutes awake in the night. An open waking counts up to `now` while the
 * night runs, and no waking counts past the morning wake once it has ended.
 */
export function wakingMinutes(s: SleepLike, now: number): number {
  const limit = s.woke_at ? toMs(s.woke_at) : now;
  let total = 0;
  for (const w of s.wakings ?? []) {
    const start = toMs(w.start);
    const end = Math.min(w.end ? toMs(w.end) : limit, limit);
    if (end > start) total += (end - start) / MINUTE;
  }
  return total;
}

export function openWaking(s: SleepLike | null): boolean {
  return Boolean(s?.wakings?.some((w) => !w.end));
}

/** Net minutes asleep, up to `now` while it is still running. */
export function netSleepMinutes(s: SleepLike, now: number): number {
  if (!s.asleep_at) return 0;
  const end = s.woke_at ? toMs(s.woke_at) : now;
  return Math.max(0, (end - toMs(s.asleep_at)) / MINUTE - wakingMinutes(s, end));
}

// --- The schedule for a date -----------------------------------------------------

export type Window = { start: number; end: number; label: string };

export type DaySchedule = {
  date: DateKey;
  mustBeUp: number | null;
  napStart: number | null;
  napEnd: number | null;
  latestBedtime: number | null;
  noSleep: Window[];
  daycare: boolean;
  off: OffTag | null;
  noNap: boolean;
  overridden: boolean;
};

export function dayIndex(days: DayLike[]): Map<DateKey, DayLike> {
  const map = new Map<DateKey, DayLike>();
  for (const d of days) if (!d.deleted_at) map.set(d.date, d);
  return map;
}

const toMin = (c: string | null | undefined) => (c ? parseClock(c) : null);

export function scheduleFor(
  date: DateKey,
  settings: AppSettings,
  days: Map<DateKey, DayLike>
): DaySchedule {
  const row = days.get(date);
  const o = row?.override ?? {};
  const t = settings.schedule;
  const pick = (key: 'must_be_up' | 'nap_start' | 'nap_end' | 'latest_bedtime'): string | null =>
    key in o ? (o[key] ?? null) : t[key];

  const windows = (o.no_sleep ?? t.no_sleep).map((w) => {
    const start = parseClock(w.start);
    let end = parseClock(w.end);
    if (end <= start) end += DAY_MIN; // runs past midnight
    return { start, end, label: w.label };
  });

  return {
    date,
    mustBeUp: toMin(pick('must_be_up')),
    napStart: toMin(pick('nap_start')),
    napEnd: toMin(pick('nap_end')),
    latestBedtime: toMin(pick('latest_bedtime')),
    noSleep: windows,
    daycare: o.daycare ?? settings.daycare_days.includes(isoWeekday(date)),
    off: row?.off_tag ?? null,
    noNap: row?.no_nap ?? false,
    overridden: Object.keys(o).length > 0
  };
}

// --- Age guidance ----------------------------------------------------------------

export type SleepBand = { minH: number; maxH: number; label: string; assumed: boolean };

/**
 * Hours of sleep per 24 h, naps included: the Canadian 24-Hour Movement
 * Guidelines for the Early Years (0-4 years), which match the American Academy
 * of Sleep Medicine consensus (Paruthi et al., 2016) for these ages.
 */
export function sleepBand(birth_at: string | null, now: number, timeZone: string): SleepBand {
  if (!birth_at) return { minH: 11, maxH: 14, label: 'toddlers (ages 1 and 2)', assumed: true };
  const months = ageInMonths(birth_at, now, timeZone);
  if (months < 12) return { minH: 12, maxH: 16, label: 'infants (4 to 11 months)', assumed: false };
  if (months < 36) return { minH: 11, maxH: 14, label: 'toddlers (ages 1 and 2)', assumed: false };
  if (months < 60) return { minH: 10, maxH: 13, label: 'preschoolers (ages 3 and 4)', assumed: false };
  return { minH: 9, maxH: 12, label: 'children aged 5 to 13', assumed: false };
}

// --- What happened on a date -------------------------------------------------------

/** `assumed` when nobody marked the end and it is taken from the nap window (see History.assumedWoke). */
export type Span = { start: number; end: number; len: number; open: boolean; assumed?: boolean };

/** When he last got up; `assumed` says why when it was not logged, and `fix` is the sleep to correct. */
export type LastUp = {
  at: number;
  assumed: string | null;
  fix: { id: string | null; kind: SleepKind; start: number; end: number } | null;
};

export type DayFacts = {
  date: DateKey;
  off: boolean;
  /** his main nap: the longest sleep logged as a nap */
  nap: Span | null;
  catnaps: Span[];
  /** naps and catnaps together, minutes */
  daySleep: number;
  /** the night that starts this evening, in minutes from this date's midnight */
  night: {
    inBed: number | null;
    asleep: number | null;
    end: number | null;
    settle: number | null;
    net: number | null;
    wakings: number;
    wakingMin: number;
    sleep: SleepLike;
  } | null;
  /** when he got up this morning (the end of last night), minutes from this midnight */
  morningWake: number | null;
};

export class History {
  readonly tz: string;
  readonly byDay = new Map<DateKey, SleepLike[]>();
  readonly days: Map<DateKey, DayLike>;
  readonly sleeps: SleepLike[];
  private factsCache = new Map<DateKey, DayFacts>();

  constructor(readonly input: EngineInput) {
    this.tz = input.settings.time_zone;
    this.sleeps = live(input.sleeps);
    this.days = dayIndex(input.days);
    for (const s of this.sleeps) {
      const key = dayOf(s, this.tz);
      const list = this.byDay.get(key) ?? [];
      list.push(s);
      this.byDay.set(key, list);
    }
  }

  schedule(date: DateKey): DaySchedule {
    return scheduleFor(date, this.input.settings, this.days);
  }

  private span(date: DateKey, s: SleepLike): Span | null {
    if (!s.asleep_at) return null;
    const start = minutesOf(date, s.asleep_at, this.tz);
    const assumedEnd = s.woke_at ? null : this.assumedWoke(s);
    const endAt = s.woke_at ? toMs(s.woke_at) : (assumedEnd ?? this.input.now);
    const len = Math.max(0, (endAt - toMs(s.asleep_at)) / MINUTE - wakingMinutes(s, endAt));
    const span: Span = { start, end: minutesOf(date, endAt, this.tz), len, open: !s.woke_at && assumedEnd === null };
    if (assumedEnd !== null) span.assumed = true;
    return span;
  }

  facts(date: DateKey): DayFacts {
    const cached = this.factsCache.get(date);
    if (cached) return cached;

    const list = this.byDay.get(date) ?? [];
    const naps = list
      .filter((s) => s.kind === 'nap')
      .map((s) => this.span(date, s))
      .filter((s): s is Span => s !== null)
      .sort((a, b) => b.len - a.len);
    const catnaps = list
      .filter((s) => s.kind === 'catnap')
      .map((s) => this.span(date, s))
      .filter((s): s is Span => s !== null);
    // A second nap counts as a catnap: the main nap is the longest.
    const nap = naps[0] ?? null;
    const extra = [...naps.slice(1), ...catnaps].sort((a, b) => a.start - b.start);

    const nightSleep = list
      .filter((s) => s.kind === 'night')
      .sort((a, b) => netSleepMinutes(b, this.input.now) - netSleepMinutes(a, this.input.now))[0];

    let night: DayFacts['night'] = null;
    if (nightSleep) {
      const asleep = nightSleep.asleep_at ? minutesOf(date, nightSleep.asleep_at, this.tz) : null;
      const inBed = nightSleep.in_bed_at ? minutesOf(date, nightSleep.in_bed_at, this.tz) : null;
      const ended = nightSleep.woke_at && nightSleep.asleep_at;
      night = {
        inBed,
        asleep,
        end: nightSleep.woke_at ? minutesOf(date, nightSleep.woke_at, this.tz) : null,
        settle: asleep !== null && inBed !== null ? asleep - inBed : null,
        net: ended ? netSleepMinutes(nightSleep, this.input.now) : null,
        wakings: (nightSleep.wakings ?? []).length,
        wakingMin: wakingMinutes(nightSleep, this.input.now),
        sleep: nightSleep
      };
    }

    const before = this.byDay.get(addDays(date, -1)) ?? [];
    const lastNight = before.find((s) => s.kind === 'night' && s.woke_at);
    const morningWake = lastNight?.woke_at ? minutesOf(date, lastNight.woke_at, this.tz) : null;

    const facts: DayFacts = {
      date,
      off: Boolean(this.days.get(date)?.off_tag),
      nap,
      catnaps: extra,
      daySleep: (nap?.len ?? 0) + extra.reduce((sum, c) => sum + c.len, 0),
      night,
      morningWake
    };
    this.factsCache.set(date, facts);
    return facts;
  }

  /** The running sleep, if any. A nap left running long past its end no longer counts. */
  current(): SleepLike | null {
    const open = this.sleeps.filter((s) => !s.woke_at && this.assumedWoke(s) === null);
    return open.length ? open[open.length - 1] : null;
  }

  // Only one parent logs, so a missed tap is common. Where a time is missing
  // the app takes the usual one: nothing is stored, any real time wins, and the
  // learning never sees an assumed time.

  /**
   * When he is taken to have fallen asleep, for a sleep he was put to bed for
   * but never marked asleep: at the latest bedtime for a night, the start of
   * the nap window for a nap, or his usual settle after going down if he went
   * down after that (and for a catnap). Null if he was marked asleep.
   */
  assumedAsleep(s: SleepLike): number | null {
    if (s.asleep_at || !s.in_bed_at) return null;
    const inBed = toMs(s.in_bed_at);
    const date = dayOf(s, this.tz);
    const sched = this.schedule(date);
    const by = s.kind === 'night' ? sched.latestBedtime : s.kind === 'nap' ? sched.napStart : null;
    if (by !== null) {
      const at = atMinutes(date, by, this.tz);
      if (at >= inBed) return at;
    }
    return inBed + Math.round(learn(this, date).settle) * MINUTE;
  }

  /** The nap window assumptions use (see assumedWindow). */
  assumedNapWindow(date: DateKey): { start: number; end: number } | null {
    return assumedWindow(this.schedule(date));
  }

  /**
   * When a sleep nobody marked over is taken to have ended. A nap: at the end
   * of the nap window, or an hour after he fell asleep if that is later (half
   * an hour for a catnap), once that is an hour past, so a long nap still
   * running is not cut short. A night: at 8 a.m. the next morning (an hour
   * after he fell asleep if that is later), once two hours past. Null until then.
   */
  assumedWoke(s: SleepLike): number | null {
    if (s.woke_at) return null;
    // A sleep with no time asleep reaches here only for the live view, never from facts().
    const asleep = s.asleep_at ? toMs(s.asleep_at) : this.assumedAsleep(s);
    if (asleep === null) return null;
    const date = dayOf(s, this.tz);
    if (s.kind === 'night') {
      const end = Math.max(atMinutes(addDays(date, 1), ASSUME.wake, this.tz), asleep + HOUR);
      return this.input.now >= end + ASSUME.nightGraceMin * MINUTE ? end : null;
    }
    let end = asleep + (s.kind === 'nap' ? TUNING.napAssumeMin : TUNING.catnapAssumeMin) * MINUTE;
    const napEnd = this.assumedNapWindow(date)?.end ?? null;
    if (s.kind === 'nap' && napEnd !== null) end = Math.max(end, atMinutes(date, napEnd, this.tz));
    return this.input.now >= end + TUNING.napGraceMin * MINUTE ? end : null;
  }

  /**
   * Today's nap as the assumed nap window, when no nap is logged and nobody
   * said he skipped it. While the window runs he is shown as napping.
   */
  assumedNap(): { start: number; end: number } | null {
    const today = this.today();
    const win = this.assumedNapWindow(today);
    if (this.schedule(today).noNap || !win) return null;
    if ((this.byDay.get(today) ?? []).some((s) => s.kind === 'nap')) return null;
    return { start: atMinutes(today, win.start, this.tz), end: atMinutes(today, win.end, this.tz) };
  }

  /**
   * The night as the fallback night, when no night is logged for it and
   * nothing is running: asleep at 8:30 p.m., up at 8 a.m. Between those he is
   * shown as asleep; until noon the morning can still be logged with "Up for
   * the day". Nothing is stored.
   */
  assumedNight(): { date: DateKey; start: number; end: number } | null {
    if (this.current()) return null;
    const now = this.input.now;
    const today = this.today();
    for (const date of [today, addDays(today, -1)]) {
      if ((this.byDay.get(date) ?? []).some((s) => s.kind === 'night')) continue;
      const next = addDays(date, 1);
      const start = atMinutes(date, ASSUME.bed, this.tz);
      const end = atMinutes(next, ASSUME.wake, this.tz);
      if (start <= now && now < atMinutes(next, 12 * 60, this.tz)) return { date, start, end };
    }
    return null;
  }

  /**
   * When he last got up, and what was assumed to get there: a sleep nobody
   * marked over, today's nap if none is logged (unless he skipped it), and
   * 8 a.m. if last night is not logged at all. So the time he has been up
   * never runs on from a sleep that went unlogged. `fix` is the sleep to open
   * to put the real time in: an existing one by id, or a new one with these times.
   */
  lastUp(): LastUp | null {
    const seen: LastUp[] = [];
    for (const s of this.sleeps) {
      if (s.woke_at) {
        seen.push({ at: toMs(s.woke_at), assumed: null, fix: null });
      } else {
        const end = this.assumedWoke(s);
        const what = s.kind === 'nap' ? 'His nap' : s.kind === 'night' ? 'That night' : 'The catnap';
        if (end !== null) {
          seen.push({
            at: end,
            assumed: `${what} was never marked over, so he is taken as up at ${clockAt(end, this.tz)}.`,
            fix: { id: s.id, kind: s.kind, start: startMs(s)!, end }
          });
        }
      }
    }
    const today = this.today();
    const nap = this.assumedNap();
    if (nap) {
      seen.push({
        at: nap.end,
        assumed: `No nap is logged, so a nap from ${clockAt(nap.start, this.tz)} to ${clockAt(nap.end, this.tz)} is assumed.`,
        fix: { id: null, kind: 'nap', start: nap.start, end: nap.end }
      });
    }
    const wake = this.assumedWake(today);
    if (!(this.byDay.get(addDays(today, -1)) ?? []).some((s) => s.kind === 'night')) seen.push(wake);
    // The latest that has happened; a logged time wins a tie. Logged times always
    // count: the engine's clock moves once a minute, so one just logged can be ahead of it.
    const past = seen.filter((u) => u.assumed === null || u.at <= this.input.now);
    past.sort((a, b) => b.at - a.at || Number(a.assumed !== null) - Number(b.assumed !== null));
    const best = past[0] ?? null;
    // Common sense: nobody is up for 16 hours straight without it showing. If the
    // latest wake is older than that and this morning's 8 a.m. has come, take that.
    if ((!best || this.input.now - best.at > ASSUME.maxAwakeH * HOUR) && wake.at <= this.input.now) {
      return wake;
    }
    return best;
  }

  /** 8 a.m. on this date, as the assumed end of the night before. */
  private assumedWake(date: DateKey): LastUp {
    const at = atMinutes(date, ASSUME.wake, this.tz);
    const night = (this.byDay.get(addDays(date, -1)) ?? []).find((s) => s.kind === 'night' && !s.woke_at);
    return {
      at,
      assumed: `Last night's wake-up is not logged, so he is taken as up at ${clockAt(at, this.tz)}.`,
      fix: night
        ? { id: night.id, kind: 'night', start: startMs(night)!, end: at }
        : { id: null, kind: 'night', start: atMinutes(addDays(date, -1), ASSUME.bed, this.tz), end: at }
    };
  }

  /** Sleeps in the past fortnight nobody marked over that are now taken as over: each needs a real time. */
  unfinished(): { sleep: SleepLike; end: number }[] {
    const from = this.input.now - 14 * DAY_MIN * MINUTE;
    const out: { sleep: SleepLike; end: number }[] = [];
    for (const s of this.sleeps) {
      if (s.woke_at || startMs(s)! < from) continue;
      const end = this.assumedWoke(s);
      if (end !== null) out.push({ sleep: s, end });
    }
    return out;
  }

  /**
   * The day he is in now: the day after the last night that ended in the past
   * 20 hours, else the calendar date (an evening runs on until 4 a.m.). A
   * "night" that ended on the evening it began (a car doze logged as a night)
   * does not start a new day.
   */
  today(): DateKey {
    const now = this.input.now;
    const nights = this.sleeps.filter(
      (s) => s.kind === 'night' && s.woke_at && dateKey(s.woke_at, this.tz) !== dayOf(s, this.tz)
    );
    const last = nights[nights.length - 1];
    if (last && now - toMs(last.woke_at!) < 20 * HOUR && toMs(last.woke_at!) <= now) {
      return addDays(dayOf(last, this.tz), 1);
    }
    return dateKey(now - 4 * HOUR, this.tz);
  }
}

// --- Today's nap, real or assumed -------------------------------------------------

export type NapScenario = {
  kind: 'actual' | 'running' | 'assumed' | 'skipped';
  nap: { start: number; end: number; len: number } | null;
  catnaps: Span[];
  note: string | null;
};

/**
 * The nap window taken when no nap is logged: daycare's window from Settings
 * on a daycare day, a window set for that day with "Change today", else
 * 12:30 to 3 p.m. Null if the day has no nap window at all.
 */
export function assumedWindow(sched: DaySchedule): { start: number; end: number } | null {
  if (sched.daycare || sched.overridden) {
    return sched.napStart !== null && sched.napEnd !== null ? { start: sched.napStart, end: sched.napEnd } : null;
  }
  return { start: ASSUME.napStart, end: ASSUME.napEnd };
}

export function napScenario(
  facts: DayFacts,
  sched: DaySchedule,
  usualNapLen: number,
  nowMin: number
): NapScenario {
  const catnaps = facts.catnaps;
  if (facts.nap?.assumed) {
    return {
      kind: 'assumed',
      nap: facts.nap,
      catnaps,
      note: `His nap was not marked over, so it is taken as ending at ${clock12(facts.nap.end)}.`
    };
  }
  if (facts.nap && !facts.nap.open) {
    return { kind: 'actual', nap: facts.nap, catnaps, note: null };
  }
  if (facts.nap) {
    // Looking back at history, a nap left running counts as a usual-length nap.
    const usualEnd = facts.nap.start + usualNapLen;
    const end = Number.isFinite(nowMin) ? Math.max(nowMin, usualEnd) : usualEnd;
    return {
      kind: 'running',
      nap: { start: facts.nap.start, end, len: end - facts.nap.start },
      catnaps,
      note: `Assuming the nap runs to about ${clock12(end)}.`
    };
  }
  if (sched.noNap) {
    const note = sched.daycare ? 'Daycare reported no nap today.' : 'He did not nap today.';
    return { kind: 'skipped', nap: null, catnaps, note };
  }
  const win = sched.napStart !== null && sched.napEnd !== null ? { start: sched.napStart, end: sched.napEnd } : null;
  if (win) {
    const window = `${clock12(win.start)} to ${clock12(win.end)}`;
    const nap = { start: win.start, end: win.end, len: win.end - win.start };
    if (sched.daycare) {
      return {
        kind: 'assumed',
        nap,
        catnaps,
        note: `Assuming the daycare nap, ${window}. Add their report at pickup to update this.`
      };
    }
    // Only one parent logs, so a nap nobody logged is taken as had; "He did not nap" says otherwise.
    const note =
      nowMin < win.start
        ? `Planning on his nap, ${window}.`
        : nowMin < win.end + TUNING.napGraceMin
          ? `Assuming his nap, ${window}.`
          : `No nap logged, so assuming he napped ${window}. If he did not, tap "He did not nap" on the Nap card.`;
    return { kind: 'assumed', nap, catnaps, note };
  }
  return { kind: 'skipped', nap: null, catnaps, note: 'No nap planned today.' };
}

export type Adjustment = { minutes: number; reasons: string[] };

/** How today's nap moves bedtime from his usual. */
export function napEffect(scn: NapScenario, usual: { napLen: number; napEnd: number }): Adjustment {
  const reasons: string[] = [];
  let minutes = 0;
  const catTotal = scn.catnaps.reduce((sum, c) => sum + c.len, 0);
  let lateFrom: number;

  if (scn.nap) {
    const endDelta = scn.nap.end - usual.napEnd;
    const byEnd = Math.round(TUNING.napEndShare * endDelta);
    if (Math.abs(byEnd) >= 5) {
      minutes += byEnd;
      reasons.push(
        `Nap ${scn.kind === 'actual' ? 'ended' : 'ends'} at ${clock12(scn.nap.end)}, ${dur(Math.abs(endDelta))} ${
          endDelta < 0 ? 'before' : 'after'
        } his usual ${clock12(usual.napEnd)}: ${dur(Math.abs(byEnd))} ${byEnd < 0 ? 'earlier' : 'later'}.`
      );
    }
    const daySleep = scn.nap.len + catTotal;
    const short = usual.napLen - daySleep;
    const byShort = short > 0 ? -Math.round(TUNING.shortNapShare * short) : 0;
    if (byShort <= -5) {
      minutes += byShort;
      reasons.push(
        `Day sleep ${dur(daySleep)}, ${dur(short)} short of his usual ${dur(usual.napLen)}: ${dur(-byShort)} earlier.`
      );
    }
    lateFrom = scn.nap.end;
  } else {
    const short = Math.max(0, usual.napLen - catTotal);
    const byNone = -Math.round(Math.min(TUNING.noNapMaxMin, TUNING.noNapShare * short));
    if (byNone < 0) {
      minutes += byNone;
      reasons.push(
        catTotal > 0
          ? `No real nap today (catnaps ${dur(catTotal)}): ${dur(-byNone)} earlier.`
          : `No nap today: ${dur(-byNone)} earlier.`
      );
    }
    lateFrom = usual.napEnd;
  }

  for (const c of scn.catnaps) {
    if (c.start < lateFrom) continue;
    const later = Math.round(TUNING.lateCatnapShare * Math.min(c.len, TUNING.lateCatnapCapMin));
    if (later < 1) continue;
    minutes += later;
    reasons.push(`Catnap at ${clock12(c.start)}: ${dur(later)} later.`);
  }

  return { minutes, reasons };
}

// --- Daylight saving -----------------------------------------------------------------

/** The next date (within `withinDays`) whose clocks differ from the day before. */
export function clockChange(
  from: DateKey,
  timeZone: string,
  withinDays: number,
  direction: 1 | -1 = 1
): { date: DateKey; deltaMin: number } | null {
  const noonOffset = (key: DateKey) => utcOffsetMin(atMinutes(key, 12 * 60, timeZone), timeZone);
  for (let i = 0; i <= withinDays; i++) {
    const key = addDays(from, direction * i);
    const delta = noonOffset(key) - noonOffset(addDays(key, -1));
    if (delta !== 0) return { date: key, deltaMin: delta };
  }
  return null;
}

/**
 * The bedtime step for a date in the clock-change plan. Both plans only ever
 * move bedtime earlier than normal, so they never collide with the latest
 * bedtime or the must-be-up time.
 *  - Clocks go back: his body runs an hour early afterwards, so bedtime starts
 *    45 min early on the day of the change and eases back by 15 min a night.
 *  - Clocks go forward: in the four nights before, bedtime comes 15 min
 *    earlier each night, so he lands on the new clock already adjusted.
 */
export function dstBedtimeShift(date: DateKey, timeZone: string): Adjustment {
  const step = TUNING.dstStepMin;
  const back = clockChange(date, timeZone, 3, -1);
  if (back && back.deltaMin < 0) {
    const after = daysBetween(back.date, date);
    const minutes = -(step * (3 - after));
    if (minutes < 0) {
      const normal = weekdayName(addDays(back.date, 3));
      return {
        minutes,
        reasons: [
          `The clocks went back on ${weekdayName(back.date)}: ${dur(-minutes)} earlier tonight, easing back to normal by ${normal}.`
        ]
      };
    }
  }
  const ahead = clockChange(addDays(date, 1), timeZone, 3, 1);
  if (ahead && ahead.deltaMin > 0) {
    const before = daysBetween(date, ahead.date); // 1..4
    const minutes = -(step * (5 - before));
    return {
      minutes,
      reasons: [
        `The clocks go forward on ${weekdayName(ahead.date)}: bedtime moves ${dur(step)} earlier each night, ${dur(-minutes)} tonight.`
      ]
    };
  }
  return { minutes: 0, reasons: [] };
}

/** The matching step for a morning: after a moved-up bedtime, his wake moves up too. */
export function dstWakeShift(morning: DateKey, timeZone: string): number {
  const ahead = clockChange(morning, timeZone, 3, 1);
  if (!ahead || ahead.deltaMin <= 0 || ahead.date === morning) return 0;
  return dstBedtimeShift(addDays(morning, -1), timeZone).minutes;
}

// --- Learning ------------------------------------------------------------------------

export type Learned = {
  napLen: number;
  napEnd: number;
  bedtime: number;
  settle: number;
  night: number;
  wake: number;
  bedtimeSpread: number;
  /** how many logged nights went into the bedtime */
  nights: number;
  /** share of the bedtime that comes from his history rather than the starting point */
  historyShare: number;
};

class Mean {
  private sw = 0;
  private swx = 0;
  private items: { w: number; x: number }[] = [];
  add(x: number, w: number) {
    this.sw += w;
    this.swx += w * x;
    this.items.push({ w, x });
  }
  get count() {
    return this.items.length;
  }
  get weight() {
    return this.sw;
  }
  /** shrunk towards the starting point, which counts as priorWeight days */
  shrunk(prior: number): number {
    const k = TUNING.priorWeight;
    return (k * prior + this.swx) / (k + this.sw);
  }
  spread(around: number, fallback: number): number {
    if (this.sw < 2) return fallback;
    const v = this.items.reduce((s, i) => s + i.w * (i.x - around) ** 2, 0) / this.sw;
    return Math.sqrt(v);
  }
}

export function learn(h: History, before: DateKey): Learned {
  const st = h.input.settings;
  const template = scheduleFor(before, st, new Map());
  const prior = {
    napLen:
      template.napStart !== null && template.napEnd !== null ? template.napEnd - template.napStart : 120,
    napEnd: template.napEnd ?? 14 * 60 + 30,
    bedtime: parseClock(st.usual_bedtime),
    wake: parseClock(st.usual_wake),
    settle: st.settle_min,
    night: parseClock(st.usual_wake) + DAY_MIN - parseClock(st.usual_bedtime)
  };

  const napLen = new Mean();
  const napEnd = new Mean();
  const settle = new Mean();
  const night = new Mean();
  const wake = new Mean();
  const kept: { facts: DayFacts; w: number }[] = [];

  for (let i = 1; i <= TUNING.historyDays; i++) {
    const date = addDays(before, -i);
    const f = h.facts(date);
    if (f.off) continue;
    const w = 0.5 ** ((i - 1) / TUNING.halfLifeDays);
    kept.push({ facts: f, w });
    if (f.nap && !f.nap.open && !f.nap.assumed) {
      napLen.add(f.nap.len, w);
      napEnd.add(f.nap.end, w);
    }
    const n = f.night;
    if (n?.settle != null && n.settle >= 0 && n.settle <= 120) settle.add(n.settle, w);
    if (n?.net != null && n.net >= 6 * 60 && n.net <= 14 * 60) night.add(n.net, w);
    if (n?.end != null) {
      const up = n.end - DAY_MIN;
      if (up >= 4 * 60 && up <= 10 * 60) wake.add(up, w);
    }
  }

  const usualNap = { napLen: napLen.shrunk(prior.napLen), napEnd: napEnd.shrunk(prior.napEnd) };

  // Each bedtime is read back to what it would have been on a normal day, so a
  // run of short naps does not drag his usual bedtime down with it.
  const bedtime = new Mean();
  for (const { facts, w } of kept) {
    const asleep = facts.night?.asleep;
    if (asleep == null || asleep < 16 * 60 || asleep > DAY_MIN + 120) continue;
    const scn = napScenario(facts, h.schedule(facts.date), usualNap.napLen, Infinity);
    const normal =
      asleep - napEffect(scn, usualNap).minutes - dstBedtimeShift(facts.date, h.tz).minutes;
    bedtime.add(normal, w);
  }
  const usualBedtime = bedtime.shrunk(prior.bedtime);

  return {
    ...usualNap,
    bedtime: usualBedtime,
    settle: settle.shrunk(prior.settle),
    night: night.shrunk(prior.night),
    wake: wake.shrunk(prior.wake),
    bedtimeSpread: bedtime.spread(usualBedtime, TUNING.windowDefaultMin),
    nights: bedtime.count,
    historyShare: bedtime.weight / (bedtime.weight + TUNING.priorWeight)
  };
}

// --- The nap to aim for on a home day ---------------------------------------------------

export type NapSuggestion = {
  /** minutes from the date's midnight, each to the nearest five */
  inBed: number;
  asleepBy: number;
  upBy: number;
  reasons: string[];
};

/**
 * The longest nap suggested at his age, in minutes: about the top of the normal
 * range of daytime sleep (the mean plus 1.3 SD in Iglowstein et al., 2003).
 */
export function napCapMin(birth_at: string | null, now: number, timeZone: string): number {
  if (!birth_at) return 150;
  const months = ageInMonths(birth_at, now, timeZone);
  if (months < 24) return 180;
  if (months < 36) return 150;
  if (months < 48) return 135;
  return 120;
}

export type NapEvidence = {
  /** days with a finished nap, a time in bed and a time asleep that night */
  days: number;
  /** minutes longer he takes to fall asleep per minute later the nap ends; null until the link is clear */
  waitPerMin: number | null;
  /** how much earlier than usual the nap should run, in fives; 0 for no change */
  earlier: number;
  note: string;
};

/**
 * What suits him, from his own days: the wait at bedtime (in bed to asleep) set
 * against when that day's nap ended, recent days counting most. A clear link
 * and a long wait move the nap earlier. The whole nap moves, so its length and
 * his sleep in 24 hours are not cut.
 */
export function napEvidence(h: History, date: DateKey, learned: Learned = learn(h, date)): NapEvidence {
  type Point = { x: number; y: number; w: number };
  const pts: Point[] = [];
  for (let i = 1; i <= TUNING.napOwnDays; i++) {
    const f = h.facts(addDays(date, -i));
    const wait = f.night?.settle;
    if (f.off || !f.nap || f.nap.open || f.nap.assumed || wait == null || wait < 0 || wait > 120) continue;
    pts.push({ x: f.nap.end, y: wait, w: 0.5 ** ((i - 1) / TUNING.napOwnHalfLifeDays) });
  }
  const days = pts.length;
  const none = (note: string): NapEvidence => ({ days, waitPerMin: null, earlier: 0, note });
  if (days < TUNING.napOwnMinDays) {
    return none(
      `His own nights cannot say yet what suits him: ${days} of the ${TUNING.napOwnMinDays} days it takes have a nap, a time in bed and a time asleep.`
    );
  }

  // A straight line through the days, each weighted by how recent it is.
  const sum = (of: (p: Point) => number) => pts.reduce((s, p) => s + of(p), 0);
  const w = sum((p) => p.w);
  const xm = sum((p) => p.w * p.x) / w;
  const ym = sum((p) => p.w * p.y) / w;
  const sxx = sum((p) => p.w * (p.x - xm) ** 2);
  if (Math.sqrt(sxx / w) < TUNING.napOwnMinSpreadMin) {
    return none(
      `His naps have ended at much the same time on the ${days} days it can use, so his own nights cannot say yet whether an earlier nap would help.`
    );
  }
  const slope = sum((p) => p.w * (p.x - xm) * (p.y - ym)) / sxx;
  // The link has to be twice its own uncertainty, counting the days at their weights.
  const left = sum((p) => p.w * (p.y - ym - slope * (p.x - xm)) ** 2);
  const counted = w ** 2 / sum((p) => p.w ** 2);
  const error = Math.sqrt(left / (Math.max(counted - 2, 1) * sxx));
  if (slope < TUNING.napOwnMinSlope || slope < 2 * error) {
    return none(
      `His own nights show no clear link yet between when the nap ends and how long he takes to fall asleep (${days} days).`
    );
  }

  const link = `On his own nights each 30 min later the nap ends has gone with about ${dur(slope * 30)} longer to fall asleep (${days} days).`;
  const usualWait = Math.max(0, ym + slope * (learned.napEnd - xm));
  const wanted = (usualWait - TUNING.napWaitTargetMin) / slope;
  const earlier = Math.max(0, Math.min(TUNING.napOwnShiftMaxMin, Math.round(wanted / 5) * 5));
  if (earlier === 0) {
    return {
      days,
      waitPerMin: slope,
      earlier,
      note: `${link} After a nap ending at his usual time he is asleep in about ${dur(usualWait)}, so it stays where it is.`
    };
  }
  const most = wanted > TUNING.napOwnShiftMaxMin ? ', the most it moves,' : '';
  return {
    days,
    waitPerMin: slope,
    earlier,
    note: `${link} Running the nap ${dur(earlier)} earlier${most} should bring that wait from about ${dur(usualWait)} to about ${dur(usualWait - slope * earlier)}.`
  };
}

/**
 * The nap to aim for on a home day; daycare sets its own. In toddlers a longer
 * or later nap goes with a later, shorter night while total sleep stays the
 * same (Nakagawa et al., 2016), so the end is the anchor: up by his usual nap
 * end, never later, and earlier when his own nights say so. The start moves
 * with how early or late he got up, and the nap stays between an hour and the
 * cap for his age.
 */
export function suggestNap(
  h: History,
  date: DateKey,
  learned: Learned = learn(h, date)
): NapSuggestion | null {
  const sched = h.schedule(date);
  if (sched.daycare || sched.napStart === null || sched.napEnd === null) return null;

  const five = (min: number) => Math.round(min / 5) * 5;
  const cap = napCapMin(h.input.birth_at, h.input.now, h.tz);
  // His own nights can move the whole nap earlier; its length stays.
  const own = napEvidence(h, date, learned);
  const ownMove = own.earlier > 0;
  const anchorEnd = learned.napEnd - own.earlier;
  const usualStart = anchorEnd - learned.napLen;

  // This morning is compared with his usual wake-up as it stood before it.
  const usualWake = learn(h, addDays(date, -1)).wake;
  const woke = h.facts(date).morningWake;
  const morning = woke !== null && woke >= 4 * 60 && woke <= 10 * 60 ? woke : null;
  const late = morning === null ? 0 : morning - usualWake;
  const wanted = TUNING.napWakeShare * late;
  const shift = Math.max(-TUNING.napShiftMaxMin, Math.min(TUNING.napShiftMaxMin, wanted));

  let start = usualStart + shift;
  const end = Math.min(anchorEnd, start + cap);
  const floored = end - start < TUNING.napMinMin;
  if (floored) start = end - TUNING.napMinMin;

  const asleepBy = five(start);
  const upBy = five(end);
  const usualEnd = five(learned.napEnd);
  const settle = Math.round(learned.settle);
  const inBed = five(start - settle);
  const moved = Math.abs(asleepBy - five(usualStart));

  const reasons: string[] = [];
  if (upBy < five(anchorEnd)) {
    reasons.push(
      `Up by ${clock12(upBy)}, before his usual ${clock12(usualEnd)}: at his age the nap is held to ${dur(cap)}, because a longer nap comes out of his night.`
    );
  } else if (ownMove) {
    reasons.push(
      `Up by ${clock12(upBy)}, ${dur(own.earlier)} before his naps usually end, because his own nights go better after an earlier nap.`
    );
  } else {
    reasons.push(`Up by ${clock12(upBy)}, when his naps usually end. A nap that ends later pushes his night later.`);
  }
  if (ownMove) reasons.push(own.note);
  if (morning === null) {
    reasons.push('No wake-up is logged for this morning, so it is not moved for an early or late start to the day.');
  } else if (moved === 0) {
    reasons.push(
      `He got up at ${clock12(morning)}, close to his usual ${clock12(usualWake)}, so the morning does not move it.`
    );
  } else {
    const most = wanted === shift ? '' : ' That is the most it moves.';
    reasons.push(
      late < 0
        ? `He got up at ${clock12(morning)}, ${dur(-late)} before his usual ${clock12(usualWake)}, so it starts ${ownMove ? 'a further ' : ''}${dur(moved)} earlier${ownMove ? '' : ' than usual'}.${most}`
        : `He got up at ${clock12(morning)}, ${dur(late)} after his usual ${clock12(usualWake)}, so it starts ${dur(moved)} later ${ownMove ? 'than that' : 'than usual'} and is shorter.${most}`
    );
  }
  if (floored) reasons.push(`It is kept to at least ${dur(TUNING.napMinMin)}.`);
  reasons.push(`In bed by ${clock12(inBed)}: he usually takes about ${dur(settle)} to fall asleep.`);
  if (!ownMove) reasons.push(own.note);
  reasons.push(
    'From studies of toddlers: longer and later naps go with later, shorter nights, while total sleep stays about the same.'
  );

  return { inBed, asleepBy, upBy, reasons: reasons.map(tidy) };
}

// --- Tonight's bedtime ------------------------------------------------------------------

export type BedtimePlan = {
  date: DateKey;
  /** the recommended time to be asleep, and the window around it */
  asleepBy: number;
  windowStart: number;
  windowEnd: number;
  inBedBy: number;
  routineAt: number;
  remindAt: number;
  reasons: string[];
  assumptions: string[];
  learned: Learned;
};

export function planBedtime(input: EngineInput, onDate?: DateKey): BedtimePlan {
  const h = new History(input);
  const tz = h.tz;
  const st = input.settings;
  const date = onDate ?? h.today();
  const sched = h.schedule(date);
  const learned = learn(h, date);
  const facts = h.facts(date);
  const nowMin = minutesOf(date, input.now, tz);
  const reasons: string[] = [];
  const assumptions: string[] = [];

  const history =
    learned.nights === 0
      ? 'your starting point in Settings; it learns as you log'
      : `learned from ${learned.nights} ${learned.nights === 1 ? 'night' : 'nights'}, recent ones counting most`;
  reasons.push(`His usual bedtime is ${clock12(learned.bedtime)} (${history}).`);

  let bed = learned.bedtime;

  // On a home day he is expected to have the suggested nap, unless the day sets its own times.
  const own = h.days.get(date)?.override ?? {};
  const suggested = own.nap_start && own.nap_end ? null : suggestNap(h, date, learned);
  // Once the suggested nap is well past with nothing logged, the fallback nap (12:30 to 3) is taken instead.
  const lapsed = suggested !== null && !facts.nap && nowMin >= suggested.upBy + TUNING.napGraceMin;
  const napSched = lapsed
    ? { ...sched, napStart: ASSUME.napStart, napEnd: ASSUME.napEnd }
    : suggested
      ? { ...sched, napStart: suggested.asleepBy, napEnd: suggested.upBy }
      : sched;
  const scn = napScenario(facts, napSched, learned.napLen, nowMin);
  if (scn.note) assumptions.push(scn.note);
  const nap = napEffect(scn, learned);
  bed += nap.minutes;
  reasons.push(...nap.reasons);

  const dst = dstBedtimeShift(date, tz);
  bed += dst.minutes;
  reasons.push(...dst.reasons);

  // Enough night before tomorrow's must-be-up.
  const band = sleepBand(input.birth_at, input.now, tz);
  const daySleep = scn.nap ? scn.nap.len + scn.catnaps.reduce((s, c) => s + c.len, 0) : facts.daySleep;
  const nightNeed = Math.max(learned.night, band.minH * 60 - daySleep);
  const tomorrow = h.schedule(addDays(date, 1));
  let ceiling: number | null = null;
  if (tomorrow.mustBeUp !== null) {
    const byNight = tomorrow.mustBeUp + DAY_MIN - nightNeed;
    if (bed > byNight) {
      bed = byNight;
      reasons.push(
        `Brought to ${clock12(byNight)} so he gets ${dur(nightNeed)} of night sleep before the ${clock12(tomorrow.mustBeUp)} must-be-up.`
      );
    }
    ceiling = byNight;
  }
  if (sched.latestBedtime !== null) {
    if (bed > sched.latestBedtime) {
      bed = sched.latestBedtime;
      reasons.push(`Capped at the latest bedtime, ${clock12(sched.latestBedtime)}.`);
    }
    ceiling = ceiling === null ? sched.latestBedtime : Math.min(ceiling, sched.latestBedtime);
  }

  // The routine and settling must not run into a time he has to stay awake.
  const settle = Math.round(learned.settle);
  const lead = st.routine_min + settle;
  for (const w of [...sched.noSleep].sort((a, b) => a.start - b.start)) {
    if (w.end > bed - lead && w.start < bed + 12 * 60) {
      const moved = w.end + lead;
      if (moved <= bed) continue;
      const label = w.label ? `${w.label}, ` : '';
      reasons.push(
        `Moved ${dur(moved - bed)} later to clear the no-sleep window (${label}${clock12(w.start)} to ${clock12(w.end)}).`
      );
      if (ceiling !== null && moved > ceiling) {
        reasons.push(`That is past ${clock12(ceiling)}, but no earlier time fits around the window.`);
      }
      bed = moved;
    }
  }

  bed = Math.round(bed);
  const half = Math.round(
    Math.min(TUNING.windowMaxMin, Math.max(TUNING.windowMinMin, learned.bedtimeSpread))
  );
  const windowStart = bed - half;
  const windowEnd = ceiling !== null && bed <= ceiling ? Math.min(bed + half, ceiling) : bed + half;

  const inBed = bed - settle;
  const routine = inBed - st.routine_min;
  reasons.push(
    `Start the routine at ${clock12(routine)}: ${dur(st.routine_min)} of routine, then he usually takes about ${dur(settle)} to fall asleep.`
  );

  return {
    date,
    asleepBy: atMinutes(date, bed, tz),
    windowStart: atMinutes(date, windowStart, tz),
    windowEnd: atMinutes(date, windowEnd, tz),
    inBedBy: atMinutes(date, inBed, tz),
    routineAt: atMinutes(date, routine, tz),
    remindAt: atMinutes(date, routine - st.reminder_lead_min, tz),
    reasons: reasons.map(tidy),
    assumptions: assumptions.map(tidy),
    learned
  };
}

// --- Tomorrow morning ----------------------------------------------------------------------

export type WakePlan = {
  /** the morning's date */
  date: DateKey;
  wakeAt: number;
  windowStart: number;
  windowEnd: number;
  enoughAt: number;
  mustBeUpAt: number | null;
  reasons: string[];
};

/** For a night in progress: when to wake him if he is still asleep. */
export function planWake(input: EngineInput, night: SleepLike): WakePlan {
  const h = new History(input);
  const tz = h.tz;
  const nightDate = dayOf(night, tz);
  const morning = addDays(nightDate, 1);
  const learned = learn(h, morning);
  const reasons: string[] = [];

  const asleepAt = night.asleep_at ? toMs(night.asleep_at) : h.assumedAsleep(night)!;
  const asleepMin = minutesOf(morning, asleepAt, tz);
  const band = sleepBand(input.birth_at, input.now, tz);
  // The day before this night: what he slept, or the daycare nap it assumed.
  const day = napScenario(h.facts(nightDate), h.schedule(nightDate), learned.napLen, Infinity);
  const daySleep = (day.nap?.len ?? 0) + day.catnaps.reduce((s, c) => s + c.len, 0);
  const need = Math.max(learned.night, band.minH * 60 - daySleep);
  const awake = wakingMinutes(night, input.now);
  const enough = asleepMin + need + awake;

  reasons.push(
    `${night.asleep_at ? 'Asleep' : 'Not marked asleep, so taken as asleep'} at ${clock12(asleepMin)}. His usual night is ${dur(need)}${
      awake >= 1 ? `, plus ${dur(awake)} awake in the night` : ''
    }: enough by ${clock12(enough)}.`
  );

  const floor = Math.round(learned.wake + dstWakeShift(morning, tz));
  let wake = enough;
  if (floor > wake) {
    wake = floor;
    reasons.push(`Not before his usual wake time, ${clock12(floor)}, to keep his body clock steady.`);
  }

  const mustBeUp = h.schedule(morning).mustBeUp;
  if (mustBeUp !== null) {
    if (wake > mustBeUp) {
      wake = mustBeUp;
      const short = enough - mustBeUp;
      reasons.push(
        `Must be up by ${clock12(mustBeUp)}${
          short >= 5 ? `, so he will be ${dur(short)} short of his usual night` : ''
        }.`
      );
    } else {
      reasons.push(`Must be up by ${clock12(mustBeUp)}.`);
    }
  }

  wake = Math.round(wake);
  const windowEnd = mustBeUp !== null ? Math.min(wake + TUNING.wakeWindowMin, mustBeUp) : wake + TUNING.wakeWindowMin;
  return {
    date: morning,
    wakeAt: atMinutes(morning, wake, tz),
    windowStart: atMinutes(morning, wake - TUNING.wakeWindowMin, tz),
    windowEnd: atMinutes(morning, Math.max(wake, windowEnd), tz),
    enoughAt: atMinutes(morning, enough, tz),
    mustBeUpAt: mustBeUp !== null ? atMinutes(morning, mustBeUp, tz) : null,
    reasons: reasons.map(tidy)
  };
}

// --- Where he is now ---------------------------------------------------------------------

export type Phase = 'awake' | 'in_bed' | 'asleep' | 'waking';

/** In bed until he is marked asleep, or until the time he is taken to be asleep (History.assumedAsleep) has come. */
export function phaseOf(s: SleepLike | null, assumedAsleep: number | null = null, now = 0): Phase {
  if (!s) return 'awake';
  if (!s.asleep_at && (assumedAsleep === null || now < assumedAsleep)) return 'in_bed';
  return openWaking(s) ? 'waking' : 'asleep';
}

/**
 * The kind a new sleep most likely is: night from two hours before his usual
 * bedtime until 5 a.m., otherwise a nap if he is put down or it falls near the
 * nap window, otherwise a catnap (the car, the stroller).
 */
export function guessKind(
  input: EngineInput,
  how: 'bed' | 'asleep',
  at: number = input.now
): SleepKind {
  const tz = input.settings.time_zone;
  const date = dateKey(at, tz);
  const min = minutesOf(date, at, tz);
  const nightFrom = Math.min(parseClock(input.settings.usual_bedtime), 21 * 60) - 120;
  if (min >= nightFrom || min < 5 * 60) return 'night';
  if (how === 'bed') return 'nap';
  const sched = scheduleFor(date, input.settings, dayIndex(input.days));
  if (sched.napStart !== null && sched.napEnd !== null && min >= sched.napStart - 90 && min <= sched.napEnd) {
    return 'nap';
  }
  return 'catnap';
}

// --- Reminders ------------------------------------------------------------------------------

export type ReminderKind =
  | 'bedtime'
  | 'wake'
  | 'bath'
  | 'log_wake'
  | 'log_nap'
  | 'log_bed'
  | 'baby_feed'
  | 'baby_nap'
  | 'baby_tummy'
  | 'screen_check';

/**
 * When to nudge a parent to check what the app assumed, in minutes from
 * midnight: half an hour after each assumed time (8 a.m. up, the nap's end at
 * 3 p.m., asleep by 8:30 p.m.).
 */
export const LOG_NUDGE = { wake: ASSUME.wake + 30, nap: ASSUME.napEnd + 30, bed: ASSUME.bed + 30 };

/** Nudges are planned this many days ahead, so they still come on days the app is never opened. */
export const LOG_NUDGE_DAYS = 7;

export type PlannedReminder = {
  kind: ReminderKind;
  date: DateKey;
  /** null cancels any reminder already planned for this date */
  sendAt: number | null;
  title: string;
  body: string;
};

/** What the reminder server should send, as the phone sees it now. */
export function plannedReminders(input: EngineInput, name: string): PlannedReminder[] {
  const h = new History(input);
  const tz = h.tz;
  const cur = h.current();
  const out: PlannedReminder[] = [];
  const today = h.today();

  if (cur && cur.kind === 'night') {
    const plan = planWake(input, cur);
    out.push({
      kind: 'wake',
      date: plan.date,
      sendAt: plan.wakeAt,
      title: `Time to wake ${name}`,
      body: tidy(
        plan.mustBeUpAt !== null
          ? `He has had his night, and must be up by ${clockAt(plan.mustBeUpAt, tz)}.`
          : 'He has had his night. Waking him now keeps his day on track.'
      )
    });
    out.push({ kind: 'bedtime', date: dayOf(cur, tz), sendAt: null, title: '', body: '' });
    return [...out, ...logNudges(h, name)];
  }

  // Awake, or napping: plan tonight, and cancel a morning reminder he no longer needs.
  const plan = planBedtime(input, today);
  out.push({
    kind: 'bedtime',
    date: plan.date,
    sendAt: plan.remindAt,
    title: `Bedtime routine in ${dur(input.settings.reminder_lead_min)}`,
    body: tidy(`Start ${name}'s routine at ${clockAt(plan.routineAt, tz)}. Asleep by ${clockAt(plan.asleepBy, tz)}.`)
  });
  out.push({ kind: 'wake', date: today, sendAt: null, title: '', body: '' });

  // On a day a bath is due, at the time set in Settings; cancelled once one is logged.
  const bath = bathStatus(input, today);
  const remindAt = input.settings.bath_remind_at;
  out.push({
    kind: 'bath',
    date: today,
    sendAt: remindAt && bath.due ? atMinutes(today, parseClock(remindAt), tz) : null,
    title: `Bath day for ${name}`,
    body: bath.line
  });
  // Last, so a database that does not know these kinds yet still takes the others.
  return [...out, ...logNudges(h, name)];
}

/**
 * Nudges to check what the app assumed, for each of the next seven days by the
 * calendar, so they keep coming even if nobody opens the app: the wake-up at
 * 8:30 a.m., the home-day nap at 3:30 p.m. (never on daycare days) and bedtime
 * at 9 p.m. Each is cancelled once what it asks for is in: last night marked up
 * for the day; a nap logged (a running one counts) or the day marked no nap;
 * tonight's night logged (put to bed or asleep).
 */
function logNudges(h: History, name: string): PlannedReminder[] {
  const tz = h.tz;
  const first = dateKey(h.input.now, tz);
  const out: PlannedReminder[] = [];
  for (let i = 0; i < LOG_NUDGE_DAYS; i++) {
    const date = addDays(first, i);
    const up = (h.byDay.get(addDays(date, -1)) ?? []).some(
      (s) => s.kind === 'night' && s.woke_at !== null && dateKey(s.woke_at, tz) === date
    );
    out.push({
      kind: 'log_wake',
      date,
      sendAt: up ? null : atMinutes(date, LOG_NUDGE.wake, tz),
      title: `Was ${name} up at ${clock12(ASSUME.wake)}?`,
      body: tidy(`That is what the app assumes. Tap to put in when he really got up.`)
    });

    const sched = h.schedule(date);
    const napped = (h.byDay.get(date) ?? []).some((s) => s.kind === 'nap');
    out.push({
      kind: 'log_nap',
      date,
      sendAt: napped || sched.noNap || sched.daycare ? null : atMinutes(date, LOG_NUDGE.nap, tz),
      title: `Did ${name} nap ${clock12(ASSUME.napStart)} to ${clock12(ASSUME.napEnd)}?`,
      body: 'That is what the app assumes. Tap to put in the real nap, or that he skipped it.'
    });

    const inBed = (h.byDay.get(date) ?? []).some((s) => s.kind === 'night');
    out.push({
      kind: 'log_bed',
      date,
      sendAt: inBed ? null : atMinutes(date, LOG_NUDGE.bed, tz),
      title: `Was ${name} asleep by ${clock12(ASSUME.bed)}?`,
      body: 'That is what the app assumes. Tap to put in when he went down.'
    });
  }
  return out;
}

// --- History views ----------------------------------------------------------------------------

/** `assumed` when he was not marked asleep, or a nap was not marked over, and the app took the usual time. */
export type ChartSegment = { start: number; end: number; kind: SleepKind | 'in_bed'; assumed?: true };
export type ChartRow = { date: DateKey; off: OffTag | null; overridden: boolean; segments: ChartSegment[] };

/** Midnight-to-midnight rows, as a paediatric sleep diary draws them. */
export function chartRows(input: EngineInput, lastDate: DateKey, count: number): ChartRow[] {
  const h = new History(input);
  const tz = h.tz;
  const rows: ChartRow[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = addDays(lastDate, -i);
    const dayStart = atMinutes(date, 0, tz);
    const dayEnd = atMinutes(date, DAY_MIN, tz);
    const toRowMin = (at: number) => Math.min(DAY_MIN, Math.max(0, minutesOf(date, at, tz)));
    const segments: ChartSegment[] = [];
    const add = (from: number, to: number, kind: ChartSegment['kind'], assumed = false) => {
      const a = Math.max(from, dayStart);
      const b = Math.min(to, dayEnd);
      if (b > a) segments.push({ start: toRowMin(a), end: toRowMin(b), kind, ...(assumed ? { assumed: true } : {}) });
    };
    for (const s of h.sleeps) {
      const assumedEnd = s.woke_at ? null : h.assumedWoke(s);
      const end = s.woke_at ? toMs(s.woke_at) : (assumedEnd ?? input.now);
      const asleep = s.asleep_at ? toMs(s.asleep_at) : h.assumedAsleep(s);
      if (s.in_bed_at) add(toMs(s.in_bed_at), Math.min(asleep ?? end, end), 'in_bed');
      if (asleep === null || asleep >= end) continue;
      const assumed = !s.asleep_at || assumedEnd !== null;
      // Asleep, with the night wakings cut out.
      let from = asleep;
      const wakings = [...(s.wakings ?? [])].sort((a, b) => toMs(a.start) - toMs(b.start));
      for (const w of wakings) {
        const ws = toMs(w.start);
        add(from, ws, s.kind, assumed);
        from = w.end ? toMs(w.end) : end;
      }
      add(from, end, s.kind, assumed);
    }
    const sched = h.schedule(date);
    rows.push({ date, off: sched.off, overridden: sched.overridden, segments });
  }
  return rows;
}

export type NightStat = {
  date: DateKey;
  off: OffTag | null;
  inBed: number | null;
  asleep: number | null;
  /** minutes of the next date */
  up: number | null;
  night: number | null;
  wakings: number;
  wakingMin: number;
  nap: Span | null;
  daySleep: number;
  total: number | null;
  note: string | null;
  /** what he did before that night */
  activities: Activity[];
  /** he was not marked asleep, so `asleep` and `night` are assumed and left out of the averages */
  assumed: boolean;
};

/** One line per date: his day and the night that followed it. */
export function dayStats(input: EngineInput, lastDate: DateKey, count: number): NightStat[] {
  const h = new History(input);
  const out: NightStat[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = addDays(lastDate, -i);
    const f = h.facts(date);
    const n = f.night;
    let asleep = n?.asleep ?? null;
    let night = n?.net ?? null;
    const taken = n && asleep === null ? h.assumedAsleep(n.sleep) : null;
    const assumedAt = taken !== null && taken <= input.now ? taken : null;
    if (n && assumedAt !== null) {
      asleep = minutesOf(date, assumedAt, h.tz);
      if (n.end !== null) night = Math.max(0, n.end - asleep - n.wakingMin);
    }
    out.push({
      date,
      off: h.days.get(date)?.off_tag ?? null,
      inBed: n?.inBed ?? null,
      asleep,
      up: n?.end != null ? n.end - DAY_MIN : null,
      night,
      wakings: n?.wakings ?? 0,
      wakingMin: n?.wakingMin ?? 0,
      nap: f.nap,
      daySleep: f.daySleep,
      total: night !== null ? night + f.daySleep : null,
      note: h.days.get(date)?.note ?? null,
      activities: n?.sleep.activities ?? [],
      assumed: assumedAt !== null
    });
  }
  return out;
}

export type Averages = {
  days: number;
  bedtime: number | null;
  up: number | null;
  night: number | null;
  nap: number | null;
  total: number | null;
  wakings: number;
  offDays: number;
};

export function averages(stats: NightStat[]): Averages {
  const usable = stats.filter((s) => !s.off);
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const nights = usable.filter((s) => s.night !== null && !s.assumed);
  return {
    days: nights.length,
    bedtime: avg(nights.map((s) => s.asleep)),
    up: avg(nights.map((s) => s.up)),
    night: avg(nights.map((s) => s.night)),
    nap: avg(usable.filter((s) => s.nap && !s.nap.open && !s.nap.assumed).map((s) => s.daySleep)),
    total: avg(nights.map((s) => s.total)),
    wakings: nights.reduce((sum, s) => sum + s.wakings, 0),
    offDays: stats.length - usable.length
  };
}

/** The written weekly summary: the last seven full days against the seven before. */
export function weeklySummary(input: EngineInput): { lines: string[]; current: Averages; previous: Averages } {
  const h = new History(input);
  const yesterday = addDays(h.today(), -1);
  const current = averages(dayStats(input, yesterday, 7));
  const previous = averages(dayStats(input, addDays(yesterday, -7), 7));
  const band = sleepBand(input.birth_at, input.now, h.tz);
  const lines: string[] = [];

  if (current.days < 3) {
    lines.push(
      `Not enough logged yet for a weekly summary: ${current.days} of the last 7 nights are complete. It appears once 3 are.`
    );
    return { lines, current, previous };
  }

  const compare = (now: number | null, then: number | null, later: string, earlier: string) => {
    if (now === null || then === null || previous.days < 3) return '';
    const d = Math.round(now - then);
    if (Math.abs(d) < 5) return ', about the same as the week before';
    return `, ${dur(Math.abs(d))} ${d > 0 ? later : earlier} than the week before`;
  };

  if (current.bedtime !== null) {
    lines.push(
      `Asleep at ${clock12(current.bedtime)} on average${compare(current.bedtime, previous.bedtime, 'later', 'earlier')}.`
    );
  }
  if (current.up !== null) {
    lines.push(`Up for the day at ${clock12(current.up)} on average${compare(current.up, previous.up, 'later', 'earlier')}.`);
  }
  if (current.night !== null) {
    const parts = [`Night sleep ${dur(current.night)}`];
    if (current.nap !== null) parts.push(`day sleep ${dur(current.nap)}`);
    let line = parts.join(', ');
    if (current.total !== null) {
      const hours = current.total / 60;
      const where =
        hours < band.minH ? 'below' : hours > band.maxH ? 'above' : 'within';
      line += `: ${dur(current.total)} a day in all, ${where} the ${band.minH} to ${band.maxH} hours advised for ${band.label}`;
      if (band.assumed) line += ' (add his birth date in Settings to be sure of the age band)';
    }
    lines.push(`${line}.`);
  }
  lines.push(
    current.wakings === 0
      ? 'No night wakings logged.'
      : `Woke in the night ${current.wakings} ${current.wakings === 1 ? 'time' : 'times'} over ${current.days} nights${
          previous.days >= 3 ? ` (${previous.wakings} the week before)` : ''
        }.`
  );
  if (current.offDays) {
    lines.push(`${current.offDays} unusual ${current.offDays === 1 ? 'day is' : 'days are'} left out of these averages.`);
  }
  return { lines: lines.map(tidy), current, previous };
}

// --- What he did before sleep ---------------------------------------------------------------------

export type Comparison = { with: number | null; without: number | null };

/** One comparison of his sleeps: those with something against those without it. */
export type SleepEffect = {
  key: string;
  label: string;
  kind: 'night' | 'nap';
  withCount: number;
  withoutCount: number;
  /** minutes from going into bed to falling asleep */
  settle: Comparison;
  /** night wakings per night (nights only) */
  wakings: Comparison;
  /** minutes asleep, wakings taken out */
  length: Comparison;
  /** at least MIN_EACH sleeps with the activity and MIN_EACH without */
  enough: boolean;
  line: string;
};

export type ActivityEffect = SleepEffect & { activity: Activity };

export const ACTIVITY_MIN_EACH = 3;

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Minutes from going into bed to falling asleep, if both were logged and it is believable. */
export function settleOf(s: SleepLike): number | null {
  if (!s.in_bed_at || !s.asleep_at) return null;
  const min = (toMs(s.asleep_at) - toMs(s.in_bed_at)) / MINUTE;
  return min >= 0 && min <= 120 ? min : null;
}

function measureGroup(group: SleepLike[], kind: 'night' | 'nap') {
  return {
    settle: mean(group.map(settleOf).filter((x): x is number => x !== null)),
    wakings: kind === 'night' ? mean(group.map((s) => (s.wakings ?? []).length)) : null,
    length: mean(group.map((s) => netSleepMinutes(s, toMs(s.woke_at!))))
  };
}

/**
 * The sleeps in `pool` for which `has` holds, against the rest of the pool;
 * null when none has it. Every sleep in the pool must have ended.
 */
export function compareSleeps(
  pool: SleepLike[],
  has: (s: SleepLike) => boolean,
  kind: 'night' | 'nap',
  key: string,
  label: string
): SleepEffect | null {
  const withIt = pool.filter(has);
  if (!withIt.length) return null;
  const without = pool.filter((s) => !has(s));
  const a = measureGroup(withIt, kind);
  const b = measureGroup(without, kind);
  const effect: SleepEffect = {
    key,
    label,
    kind,
    withCount: withIt.length,
    withoutCount: without.length,
    settle: { with: a.settle, without: b.settle },
    wakings: { with: a.wakings, without: b.wakings },
    length: { with: a.length, without: b.length },
    enough: withIt.length >= ACTIVITY_MIN_EACH && without.length >= ACTIVITY_MIN_EACH,
    line: ''
  };
  effect.line = describeEffect(effect);
  return effect;
}

/**
 * How each activity lines up with his sleep. For each kind of sleep, only the
 * sleeps where at least one activity was recorded are compared, so a night
 * nobody logged anything for does not count as a night "without" books. The
 * last `days` days are used, and unusual days are left out.
 */
export function activityEffects(
  input: EngineInput,
  days = 60
): { nights: number; naps: number; effects: ActivityEffect[] } {
  const h = new History(input);
  const today = h.today();
  const from = addDays(today, -days);
  const effects: ActivityEffect[] = [];
  const counts = { night: 0, nap: 0 };

  for (const kind of ['night', 'nap'] as const) {
    const pool = h.sleeps.filter((s) => {
      if (s.kind !== kind || !s.asleep_at || !s.woke_at || !(s.activities ?? []).length) return false;
      const date = dayOf(s, h.tz);
      return date >= from && date < today && !h.days.get(date)?.off_tag;
    });
    counts[kind] = pool.length;

    for (const activity of ACTIVITIES) {
      const effect = compareSleeps(pool, (s) => s.activities!.includes(activity), kind, activity, ACTIVITY_LABEL[activity]);
      if (effect) effects.push({ ...effect, activity });
    }
  }

  effects.sort((x, y) => Number(y.enough) - Number(x.enough) || y.withCount - x.withCount);
  return { nights: counts.night, naps: counts.nap, effects };
}

function describeEffect(e: SleepEffect): string {
  const noun = e.kind === 'night' ? 'nights' : 'naps';
  const label = e.label;
  if (!e.enough) {
    return `${label}: ${e.withCount} ${e.withCount === 1 ? noun.slice(0, -1) : noun} with it and ${e.withoutCount} without so far. The comparison appears once there are at least ${ACTIVITY_MIN_EACH} of each.`;
  }
  const parts: string[] = [];
  const s = e.settle;
  if (s.with !== null && s.without !== null) {
    const d = s.with - s.without;
    parts.push(
      Math.abs(d) < 3
        ? 'about as quick to fall asleep'
        : d < 0
          ? `fell asleep ${dur(-d)} faster`
          : `took ${dur(d)} longer to fall asleep`
    );
  }
  const w = e.wakings;
  if (w.with !== null && w.without !== null) {
    const d = w.with - w.without;
    parts.push(
      Math.abs(d) < 0.15
        ? 'about as many night wakings'
        : `${Math.abs(d).toFixed(1)} ${d < 0 ? 'fewer' : 'more'} night wakings a night`
    );
  }
  const l = e.length;
  if (l.with !== null && l.without !== null) {
    const d = l.with - l.without;
    parts.push(
      Math.abs(d) < 5 ? 'about the same amount of sleep' : d > 0 ? `slept ${dur(d)} longer` : `slept ${dur(-d)} less`
    );
  }
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `${label} (${e.withCount} ${noun} with it, ${e.withoutCount} without): ${list}.`;
}

// --- Baths ------------------------------------------------------------------------------------------

export type BathEvent = { id: string; at: number; source: 'log' | 'routine' };

export type BathStatus = {
  /** newest first */
  events: BathEvent[];
  last: BathEvent | null;
  daysSince: number | null;
  dueOn: DateKey | null;
  due: boolean;
  line: string;
};

/** A bath logged within this long of a bedtime "bath" activity is the same bath. */
const SAME_BATH_MS = 3 * HOUR;

/** Baths from the tracker, and baths recorded as part of a bedtime routine. */
export function bathEvents(input: EngineInput): BathEvent[] {
  const logged: BathEvent[] = (input.baths ?? [])
    .filter((b) => !b.deleted_at)
    .map((b) => ({ id: b.id, at: toMs(b.at), source: 'log' as const }));
  const routine: BathEvent[] = [];
  for (const s of input.sleeps) {
    if (s.deleted_at || !(s.activities ?? []).includes('bath')) continue;
    const at = startMs(s);
    if (at === null || logged.some((b) => Math.abs(b.at - at) <= SAME_BATH_MS)) continue;
    routine.push({ id: s.id, at, source: 'routine' });
  }
  return [...logged, ...routine].sort((a, b) => b.at - a.at);
}

/** When the last bath was, and whether one is due, by the interval in Settings. */
export function bathStatus(input: EngineInput, today?: DateKey): BathStatus {
  const tz = input.settings.time_zone;
  const day = today ?? new History(input).today();
  const every = input.settings.bath_every_days;
  // The engine's clock moves once a minute, but "Bath done" is stamped to the
  // second: allow a few minutes ahead, so a bath counts the moment it is logged.
  const events = bathEvents(input).filter((e) => e.at <= input.now + 10 * MINUTE);
  const last = events[0] ?? null;
  if (!last) {
    return { events, last, daysSince: null, dueOn: null, due: true, line: 'No bath logged yet.' };
  }
  const lastDay = dateKey(last.at, tz);
  const daysSince = daysBetween(lastDay, day);
  const dueOn = addDays(lastDay, every);
  const overdue = daysBetween(dueOn, day);
  const due = overdue >= 0;

  const when =
    daysSince <= 0
      ? 'Bath today.'
      : daysSince === 1
        ? 'Last bath yesterday.'
        : `Last bath ${weekdayName(lastDay)}, ${daysSince} days ago.`;
  const next = !due
    ? ` Next one due ${daysBetween(day, dueOn) === 1 ? 'tomorrow' : weekdayName(dueOn)}.`
    : overdue === 0
      ? ' Due today.'
      : ` Due since ${overdue === 1 ? 'yesterday' : weekdayName(dueOn)}.`;
  return { events, last, daysSince, dueOn, due, line: when + next };
}

// --- Nap times, as typed on the Nap card --------------------------------------------------------

export type NapEntry =
  | { kind: 'plan' | 'actual'; startAt: number; endAt: number }
  | { kind: 'error'; message: string };

/**
 * Nap times typed on the Nap card. While the nap has not finished they are
 * today's plan (the window tonight's bedtime assumes); once it is over they are
 * what happened: the daycare's report, or what a parent saw at home.
 */
export function napEntry(
  date: DateKey,
  fromMin: number,
  toMin: number,
  now: number,
  timeZone: string
): NapEntry {
  if (toMin <= fromMin) return { kind: 'error', message: 'The nap has to end after it starts.' };
  const startAt = atMinutes(date, fromMin, timeZone);
  const endAt = atMinutes(date, toMin, timeZone);
  return { kind: endAt > now ? 'plan' : 'actual', startAt, endAt };
}

// --- Small helpers the screens share ------------------------------------------------------------

export function minutesSinceMidnight(at: number, timeZone: string): number {
  return minutesOf(dateKey(at, timeZone), at, timeZone);
}
