// One reactive store over the local database. Screens read it; actions write
// through db.ts and refresh it. The engine runs on the minute, not the second.
import {
  createBath,
  createFeed,
  createGrowth,
  createHabit,
  createSleep,
  db,
  deleteBath,
  deleteFeed,
  deleteGrowth,
  deleteHabit,
  deleteSleep,
  getMeta,
  identity,
  liveBaths,
  liveDays,
  liveFeeds,
  liveGrowth,
  liveHabits,
  liveSleeps,
  loadBaby,
  loadChild,
  loadSettings,
  saveBaby,
  saveChild,
  saveDay,
  saveSettings,
  setMeta,
  unsentCount,
  updateBath,
  updateFeed,
  updateGrowth,
  updateHabit,
  updateSleep,
  type FeedFields,
  type GrowthFields,
  type Identity
} from './db';
import {
  ageDays,
  ageNorms,
  babyAlerts,
  babyGuessKind,
  babyClock,
  babyNow,
  babyReminders,
  topUpAdvice,
  feedStatus,
  forgotten,
  fussyInsight,
  guessFeeds,
  guessSleeps,
  guessTummy,
  recentGuesses,
  tummyDay,
  tummyReminders,
  type BabyFeed,
  type BabySleep,
  type GuessedHabit,
  type TummyDay,
  nextSleep,
  nursingSeconds,
  planDay,
  sleepTotals,
  topAlert,
  type Alert,
  type BabyInput,
  type BabyNow,
  type TopUp
} from './baby';
import { clockAt, dur, tidy } from './format';
import { ui } from './ui.svelte';
import {
  CHECK_MIN,
  SCREEN_LIMIT_MIN,
  asking,
  checkFrom,
  guessHabits,
  screenCheckReminders,
  screenDay,
  settleOpen,
  sootherDay,
  stillOnTarget,
  sootherWeek,
  weanStatus,
  type ScreenDay,
  type SootherDay,
  type SootherWeek,
  type WeanStatus
} from './habits';
import {
  History,
  bathStatus,
  dayOf,
  napEntry,
  guessKind,
  learn,
  phaseOf,
  planBedtime,
  planWake,
  plannedReminders,
  suggestNap,
  type BathStatus,
  type BedtimePlan,
  type NapEntry,
  type NapSuggestion,
  type EngineInput,
  type Phase,
  type WakePlan
} from './engine';
import {
  DEFAULT_SETTINGS,
  dayId,
  type Activity,
  type AppSettings,
  type Bath,
  type Child,
  type DayRow,
  type Feed,
  type Growth,
  type Habit,
  type Milk,
  type Mood,
  type Place,
  type Side,
  type Sleep,
  type SleepKind
} from './model';
import { closeLive, pushStatus, showLive, writeReminders, type PushStatus } from './reminders';
import { configured, supabase } from './supabase';
import {
  describeError,
  fetchBaby,
  fetchChild,
  partnerLastSeen,
  pullChanges,
  pullSettings,
  pushChild,
  pushOutbox,
  pushSettings,
  resolveConflict,
  subscribeRealtime,
  touchMember,
  type Conflict
} from './sync';
import { atMinutes, dateKey, isoWeekday, minutesOf, parseClock, type DateKey } from './time';

/** Screen state is proxied, and IndexedDB cannot store a proxy. */
const plain = <T>(value: T): T => $state.snapshot(value) as T;

class AppState {
  sleeps = $state<Sleep[]>([]);
  days = $state<DayRow[]>([]);
  baths = $state<Bath[]>([]);
  /** screen time, daytime soother use and the weaning plan's stage changes, as stored */
  habitsRaw = $state<Habit[]>([]);
  /** weight and height measurements, oldest first */
  growth = $state<Growth[]>([]);
  settings = $state<AppSettings>(DEFAULT_SETTINGS);
  child = $state<Child>({ name: 'Toddler', birth_at: null });

  // The baby: his own sleeps, feeds, fussy taps and measurements.
  babySleeps = $state<Sleep[]>([]);
  feeds = $state<Feed[]>([]);
  babyHabitsRaw = $state<Habit[]>([]);
  babyGrowth = $state<Growth[]>([]);
  baby = $state<Child>({ name: 'Baby', birth_at: null });
  /** his row was not found on Supabase at the last sign-in check */
  babyMissing = $state(false);
  who = $state<Identity | null>(null);
  now = $state(Date.now());
  unsent = $state(0);
  ready = $state(false);
  push = $state<PushStatus>('unconfigured');

  // sync
  signedIn = $state(false);
  syncConfigured = configured;
  syncNeedsSignIn = $derived(configured && !this.signedIn);
  syncing = $state(false);
  lastSyncAt = $state<number | null>(null);
  syncError = $state<string | null>(null);
  conflicts = $state<Conflict[]>([]);
  partnerSeenAt = $state<string | null>(null);
  private unsubscribeRealtime: (() => void) | null = null;

  /** the clock the engine sees: it only moves once a minute */
  minute = $derived(Math.floor(this.now / 60_000) * 60_000);

  /** the same, with a screen or soother nobody turned off taken as off at its 30-minute check */
  habits = $derived<Habit[]>(guessHabits(this.habitsRaw, this.minute));
  /** his fussy taps and tummy time, a forgotten tummy spell taken as over */
  babyHabits = $derived<(Habit & { guess?: boolean })[]>(
    guessTummy(this.babyHabitsRaw, ageDays(this.baby.birth_at, this.minute), this.minute)
  );

  input = $derived<EngineInput>({
    sleeps: this.sleeps,
    days: this.days,
    baths: this.baths,
    settings: this.settings,
    birth_at: this.child.birth_at,
    now: this.minute
  });

  history = $derived(new History(this.input));
  current = $derived<Sleep | null>(
    (() => {
      const open = this.history.current();
      return open ? (this.sleeps.find((s) => s.id === open.id) ?? null) : null;
    })()
  );
  /** when he is taken to be asleep, if he is in bed and nobody marked him asleep */
  asleepAssumed = $derived(this.current ? this.history.assumedAsleep(this.current) : null);
  phase = $derived<Phase>(phaseOf(this.current, this.asleepAssumed, this.minute));
  today = $derived<DateKey>(this.history.today());
  todaySchedule = $derived(this.history.schedule(this.today));
  /** when he last got up, and what was assumed for it */
  lastUp = $derived(this.history.lastUp());
  /** today's nap window, if no nap is logged and he did not skip it */
  napAssumed = $derived(this.history.assumedNap());
  /** last night or tonight as his usual night, if no night is logged for it */
  nightAssumed = $derived(this.history.assumedNight());
  /** sleeps nobody marked over that are now taken as over: each wants its real end */
  unfinished = $derived(this.history.unfinished());

  bedtime = $derived<BedtimePlan | null>(
    this.current?.kind === 'night' ? null : planBedtime(this.input, this.today)
  );
  /** the nap to aim for today; null on a daycare day */
  napSuggestion = $derived<NapSuggestion | null>(suggestNap(this.history, this.today));
  /** how long he usually takes to fall asleep, as learned */
  settle = $derived(Math.round(learn(this.history, this.today).settle));

  /** the last bath, and whether one is due by the interval in Settings */
  bath = $derived<BathStatus>(bathStatus(this.input, this.today));

