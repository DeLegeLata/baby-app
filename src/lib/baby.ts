// The baby: when his next nap or bedtime should be, when his next feed is due,
// what his fussy spells line up with, and what needs a parent now.
//
// Sleep follows Huckleberry's approach (SweetSpot): the stretch a baby his age
// can stay awake, shortest after the night and longest before bed, nudged by
// his own good naps. The numbers are Huckleberry's published age guides
// (huckleberrycare.com, read 2026-11-21): 1 month 30-90 min awake, 2 months
// 45 min-1.75 h with 4-5 naps, 5-6 h of day sleep and a late bedtime, 3 months
// 1-2 h, 5-6 months 2-3 h, 10 months 3-3.75 h, 12 months 3.25-4 h.
//
// Feeds count from the START of the last feed, as Huckleberry's "last fed"
// clock and the AAP and La Leche League's "every 2-3 hours" do
// (research/02-newborn-care-guidance.md, section 1a).
//
// Pure functions over plain rows, so the tests can drive the clock.
import { netSleepMinutes, startMs, type ChartRow, type ChartSegment, type SleepLike } from './engine';
import { minutesOn, type HabitLike } from './habits';
import type { Feed, Side } from './model';
import { DAY_MIN, HOUR, MINUTE, addDays, atMinutes, dateKey, daysBetween, minutesOf, toMs, type DateKey } from './time';
import { lmsAt, percentileOf, valueAtZ, zScore } from './growth';

// --- Age ---------------------------------------------------------------------------------

export type AgeNorms = {
  ageDays: number;
  label: string;
  /** shortest and longest normal stretch awake, minutes */
  wake: [number, number];
  naps: [number, number];
  /** goal daytime sleep in hours; null while it still varies (under 2 months) */
  daySleepH: [number, number] | null;
  totalSleepH: number;
  /** the usual bedtime range, minutes past midnight */
  bed: [number, number];
  /** a nap when nothing better is known, minutes */
  napLen: number;
  /** a nap longer than this is worth ending gently, minutes (Huckleberry: about 2 h from 2 months) */
  napCap: number;
  /** a daytime feed gap, start to start, minutes */
  feedGap: [number, number];
  /** a usual bottle, mL */
  bottleMl: [number, number];
};

type Band = Omit<AgeNorms, 'ageDays' | 'feedGap' | 'bottleMl'> & { from: number };

// Bands start at the age in days Huckleberry's guide for that age starts.
const BANDS: Band[] = [
  { from: 0, label: 'newborn', wake: [30, 60], naps: [4, 6], daySleepH: null, totalSleepH: 15.5, bed: [20 * 60 + 30, 23 * 60], napLen: 60, napCap: 180 },
  { from: 28, label: '1 month', wake: [30, 90], naps: [4, 6], daySleepH: null, totalSleepH: 15.5, bed: [20 * 60 + 30, 23 * 60], napLen: 60, napCap: 150 },
  { from: 56, label: '2 months', wake: [45, 105], naps: [4, 5], daySleepH: [5, 6], totalSleepH: 15.5, bed: [20 * 60, 22 * 60], napLen: 75, napCap: 120 },
  { from: 91, label: '3 months', wake: [60, 120], naps: [4, 5], daySleepH: [4, 5], totalSleepH: 15, bed: [19 * 60 + 30, 21 * 60], napLen: 70, napCap: 120 },
  { from: 122, label: '4 months', wake: [75, 150], naps: [3, 4], daySleepH: [3.5, 4.5], totalSleepH: 14.5, bed: [19 * 60, 20 * 60 + 30], napLen: 70, napCap: 120 },
  { from: 152, label: '5 months', wake: [120, 180], naps: [3, 4], daySleepH: [2.5, 3.5], totalSleepH: 14.5, bed: [19 * 60, 20 * 60], napLen: 60, napCap: 120 },
  { from: 183, label: '6 months', wake: [120, 180], naps: [3, 3], daySleepH: [2.5, 3.5], totalSleepH: 14, bed: [18 * 60 + 45, 20 * 60], napLen: 60, napCap: 120 },
  { from: 213, label: '7 months', wake: [135, 195], naps: [2, 3], daySleepH: [2.5, 3.5], totalSleepH: 14, bed: [18 * 60 + 45, 20 * 60], napLen: 75, napCap: 120 },
  { from: 244, label: '8 months', wake: [150, 210], naps: [2, 3], daySleepH: [2, 3], totalSleepH: 14, bed: [18 * 60 + 45, 20 * 60], napLen: 75, napCap: 120 },
  { from: 304, label: '10 months', wake: [180, 225], naps: [2, 2], daySleepH: [2, 3], totalSleepH: 13.5, bed: [18 * 60 + 30, 19 * 60 + 45], napLen: 75, napCap: 120 },
  { from: 365, label: '12 months', wake: [195, 240], naps: [2, 2], daySleepH: [2, 3], totalSleepH: 13.25, bed: [18 * 60 + 45, 20 * 60], napLen: 75, napCap: 120 }
];

export function ageDays(birth_at: string | null, now: number): number | null {
  if (!birth_at) return null;
  return Math.max(0, Math.floor((now - toMs(birth_at)) / (DAY_MIN * MINUTE)));
}

/**
 * What is normal at his age. The awake stretch moves smoothly from one age
 * band to the next rather than jumping on the day a month turns.
 */
export function ageNorms(days: number | null): AgeNorms {
  const d = days ?? 60;
  let i = BANDS.length - 1;
  while (i > 0 && BANDS[i].from > d) i--;
  const band = BANDS[i];
  const next = BANDS[i + 1];
  let wake = band.wake;
  if (next) {
    const f = (d - band.from) / (next.from - band.from);
    wake = [band.wake[0] + (next.wake[0] - band.wake[0]) * f, band.wake[1] + (next.wake[1] - band.wake[1]) * f];
  }
  const feedGap: [number, number] = d < 28 ? [120, 180] : d < 91 ? [150, 210] : d < 183 ? [180, 240] : [180, 270];
  const bottleMl: [number, number] = d < 28 ? [60, 90] : d < 56 ? [90, 120] : d < 122 ? [120, 150] : d < 183 ? [120, 180] : [180, 240];
  const { from: _from, ...rest } = band;
  // Said as his age ("7 weeks"), not the band's ("1 month"), so it reads as being about him.
  return { ...rest, label: days === null ? rest.label : ageLabelOf(d), ageDays: d, wake: [Math.round(wake[0]), Math.round(wake[1])], feedGap, bottleMl };
}

/** "7 weeks", "3 months" */
export function ageLabelOf(days: number | null): string {
  if (days === null) return 'age not set';
  if (days < 14) return `${days} days`;
  if (days < 91) return `${Math.floor(days / 7)} weeks`;
  return `${Math.floor(days / 30.44)} months`;
}

// --- Where he is now ------------------------------------------------------------------------

export type BabyInput = {
  /** his sleeps only */
  sleeps: SleepLike[];
  feeds: FeedLike[];
  /** fussy-spell taps */
  fussy: { start_at: string; deleted_at: string | null }[];
  birth_at: string | null;
  timeZone: string;
  now: number;
};

export type FeedLike = Pick<
  Feed,
  | 'id'
  | 'method'
  | 'start_at'
  | 'end_at'
  | 'left_sec'
  | 'right_sec'
  | 'side'
  | 'side_since'
  | 'last_side'
  | 'bottle_ml'
  | 'milk'
  | 'deleted_at'
>;

/** A sleep left running longer than this is taken as forgotten, not as still going. */
const STALE_OPEN_H = { night: 16, nap: 5 };

function liveSleeps(sleeps: SleepLike[]): SleepLike[] {
  return sleeps.filter((s) => !s.deleted_at && startMs(s) !== null).sort((a, b) => startMs(a)! - startMs(b)!);
}

const isNight = (s: SleepLike) => s.kind === 'night';

/** How far ahead of the app's clock a logged time may be and still count as "now". */
export const CLOCK_SLACK = 2 * MINUTE;

/**
 * The clock his cards run on. The app's clock only moves once a minute, so a tap
 * made at 6:36:09 is seconds ahead of it (and the other phone's clock can be a
 * little ahead too). Left alone, a nap just ended would not count yet and he would
 * read as up since the nap before. So the clock steps forward to the newest thing
 * logged, when that is no more than two minutes ahead.
 */
export function babyClock(
  clock: number,
  sleeps: SleepLike[],
  feeds: FeedLike[],
  fussy: { start_at: string; deleted_at: string | null }[]
): number {
  let latest = clock;
  const see = (stamp: string | null | undefined) => {
    if (!stamp) return;
    const t = toMs(stamp);
    if (t > latest && t <= clock + CLOCK_SLACK) latest = t;
  };
  for (const s of sleeps) {
    if (s.deleted_at) continue;
    see(s.in_bed_at);
    see(s.asleep_at);
    see(s.woke_at);
    for (const w of s.wakings ?? []) {
      see(w.start);
      see(w.end);
    }
  }
  for (const f of feeds) {
    if (f.deleted_at) continue;
    see(f.start_at);
    see(f.end_at);
    see(f.side_since);
  }
  for (const h of fussy) if (!h.deleted_at) see(h.start_at);
  return latest;
}

