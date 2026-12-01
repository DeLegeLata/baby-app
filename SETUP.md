# Setup

A toddler sleep tracker: it logs his naps and nights, learns his pattern, and
recommends tonight's bedtime and tomorrow's wake-up within his daily schedule.

The app runs with no backend: everything logs to the phone it is on. Sync
between the two phones and the reminders need a free Supabase project.

**Already running the newborn version?** Skip to step 4b, then step 6. The
feed and diaper rows stay in the database untouched; the app no longer shows
them.

## 1. Run it locally

```bash
npm install
npm run dev     # http://localhost:5173/baby-app/
npm test        # the sleep engine and the time-zone rules
npm run build   # production build into dist/
```

## 2. Create the Supabase project

1. Make a free project in the region closest to home. Keep the database password
   somewhere safe.
2. Open the SQL editor and run [`supabase/schema.sql`](supabase/schema.sql). It
   creates the tables, the row-level security policies and the realtime
   publication.
3. In Project Settings → API keys, copy the **publishable** key
   (`sb_publishable_...`). The secret key is not needed until the reminders are
   built, and it must never go in this repo.

## 3. Point the app at it

Create `.env.local` (it is git-ignored) with:

```bash
VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

For the deployed build, the same two values go in GitHub as repository variables
(Settings -> Secrets and variables -> Actions -> Variables), not secrets: they end
up in the JavaScript either way, which is fine, since row-level security is
what protects the data.

## 4. Make the two accounts and the household

In Authentication → Users, add both parents with **Add user → Create new user**
and a password each. Tick "Auto Confirm User".

Then paste this into the SQL editor. It makes every account that exists a member
of the one household, so create both users first and run it after. Nothing has
to be copied by hand, and running it twice is harmless.

```sql
with
  home as (
    insert into households (name, time_zone)
    select 'Home', 'America/Toronto'
    where not exists (select 1 from households)
    returning id
  ),
  household as (select id from home union all select id from households limit 1),
  baby as (
    insert into babies (household_id, name)
    select household.id, 'Baby' from household
    where not exists (select 1 from babies)
    returning id
  )
insert into members (household_id, user_id, display_name)
select household.id, u.id, split_part(u.email, '@', 1)
from household
cross join auth.users u
on conflict do nothing;

-- check
select h.name, b.name as baby, count(m.*) as members
from households h
left join babies b on b.household_id = h.id
left join members m on m.household_id = h.id
group by 1, 2;
```

It should report one household, one baby and **2** members.

Then turn **off** new sign-ups in Authentication → Sign In / Providers, so the
two accounts are the only ones. In Authentication → URL Configuration, set the
Site URL to `https://delegelata.github.io/baby-app/` and add
`https://delegelata.github.io/baby-app/**` and
`https://delegelata.github.io/watch-pick/**` as redirect URLs, so a
password-reset email opens the app rather than `localhost`.

### 4b. Add the toddler

The SQL editor runs SQL, not file names: open
[`supabase/toddler.sql`](supabase/toddler.sql) on GitHub, use **Copy raw file**
(the two-squares button above the code), paste it into a new query in the SQL
editor, and run it. It adds the toddler's row (marked `role = 'toddler'`), the
`sleeps`, `days`, `baths`, `habits` and `growth` tables, the reminder tables, their row-level
security and realtime, and a reminder secret kept in Supabase Vault. Running it
again is harmless, and is how a later version of the file is applied: after an
update, paste and run it once more. The last query should list the household
with its toddler.

Signing in on a phone adopts that household and toddler, and anything logged
before sign-in is re-pointed at them and uploaded.

### 4c. Enter his schedule

On either phone, open Settings and fill in his name, birth date (it picks the
sleep guideline for his age) and his daily schedule: the must-be-up time, the
daycare nap window, the latest bedtime, and any times he must stay awake, such
as the drive home. **The times shipped in the app are placeholders.** The
"starting points" are what the app assumes until about a week of logging
replaces them. Settings are shared with the other phone on save.

