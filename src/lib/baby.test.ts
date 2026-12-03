import { describe, expect, it } from 'vitest';
import {
  ageNorms,
  ageDays,
  babyAlerts,
  babyClock,
  babyGuessKind,
  babyNow,
  babyReminders,
  feedAmount,
  feedSessions,
  feedStatus,
  feedsPerDay,
  nursingMl,
  weightBasis,
  weightGain,
  fussyInsight,
  learnWindows,
  napWindow,
  nextSleep,
  nursingSeconds,
  ownFeedGap,
  planDay,
  sleepTotals,
  startSide,
  topUpAdvice,
  type BabyInput,
  type FeedLike
} from './baby';
import type { SleepLike } from './engine';
import { atMinutes } from './time';

const TZ = 'America/Toronto';
const BIRTH = '2026-09-30T12:00:00.000Z';
const at = (date: string, clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return atMinutes(date, h * 60 + m, TZ);
};
const iso = (date: string, clock: string) => new Date(at(date, clock)).toISOString();

let n = 0;
function sleep(kind: SleepLike['kind'], date: string, from: string, toDate: string | null, to: string | null, extra: Partial<SleepLike> = {}): SleepLike {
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

function bottle(date: string, clock: string, ml = 120, milk: 'breast' | 'formula' = 'formula'): FeedLike {
  return {
    id: `f${++n}`,
    method: 'bottle',
    start_at: iso(date, clock),
    end_at: iso(date, clock),
    left_sec: 0,
    right_sec: 0,
    side: null,
    side_since: null,
    last_side: null,
    bottle_ml: ml,
    milk,
    deleted_at: null
  };
}

function nurse(date: string, clock: string, leftMin: number, rightMin: number, lastSide: 'left' | 'right'): FeedLike {
  return {
    id: `f${++n}`,
    method: 'breast',
    start_at: iso(date, clock),
    end_at: new Date(at(date, clock) + (leftMin + rightMin) * 60_000).toISOString(),
    left_sec: leftMin * 60,
    right_sec: rightMin * 60,
    side: null,
    side_since: null,
    last_side: lastSide,
    bottle_ml: null,
    milk: null,
    deleted_at: null
  };
}

function input(now: number, sleeps: SleepLike[] = [], feeds: FeedLike[] = [], fussy: string[] = []): BabyInput {
  return {
    sleeps,
    feeds,
    fussy: fussy.map((start_at) => ({ start_at, deleted_at: null })),
    birth_at: BIRTH,
    timeZone: TZ,
    now
  };
}

describe('age norms', () => {
  it('moves smoothly between Huckleberry age bands', () => {
    // 2026-11-21 is day 52: between 1 month (30-90 min) and 2 months (45-105 min).
    const d = ageDays(BIRTH, at('2026-11-21', '12:00'));
    expect(d).toBe(52);
    const norms = ageNorms(d);
    expect(norms.label).toBe('7 weeks');
    expect(norms.wake[0]).toBe(43);
    expect(norms.wake[1]).toBe(103);
    expect(ageNorms(56).wake).toEqual([45, 105]);
    expect(ageNorms(56).naps).toEqual([4, 5]);
    expect(ageNorms(91).wake).toEqual([60, 120]);
  });

  it('feeds every 2.5 to 3.5 hours by day until 3 months', () => {
    expect(ageNorms(52).feedGap).toEqual([150, 210]);
    expect(ageNorms(100).feedGap).toEqual([180, 240]);
  });
});

describe('the next nap or bedtime', () => {
  const day = '2026-11-25'; // 8 weeks exactly: 45-105 min
  const night = () => sleep('night', '2026-11-24', '21:30', day, '07:00');

  it('puts the first nap about the middle of the range after the night', () => {
    const inp = input(at(day, '07:30'), [night()]);
    const next = nextSleep(inp)!;
    expect(next.kind).toBe('nap');
    expect(next.napsDone).toBe(0);
    expect(next.windowMin).toBe(75); // 45 + 0.5 * 60, Huckleberry's 1.25 h
    expect(next.target).toBe(at(day, '08:15'));
    expect(next.status).toBe('later');
  });

  it('says soon, now and past as the window comes and goes', () => {
    const s = [night()];
    expect(nextSleep(input(at(day, '07:55'), s))!.status).toBe('soon');
    expect(nextSleep(input(at(day, '08:10'), s))!.status).toBe('now');
    expect(nextSleep(input(at(day, '08:40'), s))!.status).toBe('past');
  });

  it('comes sooner after a short nap', () => {
    const s = [night(), sleep('nap', day, '08:15', day, '08:40')];
    const next = nextSleep(input(at(day, '08:45'), s))!;
    expect(next.napsDone).toBe(1);
    expect(next.windowMin).toBeLessThan(napWindow(ageNorms(56), 1, null));
  });

  it('turns to bedtime in the evening once the naps are done, with the longest stretch', () => {
    // Each took 25 minutes to settle, so none counts as a good nap to learn from.
    const nap = (from: string, to: string, bed: string) => sleep('nap', day, from, day, to, { in_bed_at: iso(day, bed) });
    const s = [
      night(),
      nap('08:15', '09:30', '07:50'),
      nap('10:50', '12:00', '10:25'),
      nap('13:20', '14:40', '12:55'),
      nap('16:00', '17:10', '15:35'),
      nap('18:15', '19:00', '17:50')
    ];
    const next = nextSleep(input(at(day, '19:05'), s))!;
    expect(next.kind).toBe('bed');
    expect(next.windowMin).toBe(105);
    expect(next.target).toBe(at(day, '20:45'));
    // After a short last nap, bedtime comes a little sooner.
    const short = [...s.slice(0, 5), nap('18:30', '19:00', '18:05')];
    expect(nextSleep(input(at(day, '19:05'), short))!.windowMin).toBe(95);
  });

  it('asks for a missing sleep rather than calling a nap hours overdue', () => {
    const next = nextSleep(input(at(day, '13:00'), [night()]))!;
    expect(next.stale).toBe(true);
    expect(babyAlerts(input(at(day, '13:00'), [night()])).map((a) => a.text)).toContain('Log his sleep');
  });

  it('is null while he sleeps or before anything is logged', () => {
    expect(nextSleep(input(at(day, '07:30')))).toBeNull();
    const napping = [night(), sleep('nap', day, '08:15', null, null)];
    expect(babyNow(input(at(day, '08:30'), napping)).state).toBe('asleep');
    expect(nextSleep(input(at(day, '08:30'), napping))).toBeNull();
  });

  it('plans the rest of the day out to bedtime', () => {
    const plan = planDay(input(at(day, '07:30'), [night()]));
    expect(plan.naps.length).toBeGreaterThanOrEqual(4);
    expect(plan.naps.length).toBeLessThanOrEqual(6);
    expect(plan.bedtime).not.toBeNull();
    const bed = new Date(plan.bedtime!);
    expect(bed.getTime()).toBeGreaterThanOrEqual(at(day, '19:30'));
    expect(bed.getTime()).toBeLessThanOrEqual(at(day, '22:30'));
  });

  it('learns from good naps that came after longer stretches', () => {
    const s: SleepLike[] = [];
    for (const d of ['2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24']) {
      s.push(sleep('night', d === '2026-11-21' ? '2026-11-20' : prevDay(d), '21:30', d, '07:00'));
      // asleep 95 min after waking, well past the guide's ~73-75 min, and slept an hour
      s.push(sleep('nap', d, '08:35', d, '09:35', { in_bed_at: iso(d, '08:25') }));
    }
    const learned = learnWindows(input(at('2026-11-25', '06:00'), s));
    expect(learned.goodNaps).toBe(4);
    expect(learned.factor).toBeGreaterThan(1.1);
    expect(learned.factor).toBeLessThanOrEqual(1.2);
  });

  it('guesses night for an evening sleep and a nap by day', () => {
    const s = [night()];
    expect(babyGuessKind(input(at(day, '10:00'), s))).toBe('nap');
    expect(babyGuessKind(input(at(day, '21:45'), s))).toBe('night');
    expect(babyGuessKind(input(at(day, '02:00'), s))).toBe('night');
  });

  it('adds up the day and the last 24 hours', () => {
    const s = [night(), sleep('nap', day, '08:15', day, '09:30'), sleep('nap', day, '10:50', day, '11:20')];
    const t = sleepTotals(input(at(day, '12:00'), s));
    expect(t.napCount).toBe(2);
    expect(t.dayMin).toBe(105);
    expect(t.nightMin).toBe(570);
    expect(t.last24Min).toBe(675);
  });
});

function prevDay(d: string): string {
  const [y, m, dd] = d.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, dd - 1));
  return x.toISOString().slice(0, 10);
}