export type BabyNow =
  | { state: 'unknown' }
  | { state: 'awake'; since: number }
  | { state: 'settling'; sleep: SleepLike; since: number }
  | { state: 'asleep'; sleep: SleepLike; since: number }
  | { state: 'waking'; sleep: SleepLike; since: number };

/** The open sleep, unless it has run so long it was surely forgotten. */
export function openSleep(input: BabyInput): SleepLike | null {
  const open = liveSleeps(input.sleeps).filter((s) => !s.woke_at);
  const last = open.at(-1);
  if (!last) return null;
  const limit = (isNight(last) ? STALE_OPEN_H.night : STALE_OPEN_H.nap) * HOUR;
  return input.now - startMs(last)! <= limit ? last : null;
}

/** Open sleeps that ran past believable: each wants its real wake time. */
export function forgotten(input: BabyInput): SleepLike[] {
  const open = openSleep(input);
  return liveSleeps(input.sleeps).filter(
    (s) => !s.woke_at && s !== open && input.now - startMs(s)! < 3 * DAY_MIN * MINUTE
  );
}

export function babyNow(input: BabyInput): BabyNow {
  const open = openSleep(input);
  if (open) {
    const waking = open.wakings?.find((w) => !w.end);
    if (waking) return { state: 'waking', sleep: open, since: toMs(waking.start) };
    if (!open.asleep_at) return { state: 'settling', sleep: open, since: toMs(open.in_bed_at!) };
    return { state: 'asleep', sleep: open, since: toMs(open.asleep_at) };
  }
  const ends = liveSleeps(input.sleeps)
    .map((s) => (s.woke_at ? toMs(s.woke_at) : null))
    .filter((t): t is number => t !== null && t <= input.now);
  if (!ends.length) return { state: 'unknown' };
  const since = Math.max(...ends);
  // Nothing logged for more than a day: too long ago to say anything about now.
  if (input.now - since > GUESS.fillMaxH * HOUR) return { state: 'unknown' };
  return { state: 'awake', since };
}

// --- Guesses: what probably happened when nothing was logged ---------------------------------
//
// Busy parents miss taps. Rather than "up 16 hours", the app fills the gaps the
// way the toddler's side does: open sleeps end at his usual times, long stretches
// awake get the naps his windows call for, and an evening with no bedtime gets a
// night. Every guess carries `guess`, shows paler as "(assumed)", and is kept out
// of the learning (his windows, usual nap and usual wake-up use real logs only).

export const GUESS = {
  /** an awake stretch this much past his longest normal one gets the naps his windows call for */
  awakeGraceMin: 30,
  /** a logged night still open this long after his usual wake-up ends there */
  nightGraceMin: 120,
  /** a nap still open this long past his longest normal nap ends at his usual length */
  napGraceMin: 60,
  /** down this long and never marked asleep: taken as asleep `settleMin` in */
  settleMaxMin: 45,
  settleMin: 15,
  /** a night waking left open: back asleep `afterFeedMin` after the feed in it, else `wakingMin` in */
  wakingMin: 45,
  afterFeedMin: 10,
  wakingGraceMin: 15,
  /** no bedtime logged: a night from his window, once this long past his latest usual bedtime */
  bedGraceMin: 30,
  /** a nursing side left running this long counts as stopped `sideMin` in */
  sideMaxMin: 30,
  sideMin: 20,
  /** gaps older than this are left alone */
  fillMaxH: 30
};

/** His usual wake-up until he has three mornings logged in a week. */
export const DEFAULT_WAKE_MIN = 7 * 60;
/** A night waking this close before his usual wake-up, never closed, is taken as the start of his day. */
const MORNING_WAKING_MIN = 90;

/** Which parts of a sleep the app filled in. `made`: the whole sleep. */
export type Guess = { made?: boolean; asleep?: boolean; end?: boolean; wakings?: boolean };
export type BabySleep = SleepLike & { guess?: Guess };
export type BabyFeed = FeedLike & { guess?: boolean };

export const isGuess = (s: SleepLike) => Boolean((s as BabySleep).guess);
const realSleeps = (sleeps: SleepLike[]) => liveSleeps(sleeps).filter((s) => !isGuess(s));
const iso = (ms: number) => new Date(ms).toISOString();

/** His usual "up for the day", minutes past midnight: the median of the last week's logged mornings. */
export function usualWake(input: BabyInput): number {
  const tz = input.timeZone;
  const from = input.now - 7 * DAY_MIN * MINUTE;
  const mins = realSleeps(input.sleeps)
    .filter((s) => isNight(s) && s.woke_at && toMs(s.woke_at) >= from && toMs(s.woke_at) <= input.now)
    .map((s) => minutesOf(dateKey(toMs(s.woke_at!), tz), toMs(s.woke_at!), tz))
    .filter((m) => m >= 4 * 60 && m <= 11 * 60);
  if (mins.length < 3) return DEFAULT_WAKE_MIN;
  return clamp(Math.round(median(mins)! / 5) * 5, 5 * 60 + 30, 9 * 60);
}

/** The morning a night belongs to, at his usual wake-up. */
function morningAfter(start: number, wakeMin: number, tz: string): number {
  const at = atMinutes(addDays(eveningOf(start, tz), 1), wakeMin, tz);
  return at > start ? at : start + 8 * HOUR;
}

/** A nursing side left running, or a paused feed never ended: taken as over. */
export function guessFeeds(feeds: FeedLike[], now: number): BabyFeed[] {
  return feeds.map((f) => {
    if (f.deleted_at || f.method !== 'breast' || f.end_at) return f;
    if (f.side && f.side_since) {
      const since = toMs(f.side_since);
      if (now - since <= GUESS.sideMaxMin * MINUTE) return f;
      const add = GUESS.sideMin * 60;
      return {
        ...f,
        left_sec: (f.left_sec ?? 0) + (f.side === 'left' ? add : 0),
        right_sec: (f.right_sec ?? 0) + (f.side === 'right' ? add : 0),
        side: null,
        side_since: null,
        end_at: iso(since + GUESS.sideMin * MINUTE),
        guess: true
      };
    }
    // Paused and left: it ended about when the nursing did.
    const end = toMs(f.start_at) + ((f.left_sec ?? 0) + (f.right_sec ?? 0)) * 1000;
    if (now - end <= GUESS.sideMaxMin * MINUTE) return f;
    return { ...f, end_at: iso(end), guess: true };
  });
}

function feedEnd(f: FeedLike, now: number): number {
  if (f.end_at) return toMs(f.end_at);
  const s = nursingSeconds(f, now);
  return toMs(f.start_at) + (s.left + s.right) * 1000;
}

/**
 * His sleeps with the gaps filled in. `input.feeds` should already be through
 * guessFeeds, so a night waking can end after the feed in it.
 */
export function guessSleeps(input: BabyInput): BabySleep[] {
  const tz = input.timeZone;
  const now = input.now;
  const norms = ageNorms(ageDays(input.birth_at, now));
  const wakeMin = usualWake(input);
  const typical = Math.min(usualNap(input, norms) ?? norms.napLen, norms.napCap);
  const real = realSleeps(input.sleeps);
  const feeds = liveFeeds(input.feeds);
  const out: BabySleep[] = [];

  for (let i = 0; i < real.length; i++) {
    const s = real[i];
    const nextStart = i + 1 < real.length ? startMs(real[i + 1])! : null;
    const start = startMs(s)!;
    const g: Guess = {};
    const e: BabySleep = { ...s, wakings: [...(s.wakings ?? [])] };

    // Down, and never marked asleep.
    if (!s.asleep_at && s.in_bed_at && (s.woke_at || nextStart !== null || now - start > GUESS.settleMaxMin * MINUTE)) {
      const at = start + GUESS.settleMin * MINUTE;
      e.asleep_at = iso(s.woke_at ? Math.min(at, toMs(s.woke_at)) : at);
      g.asleep = true;
    }

    // A night waking nobody closed. One within the last 90 minutes before his
    // usual wake-up is left for the night's end below: he was most likely up.
    const wakeAt = isNight(s) ? morningAfter(start, wakeMin, tz) : null;
    const isMorning = (ws: number) => wakeAt !== null && ws >= wakeAt - MORNING_WAKING_MIN * MINUTE;
    if (!s.woke_at) {
      e.wakings = e.wakings.map((w) => {
        if (w.end) return w;
        const ws = toMs(w.start);
        if (isMorning(ws) && nextStart === null) return w;
        const fed = feeds.find((f) => toMs(f.start_at) >= ws - 5 * MINUTE && toMs(f.start_at) < (nextStart ?? now));
        const back = fed ? feedEnd(fed, now) + GUESS.afterFeedMin * MINUTE : ws + GUESS.wakingMin * MINUTE;
        if (nextStart === null && now < back + GUESS.wakingGraceMin * MINUTE) return w;
        g.wakings = true;
        return { ...w, end: iso(Math.max(ws, Math.min(back, nextStart ?? back))) };
      });
    }

    // A sleep nobody ended.
    if (!s.woke_at) {
      const asleep = toMs(e.asleep_at ?? e.in_bed_at!);
      if (wakeAt !== null) {
        const open = e.wakings.find((w) => !w.end);
        // Awake near morning and never back down: up for the day once it is past his
        // usual wake-up (and 45 minutes on from that waking).
        const upEarly = open && isMorning(toMs(open.start)) && now >= Math.max(wakeAt, toMs(open.start) + GUESS.wakingMin * MINUTE);
        if (nextStart !== null || upEarly || now >= wakeAt + GUESS.nightGraceMin * MINUTE) {
          let end = nextStart !== null ? Math.min(wakeAt, nextStart) : wakeAt;
          // Awake in the night and never back down: the night ended when that waking began.
          if (open) {
            end = toMs(open.start);
            e.wakings = e.wakings.filter((w) => w !== open);
          }
          e.woke_at = iso(Math.max(end, asleep));
          g.end = true;
        }
      } else if (nextStart !== null || now - asleep > (norms.napCap + GUESS.napGraceMin) * MINUTE) {
        let end = asleep + typical * MINUTE;
        if (nextStart !== null) end = Math.min(end, nextStart);
        e.woke_at = iso(end);
        g.end = true;
      }
    }
    if (Object.keys(g).length) e.guess = g;
    out.push(e);
  }

  // The stretches he was up for too long: each one between two sleeps (or since the last).
  const ends = out.filter((s) => s.woke_at).map((s) => ({ from: toMs(s.woke_at!), s }));
  const made: BabySleep[] = [];
  for (const { from } of ends) {
    if (from > now || now - from > GUESS.fillMaxH * HOUR) continue;
    const later = out.map((s) => startMs(s)!).filter((t) => t >= from);
    const limit = later.length ? Math.min(...later) : now;
    made.push(...fillGap({ ...input, sleeps: [...out, ...made] }, from, limit, typical, wakeMin));
  }
  return [...out, ...made].sort((a, b) => startMs(a)! - startMs(b)!);
}