## 5. Keep the free project awake

Supabase pauses a free project after 7 days without activity. The
[`keepalive`](.github/workflows/keepalive.yml) workflow prevents that by calling
`keepalive()` from the end of `supabase/schema.sql` once a day, which overwrites
a single timestamp row. The workflow re-enables itself on every run, because
GitHub turns off scheduled workflows in a public repo after 60 days without a
commit. If the project is paused anyway, restore it from the Supabase dashboard
within 90 days.

## 6. Reminders on the phones

Each phone that turns reminders on gets a notification 30 minutes before the
bedtime routine (the lead time is in Settings), one when it is time to wake him
in the morning, and one on a day a bath is due (at the time set in Settings).
Two nudges to log what happened come every day as well: at 7:30 a.m. if he is
not yet marked up for the day, and at 2:30 p.m. if no nap is logged and the day
is not marked no nap. Tapping one opens last night's sleep or the Nap card.
The phones work out the times and write them to `planned_reminders`; the
`send-reminders` Edge Function, called once a minute by `pg_cron`, sends
whatever has fallen due as a standard web push. No extra app is needed on
either phone, and there are no keys to make or copy: the function creates the
keys that sign the notifications on its first run and keeps them in
`push_keys`, and the phones fetch the public half from there.

1. **Run the latest `supabase/toddler.sql`** (step 4b) if it has changed since
   you last ran it.

2. **Deploy the function.** In the Supabase dashboard: Edge Functions -> Deploy
   a new function -> Via editor. Name it exactly `send-reminders`, replace the
   sample code with all of
   [`supabase/functions/send-reminders/index.ts`](supabase/functions/send-reminders/index.ts)
   (Copy raw file, as in step 4b), and deploy. Then open the function's
   settings and turn **off** JWT verification (labelled "Verify JWT" or
   "Enforce JWT verification"): pg_cron calls it with the reminder secret
   instead. With the CLI it is
   `supabase functions deploy send-reminders --no-verify-jwt`.

3. **Schedule it.** Copy [`supabase/reminders.sql`](supabase/reminders.sql)
   into a new SQL query, replace `https://YOUR-PROJECT-REF.supabase.co` with
   your project URL (Project Settings -> Data API -> Project URL), and run it.
   Wait a minute or two and run its last query again: the calls should show
   status 200. The first call also creates the keys.

4. **On each phone**, open the app from the home screen (see "On the phones"
   below), sign in, then Settings -> Turn on reminders -> allow notifications ->
   Send a test. The test reaches every phone with reminders on within a minute.

If the function's log says it has no service key, add an Edge Function secret
named `SERVICE_KEY` holding the project's secret key (`sb_secret_...`). If you
prefer your own VAPID keys, set the secrets `VAPID_PUBLIC_KEY` and
`VAPID_PRIVATE_KEY` and the GitHub variable `VITE_VAPID_PUBLIC_KEY` together;
they then replace the stored ones. Never delete the `push_keys` row once phones
have subscribed: their subscriptions are tied to it.

A reminder more than 20 minutes overdue is dropped rather than sent late, so a
phone that was offline does not get a stale bedtime alert. Sent reminders are
recorded in `reminder_runs`.

## On the phones

The app lives at **https://delegelata.github.io/baby-app/** and installs from
the browser; there is no app store step.

- **iPhone:** open that address in **Safari** (not another browser), tap the
  Share button, then **Add to Home Screen**, then **Add**. Open it from the new
  home-screen icon from then on: notifications on an iPhone work only from the
  home-screen app (iOS 16.4 or later).
- **Android:** open the address in **Chrome**, tap the three-dot menu, then
  **Add to Home screen** (or **Install app**), then **Install**.