describe('feeds', () => {
  const day = '2026-11-25';

  it('counts from the start of the last feed and says when the next is due', () => {
    const feeds = [bottle(day, '10:00')];
    const ok = feedStatus(input(at(day, '11:00'), [], feeds));
    expect(ok.status).toBe('ok');
    expect(ok.gapMin).toBe(180); // middle of 2.5-3.5 h until he has his own
    expect(ok.nextAt).toBe(at(day, '13:00'));
    expect(feedStatus(input(at(day, '12:50'), [], feeds)).status).toBe('soon');
    expect(feedStatus(input(at(day, '13:05'), [], feeds)).status).toBe('due');
    expect(feedStatus(input(at(day, '13:35'), [], feeds)).status).toBe('overdue');
  });

  it('treats a top-up bottle soon after nursing as the same feed', () => {
    const feeds = [nurse(day, '10:00', 10, 8, 'right'), bottle(day, '10:25', 60, 'breast')];
    const sessions = feedSessions(feeds, at(day, '11:00'));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].ml).toBe(60);
    expect(sessions[0].nurseMin).toBe(18);
    const status = feedStatus(input(at(day, '11:00'), [], feeds));
    expect(status.nextAt).toBe(at(day, '13:00'));
    expect(status.lastSide).toBe('right');
    // 10 min left, 8 right: start on the right, which got less, though it ended there
    expect(status.lastNurse).toEqual({ left: 600, right: 480 });
    expect(status.nextSide).toBe('right');
    expect(status.today.breastMilkMl).toBe(60);
  });

  it('starts on the side that got less time last feed', () => {
    const now = at(day, '12:00');
    // 5 min left then 1 min right, ended on the right: start on the right
    expect(feedStatus(input(now, [], [nurse(day, '10:00', 5, 1, 'right')])).nextSide).toBe('right');
    expect(feedStatus(input(now, [], [nurse(day, '10:00', 1, 5, 'left')])).nextSide).toBe('left');
    // within a minute of even: the side it did not end on
    expect(feedStatus(input(now, [], [nurse(day, '10:00', 5, 5, 'right')])).nextSide).toBe('left');
    // two goes at the same feed count together: 6 left, 3 right
    const twice = [nurse(day, '10:00', 6, 0, 'left'), nurse(day, '10:20', 0, 3, 'right')];
    expect(feedStatus(input(now, [], twice)).nextSide).toBe('right');
    // a bottle since then changes nothing
    expect(feedStatus(input(now, [], [nurse(day, '08:00', 5, 1, 'right'), bottle(day, '11:00')])).nextSide).toBe('right');
    expect(startSide(null, null)).toBeNull();
  });

  it('learns his own daytime gap', () => {
    const feeds = ['07:00', '09:30', '12:00', '14:30', '17:00'].map((c) => bottle(day, c));
    expect(ownFeedGap(input(at(day, '18:00'), [], feeds))).toBe(150);
    expect(feedStatus(input(at(day, '18:00'), [], feeds)).nextAt).toBe(at(day, '19:30'));
  });

  it('runs no due clock at night or while asleep for the night', () => {
    const feeds = [bottle(day, '21:00')];
    expect(feedStatus(input(at(day, '23:00'), [], feeds)).status).toBe('night');
    const s = [sleep('night', day, '21:30', null, null)];
    expect(feedStatus(input(at(day, '21:50'), s, feeds)).status).toBe('night');
  });

  it('counts the running side of a nursing timer', () => {
    const f: FeedLike = { ...nurse(day, '10:00', 5, 0, 'right'), end_at: null, side: 'right', side_since: iso(day, '10:05') };
    expect(nursingSeconds(f, at(day, '10:08'))).toEqual({ left: 300, right: 180 });
    expect(feedStatus(input(at(day, '10:08'), [], [f])).status).toBe('feeding');
  });
});

