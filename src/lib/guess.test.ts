import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WAKE_MIN,
  GUESS,
  babyChartRows,
  babyNow,
  feedStatus,
  guessFeeds,
  guessSleeps,
  guessTummy,
  learnWindows,
  recentGuesses,
  tummyDay,
  tummyGoal,
  tummyReminders,
  usualWake,
  type BabyInput,
  type BabySleep,
  type FeedLike
} from './baby';
import type { SleepLike } from './engine';
import { asking, guessHabits, minutesOn, screenCheckReminders, settleOpen, stillOnTarget, type HabitLike } from './habits';
import { addDays, atMinutes } from './time';

const TZ = 'America/Toronto';
const BIRTH = '2026-09-30T12:00:00.000Z';
const at = (date: string, clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return atMinutes(date, h * 60 + m, TZ);
};
const iso = (date: string, clock: string) => new Date(at(date, clock)).toISOString();
const clockOf = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

let n = 0;
function sleep(
  kind: SleepLike['kind'],
  date: string,
  from: string,
  toDate: string | null,
  to: string | null,
  extra: Partial<SleepLike> = {}
): SleepLike {
  return {
    id: `s${++n}`,
    kind,
    in_bed_at: null,
    asleep_at: iso(date, from),
    woke_at: toDate && to ? iso(toDate, to) : null,
    wakings: [],
    deleted_at: null,
    ...extra
  };
}

function nursing(date: string, clock: string, extra: Partial<FeedLike> = {}): FeedLike {
  return {
    id: `f${++n}`,
    method: 'breast',
    start_at: iso(date, clock),
    end_at: null,
    left_sec: 0,
    right_sec: 0,
    side: 'left',
    side_since: iso(date, clock),
    last_side: 'left',
    bottle_ml: null,
    milk: null,
    deleted_at: null,
    ...extra
  };
}

function bottle(date: string, clock: string): FeedLike {
  return { ...nursing(date, clock), method: 'bottle', side: null, side_since: null, last_side: null, end_at: iso(date, clock), bottle_ml: 120, milk: 'formula' };
}

function input(now: number, sleeps: SleepLike[] = [], feeds: FeedLike[] = []): BabyInput {
  return { sleeps, feeds, fussy: [], birth_at: BIRTH, timeZone: TZ, now };
}

/** The input the cards see: feeds and sleeps through the guesses. */
function guessed(now: number, sleeps: SleepLike[] = [], feeds: FeedLike[] = []): Omit<BabyInput, 'sleeps'> & { sleeps: BabySleep[] } {
  const raw = input(now, sleeps, guessFeeds(feeds, now));
  return { ...raw, sleeps: guessSleeps(raw) };
}

const DAY = '2026-12-01'; // he is 2 months (62 days)

describe('a baby with nothing logged since the morning', () => {
  const night = sleep('night', '2026-11-30', '20:30', DAY, '07:00');

  it('is no longer "up 16 hours": naps go in on his windows', () => {
    const now = at(DAY, '15:00');
    const raw = babyNow(input(now, [night]));
    expect(raw.state === 'awake' && (now - raw.since) / 3_600_000).toBe(8);

    const g = guessed(now, [night]);
    const made = g.sleeps.filter((s) => s.guess?.made);
    expect(made.length).toBeGreaterThanOrEqual(3);
    expect(made.every((s) => s.kind === 'nap')).toBe(true);
    const state = babyNow(g);
    // Either in an assumed nap now, or up for less than his longest stretch plus the grace.
    if (state.state === 'awake') expect(now - state.since).toBeLessThanOrEqual((107 + GUESS.awakeGraceMin) * 60_000);
    else expect(state.state).toBe('asleep');
  });

  it('leaves a short stretch awake alone', () => {
    const g = guessed(at(DAY, '08:30'), [night]);
    expect(g.sleeps.some((s) => s.guess)).toBe(false);
  });

  it('assumes a night once well past his latest usual bedtime, and ends it at his usual wake-up', () => {
    const late = guessed(at(DAY, '22:45'), [night]);
    const tonight = late.sleeps.find((s) => s.guess?.made && s.kind === 'night');
    expect(tonight).toBeTruthy();
    expect(tonight!.woke_at).toBeNull();
    expect(babyNow(late).state).toBe('asleep');

    const morning = guessed(at('2026-12-02', '09:00'), [night]);
    const ended = morning.sleeps.find((s) => s.guess?.made && s.kind === 'night');
    expect(ended?.woke_at).toBe(iso('2026-12-02', '07:00'));
  });

  it('never teaches his windows from a guess', () => {
    const g = guessed(at(DAY, '15:00'), [night]);
    expect(learnWindows(g).goodNaps).toBe(learnWindows(input(at(DAY, '15:00'), [night])).goodNaps);
  });

  it('fills nothing in when the last log is more than a day old', () => {
    const g = guessed(at('2026-12-03', '12:00'), [night]);
    expect(g.sleeps.some((s) => s.guess)).toBe(false);
    expect(babyNow(g).state).toBe('unknown');
  });
});