Then sign in with that parent's email and password from step 4. Each phone keeps
working with no signal and catches up when it reconnects. A new version arrives
on its own: the app checks every time it comes back on screen (and hourly while
open), then reloads into it within a few seconds once no sheet is open and nothing
is being typed (`src/lib/update.ts`). Before 2026-11-22 a downloaded version sat
waiting until the app was fully closed, which an iPhone rarely does on its own;
if a phone still seems stuck on an older copy, swipe the app away in the app
switcher and open it again.

## How the predictions work

The engine is [`src/lib/engine.ts`](src/lib/engine.ts); its rules are tested in
`src/lib/engine.test.ts`, and every recommendation in the app has a "Why this
time?" list showing each step.

- **His usual bedtime** starts from the starting point in Settings and is
  learned from the last 28 days, a day's weight halving each week, so recent
  days count most. Days marked unusual (sick, teething, travel) are left out.
  Each logged bedtime is first read back to what it would have been after a
  normal nap, so a run of short naps does not drag the usual bedtime down.
- **Today's nap** moves bedtime: half the difference when the nap ends earlier
  or later than usual, a quarter of any shortfall in day sleep, half the usual
  nap (at most 90 minutes) when there was no nap, and a little later for a
  catnap after the nap. Until the daycare report is in, the app assumes the
  nap took the daycare window, and says so.
- **The nap to aim for** is suggested on home days; daycare sets its own. He is
  up by his usual nap end and never later, because in studies of toddlers a
  longer or later nap went with a later, shorter night while total sleep in 24
  hours stayed the same (Nakagawa et al., *Scientific Reports* 2016). The start
  is his usual start, moved by half of however early or late he got up that
  morning, an hour at most. The nap is never suggested under an hour or over
  the cap for his age: 3 hours under age 2, 2½ at 2, 2¼ at 3 and 2 from age 4,
  about the top of the normal range (Iglowstein et al., *Pediatrics* 2003). Bed
  is his usual time to fall asleep before that, and the three times are rounded
  to five minutes. The half share, the hour limits and the caps are judgment,
  not findings: no study gives a best clock time. Until the real nap is
  entered, tonight's bedtime assumes the suggested one.
- **What suits him** is learned from his own days, where "best" means he falls
  asleep at night without a long wait. Over the last 8 weeks, recent days
  counting most, the wait at bedtime (Put to bed to Fell asleep) is set against
  when that day's nap ended. It needs 10 such days and naps that have ended at
  different times, and the link has to be clear (twice its own uncertainty).
  When later naps clearly mean a longer wait, and the wait after a nap ending
  at his usual time is over 20 minutes, the whole suggested nap moves earlier,
  half an hour at most, keeping its length so his sleep in 24 hours is not
  cut. "Why these times?" and "Naps and bedtime" on the History screen say
  what it has found, or what it is still waiting for. It is a pattern in one
  child, not proof.
- **The schedule** then applies: never past the latest bedtime, early enough
  for his usual night before tomorrow's must-be-up, and clear of the times he
  must stay awake. There is no earliest bedtime.
- **Clock changes.** When the clocks go back (1 November 2026), bedtime starts
  45 minutes early that Sunday and eases back 15 minutes a night. When they go
  forward (14 March 2027), bedtime moves 15 minutes earlier on each of the four
  nights before. Both plans only ever move bedtime earlier, so they never
  collide with the latest bedtime or the must-be-up time.
- **The morning wake** is once he has had his usual night (plus any time awake
  in the night), never before his usual wake time and never after the
  must-be-up time.
- **The guideline** for his age is the Canadian 24-Hour Movement Guidelines for
  the Early Years: 11 to 14 hours in 24 hours for ages 1 and 2, 10 to 13 for
  ages 3 and 4, naps included.

The numbers (the shares, the half-life, the window widths) are in `TUNING` at
the top of the engine.

## Daily use

- **Put to bed** means into the crib, not asleep yet; **Fell asleep** is when he
  is actually asleep. Tapped straight from awake (the car, the stroller), Fell
  asleep asks what kind of sleep it is and where.