  /** today's screens against the 1-hour guide and the hour before bed */
  screen = $derived<ScreenDay>(screenDay(this.input, this.habits, this.today, this.bedtime?.inBedBy ?? null));
  soother = $derived<SootherDay>(sootherDay(this.input, this.habits, this.today));
  sootherWeek = $derived<SootherWeek>(sootherWeek(this.input, this.habits, this.today));
  wean = $derived<WeanStatus>(weanStatus(this.input, this.habits, this.today));

  // --- The baby --------------------------------------------------------------------

  /**
   * His rows as the cards see them: the minute stepped forward to anything just
   * logged (so a tap counts at once), and the gaps nobody logged filled with
   * guesses (baby.ts, guessSleeps), each marked so it shows as assumed.
   */
  babyInput = $derived.by<BabyInput>(() => {
    const fussy = this.babyHabits.filter((h) => h.kind === 'fussy');
    const now = babyClock(this.minute, this.babySleeps, this.feeds, fussy);
    const raw: BabyInput = {
      sleeps: this.babySleeps,
      feeds: guessFeeds(this.feeds, now),
      fussy,
      birth_at: this.baby.birth_at,
      timeZone: this.settings.time_zone,
      now
    };
    return { ...raw, sleeps: guessSleeps(raw) };
  });
  /** his sleeps and feeds with the guesses in */
  babyShownSleeps = $derived(this.babyInput.sleeps as BabySleep[]);
  babyShownFeeds = $derived(this.babyInput.feeds as BabyFeed[]);
  /** what was guessed in the last day, for the "assumed" note */
  babyGuesses = $derived(recentGuesses(this.babyShownSleeps, this.babyShownFeeds, this.babyInput.now));
  babyState = $derived<BabyNow>(babyNow(this.babyInput));
  babyCurrent = $derived<BabySleep | null>(
    'sleep' in this.babyState ? (this.babyShownSleeps.find((s) => s.id === (this.babyState as { sleep: { id: string } }).sleep.id) ?? null) : null
  );
  babyNorms = $derived(ageNorms(ageDays(this.baby.birth_at, this.minute)));
  babyNext = $derived(nextSleep(this.babyInput, this.babyState));
  babyPlan = $derived(planDay(this.babyInput, this.babyState));
  babyTotals = $derived(sleepTotals(this.babyInput));
  babyForgotten = $derived(forgotten(this.babyInput));
  feed = $derived(feedStatus(this.babyInput, this.babyState));
  /** the top-up bottle to offer after a feed, while a bottle would still count as part of it */
  topUp = $derived<TopUp | null>(topUpAdvice(this.babyInput, this.babyGrowth));
  fussy = $derived(fussyInsight(this.babyInput));
  /** today's tummy time against the goal for his age */
  tummy = $derived<TummyDay>(
    // On the 10-second clock, not the minute: a spell just started shows as running at once.
    tummyDay(this.babyHabits as GuessedHabit[], ageDays(this.baby.birth_at, this.minute), this.now, this.settings.time_zone)
  );
  babyAlerts = $derived<Alert[]>([
    ...babyAlerts(this.babyInput),
    ...(this.tummy.running ? [{ level: 'on' as const, text: 'Tummy time', tab: 'habits' as const }] : [])
  ]);

