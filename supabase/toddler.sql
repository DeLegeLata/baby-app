-- The toddler sleep app, on top of schema.sql. Paste the whole file into the
-- Supabase SQL editor of the existing project and run it. Running it again,
-- including after an update to this file, is harmless: it only adds what is
-- missing. The newborn app's tables and rows (entries, alerts) are left exactly
-- as they are.

-- --- The child -------------------------------------------------------------------
-- The toddler gets his own row in babies, marked by role. Name and birth date
-- are set from the app's Settings.

alter table babies add column if not exists role text not null default 'baby';
alter table babies drop constraint if exists babies_role_check;
alter table babies add constraint babies_role_check check (role in ('baby', 'toddler'));

insert into babies (household_id, name, role)
select h.id, 'Toddler', 'toddler'
from households h
where not exists (select 1 from babies b where b.household_id = h.id and b.role = 'toddler');

-- The baby (added 2026-11): the newborn app's row if there is one, else a new
-- one. His name and birth date are set from the app's Settings too.
insert into babies (household_id, name, role)
select h.id, 'Baby', 'baby'
from households h
where not exists (select 1 from babies b where b.household_id = h.id and b.role = 'baby');

-- --- Sleeps ----------------------------------------------------------------------

create table if not exists sleeps (
  id uuid primary key,
  household_id uuid not null references households (id) on delete cascade,
  child_id uuid not null references babies (id) on delete cascade,
  kind text not null check (kind in ('night', 'nap', 'catnap')),
  in_bed_at timestamptz,
  asleep_at timestamptz,
  woke_at timestamptz,
  -- night wakings: [{ "start": iso, "end": iso | null }]
  wakings jsonb not null default '[]'::jsonb,
  place text check (place in ('bed', 'daycare', 'car', 'stroller', 'parents_bed', 'other')),
  mood text check (mood in ('happy', 'fine', 'grumpy')),
  note text,
  -- what he did before this sleep: ["books", "bath", ...]
  activities jsonb not null default '[]'::jsonb,
  logged_by uuid not null,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  schema_version integer not null default 1,
  check (asleep_at is not null or in_bed_at is not null)
);

-- Added after the first release, for projects that already have the table.
alter table sleeps add column if not exists activities jsonb not null default '[]'::jsonb;

create index if not exists sleeps_household_updated on sleeps (household_id, updated_at);
create index if not exists sleeps_household_asleep on sleeps (household_id, asleep_at desc);

-- --- Per-date changes and unusual days ---------------------------------------------
-- One row per child and date. The id is "<child id>:<date>", so both phones
-- address the same row.

create table if not exists days (
  id text primary key,
  household_id uuid not null references households (id) on delete cascade,
  child_id uuid not null references babies (id) on delete cascade,
  date date not null,
  override jsonb not null default '{}'::jsonb,
  off_tag text check (off_tag in ('sick', 'teething', 'travel', 'other')),
  no_nap boolean not null default false,
  note text,
  logged_by uuid not null,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  schema_version integer not null default 1,
  unique (child_id, date)
);

create index if not exists days_household_updated on days (household_id, updated_at);

-- --- Baths --------------------------------------------------------------------------
-- Baths logged in the tracker. A bath given in the bedtime routine can also be
-- recorded as a "bath" activity on that sleep; the app counts both, once.

create table if not exists baths (
  id uuid primary key,
  household_id uuid not null references households (id) on delete cascade,
  child_id uuid not null references babies (id) on delete cascade,
  at timestamptz not null,
  note text,
  logged_by uuid not null,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  schema_version integer not null default 1
);

create index if not exists baths_household_updated on baths (household_id, updated_at);

-- --- Screens, the soother and weaning ------------------------------------------------
-- Whether he went down with the soother, on each sleep (null: not answered). A
-- night waking where it was put back in carries "soother": true in wakings.
alter table sleeps add column if not exists soother boolean;

-- The baby naps held, in arms or a carrier, as often as in his crib.
alter table sleeps drop constraint if exists sleeps_place_check;
alter table sleeps add constraint sleeps_place_check
check (place in ('bed', 'daycare', 'car', 'stroller', 'parents_bed', 'arms', 'other'));

-- Screen time and daytime soother use, each with a start and an end (null while
-- it is running), and the weaning plan's stage changes: a 'wean' row says the
-- plan moved to `stage` at start_at (0 means the plan was stopped).
create table if not exists habits (
  id uuid primary key,
  household_id uuid not null references households (id) on delete cascade,
  child_id uuid not null references babies (id) on delete cascade,
  kind text not null check (kind in ('screen', 'soother', 'wean')),
  start_at timestamptz not null,
  end_at timestamptz,
  stage integer check (stage between 0 and 4),
  note text,
  logged_by uuid not null,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  schema_version integer not null default 1,
  check (kind <> 'wean' or stage is not null)
);