function madeSleep(kind: 'nap' | 'night', start: number, end: number | null): BabySleep {
  return {
    id: `guess-${kind}-${start}`,
    kind,
    in_bed_at: null,
    asleep_at: iso(start),
    woke_at: end === null ? null : iso(end),
    wakings: [],
    deleted_at: null,
    place: null,
    guess: { made: true }
  };
}

/** The naps (and a night) his windows call for in a stretch awake from `from` to `limit`. */
function fillGap(input: BabyInput, from: number, limit: number, typical: number, wakeMin: number): BabySleep[] {
  const tz = input.timeZone;
  const learned = learnWindows(input);
  const out: BabySleep[] = [];
  let t = from;
  let done = napsToday({ ...input, now: t }).filter((s) => s.woke_at).length;
  const last = liveSleeps(input.sleeps).filter((s) => s.woke_at && toMs(s.woke_at) <= t).at(-1);
  let prev: number | null = last && !isNight(last) ? netSleepMinutes(last, t) : null;
  for (let i = 0; i < 24; i++) {
    const n = ageNorms(ageDays(input.birth_at, t));
    const d = decide(input, n, learned, t, done, prev);
    if (d.kind === 'nap') {
      if (limit - t <= (n.wake[1] + GUESS.awakeGraceMin) * MINUTE) break;
      const len = d.bridge ? 30 : typical;
      const start = d.target;
      const end = start + len * MINUTE;
      if (start >= limit) break;
      // A gap between two logged sleeps only takes naps that fit inside it.
      if (limit < input.now && end > limit) break;
      out.push(madeSleep('nap', start, end <= input.now ? end : null));
      if (end > input.now) break;
      t = end;
      done += 1;
      prev = len;
    } else {
      const evening = eveningOf(t, tz);
      const latest = atMinutes(evening, n.bed[1], tz);
      if (limit < Math.max(d.target, latest) + GUESS.bedGraceMin * MINUTE) break;
      const start = clamp(d.target, atMinutes(evening, n.bed[0], tz) - 30 * MINUTE, latest);
      // Between two logged sleeps the night ends by the next one; the latest runs to his usual wake-up.
      const morning = morningAfter(start, wakeMin, tz);
      const wakeAt = limit < input.now ? Math.min(morning, limit) : morning;
      const end = input.now >= wakeAt ? wakeAt : null;
      out.push(madeSleep('night', start, end));
      if (end === null || end >= limit) break;
      t = end;
      done = 0;
      prev = null;
    }
  }
  return out;
}

/** What was guessed in the last day, newest first, for the "assumed" note. */
export function recentGuesses(sleeps: BabySleep[], feeds: BabyFeed[], now: number): { sleeps: BabySleep[]; feeds: BabyFeed[] } {
  const from = now - 24 * HOUR;
  const recent = (t: number) => t >= from && t <= now;
  return {
    sleeps: sleeps
      .filter((s) => s.guess && recent(s.woke_at ? toMs(s.woke_at) : now) && !s.deleted_at)
      .sort((a, b) => startMs(b)! - startMs(a)!),
    feeds: feeds.filter((f) => f.guess && !f.deleted_at && recent(toMs(f.start_at))).sort((a, b) => toMs(b.start_at) - toMs(a.start_at))
  };
}

/**
 * When his day began: the end of the latest night, if it ended within the last
 * 20 hours; otherwise 5 a.m. today.
 */
export function dayStart(input: BabyInput): number {
  const nights = liveSleeps(input.sleeps).filter((s) => isNight(s) && s.woke_at && toMs(s.woke_at) <= input.now);
  const last = nights.at(-1);
  if (last && input.now - toMs(last.woke_at!) < 20 * HOUR) return toMs(last.woke_at!);
  const tz = input.timeZone;
  const today = dateKey(input.now, tz);
  const five = atMinutes(today, 5 * 60, tz);
  return five <= input.now ? five : atMinutes(addDays(today, -1), 5 * 60, tz);
}

/** Today's naps (not the night), earliest first, the open one included. */
export function napsToday(input: BabyInput): SleepLike[] {
  const from = dayStart(input);
  return liveSleeps(input.sleeps).filter((s) => !isNight(s) && startMs(s)! >= from && startMs(s)! <= input.now);
}

export const napMinutes = (s: SleepLike, now: number) => netSleepMinutes(s, now);

