-- Bug AB#637: "Last update from Moodle" on the dashboard stayed on an old date after a sync.
--
-- tasks.synced_at is set only on the tasks a sync writes, so a sync that found nothing new left the
-- date as it was. This column is the time of the student's last sync, whether or not anything changed.
-- (tasks.synced_at keeps its meaning: the Google Calendar update compares it with exported_at.)
--
-- The existing policy on public.users already limits each student to their own row.
-- Without this column the sync and the dashboard still work, with the old date. Safe to run twice.

alter table public.users
  add column if not exists last_synced_at timestamptz;

comment on column public.users.last_synced_at is
  'When the student last synced with Moodle, even if nothing had changed; shown on the dashboard.';