create index if not exists habits_household_updated on habits (household_id, updated_at);

-- --- Growth ---------------------------------------------------------------------------
-- His weight and height on a date, from a checkup or a scale at home. Either one
-- can be missing. Grams and millimetres, so the numbers stay whole.
create table if not exists growth (
  id uuid primary key,
  household_id uuid not null references households (id) on delete cascade,
  child_id uuid not null references babies (id) on delete cascade,
  measured_on date not null,
  weight_g integer check (weight_g between 500 and 60000),
  height_mm integer check (height_mm between 300 and 1600),
  note text,
  logged_by uuid not null,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  schema_version integer not null default 1,
  check (weight_g is not null or height_mm is not null)
);

create index if not exists growth_household_updated on growth (household_id, updated_at);

-- --- The baby's feeds and fussy spells ---------------------------------------------------------
-- Nursing keeps seconds per side; while its timer runs, side is the breast in
-- use since side_since and end_at is null. A bottle has its mL and the milk.

create table if not exists feeds (
  id uuid primary key,
  household_id uuid not null references households (id) on delete cascade,
  child_id uuid not null references babies (id) on delete cascade,
  method text not null check (method in ('breast', 'bottle')),
  start_at timestamptz not null,
  end_at timestamptz,
  left_sec integer not null default 0 check (left_sec >= 0),
  right_sec integer not null default 0 check (right_sec >= 0),
  side text check (side in ('left', 'right')),
  side_since timestamptz,
  last_side text check (last_side in ('left', 'right')),
  bottle_ml integer check (bottle_ml between 0 and 1000),
  milk text check (milk in ('breast', 'formula')),
  note text,
  logged_by uuid not null,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  schema_version integer not null default 1
);

create index if not exists feeds_household_updated on feeds (household_id, updated_at);

-- A fussy spell is a habits row of kind 'fussy', one tap, start and end the same.
-- The baby's tummy time is kind 'tummy', with a start and an end like a screen.
alter table habits drop constraint if exists habits_kind_check;
alter table habits add constraint habits_kind_check check (kind in ('screen', 'soother', 'wean', 'fussy', 'tummy'));

-- A screen still on: when a parent last answered "Still on" to the 30-minute check.
alter table habits add column if not exists checked_at timestamptz;

-- The server stamps updated_at, so the pull never misses a row because one
-- phone's clock runs behind the other's. Both triggers pin an empty
-- search_path, which Supabase's Security Advisor asks for.
create or replace function stamp_updated_at () returns trigger language plpgsql
set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists sleeps_stamp on sleeps;
create trigger sleeps_stamp before insert or update on sleeps
for each row execute function stamp_updated_at ();

drop trigger if exists days_stamp on days;
create trigger days_stamp before insert or update on days
for each row execute function stamp_updated_at ();

drop trigger if exists baths_stamp on baths;
create trigger baths_stamp before insert or update on baths
for each row execute function stamp_updated_at ();

drop trigger if exists habits_stamp on habits;
create trigger habits_stamp before insert or update on habits
for each row execute function stamp_updated_at ();

drop trigger if exists feeds_stamp on feeds;
create trigger feeds_stamp before insert or update on feeds
for each row execute function stamp_updated_at ();

drop trigger if exists growth_stamp on growth;
create trigger growth_stamp before insert or update on growth
for each row execute function stamp_updated_at ();

-- --- Reminders ------------------------------------------------------------------------
-- Each phone that turns reminders on adds its push subscription. The phones
-- write when each reminder is due; the send-reminders Edge Function sends it.

create table if not exists push_subscriptions (
  endpoint text primary key,
  household_id uuid not null references households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  device text,
  created_at timestamptz not null default now()
);

create table if not exists planned_reminders (
  household_id uuid not null references households (id) on delete cascade,
  kind text not null,
  for_date date not null,
  -- null means cancelled
  send_at timestamptz,
  title text not null default '',
  body text not null default '',
  sent_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (household_id, kind, for_date)
);