/** His usual nap over the last week, from naps of 20 minutes or more; null with fewer than three. */
export function usualNap(input: BabyInput, norms: AgeNorms): number | null {
  const from = input.now - 7 * DAY_MIN * MINUTE;
  const lens = realSleeps(input.sleeps)
    .filter((s) => !isNight(s) && s.woke_at && s.asleep_at && toMs(s.asleep_at) >= from)
    .map((s) => netSleepMinutes(s, input.now))
    .filter((m) => m >= 20);
  if (lens.length < 3) return null;
  return Math.min(norms.napCap, Math.round(median(lens)!));
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round5 = (ms: number) => Math.round(ms / (5 * MINUTE)) * 5 * MINUTE;

// --- The next nap or bedtime (the sweet spot) -------------------------------------------------

/** A nap this short means the next stretch awake comes sooner (Huckleberry). */
export const SHORT_NAP_MIN = 40;

/**
 * The stretch awake before nap number `napsDone + 1`, from the age range: about
 * the middle of it before the first nap of a young baby (the low end once he is
 * older), rising through the day. Shorter after a short nap, a little longer
 * after a long one.
 */
export function napWindow(norms: AgeNorms, napsDone: number, prevNapMin: number | null): number {
  const [lo, hi] = norms.wake;
  const first = norms.ageDays < 140 ? 0.5 : 0.15;
  const expected = Math.round((norms.naps[0] + norms.naps[1]) / 2);
  const f = expected <= 1 ? first : first + (0.75 - first) * Math.min(1, napsDone / (expected - 1));
  let w = lo + (hi - lo) * f;
  if (prevNapMin !== null && prevNapMin < SHORT_NAP_MIN) w *= 0.85;
  else if (prevNapMin !== null && prevNapMin >= 120) w *= 1.1;
  return clamp(w, lo, hi);
}

/** The stretch before bed: the longest of the day, a little less after a short last nap. */
export function bedWindow(norms: AgeNorms, prevNapMin: number | null): number {
  const [lo, hi] = norms.wake;
  return clamp(prevNapMin !== null && prevNapMin < SHORT_NAP_MIN ? hi * 0.9 : hi, lo, hi);
}

export type Learned = {
  /** his good naps came this much later (>1) or sooner (<1) than the age guide; 1 until he has four */
  factor: number;
  goodNaps: number;
};

/**
 * What his own good naps say. A good nap: he fell asleep within 20 minutes of
 * going down (or nobody logged the put-down) and slept at least 40 minutes.
 * Its awake stretch is compared with what the age guide gave for that slot.
 */
export function learnWindows(input: BabyInput): Learned {
  const from = input.now - 7 * DAY_MIN * MINUTE;
  const all = realSleeps(input.sleeps).filter((s) => s.woke_at);
  const ratios: number[] = [];
  for (let i = 1; i < all.length; i++) {
    const s = all[i];
    if (isNight(s) || !s.asleep_at || toMs(s.asleep_at) < from) continue;
    const prev = all[i - 1];
    const awakeMin = (toMs(s.asleep_at) - toMs(prev.woke_at!)) / MINUTE;
    if (awakeMin < 15 || awakeMin > 6 * 60) continue;
    const settle = s.in_bed_at ? (toMs(s.asleep_at) - toMs(s.in_bed_at)) / MINUTE : 0;
    if (settle > 20 || netSleepMinutes(s, input.now) < SHORT_NAP_MIN) continue;
    const norms = ageNorms(ageDays(input.birth_at, toMs(s.asleep_at)));
    const sub: BabyInput = { ...input, now: toMs(s.asleep_at) - MINUTE };
    const done = napsToday(sub).filter((n) => n.woke_at).length;
    const prevNap = isNight(prev) ? null : netSleepMinutes(prev, input.now);
    ratios.push(awakeMin / napWindow(norms, done, prevNap));
  }
  if (ratios.length < 4) return { factor: 1, goodNaps: ratios.length };
  return { factor: clamp(median(ratios)!, 0.85, 1.2), goodNaps: ratios.length };
}

export type NextSleep = {
  kind: 'nap' | 'bed';
  /** the best time to be asleep, and the window around it */
  target: number;
  start: number;
  end: number;
  awakeSince: number;
  /** the awake stretch the target allows, minutes */
  windowMin: number;
  napsDone: number;
  /** a short bridging nap: the day's naps are done but bedtime is too far off */
  bridge: boolean;
  status: 'later' | 'soon' | 'now' | 'past';
  /** up more than twice the longest normal stretch: a sleep most likely went unlogged */
  stale: boolean;
  reasons: string[];
};

/** The window runs from 10 minutes before the target to 10 after. */
const WINDOW_HALF = 10 * MINUTE;
/** "Soon" from this long before the window opens. */
export const SOON_MIN = 15;

function statusOf(start: number, end: number, now: number): NextSleep['status'] {
  if (now < start - SOON_MIN * MINUTE) return 'later';
  if (now < start) return 'soon';
  if (now <= end) return 'now';
  return 'past';
}

/** The evening his day belongs to: before 5 a.m. still counts as the evening before. */
function eveningOf(at: number, tz: string): DateKey {
  return dateKey(at - 5 * HOUR, tz);
}

function decide(
  input: BabyInput,
  norms: AgeNorms,
  learned: Learned,
  awakeSince: number,
  napsDone: number,
  prevNapMin: number | null
): Omit<NextSleep, 'status' | 'reasons' | 'start' | 'end' | 'stale'> {
  const tz = input.timeZone;
  const napMin = clamp(napWindow(norms, napsDone, prevNapMin) * learned.factor, norms.wake[0], norms.wake[1]);
  const bedMin = clamp(bedWindow(norms, prevNapMin) * learned.factor, norms.wake[0], norms.wake[1]);
  const napT = awakeSince + napMin * MINUTE;
  const bedT = awakeSince + bedMin * MINUTE;
  const evening = eveningOf(awakeSince, tz);
  const bedEarliest = atMinutes(evening, norms.bed[0], tz);
  let kind: 'nap' | 'bed' = 'nap';
  // A nap that could not even fit a 30-minute catnap before the earliest bedtime is bedtime.
  if (napT + 30 * MINUTE > bedEarliest) kind = 'bed';
  else if (napsDone >= norms.naps[0] && bedT >= bedEarliest - 30 * MINUTE) kind = 'bed';
  const windowMin = kind === 'bed' ? bedMin : napMin;
  return {
    kind,
    target: round5(kind === 'bed' ? bedT : napT),
    awakeSince,
    windowMin: Math.round(windowMin),
    napsDone,
    bridge: kind === 'nap' && napsDone >= norms.naps[1]
  };
}

/** The next nap or bedtime while he is up; null while he sleeps or before anything is logged. */
export function nextSleep(input: BabyInput, now: BabyNow = babyNow(input)): NextSleep | null {
  if (now.state !== 'awake') return null;
  const norms = ageNorms(ageDays(input.birth_at, input.now));
  const learned = learnWindows(input);
  const naps = napsToday(input).filter((s) => s.woke_at);
  const last = liveSleeps(input.sleeps)
    .filter((s) => s.woke_at && toMs(s.woke_at) <= input.now)
    .at(-1);
  const prevNapMin = last && !isNight(last) ? netSleepMinutes(last, input.now) : null;
  const d = decide(input, norms, learned, now.since, naps.length, prevNapMin);
  const start = d.target - WINDOW_HALF;
  const end = d.target + WINDOW_HALF;
  const stale = input.now - now.since > 2 * norms.wake[1] * MINUTE;
  return { ...d, start, end, status: statusOf(start, end, input.now), stale, reasons: reasonsFor(d, norms, learned, prevNapMin) };
}

function reasonsFor(
  d: Omit<NextSleep, 'status' | 'reasons' | 'start' | 'end' | 'stale'>,
  norms: AgeNorms,
  learned: Learned,
  prevNapMin: number | null
): string[] {
  const fmt = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${String(Math.round(m % 60)).padStart(2, '0')} min` : ''}` : `${Math.round(m)} min`);
  const out = [
    `At ${norms.label}, babies can usually stay awake ${fmt(norms.wake[0])} to ${fmt(norms.wake[1])} at a time (Huckleberry's age guide), shortest in the morning and longest before bed.`
  ];
  if (d.kind === 'bed') out.push(`Bedtime gets the longest stretch, ${fmt(d.windowMin)}.`);
  else if (d.napsDone === 0) out.push(`The first stretch after the night is one of the shortest: ${fmt(d.windowMin)}.`);
  else out.push(`Before nap ${d.napsDone + 1}, ${fmt(d.windowMin)}.`);
  if (prevNapMin !== null && prevNapMin < SHORT_NAP_MIN) out.push(`His last nap was short (${fmt(prevNapMin)}), so this comes a little sooner.`);
  if (learned.factor !== 1) {
    out.push(
      `His last ${learned.goodNaps} good naps came ${learned.factor > 1 ? 'after longer' : 'after shorter'} stretches than the guide, so it is moved ${Math.round(Math.abs(learned.factor - 1) * 100)}% ${learned.factor > 1 ? 'later' : 'sooner'}.`
    );
  } else if (learned.goodNaps < 4) {
    out.push(`It goes by his age alone until he has 4 good naps logged in a week (a good nap: asleep within 20 minutes, 40 minutes or more). ${learned.goodNaps} so far.`);
  }
  out.push(`At ${norms.label}, ${norms.naps[0]} to ${norms.naps[1]} naps a day and a bedtime between ${clockOf(norms.bed[0])} and ${clockOf(norms.bed[1])} are usual.`);
  if (d.bridge) out.push('He has had the day\'s naps but bedtime is still a way off, so a short catnap (about 30 minutes) bridges the gap.');
  return out;
}