- **The nap card** (every day, under the status) holds today's nap. On a
  daycare day it is headed Daycare and holds the daycare nap; on any other day
  it is headed Nap and holds his nap at home. Times that are still to come are
  saved as the day's plan (say daycare naps at 1:00 today); times already past
  are saved as the nap itself, from their report at pickup or from what you saw
  at home. Either way tonight's bedtime moves at once, and the card shows it.
  On a home day the card also suggests the nap: when to be in bed, asleep and
  up, with a "Why these times?" list, and the time boxes start on it. At home,
  a suggested or planned nap with no real times an hour after it should have
  ended counts as no nap. "He did not nap" sits on the same card with an undo, and so does
  "No daycare today" on a daycare day. While he is in bed or asleep the card
  only says so, and the times come back once he is up. Change today and Change
  tomorrow cover everything else for a single date.
- **Add a sleep from earlier** (on the Today card, and Add under History) is for
  sleeps not logged at the time.

## Before sleep, and baths

- **Before this sleep.** While he is in bed or asleep, the Today screen shows a
  drop-down of activities (park or outdoors, active play, quiet play, TV or
  screen, snack or milk, bath, books, songs or music, car ride); any sleep can
  also be given them when it is edited. History -> Before sleep then compares,
  for each activity, the nights with it against the nights without it: how
  quickly he fell asleep (in bed to asleep), night wakings, and time asleep.
  Only nights where at least one activity was recorded count, unusual days are
  left out, the last 60 days are used, and a comparison appears once there are
  at least 3 nights each way. The engine is `activityEffects` in
  `src/lib/engine.ts`.
- **Baths.** The Bath card on the Today screen records baths and says when the
  next is due; a "Bath" chosen before a sleep counts too (once, if the same bath
  was also logged). The interval defaults to every 3 days, in line with general
  paediatric and dermatology guidance of two or three baths a week for
  toddlers, plus one after a messy day. Settings holds the interval and the
  reminder time (empty for no reminder).

## Screens and the soother

Added 2026-10-17 (research/10). The update needs the latest
`supabase/toddler.sql` run once in the SQL editor (step 4b) before the new
version is published, or sync stops with a message saying so.

- **Screens.** Screen on and Screen off on the Screens card, or An earlier
  screen. The card gives the day's total against the Canadian Paediatric
  Society guide (under 1 hour a day at ages 2 to 5). It adds a note when the
  last screen ended less than an hour before bed: before he went to bed once he
  has, else before tonight's planned in-bed time. While a screen is on, it says
  when to turn it off to keep that hour clear. A screen still on at Put to bed
  or Fell asleep stops then.
- **The soother.** Soother in and Soother out on the Soother card are for the
  day. While he is in bed or asleep, the Today screen asks "With the soother"
  (Yes or No). During a night waking, "Soother put back in" marks that waking.
  Both can also be set when editing a sleep. A daytime soother still in at Put
  to bed stops and counts as going down with it.