describe('nudges and the badge', () => {
  const day = '2026-11-25';
  const fmt = (ms: number) => new Date(ms).toISOString().slice(11, 16);

  it('plans the feed nudge in the day and none at night', () => {
    const day1 = babyReminders(input(at(day, '11:00'), [], [bottle(day, '10:00')]), 'Miles', fmt);
    const feed = day1.find((r) => r.kind === 'baby_feed' && r.date === day)!;
    expect(feed.sendAt).toBe(at(day, '13:00'));
    expect(feed.title).toBe('Miles: feed due');
    const late = babyReminders(input(at(day, '20:30'), [], [bottle(day, '20:00')]), 'Miles', fmt);
    expect(late.filter((r) => r.kind === 'baby_feed').every((r) => r.sendAt === null)).toBe(true);
  });

  it('plans the nap nudge ten minutes before the window opens', () => {
    const s = [sleep('night', '2026-11-24', '21:30', day, '07:00')];
    const r = babyReminders(input(at(day, '07:30'), s), 'Miles', fmt);
    const nap = r.find((x) => x.kind === 'baby_nap' && x.date === day)!;
    expect(nap.sendAt).toBe(at(day, '07:55'));
  });

  it('flags a feed due and a nap window open', () => {
    const s = [sleep('night', '2026-11-24', '21:30', day, '07:00')];
    const alerts = babyAlerts(input(at(day, '08:10'), s, [bottle('2026-11-24', '04:00')]));
    expect(alerts.map((a) => a.text)).toContain('Nap now');
  });
});

