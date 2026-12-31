-- Rollback of 20261229080000_reminder_calendar.sql (US 4.4.5, AB#668).
--
-- Supabase migrations only go forward. This file is used in two places:
--   - CI (supabase/scripts/test_migrations.sh): apply it, check the result, apply the migration again;
--   - in an emergency, as the body of a new forward migration (docs/database/migrations.md).
-- The reminders stay; only their link to a task and the record that they are in Google Calendar go
-- (their events stay in the calendar). Deploy the backend without US 4.4.5 first; the one with it reads
-- these columns.

drop index if exists public.idx_personal_reminders_user_task;
alter table public.personal_reminders drop constraint if exists personal_reminders_moodle_id_length;
alter table public.personal_reminders drop column if exists calendar_added_at;
alter table public.personal_reminders drop column if exists moodle_id;

do $$
begin
  assert not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'personal_reminders'
      and column_name in ('moodle_id', 'calendar_added_at')
  ), 'rollback failed: personal_reminders still has moodle_id or calendar_added_at';
end;
$$;
