-- Run once in the Supabase SQL editor BEFORE publishing the "Kids" update
-- (tummy time, the "TV still on?" check). The same changes are in toddler.sql.

-- Tummy time is a habits row of kind 'tummy'.
alter table habits drop constraint if exists habits_kind_check;
alter table habits add constraint habits_kind_check check (kind in ('screen', 'soother', 'wean', 'fussy', 'tummy'));

-- When a parent last said the TV was still on.
alter table habits add column if not exists checked_at timestamptz;

-- The two new nudges.
alter table planned_reminders drop constraint if exists planned_reminders_kind_check;
alter table planned_reminders add constraint planned_reminders_kind_check
check (kind in ('bedtime', 'wake', 'bath', 'test', 'log_wake', 'log_nap', 'log_bed', 'baby_feed', 'baby_nap', 'baby_tummy', 'screen_check'));

-- Each new time for them is a new nudge, even on a date one already went out.
create or replace function replan_reminder () returns trigger language plpgsql
set search_path = '' as $$
begin
  if new.send_at is not null and old.send_at is null then
    new.sent_at := null;
  elsif new.kind in ('baby_feed', 'baby_nap', 'baby_tummy', 'screen_check') and new.send_at is not null
    and new.send_at is distinct from old.send_at then
    new.sent_at := null;
  end if;
  return new;
end;
$$;