- **The weaning plan.** Start the plan on the Soother card. It has four
  stages: sleep and comfort, then sleeps only, then night only, then gone. Each
  has a rule for a "kept" day (see the card's "The four stages"). The card
  shows kept days and his sleep since the stage began against the 2 weeks
  before the plan. Once a stage has run 7 full days with 5 of the last 7 kept,
  it suggests the next stage. Only a parent moves it, forward or back, or
  stops it. Stage changes are rows in `habits` (kind `wean`), so both phones
  agree.
- **The countdown and "Is the TV still on?"** (added 2026-12-01, `habits.ts`).
  The Screens card counts down what is left of the hour while a screen is on,
  then counts up past it in red. 30 minutes after a screen starts (or after
  the last "Still on"), both phones get a `screen_check` nudge with Still on
  and Screen off buttons (Android; an iPhone opens the card). No answer in 15
  minutes and it counts as off at the 30-minute mark, marked "(off assumed)";
  "It's still on" brings it back. "Still on" stores `habits.checked_at`. A
  daytime soother follows the same rule without the nudge.
- **History.** "Screens and the soother" compares nights with a screen in the
  hour before bed, and days over 1 hour, against the rest since screens were
  first logged. It also compares sleeps with the soother against those without.

## Growth

- **The Growth tab** keeps his weight and height on a date (either one alone
  is fine): Add a measurement, with a date, kilograms and centimetres (a comma
  works as the decimal point, and the pounds or feet-and-inches show as you
  type). Older measurements from checkups go in with their own dates.
- **Percentiles** come from the WHO Child Growth Standards for boys, birth to
  5 years, the tables behind the WHO Growth Charts for Canada.
  `src/lib/who-growth.ts` holds WHO's L, M and S values (every day of the first
  four weeks, then every 7th day); `src/lib/growth.ts` reads them in a straight
  line between kept days, within 0.005 SD of WHO's daily tables. Each chart
  shows the 3rd, 15th, 50th, 85th and 97th percentile curves over the last year
  to three months ahead, widened back to his oldest measurement. Under 2 the
  height standard is lying-down length; from 2, standing height (the curves
  step down about 0.7 cm at the second birthday). The birth date in Settings
  sets his age; without it the measurements are listed with no percentile.
- Measurements are rows in `growth` (grams and millimetres), synced like the
  rest. Until the SQL step has added the table, the pull skips it, and a
  measurement waiting to go up shows the "run the SQL" message.


## The baby

The two names at the top switch the whole app between the boys. The one not on
screen shows what needs a look there: red for now (a feed due, nap time, a bath
missed), amber for soon (within 15 minutes), blue for a timer running (a screen,
the soother, nursing). Tapping it opens the tab that thing is on.

His screens are Sleep, Feed, Habits (tummy time), Growth and History (no
screens, soother or bath).
His rows carry his own `child_id` (his row in `babies`, role `baby`); everything
else stays the toddler's. The logic is all in `src/lib/baby.ts`, with its tests in
`baby.test.ts`.