describe('sleeps nobody ended', () => {
  it('ends an open night at his usual wake-up, two hours after it', () => {
    const open = sleep('night', '2026-11-30', '20:30', null, null);
    expect(guessed(at(DAY, '08:30'), [open]).sleeps[0].woke_at).toBeNull();
    const g = guessed(at(DAY, '09:05'), [open]);
    expect(g.sleeps[0].woke_at).toBe(iso(DAY, '07:00'));
    expect(g.sleeps[0].guess?.end).toBe(true);
  });

  it('uses his own usual wake-up once he has three mornings', () => {
    const mornings = ['11-27', '11-28', '11-29'].map((d, i) =>
      sleep('night', `2026-${d}`, '20:00', `2026-${['11-28', '11-29', '11-30'][i]}`, '06:30')
    );
    expect(usualWake(input(at(DAY, '12:00'), mornings))).toBe(6 * 60 + 30);
    expect(usualWake(input(at(DAY, '12:00'), []))).toBe(DEFAULT_WAKE_MIN);
  });

  it('ends a night at an open waking that was never followed by "Back asleep"', () => {
    const open = sleep('night', '2026-11-30', '20:30', null, null, { wakings: [{ start: iso(DAY, '05:40'), end: null }] });
    const g = guessed(at(DAY, '09:30'), [open]);
    expect(g.sleeps[0].woke_at).toBe(iso(DAY, '05:40'));
    expect(g.sleeps[0].wakings).toEqual([]);
  });

  it('puts him back asleep 10 minutes after a night feed ends', () => {
    const open = sleep('night', '2026-11-30', '20:30', null, null, { wakings: [{ start: iso(DAY, '02:00'), end: null }] });
    const feed = { ...bottle(DAY, '02:05'), end_at: iso(DAY, '02:25') };
    const g = guessed(at(DAY, '03:00'), [open], [feed]);
    expect(g.sleeps[0].wakings[0].end).toBe(iso(DAY, '02:35'));
    expect(babyNow(g).state).toBe('asleep');
  });

  it('ends a nap left running past his longest nap at his usual length', () => {
    const nap = sleep('nap', DAY, '10:00', null, null);
    expect(guessed(at(DAY, '12:30'), [nap]).sleeps[0].woke_at).toBeNull();
    const g = guessed(at(DAY, '13:30'), [nap]);
    expect(g.sleeps[0].guess?.end).toBe(true);
    expect(clockOf(Date.parse(g.sleeps[0].woke_at!))).toBe('11:15'); // 75 min at 2 months
  });

  it('takes a put-down never marked asleep as asleep 15 minutes in', () => {
    const down = sleep('nap', DAY, '10:00', null, null, { asleep_at: null, in_bed_at: iso(DAY, '10:00') });
    const g = guessed(at(DAY, '10:50'), [down]);
    expect(g.sleeps[0].asleep_at).toBe(iso(DAY, '10:15'));
    expect(babyNow(g).state).toBe('asleep');
  });
});

describe('feeds', () => {
  it('stops a nursing side left running at 20 minutes', () => {
    const f = nursing(DAY, '10:00');
    expect(guessFeeds([f], at(DAY, '10:25'))[0]).toBe(f);
    const g = guessFeeds([f], at(DAY, '10:45'))[0];
    expect(g.end_at).toBe(iso(DAY, '10:20'));
    expect(g.left_sec).toBe(20 * 60);
    expect(feedStatus(input(at(DAY, '10:45'), [], [g])).running).toBeNull();
  });

  it('stops nagging when no feed is logged for over twice his gap', () => {
    const f = bottle('2026-11-30', '21:40');
    expect(feedStatus(input(at(DAY, '07:30'), [], [f])).status).toBe('stale');
    expect(feedStatus(input(at('2026-11-30', '23:00'), [], [f])).status).toBe('night');
  });

  it('lists what it guessed', () => {
    const g = guessed(at(DAY, '15:00'), [sleep('night', '2026-11-30', '20:30', DAY, '07:00')], [nursing(DAY, '13:00')]);
    const r = recentGuesses(g.sleeps, g.feeds, at(DAY, '15:00'));
    expect(r.feeds).toHaveLength(1);
    expect(r.sleeps.length).toBeGreaterThan(0);
  });
});