function clockOf(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const m = String(min % 60).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

export type DayPlan = {
  /** naps still to come today, as predicted */
  naps: { start: number; end: number; bridge: boolean }[];
  bedtime: number | null;
};

/**
 * The rest of today, as Huckleberry's schedule view shows it: each nap at its
 * window, lasting his usual nap, then bedtime.
 */
export function planDay(input: BabyInput, now: BabyNow = babyNow(input)): DayPlan {
  const norms = ageNorms(ageDays(input.birth_at, input.now));
  const learned = learnWindows(input);
  const typical = usualNap(input, norms) ?? norms.napLen;
  let t: number;
  let done = napsToday(input).filter((s) => s.woke_at).length;
  let prev: number | null;
  if (now.state === 'awake') {
    t = now.since;
    const last = liveSleeps(input.sleeps)
      .filter((s) => s.woke_at && toMs(s.woke_at) <= input.now)
      .at(-1);
    prev = last && !isNight(last) ? netSleepMinutes(last, input.now) : null;
  } else if ((now.state === 'asleep' || now.state === 'settling') && !isNight(now.sleep)) {
    const startAt = startMs(now.sleep)!;
    t = Math.max(input.now + 5 * MINUTE, startAt + typical * MINUTE);
    done += 1;
    prev = (t - startAt) / MINUTE;
  } else {
    return { naps: [], bedtime: null };
  }
  const naps: DayPlan['naps'] = [];
  for (let i = 0; i < 8; i++) {
    const d = decide(input, norms, learned, t, done, prev);
    if (d.kind === 'bed') return { naps, bedtime: d.target };
    const len = d.bridge ? 30 : typical;
    naps.push({ start: d.target, end: d.target + len * MINUTE, bridge: d.bridge });
    t = d.target + len * MINUTE;
    done += 1;
    prev = len;
  }
  return { naps, bedtime: null };
}

/** Night, nap or catnap for a sleep starting at `at`: night once bedtime is near, or before 5 a.m. */
export function babyGuessKind(input: BabyInput, at: number = input.now): 'night' | 'nap' {
  const tz = input.timeZone;
  const norms = ageNorms(ageDays(input.birth_at, at));
  const min = minutesOf(dateKey(at, tz), at, tz);
  if (min < 5 * 60) return 'night';
  if (min >= norms.bed[1] - 30) return 'night';
  if (min >= norms.bed[0] - 60) {
    const next = nextSleep({ ...input, now: at });
    if (!next || next.kind === 'bed') return 'night';
  }
  return 'nap';
}

// --- Today's sleep in numbers --------------------------------------------------------------------

export type SleepTotals = {
  napCount: number;
  dayMin: number;
  /** last night, net of wakings; null if none logged */
  nightMin: number | null;
  nightWakings: number;
  /** every minute asleep in the last 24 hours */
  last24Min: number;
  /** when the logging starts, if that is less than 24 hours ago (the total is short of a full day) */
  loggedFrom: number | null;
};

export function sleepTotals(input: BabyInput): SleepTotals {
  const naps = napsToday(input);
  const dayMin = naps.reduce((sum, s) => sum + netSleepMinutes(s, input.now), 0);
  const nights = liveSleeps(input.sleeps).filter(isNight);
  const lastNight = nights.filter((s) => startMs(s)! <= input.now).at(-1);
  const from = input.now - 24 * HOUR;
  let last24Min = 0;
  for (const s of liveSleeps(input.sleeps)) {
    if (!s.asleep_at) continue;
    const start = Math.max(toMs(s.asleep_at), from);
    const end = Math.min(s.woke_at ? toMs(s.woke_at) : input.now, input.now);
    if (end <= start) continue;
    const share = (end - start) / Math.max(1, (s.woke_at ? toMs(s.woke_at) : input.now) - toMs(s.asleep_at));
    last24Min += netSleepMinutes(s, input.now) * Math.min(1, share);
  }
  return {
    napCount: naps.length,
    dayMin: Math.round(dayMin),
    nightMin: lastNight && input.now - startMs(lastNight)! < 30 * HOUR ? Math.round(netSleepMinutes(lastNight, input.now)) : null,
    nightWakings: lastNight ? (lastNight.wakings ?? []).length : 0,
    last24Min: Math.round(last24Min),
    loggedFrom: (() => {
      const first = liveSleeps(input.sleeps)[0];
      const at = first ? startMs(first)! : null;
      return at !== null && at > from ? at : null;
    })()
  };
}

// --- Feeds -------------------------------------------------------------------------------------------

/** Seconds on each side, with the running side counted up to now. */
export function nursingSeconds(f: FeedLike, now: number): { left: number; right: number } {
  let left = f.left_sec ?? 0;
  let right = f.right_sec ?? 0;
  if (f.side && f.side_since && !f.end_at) {
    const extra = Math.max(0, Math.round((now - toMs(f.side_since)) / 1000));
    if (f.side === 'left') left += extra;
    else right += extra;
  }
  return { left, right };
}

export type FeedSession = {
  start: number;
  end: number | null;
  feeds: FeedLike[];
  ml: number;
  nurseMin: number;
};

/** A feed that starts within this long of the last one's start (or 20 minutes of its end) is the same feed: a top-up. */
const SESSION_JOIN_MIN = 45;

function liveFeeds(feeds: FeedLike[]): FeedLike[] {
  return feeds.filter((f) => !f.deleted_at).sort((a, b) => toMs(a.start_at) - toMs(b.start_at));
}

/** Whether a feed starting at `at` counts as part of this one: a top-up. */
export function joinsSession(s: FeedSession, at: number): boolean {
  const lastStart = toMs(s.feeds.at(-1)!.start_at);
  return at - lastStart <= SESSION_JOIN_MIN * MINUTE || (s.end !== null && at - s.end <= 20 * MINUTE);
}

export function feedSessions(feeds: FeedLike[], now: number): FeedSession[] {
  const out: FeedSession[] = [];
  for (const f of liveFeeds(feeds)) {
    const start = toMs(f.start_at);
    if (start > now) continue;
    const end = f.end_at ? toMs(f.end_at) : null;
    const secs = nursingSeconds(f, now);
    const nurseMin = f.method === 'breast' ? (secs.left + secs.right) / 60 : 0;
    const ml = f.method === 'bottle' ? (f.bottle_ml ?? 0) : 0;
    const prev = out.at(-1);
    if (prev && joinsSession(prev, start)) {
      prev.feeds.push(f);
      prev.ml += ml;
      prev.nurseMin += nurseMin;
      prev.end = end === null || prev.end === null ? null : Math.max(prev.end, end);
      continue;
    }
    out.push({ start, end, feeds: [f], ml, nurseMin });
  }
  return out;
}

/** Feed nudges and the "due" clock rest from 10 p.m. to 7 a.m.: at night he wakes them. */
export const FEED_DAY = { from: 7 * 60, to: 22 * 60 };

export type FeedStatus = {
  running: FeedLike | null;
  last: FeedSession | null;
  /** when the next feed is due; null at night, while feeding, or before any feed */
  nextAt: number | null;
  /** the start-to-start gap used, minutes */
  gapMin: number;
  /** his own median gap, or null while it goes by his age */
  ownGapMin: number | null;
  /** stale: nothing logged for over twice his gap, so feeds surely went unlogged and the clock stops nagging */
  status: 'none' | 'feeding' | 'ok' | 'soon' | 'due' | 'overdue' | 'night' | 'stale';
  lastSide: Side | null;
  /** seconds on each side in the last feed with nursing */
  lastNurse: { left: number; right: number } | null;
  /** the side to start on: the one that got less time last feed */
  nextSide: Side | null;
  today: { sessions: number; bottleMl: number; formulaMl: number; breastMilkMl: number; nurseMin: number };
};

/**
 * The side to start on: the one that got less time last feed, as the parents
 * asked (5 min left and 1 min right means start on the right, whichever side
 * it ended on). Within a minute of even, the side it did not end on.
 */
export function startSide(last: { left: number; right: number } | null, endedOn: Side | null): Side | null {
  if (last && Math.abs(last.left - last.right) >= 60) return last.left < last.right ? 'left' : 'right';
  return endedOn === 'left' ? 'right' : endedOn === 'right' ? 'left' : null;
}

function inFeedDay(at: number, tz: string): boolean {
  const min = minutesOf(dateKey(at, tz), at, tz);
  return min >= FEED_DAY.from && min < FEED_DAY.to;
}

/**
 * His own usual daytime gap, start to start, from the last four days: the
 * median of gaps between one and five hours where both feeds fell in the day.
 * Null with fewer than four.
 */
export function ownFeedGap(input: BabyInput): number | null {
  const tz = input.timeZone;
  const from = input.now - 4 * DAY_MIN * MINUTE;
  const sessions = feedSessions(input.feeds, input.now).filter((s) => s.start >= from);
  const gaps: number[] = [];
  for (let i = 1; i < sessions.length; i++) {
    const a = sessions[i - 1].start;
    const b = sessions[i].start;
    const gap = (b - a) / MINUTE;
    if (gap < 60 || gap > 300) continue;
    if (!inFeedDay(a, tz) || !inFeedDay(b, tz)) continue;
    gaps.push(gap);
  }
  return gaps.length >= 4 ? Math.round(median(gaps)!) : null;
}

export function feedStatus(input: BabyInput, now: BabyNow = babyNow(input)): FeedStatus {
  const tz = input.timeZone;
  const norms = ageNorms(ageDays(input.birth_at, input.now));
  const feeds = liveFeeds(input.feeds);
  const running = [...feeds].reverse().find((f) => f.method === 'breast' && !f.end_at && input.now - toMs(f.start_at) < 3 * HOUR) ?? null;
  const sessions = feedSessions(feeds, input.now);
  const last = sessions.at(-1) ?? null;
  const own = ownFeedGap(input);
  const gapMin = own !== null ? clamp(own, norms.feedGap[0] - 30, norms.feedGap[1] + 30) : Math.round((norms.feedGap[0] + norms.feedGap[1]) / 2);

  const sides = feeds.filter((f) => f.method === 'breast' && f.last_side);
  const lastSide = sides.at(-1)?.last_side ?? null;
  // Both sides of the last feed with nursing, a second go at it within the same feed included.
  const nursed = [...sessions].reverse().find((s) => s.feeds.some((f) => f.method === 'breast'));
  const lastNurse = nursed
    ? nursed.feeds
        .filter((f) => f.method === 'breast')
        .map((f) => nursingSeconds(f, input.now))
        .reduce((a, b) => ({ left: a.left + b.left, right: a.right + b.right }), { left: 0, right: 0 })
    : null;
  const nextSide = startSide(lastNurse, lastSide);

  // Totals run by the calendar day, night feeds after midnight included, as Huckleberry's do.
  const from = atMinutes(dateKey(input.now, tz), 0, tz);
  const todays = sessions.filter((s) => s.start >= from);
  const bottles = feeds.filter((f) => f.method === 'bottle' && toMs(f.start_at) >= from && toMs(f.start_at) <= input.now);
  const today = {
    sessions: todays.length,
    bottleMl: bottles.reduce((s, f) => s + (f.bottle_ml ?? 0), 0),
    formulaMl: bottles.filter((f) => f.milk === 'formula').reduce((s, f) => s + (f.bottle_ml ?? 0), 0),
    breastMilkMl: bottles.filter((f) => f.milk !== 'formula').reduce((s, f) => s + (f.bottle_ml ?? 0), 0),
    nurseMin: Math.round(todays.reduce((s, x) => s + x.nurseMin, 0))
  };

  const base = { running, last, gapMin, ownGapMin: own, lastSide, lastNurse, nextSide, today };
  if (running) return { ...base, nextAt: null, status: 'feeding' };
  if (!last) return { ...base, nextAt: null, status: 'none' };
  const nightSleep = (now.state === 'asleep' || now.state === 'waking' || now.state === 'settling') && isNight(now.sleep);
  if (nightSleep || !inFeedDay(input.now, tz)) return { ...base, nextAt: null, status: 'night' };
  const nextAt = round5(last.start + gapMin * MINUTE);
  if (input.now - last.start > 2 * gapMin * MINUTE) return { ...base, nextAt: null, status: 'stale' };
  let status: FeedStatus['status'] = 'ok';
  if (input.now >= nextAt + 30 * MINUTE) status = 'overdue';
  else if (input.now >= nextAt) status = 'due';
  else if (input.now >= nextAt - SOON_MIN * MINUTE) status = 'soon';
  return { ...base, nextAt, status };
}

// --- Feed amounts: was that enough? ------------------------------------------------------------------
//
// A rough check the parents asked for knowing it is a guess. What he needs:
// 150-200 mL per kg of his weight a day until about 6 months (the NHS rough
// guide; the AAP's 2.5 oz per lb is about 165), split over his usual number of
// feeds. What he got: bottles as logged; nursing from the minutes on each side
// at 3-7 mL a minute, counting at most 15 minutes a side, since most milk comes
// early in a side. Kent et al. (Pediatrics 2006) weighed breastfeeds at 1-6
// months: 76 g on average (0-240 g), 11 +/- 3 a day, so minutes say little on
// their own. His weight gain is the real check, so the card shows it too.

export type WeightRow = { measured_on: DateKey; weight_g: number | null; deleted_at?: string | null };

export type WeightBasis = {
  kg: number;
  /** logged in the last 3 days; projected along his percentile from an older one; or WHO's median for his age */
  source: 'logged' | 'projected' | 'typical';
  on: DateKey | null;
  fromKg: number | null;
  percentile: number | null;
};

export type WeightGain = {
  gPerDay: number;
  since: DateKey;
  /** grams a day that would have kept him on his percentile */
  holdLine: number;
  fromP: number;
  toP: number;
  /** dropped by more than two-thirds of a standard deviation (about one percentile line) */
  falling: boolean;
};

export type FeedAmount = {
  /** dismissal key: the last feed in the session, so a top-up brings the card back */
  key: string;
  session: FeedSession;
  weight: WeightBasis;
  feedsPerDay: number;
  ownFeeds: boolean;
  needMl: [number, number];
  bottleMl: number;
  /** nursing estimate, low / middle / high; null without nursing */
  nurseMl: [number, number, number] | null;
  gotMl: [number, number, number];
  verdict: 'enough' | 'maybe' | 'short';
  topUpMl: [number, number] | null;
  gain: WeightGain | null;
};

export const NEED_ML_PER_KG: [number, number] = [150, 200];
export const NURSE_ML_PER_MIN: [number, number, number] = [3, 5, 7];
export const NURSE_SIDE_CAP_MIN = 15;

const r5 = (x: number) => Math.round(x / 5) * 5;
const up10 = (x: number) => Math.ceil(x / 10) * 10;

function weighed(rows: WeightRow[], upTo: DateKey): (WeightRow & { weight_g: number })[] {
  return rows
    .filter((r): r is WeightRow & { weight_g: number } => !r.deleted_at && !!r.weight_g && r.measured_on <= upTo)
    .sort((a, b) => a.measured_on.localeCompare(b.measured_on));
}

/** His weight today: the last weigh-in, carried forward along his own percentile once it is a few days old. */
export function weightBasis(birth_at: string | null, rows: WeightRow[], now: number, tz: string): WeightBasis {
  const today = dateKey(now, tz);
  const birth = birth_at ? birth_at.slice(0, 10) : null;
  const lmsToday = lmsAt('weight', birth ? daysBetween(birth, today) : 60);
  const last = weighed(rows, today).at(-1);
  if (last) {
    const kg = last.weight_g / 1000;
    const lmsThen = birth ? lmsAt('weight', daysBetween(birth, last.measured_on)) : null;
    const z = lmsThen ? zScore(kg, lmsThen) : null;
    const percentile = z === null ? null : percentileOf(z);
    if (daysBetween(last.measured_on, today) > 3 && z !== null && lmsToday) {
      return { kg: Math.round(valueAtZ(lmsToday, z) * 100) / 100, source: 'projected', on: last.measured_on, fromKg: kg, percentile };
    }
    return { kg, source: 'logged', on: last.measured_on, fromKg: kg, percentile };
  }
  const kg = lmsToday ? Math.round(valueAtZ(lmsToday, 0) * 100) / 100 : 5;
  return { kg, source: 'typical', on: null, fromKg: null, percentile: lmsToday ? 50 : null };
}

/** Grams a day between his last weigh-in and one at least a week before it. */
export function weightGain(birth_at: string | null, rows: WeightRow[], today: DateKey): WeightGain | null {
  const birth = birth_at ? birth_at.slice(0, 10) : null;
  if (!birth) return null;
  const all = weighed(rows, today);
  const b = all.at(-1);
  const a = b && [...all].reverse().find((r) => daysBetween(r.measured_on, b.measured_on) >= 7);
  if (!a || !b) return null;
  const days = daysBetween(a.measured_on, b.measured_on);
  const ageA = daysBetween(birth, a.measured_on);
  const la = lmsAt('weight', ageA);
  const lb = lmsAt('weight', daysBetween(birth, b.measured_on));
  if (!la || !lb) return null;
  const za = zScore(a.weight_g / 1000, la);
  const zb = zScore(b.weight_g / 1000, lb);
  return {
    gPerDay: Math.round((b.weight_g - a.weight_g) / days),
    since: a.measured_on,
    holdLine: Math.round(((valueAtZ(lb, za) * 1000 - a.weight_g) / days)),
    fromP: percentileOf(za),
    toP: percentileOf(zb),
    // Newborns lose weight for the first days and regain it by about two weeks: no flag from that stretch.
    falling: ageA >= 14 && zb < za - 0.67
  };
}

/** Feeds a day: his own count over the last two days once he has two days logged, else the usual at his age. */
export function feedsPerDay(input: BabyInput): { perDay: number; own: boolean } {
  const days = ageDays(input.birth_at, input.now) ?? 60;
  const usual = days < 28 ? 10 : days < 91 ? 8 : days < 183 ? 7 : 6;
  const sessions = feedSessions(input.feeds, input.now);
  if (sessions.length && input.now - sessions[0].start >= 48 * HOUR) {
    const n = sessions.filter((s) => s.start > input.now - 48 * HOUR).length / 2;
    // Missed logs undercount, which would inflate each feed's share, so it never drops far below the usual.
    return { perDay: clamp(Math.round(n), Math.max(6, usual - 2), 12), own: true };
  }
  return { perDay: usual, own: false };
}

/** Millilitres from nursing, low / middle / high, from the minutes on each side. */
export function nursingMl(feeds: FeedLike[], now: number): [number, number, number] | null {
  let min = 0;
  let any = false;
  for (const f of feeds) {
    if (f.method !== 'breast') continue;
    any = true;
    const s = nursingSeconds(f, now);
    min += Math.min(s.left / 60, NURSE_SIDE_CAP_MIN) + Math.min(s.right / 60, NURSE_SIDE_CAP_MIN);
  }
  if (!any) return null;
  return NURSE_ML_PER_MIN.map((r) => r5(min * r)) as [number, number, number];
}

/** The check on his last feed, for four hours after it began; null while a side still runs. */
export function feedAmount(input: BabyInput, rows: WeightRow[]): FeedAmount | null {
  const session = feedSessions(input.feeds, input.now).at(-1);
  if (!session) return null;
  if (session.feeds.some((f) => f.method === 'breast' && !f.end_at)) return null;
  if (input.now - session.start > 4 * HOUR) return null;

  const weight = weightBasis(input.birth_at, rows, input.now, input.timeZone);
  const { perDay, own } = feedsPerDay(input);
  const dayLo = Math.min(NEED_ML_PER_KG[0] * weight.kg, 900);
  const dayHi = Math.min(NEED_ML_PER_KG[1] * weight.kg, 1000);
  const needMl: [number, number] = [r5(dayLo / perDay), r5(dayHi / perDay)];

  const bottleMl = session.ml;
  const nurseMl = nursingMl(session.feeds, input.now);
  const gotMl: [number, number, number] = nurseMl
    ? [bottleMl + nurseMl[0], bottleMl + nurseMl[1], bottleMl + nurseMl[2]]
    : [bottleMl, bottleMl, bottleMl];

  const shortBy = needMl[0] - gotMl[1];
  const verdict: FeedAmount['verdict'] = shortBy <= 10 ? 'enough' : gotMl[2] >= needMl[0] ? 'maybe' : 'short';
  const topUpMl: [number, number] | null =
    verdict === 'enough' ? null : [up10(shortBy), Math.max(up10(shortBy), up10((needMl[0] + needMl[1]) / 2 - gotMl[1]))];

  return {
    key: `feedcheck:${session.feeds.at(-1)!.id}`,
    session,
    weight,
    feedsPerDay: perDay,
    ownFeeds: own,
    needMl,
    bottleMl,
    nurseMl,
    gotMl,
    verdict,
    topUpMl,
    gain: weightGain(input.birth_at, rows, dateKey(input.now, input.timeZone))
  };
}

export type TopUp = FeedAmount & {
  /** the bottle to offer, low to high; the low end fills the sheet */
  offerMl: [number, number];
};

/** A small bottle to offer when he still seems hungry, if the feed looks like enough. */
export const TOP_UP_SMALL_ML = 30;

/**
 * The top-up bottle offer, asked for by tapping "Top-up bottle" rather than shown
 * after every feed (the parents' choice): what this feed likely gave him, from the
 * nursing minutes and any bottle, against his need. Only while a bottle given now
 * would still count as part of this feed; null otherwise.
 */
export function topUpAdvice(input: BabyInput, rows: WeightRow[]): TopUp | null {
  const a = feedAmount(input, rows);
  if (!a || !joinsSession(a.session, input.now)) return null;
  return { ...a, offerMl: a.topUpMl ?? [TOP_UP_SMALL_ML, TOP_UP_SMALL_ML] };
}

// --- Fussy spells -----------------------------------------------------------------------------------

export type FussyInsight = {
  count: number;
  /** after a longer stretch awake than is normal at his age */
  overtired: number;
  /** a feed was due or overdue */
  hungry: number;
  /** late afternoon or evening, when crying normally peaks at 6-8 weeks */
  evening: number;
  lines: string[];
};

/** What the last week's fussy taps line up with. */
export function fussyInsight(input: BabyInput): FussyInsight {
  const tz = input.timeZone;
  const from = input.now - 7 * DAY_MIN * MINUTE;
  const taps = input.fussy
    .filter((f) => !f.deleted_at && toMs(f.start_at) >= from && toMs(f.start_at) <= input.now)
    .map((f) => toMs(f.start_at));
  let overtired = 0;
  let hungry = 0;
  let evening = 0;
  for (const t of taps) {
    const at: BabyInput = { ...input, now: t };
    const state = babyNow(at);
    const norms = ageNorms(ageDays(input.birth_at, t));
    if (state.state === 'awake' && (t - state.since) / MINUTE > norms.wake[1]) overtired += 1;
    const lastFeed = feedSessions(input.feeds, t).at(-1);
    if (lastFeed && (t - lastFeed.start) / MINUTE >= norms.feedGap[0]) hungry += 1;
    const hour = minutesOf(dateKey(t, tz), t, tz) / 60;
    if (hour >= 16 && hour < 23) evening += 1;
  }
  const count = taps.length;
  const norms = ageNorms(ageDays(input.birth_at, input.now));
  const lines: string[] = [];
  if (count) {
    lines.push(`${count} fussy ${count === 1 ? 'spell' : 'spells'} in the last 7 days.`);
    if (count >= 3) {
      lines.push(
        overtired
          ? `${overtired} came after he had been awake longer than ${norms.wake[1]} minutes, the longest stretch that is normal at ${norms.label}. Catching the nap window earlier should help with these.`
          : 'None came after an overlong stretch awake, so overtiredness does not look like the cause so far.'
      );
      if (hungry) lines.push(`${hungry} came when a feed was due or overdue.`);
      if (norms.ageDays < 112 && evening)
        lines.push(`${evening} were between 4 and 11 p.m. Crying normally peaks around 6 to 8 weeks, mostly in the evening, whatever the schedule.`);
    } else {
      lines.push('After 3 or more, this shows whether they follow long stretches awake, a feed running late, or the evening.');
    }
  }
  return { count, overtired, hungry, evening, lines };
}

// --- What needs a parent (the badge on the other child's tab) ---------------------------------------

export type AlertLevel = 'now' | 'soon' | 'on';
export type Alert = { level: AlertLevel; text: string; tab: 'sleep' | 'feed' | 'habits' | 'bath' | 'history' };

const RANK: Record<AlertLevel, number> = { now: 0, soon: 1, on: 2 };

export function topAlert(alerts: Alert[]): Alert | null {
  return [...alerts].sort((a, b) => RANK[a.level] - RANK[b.level])[0] ?? null;
}

const short = (ms: number) => {
  const m = Math.max(1, Math.round(ms / MINUTE));
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}` : `${m}m`;
};

export function babyAlerts(input: BabyInput): Alert[] {
  const now = babyNow(input);
  const out: Alert[] = [];
  const feed = feedStatus(input, now);
  if (feed.status === 'feeding' && feed.running) out.push({ level: 'on', text: 'Feeding', tab: 'feed' });
  else if (feed.status === 'overdue' || feed.status === 'due') out.push({ level: 'now', text: 'Feed due', tab: 'feed' });
  else if (feed.status === 'soon' && feed.nextAt) out.push({ level: 'soon', text: `Feed in ${short(feed.nextAt - input.now)}`, tab: 'feed' });

  const next = nextSleep(input, now);
  if (next?.stale) out.push({ level: 'soon', text: 'Log his sleep', tab: 'sleep' });
  else if (next) {
    const what = next.kind === 'bed' ? 'Bedtime' : 'Nap';
    if (next.status === 'past') out.push({ level: 'now', text: next.kind === 'bed' ? 'Past bedtime' : 'Nap overdue', tab: 'sleep' });
    else if (next.status === 'now') out.push({ level: 'now', text: `${what} now`, tab: 'sleep' });
    else if (next.status === 'soon') out.push({ level: 'soon', text: `${what} in ${short(next.start - input.now)}`, tab: 'sleep' });
  }
  if (forgotten(input).length) out.push({ level: 'soon', text: 'Set wake time', tab: 'sleep' });
  return out;
}

// --- Phone nudges ---------------------------------------------------------------------------------------

export type BabyReminder = { kind: 'baby_feed' | 'baby_nap' | 'baby_tummy'; date: DateKey; sendAt: number | null; title: string; body: string };

/** Nap nudges go out from 6 a.m. to 10:30 p.m.; feed nudges only in the feed day (7 a.m. to 10 p.m.). */
const NAP_NUDGE_DAY = { from: 6 * 60, to: 22 * 60 + 30 };
/** The nap nudge comes this long before the window opens. */
export const NAP_NUDGE_LEAD_MIN = 10;

/**
 * The feed and nap nudges for today and tomorrow, one row per kind and date.
 * A time already passed is kept as it is (the server never sends a stale one),
 * so the row never flips back and sends twice.
 */
export function babyReminders(input: BabyInput, name: string, at: (ms: number) => string): BabyReminder[] {
  const tz = input.timeZone;
  const now = babyNow(input);
  const today = dateKey(input.now, tz);
  const dates = [today, addDays(today, 1)];
  const out: BabyReminder[] = [];

  const feed = feedStatus(input, now);
  let feedAt: number | null = null;
  if (feed.nextAt !== null && feed.status !== 'feeding' && inFeedDay(feed.nextAt, tz)) feedAt = feed.nextAt;
  const lastLine = feed.last ? `Last fed at ${at(feed.last.start)}.` : '';
  for (const date of dates) {
    const mine = feedAt !== null && dateKey(feedAt, tz) === date;
    out.push({
      kind: 'baby_feed',
      date,
      sendAt: mine ? feedAt : null,
      title: `${name}: feed due`,
      body: mine ? `${lastLine} His next feed is due about ${at(feedAt!)}.`.trim() : ''
    });
  }

  const next = nextSleep(input, now);
  let napAt: number | null = null;
  if (next && !next.stale) {
    const send = next.start - NAP_NUDGE_LEAD_MIN * MINUTE;
    const min = minutesOf(dateKey(send, tz), send, tz);
    if (min >= NAP_NUDGE_DAY.from && min < NAP_NUDGE_DAY.to) napAt = send;
  }
  for (const date of dates) {
    const mine = napAt !== null && next !== null && dateKey(napAt, tz) === date;
    const what = next?.kind === 'bed' ? 'Bedtime' : 'Nap time';
    out.push({
      kind: 'baby_nap',
      date,
      sendAt: mine ? napAt : null,
      title: `${name}: ${what.toLowerCase()} soon`,
      body: mine && next ? `${what} window ${at(next.start)} to ${at(next.end)}. Up since ${at(next.awakeSince)}.` : ''
    });
  }
  return out;
}

// --- Tummy time ---------------------------------------------------------------------------------------
//
// The daily goal by his age, from the guidance checked 2026-12-01:
// - AAP (healthychildren.org, "Back to Sleep, Tummy to Play"): from the first day
//   home, 2 to 3 short spells a day of 3 to 5 minutes, working up to 15 to 30
//   minutes a day by 7 weeks.
// - Canada's 24-Hour Movement Guidelines for the Early Years (CSEP): at least 30
//   minutes a day, spread through the day, for babies not yet crawling.
// - Past 3 months the sources part: Cleveland Clinic says 30 minutes by 3 months
//   and 60 to 90 until crawling; Pathways.org an hour by 3 to 6 months. So the goal
//   steps up between them.

export const TUMMY_GOALS: { from: number; min: number }[] = [
  { from: 0, min: 10 },
  { from: 14, min: 20 },
  { from: 49, min: 30 },
  { from: 91, min: 45 },
  { from: 152, min: 60 }
];

export function tummyGoal(days: number | null): number {
  const d = days ?? 60;
  let goal = TUMMY_GOALS[0].min;
  for (const g of TUMMY_GOALS) if (d >= g.from) goal = g.min;
  return goal;
}

/** Why the goal is what it is, for the "Why this goal?" line. */
export function tummyWhy(days: number | null): string[] {
  const d = days ?? 60;
  const goal = tummyGoal(d);
  const out = [`At ${ageLabelOf(days)} the goal here is ${goal} minutes a day, in short spells while he is awake and watched.`];
  if (d < 49) out.push('The AAP: start with 2 or 3 spells a day of 3 to 5 minutes, and work up to 15 to 30 minutes a day by 7 weeks.');
  else out.push("Canada's 24-Hour Movement Guidelines: at least 30 minutes a day for babies not yet crawling. The AAP: 15 to 30 minutes a day by 7 weeks.");
  if (d >= 91) out.push('From 3 months the advice ranges from 30 minutes (Cleveland Clinic) to an hour (Pathways.org), so the goal climbs to an hour by 5 months.');
  else out.push(`It rises to ${tummyGoal(91)} minutes at 3 months and an hour at 5 months.`);
  out.push('Right after a nap or a diaper change is a good time (AAP). If he fusses, a minute or two still counts, and lying on your chest counts too.');
  return out;
}

/** A spell left running longer than this is taken as over. */
export function tummyCapMin(days: number | null): number {
  const d = days ?? 60;
  return d < 91 ? 20 : d < 183 ? 30 : 45;
}

export type GuessedHabit = HabitLike & { guess?: boolean };

/** His usual spell from the last week's logged ones (three or more), else a short one for his age. */
export function usualTummyMin(rows: HabitLike[], days: number | null, now: number): number {
  const d = days ?? 60;
  const from = now - 7 * DAY_MIN * MINUTE;
  const lens = rows
    .filter((h) => h.kind === 'tummy' && !h.deleted_at && h.end_at && !(h as GuessedHabit).guess && toMs(h.start_at) >= from)
    .map((h) => (toMs(h.end_at!) - toMs(h.start_at)) / MINUTE)
    .filter((m) => m >= 1);
  if (lens.length >= 3) return Math.max(1, Math.round(median(lens)!));
  return d < 91 ? 5 : d < 183 ? 10 : 15;
}

/** Tummy spells with a forgotten one taken as over after his usual spell. */
export function guessTummy<T extends HabitLike>(rows: T[], days: number | null, now: number): (T & { guess?: boolean })[] {
  const cap = tummyCapMin(days);
  const usual = Math.min(usualTummyMin(rows, days, now), cap);
  return rows.map((h) => {
    if (h.kind !== 'tummy' || h.deleted_at || h.end_at) return h;
    const start = toMs(h.start_at);
    if (now - start <= cap * MINUTE) return h;
    return { ...h, end_at: iso(start + usual * MINUTE), guess: true };
  });
}

export type TummyDay = {
  goalMin: number;
  doneMin: number;
  running: GuessedHabit | null;
  /** today's spells, earliest first */
  today: GuessedHabit[];
};

/** `rows` already through guessTummy. */
export function tummyDay(rows: GuessedHabit[], days: number | null, now: number, tz: string): TummyDay {
  const today = dateKey(now, tz);
  const from = atMinutes(today, 0, tz);
  const mine = rows
    .filter((h) => h.kind === 'tummy' && !h.deleted_at && (h.end_at ? toMs(h.end_at) : now) >= from)
    .sort((a, b) => toMs(a.start_at) - toMs(b.start_at));
  return {
    goalMin: tummyGoal(days),
    doneMin: minutesOn(rows, 'tummy', today, tz, now),
    running: mine.find((h) => !h.end_at) ?? null,
    today: mine
  };
}

/** The tummy nudge's two chances a day: 15 minutes after the first nap that ends in each window, else at its close. */
export const TUMMY_SLOTS = [
  { from: 9 * 60, by: 11 * 60 },
  { from: 13 * 60, by: 15 * 60 + 30 }
];

/**
 * The tummy-time nudge for today and tomorrow, while the day's goal is not met:
 * after a nap (the AAP's suggestion), or at 11 a.m. and 3:30 p.m. if no nap ends
 * in time. One row per date, moving to the afternoon once the morning has passed.
 */
export function tummyReminders(input: BabyInput, rows: GuessedHabit[], name: string): BabyReminder[] {
  const tz = input.timeZone;
  const days = ageDays(input.birth_at, input.now);
  const goal = tummyGoal(days);
  const today = dateKey(input.now, tz);
  const naps = realSleeps(input.sleeps).filter((s) => !isNight(s) && s.woke_at);
  const slotTime = (date: DateKey, slot: { from: number; by: number }) => {
    const from = atMinutes(date, slot.from, tz);
    const by = atMinutes(date, slot.by, tz);
    const end = naps.map((s) => toMs(s.woke_at!)).find((t) => t >= from && t <= by);
    return end === undefined ? by : Math.min(end + 15 * MINUTE, by);
  };
  const label = ageLabelOf(days);
  const fresh = `No tummy time logged yet today. The goal at ${label} is ${goal} minutes, in short spells: after a nap or a diaper change works well.`;
  const done = minutesOn(rows, 'tummy', today, tz, input.now);
  let send: number | null = null;
  if (done < goal) {
    const times = TUMMY_SLOTS.map((slot) => slotTime(today, slot));
    send = times.find((t) => t > input.now - 5 * MINUTE) ?? times.at(-1)!;
  }
  const tomorrow = addDays(today, 1);
  return [
    {
      kind: 'baby_tummy',
      date: today,
      sendAt: send,
      title: `${name}: tummy time`,
      body: done < 1 ? fresh : `${Math.round(done)} of ${goal} minutes so far today. A few more minutes while he is awake and alert would help.`
    },
    { kind: 'baby_tummy', date: tomorrow, sendAt: slotTime(tomorrow, TUMMY_SLOTS[0]), title: `${name}: tummy time`, body: fresh }
  ];
}

// --- His sleep diary --------------------------------------------------------------------------------------

export type BabyChartRow = ChartRow & { feeds: number[] };

/** Midnight-to-midnight rows like the toddler's diary, with his feeds as ticks. `sleeps` through guessSleeps. */
export function babyChartRows(
  sleeps: BabySleep[],
  feeds: FeedLike[],
  tz: string,
  lastDate: DateKey,
  count: number,
  now: number
): BabyChartRow[] {
  const rows: BabyChartRow[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = addDays(lastDate, -i);
    const dayStart = atMinutes(date, 0, tz);
    const dayEnd = atMinutes(date, DAY_MIN, tz);
    const toRowMin = (at: number) => Math.min(DAY_MIN, Math.max(0, minutesOf(date, at, tz)));
    const segments: ChartSegment[] = [];
    const add = (from: number, to: number, kind: ChartSegment['kind'], assumed: boolean) => {
      const a = Math.max(from, dayStart);
      const b = Math.min(to, dayEnd, now);
      if (b > a) segments.push({ start: toRowMin(a), end: toRowMin(b), kind, ...(assumed ? { assumed: true as const } : {}) });
    };
    for (const s of liveSleeps(sleeps)) {
      const end = s.woke_at ? toMs(s.woke_at) : now;
      const asleep = s.asleep_at ? toMs(s.asleep_at) : null;
      if (s.in_bed_at) add(toMs(s.in_bed_at), Math.min(asleep ?? end, end), 'in_bed', false);
      if (asleep === null || asleep >= end) continue;
      const assumed = isGuess(s);
      let from = asleep;
      for (const w of [...(s.wakings ?? [])].sort((a, b) => toMs(a.start) - toMs(b.start))) {
        add(from, toMs(w.start), s.kind, assumed);
        from = w.end ? toMs(w.end) : end;
      }
      add(from, end, s.kind, assumed);
    }
    const ticks = liveFeeds(feeds)
      .map((f) => toMs(f.start_at))
      .filter((t) => t >= dayStart && t < dayEnd && t <= now)
      .map(toRowMin);
    rows.push({ date, off: null, overridden: false, segments, feeds: ticks });
  }
  return rows;
}