  /** What the toddler needs, for the badge on his name while the baby is on screen. */
  toddlerAlerts = $derived.by<Alert[]>(() => {
    const out: Alert[] = [];
    const now = this.minute;
    const tz = this.settings.time_zone;
    const mins = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))}m`;
    // Only the sleeps whose note is still up: one swiped away keeps its assumed end, so it stops asking.
    const open = this.unfinished.filter((u) => !ui.isDismissed(`end:${u.sleep.id}`));
    if (open.length === 1) {
      const s = open[0].sleep;
      const day = new Date(Date.parse(s.asleep_at ?? s.in_bed_at!)).toLocaleDateString('en-CA', { weekday: 'short', timeZone: tz });
      out.push({ level: 'now', text: `Wake time: ${day} ${s.kind}`, tab: 'sleep' });
    } else if (open.length > 1) out.push({ level: 'now', text: `${open.length} wake times`, tab: 'sleep' });
    if (this.screen.running)
      out.push(asking(this.screen.running, now) ? { level: 'now', text: 'TV still on?', tab: 'habits' } : { level: 'on', text: 'Screen on', tab: 'habits' });
    if (this.soother.running) out.push({ level: 'on', text: 'Soother in', tab: 'habits' });
    if (this.bath.due) {
      const missed = this.bath.dueOn !== null && this.bath.dueOn < this.today;
      out.push({ level: missed ? 'now' : 'soon', text: missed ? 'Bath missed' : 'Bath due', tab: 'bath' });
    }
    // Once the app takes him as napping or down for the night (nothing logged), the
    // badge stays quiet: the log nudges at 3:30 and 9 p.m. ask for the real times.
    const inside = (w: { start: number; end: number } | null) => Boolean(w && w.start <= now && now < w.end);
    if (this.phase === 'awake' && !this.current && !inside(this.napAssumed) && !inside(this.nightAssumed)) {
      const nap = this.napSuggestion;
      const napped = this.sleepsOn(this.today).some((s) => s.kind === 'nap') || this.dayRow(this.today)?.no_nap;
      if (nap && !napped) {
        const inBed = atMinutes(this.today, nap.inBed, tz);
        const upBy = atMinutes(this.today, nap.upBy, tz);
        if (now >= inBed && now < upBy) out.push({ level: 'now', text: 'Nap time', tab: 'sleep' });
        else if (now < inBed && now >= inBed - 15 * 60_000) out.push({ level: 'soon', text: `Nap in ${mins(inBed - now)}`, tab: 'sleep' });
      }
      const bed = this.bedtime;
      if (bed) {
        if (now >= bed.inBedBy) {
          if (now < bed.windowEnd + 30 * 60_000) out.push({ level: 'now', text: 'Bedtime', tab: 'sleep' });
        }
        else if (now >= bed.routineAt) out.push({ level: 'now', text: 'Start routine', tab: 'sleep' });
        else if (now >= bed.routineAt - 15 * 60_000) out.push({ level: 'soon', text: `Routine in ${mins(bed.routineAt - now)}`, tab: 'sleep' });
      }
    }
    return out;
  });
  toddlerTop = $derived(topAlert(this.toddlerAlerts));
  babyTop = $derived(topAlert(this.babyAlerts));

  /** The growth tab shows whichever child is on screen. */
  shownChild = $derived<Child>(ui.kid === 'baby' ? this.baby : this.child);
  shownGrowth = $derived<Growth[]>(ui.kid === 'baby' ? this.babyGrowth : this.growth);

  wake = $derived<WakePlan | null>(
    this.current?.kind === 'night' ? planWake(this.input, this.current) : null
  );

  /** Dim red from the routine until morning, and whenever a night is running. */
  nightLook = $derived(
    this.settings.night_look === 'auto' &&
      (this.current?.kind === 'night' ||
        (ui.kid === 'baby' && this.babyCurrent?.kind === 'night') ||
        (this.bedtime !== null && this.minute >= this.bedtime.routineAt) ||
        minutesOf(dateKey(this.minute, this.settings.time_zone), this.minute, this.settings.time_zone) < 5 * 60)
  );

  async init() {
    this.who = await identity();
    this.settings = await loadSettings();
    this.child = await loadChild();
    this.baby = await loadBaby();
    await this.refresh();
    this.ready = true;
    setInterval(() => (this.now = Date.now()), 10_000);
    setInterval(() => void this.planReminders(), 60_000);
    void this.refreshPush();

    // Coming back to the app: the clock catches up at once, and the outbox goes
    // up whenever the app can send (on open, back online, shown or hidden).
    const trigger = () => {
      this.now = Date.now();
      void this.sync();
    };
    addEventListener('online', trigger);
    addEventListener('focus', trigger);
    addEventListener('visibilitychange', trigger);
    addEventListener('pagehide', trigger);

    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    await this.onSession(Boolean(data.session));
    // The listener opens by repeating the session that was just handled above.
    supabase.auth.onAuthStateChange((event, session) => {
      if (event !== 'INITIAL_SESSION') void this.onSession(Boolean(session));
    });
  }

  async refreshPush() {
    try {
      this.push = await pushStatus();
    } catch {
      this.push = 'unsupported';
    }
  }

  /** matched to a household up on Supabase, rather than logging to this phone only */
  private get joined() {
    return this.who !== null && this.who.user_id !== 'local';
  }

  private async onSession(signedIn: boolean) {
    this.signedIn = signedIn;
    if (!signedIn || !supabase) {
      this.unsubscribeRealtime?.();
      this.unsubscribeRealtime = null;
      return;
    }
    // A phone that has joined its household checks it again here. One that has
    // not is joined by sync(), so that two joins never run at the same time.
    if (this.joined) {
      try {
        await this.adoptHousehold();
      } catch (error) {
        this.syncError = describeError(error);
      }
    }
    await this.sync();
    this.listen();
  }

  /** Live changes from the other phone, once this one has joined the household. */
  private listen() {
    const who = this.who;
    if (!who || who.user_id === 'local') return;
    this.unsubscribeRealtime?.();
    this.unsubscribeRealtime = subscribeRealtime(who.household_id, () => void this.refresh());
  }

  /**
   * After sign-in the real household and child ids replace the local-only ones,
   * and anything logged before sign-in is re-pointed and queued for upload.
   * Whatever stops it is said in the banner, never left silent.
   */
  private async adoptHousehold() {
    if (!supabase) return;
    const { data: auth, error: authError } = await supabase.auth.getUser();
    const userId = auth.user?.id;
    if (!userId) {
      this.syncError = `Could not check this phone's sign-in. ${describeError(authError ?? 'No account came back.')}`;
      return;
    }

    const { data: membership, error: memberError } = await supabase
      .from('members')
      .select('household_id')
      .eq('user_id', userId)
      .maybeSingle();
    if (memberError) {
      this.syncError = describeError(memberError);
      return;
    }
    if (!membership) {
      this.syncError = 'This account is not in a household yet. Add the member row in Supabase.';
      return;
    }
    const householdId = membership.household_id as string;

    let remote;
    let remoteBaby;
    try {
      remote = await fetchChild(householdId);
      remoteBaby = await fetchBaby(householdId);
    } catch (error) {
      this.syncError = describeError(error);
      return;
    }
    if (!remote) {
      this.syncError = 'No toddler in this household yet. Run supabase/toddler.sql in the Supabase SQL editor (SETUP.md, step 4b).';
      return;
    }

    const previous = this.who ?? (await identity());
    const next: Identity = {
      household_id: householdId,
      child_id: remote.id,
      baby_id: remoteBaby?.id ?? previous.baby_id,
      user_id: userId
    };

    if (
      previous.household_id !== next.household_id ||
      previous.child_id !== next.child_id ||
      previous.baby_id !== next.baby_id ||
      previous.user_id !== next.user_id
    ) {
      // Rows already up there for this household are left alone; only rows
      // logged before sign-in (or for another household) are re-pointed and queued.
      // The baby's rows stay the baby's; everything else is the toddler's.
      const kids = new Set([next.child_id, next.baby_id]);
      const stays = (row: { household_id: string; child_id: string; logged_by: string }) =>
        row.household_id === next.household_id && kids.has(row.child_id) && row.logged_by !== 'local';
      const isBaby = (row: { child_id: string }) => row.child_id === previous.baby_id || row.child_id === next.baby_id;
      const repoint = <T extends { household_id: string; child_id: string; logged_by: string }>(row: T): T => ({
        ...row,
        household_id: next.household_id,
        child_id: isBaby(row) ? next.baby_id : next.child_id,
        logged_by: row.logged_by === 'local' ? next.user_id : row.logged_by,
        synced: 0 as const
      });
      const sleeps = (await db.sleeps.toArray()).filter((s) => !stays(s));
      await db.sleeps.bulkPut(sleeps.map(repoint));
      // A date's id carries the child id, so those rows are re-keyed.
      const days = (await db.days.toArray()).filter((d) => !stays(d));
      await db.days.bulkDelete(days.map((d) => d.id));
      await db.days.bulkPut(days.map((d) => { const r = repoint(d); return { ...r, id: dayId(r.child_id, d.date) }; }));
      const baths = (await db.baths.toArray()).filter((b) => !stays(b));
      await db.baths.bulkPut(baths.map(repoint));
      const habits = (await db.habits.toArray()).filter((h) => !stays(h));
      await db.habits.bulkPut(habits.map(repoint));
      const growth = (await db.growth.toArray()).filter((g) => !stays(g));
      await db.growth.bulkPut(growth.map(repoint));
      // Every feed is the baby's.
      const feeds = (await db.feeds.toArray()).filter((f) => !stays(f));
      await db.feeds.bulkPut(feeds.map((f) => ({ ...repoint(f), child_id: next.baby_id })));
    }

    this.who = next;
    await setMeta('sleep_identity', next);

    const childDirty = await getMeta('child_dirty', false);
    if (childDirty) {
      await pushChild(remote.id, this.child);
      await setMeta('child_dirty', false);
    } else {
      this.child = { name: remote.name, birth_at: remote.birth_at };
      await saveChild(plain(this.child));
    }

    this.babyMissing = !remoteBaby;
    if (remoteBaby) {
      if (await getMeta('baby_dirty', false)) {
        await pushChild(remoteBaby.id, this.baby);
        await setMeta('baby_dirty', false);
      } else {
        this.baby = { name: remoteBaby.name, birth_at: remoteBaby.birth_at };
        await saveBaby(plain(this.baby));
      }
    }
    this.syncError = null;
  }

  /**
   * Push the outbox, pull what the other phone wrote, settle the settings, then
   * refresh. A phone that has not joined its household yet tries that first, so a
   * join that failed when the app opened is tried again on every sync.
   */
  async sync() {
    if (!supabase || !this.signedIn || this.syncing) return;

    this.syncing = true;
    try {
      if (!this.joined) {
        await this.adoptHousehold();
        this.listen();
      }
      const who = this.who;
      if (!who || who.user_id === 'local') return;

      const conflicts = await pushOutbox();
      if (conflicts.length) this.conflicts = conflicts;
      await pullChanges(who.household_id);
      await this.syncSettings(who.household_id);
      await touchMember(who.household_id, who.user_id);
      this.partnerSeenAt = await partnerLastSeen(who.household_id, who.user_id);
      this.lastSyncAt = Date.now();
      this.syncError = null;
    } catch (error) {
      this.syncError = describeError(error);
    } finally {
      this.syncing = false;
      await this.refresh();
    }
  }

  /** The newer copy wins; the first phone to sync seeds the household. */
  private async syncSettings(householdId: string) {
    const remote = await pullSettings(householdId);
    const dirty = await getMeta('settings_dirty', false);
    const mine = Date.parse(this.settings.updated_at);
    if (!remote || (dirty && mine >= Date.parse(remote.updated_at))) {
      await pushSettings(householdId, this.settings);
      await setMeta('settings_dirty', false);
    } else if (Date.parse(remote.updated_at) > mine) {
      this.settings = remote;
      await saveSettings(remote);
      await setMeta('settings_dirty', false);
    }
  }

  async resolve(conflict: Conflict, keep: 'local' | 'remote') {
    await resolveConflict(conflict, keep);
    this.conflicts = this.conflicts.filter((c) => c.local.id !== conflict.local.id);
    await this.refresh();
  }

  async refresh() {
    // The baby's rows carry his id; every other row is the toddler's, as it always was.
    const babyId = this.who?.baby_id ?? null;
    const isBaby = (row: { child_id: string }) => row.child_id === babyId;
    const sleeps = await liveSleeps();
    this.sleeps = sleeps.filter((s) => !isBaby(s));
    this.babySleeps = sleeps.filter(isBaby);
    this.days = (await liveDays()).filter((d) => !isBaby(d));
    this.baths = await liveBaths();
    const habits = await liveHabits();
    this.habitsRaw = habits.filter((h) => !isBaby(h));
    this.babyHabitsRaw = habits.filter(isBaby);
    const growth = await liveGrowth();
    this.growth = growth.filter((g) => !isBaby(g));
    this.babyGrowth = growth.filter(isBaby);
    this.feeds = await liveFeeds();
    this.unsent = await unsentCount();
    this.now = Date.now();
    void this.planReminders();
    void this.closeLiveIfOff();
  }

  /** Tell the reminder server what is due, whenever the picture changes. */
  async planReminders() {
    const who = this.who;
    if (!supabase || !this.signedIn || !who || who.user_id === 'local') return;
    try {
      // The toddler's first: should Supabase not know the baby's kinds yet, his still go up.
      const tz = this.settings.time_zone;
      await writeReminders(who.household_id, plannedReminders(this.input, this.child.name));
      if (!this.babyMissing && (this.babySleeps.length || this.feeds.length)) {
        await writeReminders(who.household_id, babyReminders(this.babyInput, this.baby.name, (ms) => clockAt(ms, tz)));
      }
      // The newer kinds last: until Supabase knows them, the ones above still go up.
      await writeReminders(who.household_id, screenCheckReminders(this.habits, Date.now(), tz, this.child.name));
      if (!this.babyMissing && this.baby.birth_at) {
        await writeReminders(who.household_id, tummyReminders(this.babyInput, this.babyHabits as GuessedHabit[], this.baby.name));
      }
    } catch {
      // The next refresh tries again; logging must never wait on reminders.
    }
  }

  private async act<T>(run: (who: Identity) => Promise<T>): Promise<T> {
    const who = this.who ?? (await identity());
    const result = await run(who);
    await this.refresh();
    void this.sync();
    return result;
  }

  /** The same, for the baby: his rows carry his id. */
  private actBaby<T>(run: (who: Identity) => Promise<T>): Promise<T> {
    return this.act((who) => run({ ...who, child_id: who.baby_id }));
  }

  // --- The undo strip ------------------------------------------------------------
  //
  // Every one-tap log says what it did, with Undo for a wrong tap and 5, 15 or 30
  // minutes earlier for a late one. Each runs through act(), so it syncs as usual.

  private told(
    text: string,
    undo?: () => Promise<unknown>,
    earlier?: { at: number; floor?: number; set: (ms: number) => Promise<unknown> }
  ) {
    const run = (step: () => Promise<unknown>) => this.act(async () => void (await step()));
    ui.tell({
      text,
      undo: undo && (() => run(undo)),
      earlier: earlier && { at: earlier.at, floor: earlier.floor ?? 0, set: (ms) => run(() => earlier.set(ms)) }
    });
  }

  /** "6:36 a.m." in the household's zone */
  private clock(ms: number) {
    return clockAt(ms, this.settings.time_zone);
  }

  // --- The baby's sleep ------------------------------------------------------------

  /** Where he is up from, for "earlier" never to go before it. */
  private babyUpSince(): number {
    return this.babyState.state === 'awake' ? this.babyState.since : 0;
  }

  /** Down in his crib or bassinet, not asleep yet. Night or nap follows the time and his day. */
  async babyPutDown() {
    const kind = babyGuessKind(this.babyInput, Date.now());
    const at = Date.now();
    const row = await this.actBaby((who) => createSleep(who, kind, { in_bed_at: new Date(at).toISOString(), place: 'bed' }));
    this.told(`Put down at ${this.clock(at)}`, () => deleteSleep(row.id), {
      at,
      floor: this.babyUpSince(),
      set: (ms) => updateSleep(row.id, { in_bed_at: new Date(ms).toISOString() })
    });
  }

  /** Asleep now: the sleep he was put down for, or a new one (held, the car, the stroller). */
  async babyFellAsleep(kind?: SleepKind, place?: Place) {
    const at = Date.now();
    const now = new Date(at).toISOString();
    const cur = this.babyCurrent;
    if (cur && !cur.asleep_at && !cur.guess?.made) {
      await this.actBaby(() => updateSleep(cur.id, { asleep_at: now, ...(kind ? { kind } : {}) }));
      this.told(`Asleep at ${this.clock(at)}`, () => updateSleep(cur.id, { asleep_at: null, kind: cur.kind }), {
        at,
        floor: Date.parse(cur.in_bed_at!),
        set: (ms) => updateSleep(cur.id, { asleep_at: new Date(ms).toISOString() })
      });
      return;
    }
    const chosen = kind ?? babyGuessKind(this.babyInput, at);
    const floor = this.babyUpSince();
    const row = await this.actBaby((who) => createSleep(who, chosen, { asleep_at: now, place: place ?? null }));
    this.told(`Asleep at ${this.clock(at)}`, () => deleteSleep(row.id), {
      at,
      floor,
      set: (ms) => updateSleep(row.id, { asleep_at: new Date(ms).toISOString() })
    });
  }

  async babyNotSleeping() {
    const cur = this.babyCurrent;
    if (!cur || cur.guess?.made) return;
    await this.actBaby(() => deleteSleep(cur.id));
    this.told('Put-down taken off', () => updateSleep(cur.id, { deleted_at: null }));
  }

  /**
   * A sleep the app only guessed becomes a logged one when a parent acts on it:
   * its start goes in as guessed, and the parent's tap supplies the rest.
   */
  private async babyMadeReal(s: BabySleep, fields: Partial<Sleep>): Promise<Sleep> {
    return this.actBaby((who) => createSleep(who, s.kind, { asleep_at: s.asleep_at, place: 'bed', ...fields }));
  }

  /** End a nap, or start a night waking. */
  async babyWoke() {
    const cur = this.babyCurrent;
    if (!cur) return;
    const at = Date.now();
    const now = new Date(at).toISOString();
    const start = Date.parse(cur.asleep_at ?? cur.in_bed_at!);
    if (cur.guess?.made) {
      const row = await this.babyMadeReal(cur, cur.kind === 'night' ? { wakings: [{ start: now, end: null }] } : { woke_at: now });
      this.told(cur.kind === 'night' ? `Awake at ${this.clock(at)}` : `Woke up at ${this.clock(at)}`, () => deleteSleep(row.id));
      return;
    }
    if (cur.kind !== 'night') {
      await this.actBaby(() => updateSleep(cur.id, { woke_at: now }));
      this.told(`Woke up at ${this.clock(at)}`, () => updateSleep(cur.id, { woke_at: null }), {
        at,
        floor: start,
        set: (ms) => updateSleep(cur.id, { woke_at: new Date(ms).toISOString() })
      });
      return;
    }
    const before = plain(cur.wakings);
    const floor = Math.max(start, ...before.map((w) => (w.end ? Date.parse(w.end) : 0)));
    await this.actBaby(() => updateSleep(cur.id, { wakings: [...before, { start: now, end: null }] }));
    this.told(`Awake at ${this.clock(at)}`, () => updateSleep(cur.id, { wakings: before }), {
      at,
      floor,
      set: (ms) => updateSleep(cur.id, { wakings: [...before, { start: new Date(ms).toISOString(), end: null }] })
    });
  }

  async babyBackAsleep() {
    const cur = this.babyCurrent;
    if (!cur || cur.guess?.made) return;
    const at = Date.now();
    const before = plain(cur.wakings);
    const open = before.find((w) => !w.end);
    const close = (ms: number) => before.map((w) => (w.end ? w : { ...w, end: new Date(ms).toISOString() }));
    await this.actBaby(() => updateSleep(cur.id, { wakings: close(at) }));
    this.told(`Back asleep at ${this.clock(at)}`, () => updateSleep(cur.id, { wakings: before }), {
      at,
      floor: open ? Date.parse(open.start) : 0,
      set: (ms) => updateSleep(cur.id, { wakings: close(ms) })
    });
  }

  /** The night is over. If he was already awake, it ended when that waking began. */
  async babyUpForTheDay() {
    const cur = this.babyCurrent;
    if (!cur) return;
    const at = Date.now();
    if (cur.guess?.made) {
      const row = await this.babyMadeReal(cur, { woke_at: new Date(at).toISOString() });
      this.told(`Up for the day at ${this.clock(at)}`, () => deleteSleep(row.id));
      return;
    }
    const before = plain(cur.wakings);
    const open = before.find((w) => !w.end);
    const woke = open ? Date.parse(open.start) : at;
    await this.actBaby(() => updateSleep(cur.id, { woke_at: new Date(woke).toISOString(), wakings: before.filter((w) => w !== open) }));
    this.told(`Up for the day at ${this.clock(woke)}`, () => updateSleep(cur.id, { woke_at: null, wakings: before }), {
      at: woke,
      floor: Date.parse(cur.asleep_at ?? cur.in_bed_at!),
      set: (ms) => updateSleep(cur.id, { woke_at: new Date(ms).toISOString() })
    });
  }

  /**
   * "Looks right": what the app guessed in the last day goes in as logged, so it
   * counts like anything else from then on.
   */
  async confirmBabyGuesses() {
    const { sleeps, feeds } = this.babyGuesses;
    const tummy = this.tummy.today.filter((h) => h.guess);
    await this.actBaby(async (who) => {
      for (const s of sleeps) {
        if (s.guess?.made) {
          await createSleep(who, s.kind, { asleep_at: s.asleep_at, woke_at: s.woke_at, place: 'bed' });
          continue;
        }
        await updateSleep(s.id, {
          ...(s.guess?.asleep ? { asleep_at: s.asleep_at } : {}),
          ...(s.guess?.end ? { woke_at: s.woke_at } : {}),
          ...(s.guess?.wakings || s.guess?.end ? { wakings: plain(s.wakings) } : {})
        });
      }
      for (const f of feeds) {
        await updateFeed(f.id, { end_at: f.end_at, left_sec: f.left_sec, right_sec: f.right_sec, side: null, side_since: null });
      }
      for (const h of tummy) await updateHabit(h.id, { end_at: h.end_at });
    });
  }

  saveBabySleep(id: string | null, kind: SleepKind, draft: Partial<Sleep>) {
    const fields = plain(draft);
    if (id) return this.actBaby(() => updateSleep(id, { kind, ...fields }));
    return this.actBaby((who) => createSleep(who, kind, fields));
  }

  /** The baby's sleeps that belong to a date, earliest first. */
  babySleepsOn(date: DateKey): Sleep[] {
    const tz = this.settings.time_zone;
    return this.babySleeps
      .filter((s) => (s.asleep_at || s.in_bed_at) && dayOf(s, tz) === date)
      .sort((a, b) => Date.parse(a.asleep_at ?? a.in_bed_at!) - Date.parse(b.asleep_at ?? b.in_bed_at!));
  }

  // --- The baby's feeds ---------------------------------------------------------------

  private runningFeed(): Feed | null {
    const open = this.feed.running;
    return open ? (this.feeds.find((f) => f.id === open.id) ?? null) : null;
  }

  /** The seconds so far, with the side that was running added in. */
  private banked(f: Feed, at: number): Pick<Feed, 'left_sec' | 'right_sec'> {
    const s = nursingSeconds(f, at);
    return { left_sec: s.left, right_sec: s.right };
  }

  /**
   * A side's button: starts a feed on that side, switches to it, or pauses it
   * when it is the one running.
   */
  async nurse(side: Side) {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const f = this.runningFeed();
    if (!f) {
      const row = await this.actBaby((who) =>
        createFeed(who, { method: 'breast', start_at: iso, side, side_since: iso, last_side: side })
      );
      this.told(`Nursing on the ${side} from ${this.clock(now)}`, () => deleteFeed(row.id));
      this.showLive();
      return;
    }
    if (f.side === side) return this.actBaby(() => updateFeed(f.id, { ...this.banked(f, now), side: null, side_since: null }));
    return this.actBaby(() => updateFeed(f.id, { ...this.banked(f, now), side, side_since: iso, last_side: side }));
  }

  /** Done nursing: the running side stops and the feed ends now. */
  async finishNursing() {
    const f = this.runningFeed();
    if (!f) return;
    const now = Date.now();
    const before = { left_sec: f.left_sec, right_sec: f.right_sec, side: f.side, side_since: f.side_since, end_at: f.end_at };
    await this.actBaby(() =>
      updateFeed(f.id, { ...this.banked(f, now), side: null, side_since: null, end_at: new Date(now).toISOString() })
    );
    this.told(`Done nursing at ${this.clock(now)}`, () => updateFeed(f.id, before));
  }

  /** A bottle now (or a feed entered after the fact). */
  addFeed(fields: FeedFields) {
    const draft = plain(fields);
    return this.actBaby((who) => createFeed(who, draft));
  }

  saveFeed(id: string, changes: Partial<Feed>) {
    const draft = plain(changes);
    return this.actBaby(() => updateFeed(id, draft));
  }

  removeFeed(id: string) {
    return this.actBaby(() => deleteFeed(id));
  }

  /** A quick bottle of the usual amount. */
  async bottle(ml: number, milk: Milk) {
    const at = Date.now();
    const iso = new Date(at).toISOString();
    const row = await this.addFeed({ method: 'bottle', start_at: iso, end_at: iso, bottle_ml: ml, milk });
    this.told(`Bottle ${ml} mL at ${this.clock(at)}`, () => deleteFeed(row.id), {
      at,
      set: (ms) => {
        const t = new Date(ms).toISOString();
        return updateFeed(row.id, { start_at: t, end_at: t });
      }
    });
  }

  // --- Fussy spells and tummy time ---------------------------------------------------------

  /** One tap: he is fussy now. */
  async logFussy(at: string = new Date().toISOString()) {
    const row = await this.actBaby((who) => createHabit(who, 'fussy', { start_at: at, end_at: at }));
    this.told(`Fussy at ${this.clock(Date.parse(at))}`, () => deleteHabit(row.id), {
      at: Date.parse(at),
      set: (ms) => {
        const t = new Date(ms).toISOString();
        return updateHabit(row.id, { start_at: t, end_at: t });
      }
    });
    return row;
  }

  /** Tummy time from now. Starting it while it runs does nothing. */
  async startTummy() {
    if (this.tummy.running) return;
    const at = Date.now();
    const row = await this.actBaby((who) => createHabit(who, 'tummy', { start_at: new Date(at).toISOString() }));
    this.told(`Tummy time from ${this.clock(at)}`, () => deleteHabit(row.id), {
      at,
      set: (ms) => updateHabit(row.id, { start_at: new Date(ms).toISOString() })
    });
    this.showLive();
  }

  async stopTummy() {
    const running = this.babyHabitsRaw.filter((h) => h.kind === 'tummy' && !h.end_at && !h.deleted_at);
    const shown = this.tummy.running;
    if (!running.length || !shown) return;
    const at = Date.now();
    await this.actBaby(async () => {
      for (const h of running) await updateHabit(h.id, { end_at: new Date(at).toISOString() });
    });
    this.told(`Tummy time done at ${this.clock(at)}`, () => updateHabit(shown.id, { end_at: null }), {
      at,
      floor: Date.parse(shown.start_at),
      set: (ms) => updateHabit(shown.id, { end_at: new Date(ms).toISOString() })
    });
    void closeLive('tummy');
  }

  /** "We just did 5 minutes": a spell that ended now. */
  async addTummy(minutes: number) {
    const end = Date.now();
    const start = end - minutes * 60_000;
    const row = await this.actBaby((who) =>
      createHabit(who, 'tummy', { start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString() })
    );
    this.told(`${minutes} min of tummy time added`, () => deleteHabit(row.id));
  }

  /** A tummy spell or a fussy tap from the sheet. */
  saveBabyHabit(id: string | null, kind: 'tummy' | 'fussy', start_at: string, end_at: string | null, note: string | null) {
    if (id) return this.actBaby(() => updateHabit(id, { start_at, end_at, note }));
    return this.actBaby((who) => createHabit(who, kind, { start_at, end_at, note }));
  }

  async saveBaby(draft: Child) {
    const next = plain(draft);
    await saveBaby(next);
    this.baby = next;
    const who = this.who;
    if (supabase && this.signedIn && who && who.user_id !== 'local' && !this.babyMissing) {
      try {
        await pushChild(who.baby_id, next);
        await setMeta('baby_dirty', false);
        return;
      } catch {
        // falls through to the flag, and goes up on the next sign-in
      }
    }
    await setMeta('baby_dirty', true);
  }

  // --- Live logging -----------------------------------------------------------

  /** A bath logged in the last two hours was part of this bedtime, so the sleep notes it. */
  private bathJustNow(): Activity[] {
    const now = Date.now();
    return this.baths.some((b) => Date.parse(b.at) <= now && now - Date.parse(b.at) <= 2 * 3_600_000) ? ['bath'] : [];
  }

  /**
   * A sleep is starting: a screen still on stops now, and so does a daytime
   * soother, which then counts as going down with it. Returns what Undo puts back.
   */
  private async endHabitsForSleep(at: string): Promise<{ soother?: boolean; restore: () => Promise<void> }> {
    const running = this.habits.filter((h) => (h.kind === 'screen' || h.kind === 'soother') && !h.end_at);
    for (const h of running) await updateHabit(h.id, { end_at: at });
    if (running.length) void this.closeLiveIfOff();
    const restore = async () => {
      for (const h of running) await updateHabit(h.id, { end_at: null });
    };
    return { ...(running.some((h) => h.kind === 'soother') ? { soother: true } : {}), restore };
  }

  /** When he was last up, for "earlier" never to go before it. */
  private upSince(): number {
    return this.lastUp?.at ?? 0;
  }

  /** Into bed now. The kind follows the time of day and can be changed on the card. */
  async putToBed() {
    const kind = guessKind(this.input, 'bed', Date.now());
    const activities = this.bathJustNow();
    const at = Date.now();
    const now = new Date(at).toISOString();
    const floor = this.upSince();
    let restore = async () => {};
    const row = await this.act(async (who) => {
      const { restore: back, ...soother } = await this.endHabitsForSleep(now);
      restore = back;
      return createSleep(who, kind, { in_bed_at: now, place: 'bed', activities, ...soother });
    });
    this.told(
      `In bed at ${this.clock(at)}`,
      async () => {
        await deleteSleep(row.id);
        await restore();
      },
      { at, floor, set: (ms) => updateSleep(row.id, { in_bed_at: new Date(ms).toISOString() }) }
    );
  }

  /** Asleep now: either the sleep he is in bed for, or a new one (a catnap in the car). */
  async fellAsleep(kind?: SleepKind, place?: Place) {
    const at = Date.now();
    const now = new Date(at).toISOString();
    const cur = this.current;
    let restore = async () => {};
    if (cur && !cur.asleep_at) {
      const was = cur.kind;
      await this.act(async () => {
        const { restore: back, ...soother } = await this.endHabitsForSleep(now);
        restore = back;
        return updateSleep(cur.id, { asleep_at: now, ...(kind ? { kind } : {}), ...soother });
      });
      this.told(
        `Asleep at ${this.clock(at)}`,
        async () => {
          await updateSleep(cur.id, { asleep_at: null, kind: was });
          await restore();
        },
        { at, floor: Date.parse(cur.in_bed_at!), set: (ms) => updateSleep(cur.id, { asleep_at: new Date(ms).toISOString() }) }
      );
      return;
    }
    const chosen = kind ?? guessKind(this.input, 'asleep', at);
    const activities = chosen === 'catnap' ? [] : this.bathJustNow();
    const floor = this.upSince();
    const row = await this.act(async (who) => {
      const { restore: back, ...soother } = await this.endHabitsForSleep(now);
      restore = back;
      return createSleep(who, chosen, { asleep_at: now, place: place ?? null, activities, ...soother });
    });
    this.told(
      `Asleep at ${this.clock(at)}`,
      async () => {
        await deleteSleep(row.id);
        await restore();
      },
      { at, floor, set: (ms) => updateSleep(row.id, { asleep_at: new Date(ms).toISOString() }) }
    );
  }

  /** He never fell asleep: drop the in-bed record. */
  async notSleeping() {
    const cur = this.current;
    if (!cur) return;
    await this.act(() => deleteSleep(cur.id));
    this.told('In-bed time taken off', () => updateSleep(cur.id, { deleted_at: null }));
  }

  /**
   * Last night went unlogged: log it now, put to bed at the time he is taken
   * as asleep and never marked asleep, so that time stays an assumption.
   */
  private logAssumedNight(fields: Partial<Sleep>) {
    const night = this.nightAssumed;
    if (!night) return;
    const in_bed_at = new Date(night.start).toISOString();
    return this.act((who) => createSleep(who, 'night', { in_bed_at, place: 'bed', ...fields }));
  }

  /** End a nap, or start a night waking. */
  async wokeUp() {
    const cur = this.current;
    const at = Date.now();
    const now = new Date(at).toISOString();
    if (!cur) {
      const row = await this.logAssumedNight({ wakings: [{ start: now, end: null }] });
      if (row) this.told(`Awake at ${this.clock(at)}`, () => deleteSleep(row.id));
      return;
    }
    const start = Date.parse(cur.asleep_at ?? cur.in_bed_at!);
    if (cur.kind !== 'night') {
      await this.act(() => updateSleep(cur.id, { woke_at: now }));
      this.told(`Woke up at ${this.clock(at)}`, () => updateSleep(cur.id, { woke_at: null }), {
        at,
        floor: start,
        set: (ms) => updateSleep(cur.id, { woke_at: new Date(ms).toISOString() })
      });
      return;
    }
    const before = plain(cur.wakings);
    const floor = Math.max(start, ...before.map((w) => (w.end ? Date.parse(w.end) : 0)));
    await this.act(() => updateSleep(cur.id, { wakings: [...before, { start: now, end: null }] }));
    this.told(`Awake at ${this.clock(at)}`, () => updateSleep(cur.id, { wakings: before }), {
      at,
      floor,
      set: (ms) => updateSleep(cur.id, { wakings: [...before, { start: new Date(ms).toISOString(), end: null }] })
    });
  }

  async backAsleep() {
    const cur = this.current;
    if (!cur) return;
    const at = Date.now();
    const before = plain(cur.wakings);
    const open = before.find((w) => !w.end);
    const close = (ms: number) => before.map((w) => (w.end ? w : { ...w, end: new Date(ms).toISOString() }));
    await this.act(() => updateSleep(cur.id, { wakings: close(at) }));
    this.told(`Back asleep at ${this.clock(at)}`, () => updateSleep(cur.id, { wakings: before }), {
      at,
      floor: open ? Date.parse(open.start) : 0,
      set: (ms) => updateSleep(cur.id, { wakings: close(ms) })
    });
  }

  /** The night is over. If he was already awake, the night ended when that waking began. */
  async upForTheDay() {
    const cur = this.current;
    const at = Date.now();
    if (!cur) {
      const row = await this.logAssumedNight({ woke_at: new Date(at).toISOString() });
      if (row) this.told(`Up for the day at ${this.clock(at)}`, () => deleteSleep(row.id));
      return;
    }
    const before = plain(cur.wakings);
    const open = before.find((w) => !w.end);
    const woke = open ? Date.parse(open.start) : at;
    await this.act(() => updateSleep(cur.id, { woke_at: new Date(woke).toISOString(), wakings: before.filter((w) => w !== open) }));
    this.told(`Up for the day at ${this.clock(woke)}`, () => updateSleep(cur.id, { woke_at: null, wakings: before }), {
      at: woke,
      floor: Date.parse(cur.asleep_at ?? cur.in_bed_at!),
      set: (ms) => updateSleep(cur.id, { woke_at: new Date(ms).toISOString() })
    });
  }

  setKind(id: string, kind: SleepKind) {
    return this.act(() => updateSleep(id, { kind }));
  }

  setMood(id: string, mood: Mood | null) {
    return this.act(() => updateSleep(id, { mood }));
  }

  /** What he did before this sleep. */
  setActivities(id: string, activities: Activity[]) {
    const list = plain(activities);
    return this.act(() => updateSleep(id, { activities: list }));
  }

  // --- Baths ----------------------------------------------------------------------

  logBath(at: string = new Date().toISOString(), note: string | null = null) {
    return this.act((who) => createBath(who, at, note));
  }

  saveBath(id: string, at: string, note: string | null) {
    return this.act(() => updateBath(id, { at, note }));
  }

  removeBath(id: string) {
    return this.act(() => deleteBath(id));
  }

  // --- Growth ---------------------------------------------------------------------

  /** For whichever child is on screen. */
  addGrowth(fields: GrowthFields) {
    if (ui.kid === 'baby') return this.actBaby((who) => createGrowth(who, fields));
    return this.act((who) => createGrowth(who, fields));
  }

  saveGrowth(id: string, fields: GrowthFields) {
    return this.act(() => updateGrowth(id, fields));
  }

  removeGrowth(id: string) {
    return this.act(() => deleteGrowth(id));
  }

  // --- Screens and the soother --------------------------------------------------------

  /**
   * A screen or a daytime soother, from now. Starting one that is already on does
   * nothing. Older ones the app took as off get that time written in.
   */
  async startHabit(kind: 'screen' | 'soother') {
    if (this.habits.some((h) => h.kind === kind && !h.end_at)) return;
    const at = Date.now();
    const stale = settleOpen(this.habitsRaw, kind, at);
    const row = await this.act(async (who) => {
      for (const s of stale) await updateHabit(s.id, { end_at: s.end_at });
      return createHabit(who, kind, { start_at: new Date(at).toISOString() });
    });
    this.told(`${kind === 'screen' ? 'Screen on' : 'Soother in'} at ${this.clock(at)}`, () => deleteHabit(row.id), {
      at,
      set: (ms) => updateHabit(row.id, { start_at: new Date(ms).toISOString() })
    });
    if (kind === 'screen') this.showLive();
  }

  /** Stops every running one of the kind, in case both phones started it. */
  async stopHabit(kind: 'screen' | 'soother') {
    const running = this.habits.filter((h) => h.kind === kind && !h.end_at);
    if (!running.length) return;
    const at = Date.now();
    const now = new Date(at).toISOString();
    const last = running.at(-1)!;
    await this.act(async () => {
      for (const h of running) await updateHabit(h.id, { end_at: now });
    });
    this.told(
      `${kind === 'screen' ? 'Screen off' : 'Soother out'} at ${this.clock(at)}`,
      async () => {
        for (const h of running) await updateHabit(h.id, { end_at: null });
      },
      { at, floor: Date.parse(last.start_at), set: (ms) => updateHabit(last.id, { end_at: new Date(ms).toISOString() }) }
    );
    if (kind === 'screen') void closeLive('screen');
  }

  /**
   * "Still on": the screen keeps counting and asks again in 30 minutes. Also
   * brings back a screen the app had taken as off, when it never went off.
   */
  async screenStillOn() {
    const latest = stillOnTarget(this.habitsRaw, Date.now());
    if (!latest) return;
    const now = new Date().toISOString();
    await this.act(() => updateHabit(latest.id, { checked_at: now }));
    this.told(`Still on: asks again at ${this.clock(Date.now() + CHECK_MIN * 60_000)}`);
    this.showLive();
  }

  /** The screen the app took as off really did go off then: it goes in as logged. */
  async confirmHabit(id: string) {
    const h = this.habits.find((x) => x.id === id);
    if (!h?.end_at) return;
    await this.act(() => updateHabit(id, { end_at: h.end_at }));
  }

  saveHabit(id: string | null, kind: 'screen' | 'soother', start_at: string, end_at: string | null, note: string | null) {
    if (id) return this.act(() => updateHabit(id, { start_at, end_at, note }));
    return this.act((who) => createHabit(who, kind, { start_at, end_at, note }));
  }

  removeHabit(id: string) {
    return this.act(() => deleteHabit(id));
  }

  // --- The running ones in the notification shade -----------------------------------------
  //
  // On the phone that starts a screen, tummy time or nursing, a notification
  // stays in the shade while it runs, with the button that stops it (Android;
  // an iPhone shows the notification without buttons, and a tap opens the app).

  /** Show (or refresh) what runs now; called after a start on this phone. */
  showLive() {
    const tz = this.settings.time_zone;
    const at = (ms: number) => clockAt(ms, tz);
    const screen = this.screen.running;
    if (screen) {
      const left = SCREEN_LIMIT_MIN - this.screen.totalMin;
      const ask = checkFrom(screen) + CHECK_MIN * 60_000;
      void showLive({
        kind: 'screen',
        title: left > 0 ? `TV on: ${dur(left)} left today` : `TV on: ${dur(-left)} over the hour`,
        body: tidy(
          `On since ${at(Date.parse(screen.start_at))}.${left > 0 ? ` The hour is used up at about ${at(Date.now() + left * 60_000)}.` : ''} Asks at ${at(ask)} if it is still on.`
        ),
        since: Date.parse(screen.start_at),
        actions: [{ action: 'screen_off', title: 'Screen off' }]
      });
    }
    const tummy = this.tummy.running;
    if (tummy) {
      const left = this.tummy.goalMin - this.tummy.doneMin;
      void showLive({
        kind: 'tummy',
        title: left > 0 ? `Tummy time: ${dur(left)} to go today` : 'Tummy time: goal reached',
        body: tidy(`Started ${at(Date.parse(tummy.start_at))}. The goal at his age is ${this.tummy.goalMin} minutes a day.`),
        since: Date.parse(tummy.start_at),
        actions: [{ action: 'tummy_done', title: 'Done' }]
      });
    }
    const feed = this.feed.running;
    if (feed) {
      void showLive({
        kind: 'nursing',
        title: `Nursing${feed.side ? ` on the ${feed.side}` : ''}`,
        body: tidy(`Started ${at(Date.parse(feed.start_at))}.`),
        since: Date.parse(feed.start_at),
        actions: [{ action: 'nurse_done', title: 'Done nursing' }]
      });
    }
  }

  /** Take away a shade notification whose screen, spell or feed has stopped (on either phone). */
  async closeLiveIfOff() {
    if (!this.screen.running) await closeLive('screen');
    if (!this.tummy.running) await closeLive('tummy');
    if (!this.feed.running) await closeLive('nursing');
  }

  /** Whether he went down with the soother for a sleep (null: not said). */
  setSleepSoother(id: string, soother: boolean | null) {
    return this.act(() => updateSleep(id, { soother }));
  }

  /** Mark the open night waking as one where the soother went back in, or undo it. */
  setWakingSoother(soother: boolean) {
    const cur = this.current;
    if (!cur) return;
    const wakings = plain(cur.wakings).map((w) => (w.end ? w : { ...w, soother }));
    return this.act(() => updateSleep(cur.id, { wakings }));
  }

  /** Move the weaning plan to a stage (1 to 4), or stop it (0). */
  setWeanStage(stage: number) {
    return this.act((who) => createHabit(who, 'wean', { start_at: new Date().toISOString(), stage }));
  }

  // --- Editing ------------------------------------------------------------------

  saveSleep(id: string | null, kind: SleepKind, draft: Partial<Sleep>) {
    const fields = plain(draft);
    if (id) return this.act(() => updateSleep(id, { kind, ...fields }));
    return this.act((who) => createSleep(who, kind, fields));
  }

  removeSleep(id: string) {
    return this.act(() => deleteSleep(id));
  }

  saveDay(date: DateKey, draft: Partial<Pick<DayRow, 'override' | 'off_tag' | 'no_nap' | 'note'>>) {
    const changes = plain(draft);
    return this.act((who) => saveDay(who, date, changes));
  }

  dayRow(date: DateKey): DayRow | null {
    return this.days.find((d) => d.date === date) ?? null;
  }

  // --- The nap card --------------------------------------------------------------

  /** The nap the Nap card shows for a date: the nap marked daycare, else the first nap. */
  napOn(date: DateKey): Sleep | null {
    const naps = this.sleepsOn(date).filter((s) => s.kind === 'nap');
    return naps.find((s) => s.place === 'daycare') ?? naps[0] ?? null;
  }

  /**
   * Nap times from the Nap card ('HH:MM'). Still to come, they become the
   * day's planned window; already over, they become the nap itself, at daycare
   * on a daycare day and in his bed on any other.
   */
  async setNap(date: DateKey, from: string, to: string): Promise<NapEntry> {
    const entry = napEntry(date, parseClock(from), parseClock(to), Date.now(), this.settings.time_zone);
    if (entry.kind === 'error') return entry;
    if (entry.kind === 'plan') {
      const override = { ...plain(this.dayRow(date)?.override ?? {}), nap_start: from, nap_end: to };
      await this.saveDay(date, { override, no_nap: false });
      return entry;
    }
    const existing = this.napOn(date);
    await this.saveSleep(existing?.id ?? null, 'nap', {
      asleep_at: new Date(entry.startAt).toISOString(),
      woke_at: new Date(entry.endAt).toISOString(),
      place: existing?.place ?? (this.history.schedule(date).daycare ? 'daycare' : 'bed')
    });
    if (this.dayRow(date)?.no_nap) await this.saveDay(date, { no_nap: false });
    return entry;
  }

  /** Back to the usual nap window for a date. */
  async usualNapWindow(date: DateKey) {
    const { nap_start: _start, nap_end: _end, ...rest } = plain(this.dayRow(date)?.override ?? {});
    await this.saveDay(date, { override: rest });
  }

  /** No nap on a date, by daycare's report or a parent's (or, with false, that he napped after all). */
  async setNoNap(date: DateKey, noNap: boolean) {
    await this.saveDay(date, { no_nap: noNap });
  }

  /** Whether he is at daycare on a date, against the usual daycare days. */
  async setDaycare(date: DateKey, attending: boolean) {
    const { daycare: _was, ...rest } = plain(this.dayRow(date)?.override ?? {});
    const usual = this.settings.daycare_days.includes(isoWeekday(date));
    await this.saveDay(date, { override: attending === usual ? rest : { ...rest, daycare: attending } });
  }

  /** Sleeps that belong to a date, earliest first. */
  sleepsOn(date: DateKey): Sleep[] {
    const tz = this.settings.time_zone;
    return this.sleeps
      .filter((s) => (s.asleep_at || s.in_bed_at) && dayOf(s, tz) === date)
      .sort((a, b) => Date.parse(a.asleep_at ?? a.in_bed_at!) - Date.parse(b.asleep_at ?? b.in_bed_at!));
  }

  async saveSettings(next: AppSettings) {
    const stamped = { ...plain(next), updated_at: new Date().toISOString() };
    await saveSettings(stamped);
    await setMeta('settings_dirty', true);
    this.settings = stamped;
    void this.sync();
  }

  async saveChild(draft: Child) {
    const next = plain(draft);
    await saveChild(next);
    this.child = next;
    const who = this.who;
    if (supabase && this.signedIn && who && who.user_id !== 'local') {
      try {
        await pushChild(who.child_id, next);
        await setMeta('child_dirty', false);
        return;
      } catch {
        // falls through to the flag, and goes up on the next sign-in
      }
    }
    await setMeta('child_dirty', true);
  }

  /** Every sleep, for the CSV export. */
  async allSleeps() {
    const babyId = this.who?.baby_id;
    return (await db.sleeps.toArray()).filter((s) => s.child_id !== babyId);
  }
}

export const app = new AppState();