-- Replaced rather than declared inline, so a project made before the bath
-- reminder and the log nudges (log_wake 8:30 a.m., log_nap 3:30 p.m., log_bed 9 p.m.) existed
-- gains them too.
alter table planned_reminders drop constraint if exists planned_reminders_kind_check;
alter table planned_reminders add constraint planned_reminders_kind_check
check (kind in ('bedtime', 'wake', 'bath', 'test', 'log_wake', 'log_nap', 'log_bed', 'baby_feed', 'baby_nap', 'baby_tummy', 'screen_check'));

create index if not exists planned_reminders_due on planned_reminders (send_at)
where sent_at is null;

-- A reminder that was cancelled (the night began, or he was up) and is then
-- planned again (he went back down) is due again, even if it went out before.
create or replace function replan_reminder () returns trigger language plpgsql
set search_path = '' as $$
begin
  if new.send_at is not null and old.send_at is null then
    new.sent_at := null;
  -- The baby's feed, nap and tummy-time nudges move with every feed and nap
  -- logged, and the "TV still on?" check with every "Still on", so each new
  -- time is a new nudge, even on a date one already went out.
  elsif new.kind in ('baby_feed', 'baby_nap', 'baby_tummy', 'screen_check') and new.send_at is not null
    and new.send_at is distinct from old.send_at then
    new.sent_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists planned_reminders_replan on planned_reminders;
create trigger planned_reminders_replan before update on planned_reminders
for each row execute function replan_reminder ();

-- The VAPID keys that sign the notifications. send-reminders makes them on its
-- first run, so nobody has to generate or copy keys. The table has no policies,
-- so only the service role (the function) can read it; the phones get the
-- public half alone, through push_public_key().
create table if not exists push_keys (
  id integer primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);

create or replace function push_public_key () returns text language sql stable security definer
set
  search_path = public as $$
  select public_key from push_keys where id = 1;
$$;

revoke execute on function push_public_key () from public, anon;
grant execute on function push_public_key () to authenticated;

-- --- Row-level security ----------------------------------------------------------------

alter table sleeps enable row level security;
alter table days enable row level security;
alter table baths enable row level security;
alter table habits enable row level security;
alter table growth enable row level security;
alter table feeds enable row level security;
alter table push_subscriptions enable row level security;
alter table planned_reminders enable row level security;
alter table push_keys enable row level security;

drop policy if exists sleeps_rw on sleeps;
create policy sleeps_rw on sleeps for all using (is_member (household_id))
with
  check (is_member (household_id));

drop policy if exists days_rw on days;
create policy days_rw on days for all using (is_member (household_id))
with
  check (is_member (household_id));

drop policy if exists baths_rw on baths;
create policy baths_rw on baths for all using (is_member (household_id))
with
  check (is_member (household_id));

drop policy if exists habits_rw on habits;
create policy habits_rw on habits for all using (is_member (household_id))
with
  check (is_member (household_id));

drop policy if exists growth_rw on growth;
create policy growth_rw on growth for all using (is_member (household_id))
with
  check (is_member (household_id));

drop policy if exists feeds_rw on feeds;
create policy feeds_rw on feeds for all using (is_member (household_id))
with
  check (is_member (household_id));

drop policy if exists push_subscriptions_rw on push_subscriptions;
create policy push_subscriptions_rw on push_subscriptions for all using (is_member (household_id))
with
  check (is_member (household_id) and user_id = auth.uid ());

drop policy if exists planned_reminders_rw on planned_reminders;
create policy planned_reminders_rw on planned_reminders for all using (is_member (household_id))
with
  check (is_member (household_id));

-- --- Realtime for the two phones ---------------------------------------------------------

do $$
begin
  alter publication supabase_realtime add table sleeps;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table days;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table baths;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table habits;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table growth;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table feeds;
exception when duplicate_object then null;
end $$;

-- --- The reminder secret ---------------------------------------------------------------
-- pg_cron sends this with every call to send-reminders, and the function asks
-- the database whether it matches. It never has to be copied anywhere.

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'reminder_secret') then
    perform vault.create_secret(
      replace(gen_random_uuid ()::text || gen_random_uuid ()::text, '-', ''),
      'reminder_secret'
    );
  end if;
end $$;

create or replace function reminder_secret_ok (candidate text) returns boolean language sql stable security definer
set
  search_path = public as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'reminder_secret' and decrypted_secret = candidate
  );
$$;

revoke execute on function reminder_secret_ok (text) from public, anon, authenticated;
grant execute on function reminder_secret_ok (text) to service_role;

-- --- Check -------------------------------------------------------------------------------

select h.name as household, b.role, b.name, b.birth_at, b.id
from households h
join babies b on b.household_id = h.id and b.role in ('toddler', 'baby')
order by b.role desc;