describe('tummy time', () => {
  const tummy = (start: string, end: string | null, date = DAY): HabitLike => ({
    id: `t${++n}`,
    kind: 'tummy',
    start_at: iso(date, start),
    end_at: end ? iso(date, end) : null,
    stage: null,
    deleted_at: null
  });

  it('sets the daily goal by age', () => {
    expect(tummyGoal(5)).toBe(10);
    expect(tummyGoal(30)).toBe(20);
    expect(tummyGoal(62)).toBe(30); // 2 months: AAP 15-30 by 7 weeks; Canada at least 30
    expect(tummyGoal(95)).toBe(45);
    expect(tummyGoal(160)).toBe(60);
  });

  it('counts today and takes a forgotten spell as his usual length', () => {
    const rows = [tummy('09:00', '09:05'), tummy('11:00', null)];
    const now = at(DAY, '11:40');
    const g = guessTummy(rows, 62, now);
    expect(g[1].end_at).toBe(iso(DAY, '11:05'));
    expect(g[1].guess).toBe(true);
    const day = tummyDay(g, 62, now, TZ);
    expect(day.goalMin).toBe(30);
    expect(day.doneMin).toBe(10);
    expect(day.running).toBeNull();
  });

  it('nudges after a nap in the morning, then in the afternoon, until the goal is met', () => {
    const nap = sleep('nap', DAY, '08:30', DAY, '09:40');
    const morning = tummyReminders(input(at(DAY, '09:45'), [nap]), [], 'Baby')[0];
    expect(morning.sendAt).toBe(at(DAY, '09:55'));
    const later = tummyReminders(input(at(DAY, '12:00'), [nap]), [tummy('10:00', '10:05')], 'Baby')[0];
    expect(later.sendAt).toBe(at(DAY, '15:30'));
    expect(later.body).toContain('5 of 30');
    const done = tummyReminders(input(at(DAY, '12:00'), [nap]), [tummy('10:00', '10:31')], 'Baby')[0];
    expect(done.sendAt).toBeNull();
  });
});

describe('the TV left on', () => {
  const screen = (start: string, checked: string | null = null): HabitLike => ({
    id: `h${++n}`,
    kind: 'screen',
    start_at: iso(DAY, start),
    end_at: null,
    stage: null,
    deleted_at: null,
    checked_at: checked ? iso(DAY, checked) : null
  });

  it('asks at 30 minutes and counts it off at 30 with no answer 15 minutes later', () => {
    const s = screen('16:00');
    expect(asking(s, at(DAY, '16:20'))).toBe(false);
    expect(asking(s, at(DAY, '16:30'))).toBe(true);
    expect(guessHabits([s], at(DAY, '16:40'))[0].end_at).toBeNull();
    const off = guessHabits([s], at(DAY, '16:45'))[0];
    expect(off.end_at).toBe(iso(DAY, '16:30'));
    expect(off.guess).toBe(true);
    expect(minutesOn([off], 'screen', DAY, TZ, at(DAY, '23:00'))).toBe(30);
  });

  it('keeps counting after "Still on", and asks again 30 minutes later', () => {
    const s = screen('16:00', '16:35');
    expect(guessHabits([s], at(DAY, '17:00'))[0].end_at).toBeNull();
    const r = screenCheckReminders([s], at(DAY, '17:00'), TZ, 'Toddler');
    expect(r[0].sendAt).toBe(at(DAY, '17:05'));
    expect(r[0].body).toContain('since 4:00');
  });

  it('"Still on" picks the screen on now, never an older one left open (Dec 6)', () => {
    // Thursday's screen and Friday's were never marked off; today's is on.
    const thu = { ...screen('16:42'), start_at: iso(addDays(DAY, -3), '16:42') };
    const fri = { ...screen('08:05'), start_at: iso(addDays(DAY, -2), '08:05') };
    const now = screen('16:39');
    // stored newest first, as liveHabits gives them
    expect(stillOnTarget([now, fri, thu], at(DAY, '17:19'))?.id).toBe(now.id);
    expect(stillOnTarget([thu, now, fri], at(DAY, '17:19'))?.id).toBe(now.id);
    // today's turned off: an older open one is still not brought back
    const off = { ...now, end_at: iso(DAY, '17:19') };
    expect(stillOnTarget([off, fri, thu], at(DAY, '17:30'))).toBeNull();
  });

  it('"Still on" brings back a screen taken as off for two hours, not after', () => {
    const s = screen('16:00'); // taken as off at 16:30
    expect(stillOnTarget([s], at(DAY, '18:30'))?.id).toBe(s.id);
    expect(stillOnTarget([s], at(DAY, '18:31'))).toBeNull();
  });

  it('a new screen writes in the assumed end of older ones left open', () => {
    const thu = { ...screen('16:42'), start_at: iso(addDays(DAY, -3), '16:42') };
    const running = screen('16:30');
    const ended = { ...screen('12:00'), end_at: iso(DAY, '12:20') };
    expect(settleOpen([running, ended, thu], 'screen', at(DAY, '16:50'))).toEqual([
      { id: thu.id, end_at: iso(addDays(DAY, -3), '17:12') }
    ]);
  });

  it('cancels the check once the screen is off', () => {
    const r = screenCheckReminders([{ ...screen('16:00'), end_at: iso(DAY, '16:20') }], at(DAY, '16:25'), TZ, 'Toddler');
    expect(r.every((x) => x.sendAt === null)).toBe(true);
  });
});

describe('his sleep diary', () => {
  it('draws guessed sleeps as assumed and feeds as ticks', () => {
    const now = at(DAY, '15:00');
    const g = guessed(now, [sleep('night', '2026-11-30', '20:30', DAY, '07:00')]);
    const rows = babyChartRows(g.sleeps, [bottle(DAY, '07:10')], TZ, DAY, 2, now);
    expect(rows).toHaveLength(2);
    expect(rows[1].feeds).toEqual([7 * 60 + 10]);
    expect(rows[1].segments.some((s) => s.assumed)).toBe(true);
  });
});