describe('fussy spells', () => {
  const day = '2026-11-25';
  it('says how many came after a long stretch awake', () => {
    const s = [sleep('night', '2026-11-24', '21:30', day, '07:00'), sleep('nap', day, '09:00', day, '10:00')];
    const taps = [iso(day, '08:55'), iso(day, '11:00'), iso(day, '12:30')];
    const f = fussyInsight(input(at(day, '13:00'), s, [], taps));
    expect(f.count).toBe(3);
    // 8:55 is 1 h 55 min after 7:00 and 12:30 is 2 h 30 min after 10:00: both past 105 min
    expect(f.overtired).toBe(2);
    expect(f.lines.length).toBeGreaterThan(1);
  });
});

describe('a tap counts at once', () => {
  // His real evening of 2026-11-22: a nap ended 5:14 p.m., the next ran 6:00:02 to 6:36:09 p.m.
  const day = '2026-11-22';
  const secs = (clock: string, s: number) => new Date(at(day, clock) + s * 1000).toISOString();
  const naps = [
    sleep('nap', day, '15:54', day, '17:14'),
    sleep('nap', day, '18:00', day, '18:36', { asleep_at: secs('18:00', 2), woke_at: secs('18:36', 9) })
  ];
  const minute = at(day, '18:36'); // the app's clock, which only moves once a minute

  it('reads as just woken, not up since the nap before', () => {
    // On the bare minute the 6:36:09 wake is still "ahead", which is what he saw: up since 5:14.
    expect(babyNow(input(minute, naps))).toEqual({ state: 'awake', since: at(day, '17:14') });
    const now = babyClock(minute, naps, [], []);
    expect(now).toBe(at(day, '18:36') + 9000);
    expect(babyNow(input(now, naps))).toEqual({ state: 'awake', since: at(day, '18:36') + 9000 });
  });

  it('counts a bottle logged seconds ago, and leaves the clock alone otherwise', () => {
    const fed = { ...bottle(day, '18:36', 90), start_at: secs('18:36', 40), end_at: secs('18:36', 40) };
    expect(babyClock(minute, [], [fed], [])).toBe(at(day, '18:36') + 40_000);
    expect(babyClock(at(day, '18:50'), naps, [fed], [])).toBe(at(day, '18:50'));
  });

  it('does not jump to a time entered well ahead, or to a deleted row', () => {
    const ahead = sleep('nap', day, '18:00', day, '18:45');
    expect(babyClock(minute, [ahead], [], [])).toBe(minute);
    const gone = sleep('nap', day, '18:00', day, '18:36', { woke_at: secs('18:36', 9), deleted_at: secs('18:36', 20) });
    expect(babyClock(minute, [gone], [], [])).toBe(minute);
  });
});