- **Nap windows (after Huckleberry's SweetSpot).** From the moment he wakes, the
  next nap is due after the awake stretch normal at his age (Huckleberry's age
  guides: about 45 min to 1 h 45 min at 2 months), shortest after the night and
  longest before bed, sooner after a short nap. Once he has 4 good naps in a week
  (asleep within 20 minutes of going down, 40 minutes or more), the window moves
  up to 20% toward his own pattern. The window is 10 minutes either side of the
  target; "Why this time?" shows the working. Bedtime takes over in the evening.
- **Feeds.** The clock counts from the start of the last feed, as Huckleberry and
  the AAP do. The next feed is due after his usual daytime gap (start to start,
  from his last 4 days once there are 4 gaps) or the middle of the normal range
  for his age. Nursing then a bottle within 45 minutes is one feed. From 10 p.m.
  to 7 a.m., and while he is down for the night, there is no due time.
- **Nudges.** `baby_feed` when a feed falls due (7 a.m. to 10 p.m. only) and
  `baby_nap` 10 minutes before his nap or bedtime window opens. Each moves with
  every feed or sleep logged; the `replan_reminder` trigger lets a moved one go
  out again the same day.
- **Fussy button.** One tap is a `habits` row of kind `fussy`. After 3 in a week
  the card says how many came after an overlong stretch awake, with a feed due,
  or in the evening.
- **Assumed times for him** (`guessSleeps` / `guessFeeds` in `baby.ts`, added
  2026-12-01; tests in `guess.test.ts`). Nothing is stored: the app fills gaps
  as it shows them, marks each "(assumed)" and paler, and keeps them out of his
  learned windows. Up longer than his longest normal stretch plus 30 minutes:
  naps go in at his windows, at his usual nap length. No bedtime logged by 30
  minutes after his latest usual bedtime: a night from his window. A night
  never ended: over at his usual wake-up (median of the last week's mornings,
  else 7:00) once 2 hours past it, or at a waking in the 90 minutes before it.
  A night waking never closed: back asleep 10 minutes after the feed in it, else
  45 minutes in. A nap never ended: over at his usual length once 1 hour past
  his longest normal nap. Down and never marked asleep: asleep 15 minutes in.
  A nursing side left running over 30 minutes: stopped at 20. Nothing logged
  for over 30 hours: no guesses, the card starts afresh. The "Filled in for
  you" card lists the last day's guesses with Fix, and "Looks right" saves
  them all as logged. Over twice his feed gap with no feed logged, the feed
  clock stops nagging ("No feed logged since ...") and the badge stays quiet.
- **Tummy time** (Habits tab; `tummyGoal` and friends in `baby.ts`). A goal by
  age, checked 2026-12-01: 10 min a day under 2 weeks, 20 to 7 weeks, 30 to 3
  months (AAP: 15-30 by 7 weeks; Canada's 24-Hour Movement Guidelines: at
  least 30 for babies not yet crawling), 45 from 3 months, 60 from 5 months
  (Cleveland Clinic 30 by 3 months, Pathways.org an hour). The clock counts down
  to the goal while a spell runs, then counts up past it in green. Start / Done,
  "+2 / +5 / +10 min" for spells done without the timer, every spell editable;
  a spell left running past 20 minutes (30 from 3 months) is taken as his usual
  spell. `habits` rows of kind `tummy`. Nudge `baby_tummy` while under the goal:
  15 minutes after the first nap that ends 9-11 a.m. (else 11:00), then 1-3:30
  p.m. (else 3:30).
- **Was that feed enough?** (`feedAmount` in `baby.ts`, `FeedCheck.svelte`). For
  4 hours after a feed, a card on the Feed tab compares what he got with what
  he needs. Need: 150-200 mL per kg a day (NHS rough guide; capped at 900-1000
  mL a day) over his feeds a day (his own count over the last 2 days, else 10 /
  8 / 7 / 6 by age). Weight: the last weigh-in on his Growth tab, carried along
  his percentile once over 3 days old, else WHO's median for his age. Got:
  bottles as logged, nursing at 3-7 mL a minute with at most 15 minutes a side
  counted. Short or maybe-short offers a top-up and a "Log a top-up bottle"
  button; a top-up within the feed redoes the check. With two weigh-ins a week
  or more apart it shows grams a day against holding his percentile, and flags
  a drop of more than 0.67 SD. Swipe or × puts it away on that phone.

Supabase needs the `feeds` table, the widened checks and his `babies` row: they
are in `supabase/toddler.sql` (run before publishing any change that needs them).
The 2026-12-01 changes alone are in `supabase/2026-12-kids-update.sql`.

## Quick logging (both boys, added 2026-12-01)

- **The app is "Kids"** on the home screen (it was "Sleep"). Android picks up the
  new name by itself within a day or so; an iPhone keeps the old name until the
  icon is removed and added again from Safari (then sign in and turn reminders
  on again).
- **Undo strip.** Every one-tap log (Put down, Woke up, Screen on, a bottle,
  Fussy, tummy time...) shows a strip for 15 seconds: Undo, or 5 / 15 / 30 min
  earlier for a late tap.
- **In the notification shade.** On the phone that starts a screen, tummy time
  or nursing, a notification stays while it runs, with a button that stops it
  ("Screen off", "Done"). Android shows how long ago it started.
- **Home-screen shortcuts** (Android): long-press the Kids icon for TV on/off,
  Tummy time, Feed and Fussy; drag any of them out as its own icon. Each opens
  the app and does it at once (`?do=` in `App.svelte`). iPhones have no
  shortcuts for web apps.
- **His Sleep tab** has a feed line (since the last feed, next due, Left /
  Right / his usual bottle in one tap). His History shows the 14-day sleep chart
  with feeds as ticks, every entry editable, and Sleeps and Feeds CSV exports.