describe('was that feed enough', () => {
  const day = '2026-11-22';
  const w = (measured_on: string, weight_g: number) => ({ measured_on, weight_g, deleted_at: null });

  it('estimates nursing from the minutes, counting at most 15 a side', () => {
    expect(nursingMl([nurse(day, '10:00', 10, 20, 'right')], at(day, '11:00'))).toEqual([75, 125, 175]);
    expect(nursingMl([bottle(day, '10:00')], at(day, '11:00'))).toBeNull();
  });

  it('takes his weight from the last weigh-in, carried along his percentile once old', () => {
    const now = at(day, '12:00');
    expect(weightBasis(BIRTH, [w('2026-11-21', 5400)], now, TZ)).toMatchObject({ kg: 5.4, source: 'logged' });
    const old = weightBasis(BIRTH, [w('2026-11-01', 4800)], now, TZ);
    expect(old.source).toBe('projected');
    expect(old.kg).toBeGreaterThan(5.2);
    const none = weightBasis(BIRTH, [], now, TZ);
    expect(none.source).toBe('typical');
    expect(none.kg).toBeGreaterThan(4.5);
    expect(none.kg).toBeLessThan(6);
  });

  it('calls a small bottle short, and enough once a top-up joins the feed', () => {
    const rows = [w('2026-11-21', 5400)];
    const first = bottle(day, '10:00', 60);
    const a = feedAmount(input(at(day, '10:15'), [], [first]), rows)!;
    // 5.4 kg x 150 mL a day (810), and 200 capped at the 1000 a day most babies top out at, over 8 feeds at 7 weeks
    expect(a.needMl).toEqual([100, 125]);
    expect(a.feedsPerDay).toBe(8);
    expect(a.verdict).toBe('short');
    expect(a.topUpMl).toEqual([40, 60]);
    const b = feedAmount(input(at(day, '10:25'), [], [first, bottle(day, '10:20', 50)]), rows)!;
    expect(b.verdict).toBe('enough');
    expect(b.topUpMl).toBeNull();
    expect(b.key).not.toBe(a.key);
  });

  it('says nursing might be short when the estimate straddles the need', () => {
    const a = feedAmount(input(at(day, '10:30'), [], [nurse(day, '10:00', 8, 6, 'right')]), [w('2026-11-21', 5400)])!;
    expect(a.nurseMl).toEqual([40, 70, 100]);
    expect(a.verdict).toBe('maybe');
    expect(a.topUpMl).toEqual([30, 50]);
  });

  it('offers a top-up while a bottle would still count as part of the feed', () => {
    const rows = [w('2026-11-21', 5400)];
    const nursed = nurse(day, '10:00', 8, 6, 'right'); // ends 10:14
    const a = topUpAdvice(input(at(day, '10:30'), [], [nursed]), rows)!;
    expect(a.verdict).toBe('maybe');
    expect(a.offerMl).toEqual([30, 50]);
    // 45 min from its start and 20 from its end have both gone: a bottle now would be a new feed
    expect(topUpAdvice(input(at(day, '10:46'), [], [nursed]), rows)).toBeNull();
    const small = bottle(day, '10:00', 60);
    expect(topUpAdvice(input(at(day, '10:15'), [], [small]), rows)!.offerMl).toEqual([40, 60]);
    // a full bottle: still a small one to offer if he roots for more
    const full = topUpAdvice(input(at(day, '10:10'), [], [bottle(day, '10:00', 120)]), rows)!;
    expect(full.verdict).toBe('enough');
    expect(full.offerMl).toEqual([30, 30]);
    const running = { ...nursed, end_at: null, side: 'left' as const, side_since: iso(day, '10:05') };
    expect(topUpAdvice(input(at(day, '10:10'), [], [running]), rows)).toBeNull();
  });

  it('waits while a side runs and lets the card go after four hours', () => {
    const running = { ...nurse(day, '10:00', 5, 0, 'left'), end_at: null, side: 'left' as const, side_since: iso(day, '10:05') };
    expect(feedAmount(input(at(day, '10:10'), [], [running]), [])).toBeNull();
    expect(feedAmount(input(at(day, '14:30'), [], [bottle(day, '10:00')]), [])).toBeNull();
  });

  it('counts his own feeds a day once two days are logged', () => {
    const feeds = [];
    for (let d = 19; d <= 22; d++) for (const c of ['01:00', '04:00', '07:00', '10:00', '13:00', '16:00', '19:00', '22:00']) feeds.push(bottle(`2026-11-${d}`, c));
    expect(feedsPerDay(input(at(day, '23:00'), [], feeds))).toEqual({ perDay: 8, own: true });
    expect(feedsPerDay(input(at(day, '23:00'), [], feeds.slice(-3)))).toEqual({ perDay: 8, own: false });
  });

  it('measures his gain against holding his percentile, and flags a fall across a line', () => {
    const ok = weightGain(BIRTH, [w('2026-11-01', 4800), w('2026-11-15', 5300)], day)!;
    expect(ok.gPerDay).toBe(36);
    expect(ok.falling).toBe(false);
    const flat = weightGain(BIRTH, [w('2026-11-01', 5000), w('2026-11-21', 5000)], day)!;
    expect(flat.gPerDay).toBe(0);
    expect(flat.holdLine).toBeGreaterThan(20);
    expect(flat.falling).toBe(true);
    expect(weightGain(BIRTH, [w('2026-11-20', 5000)], day)).toBeNull();
  });
});
