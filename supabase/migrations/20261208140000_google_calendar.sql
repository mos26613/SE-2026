-- User Story 3.4.1 (AB#429): adding deadlines to the student's Google Calendar.
--
-- 1. google_connections.calendar_id: the id of the app's own "Moodle deadlines" calendar in the
--    connected Google account, once the backend created it. Kept when the same account connects
--    again, cleared with the row on disconnect.
-- 2. google_calendar_events: which tasks were added to that calendar and when, one row per task, so
--    the dashboard can show "In calendar" (US 4.4.2) and Story 3.3.2 knows which events to keep in
--    sync. event_id is the id the backend gave the event (derived from the task, see google_calendar.py).
--
-- Like the other tables, the backend writes as the student (anon key + the student's login token),
-- and Row Level Security allows each student only their own rows.
--
-- Safe to run again: every statement is idempotent.

alter table public.google_connections add column if not exists calendar_id text;

comment on column public.google_connections.calendar_id is
  'The app''s own "Moodle deadlines" calendar in this Google account (US 3.4.1), once created.';

create table if not exists public.google_calendar_events (
  user_id uuid not null references public.users(id) on delete cascade,
  moodle_id text not null,
  event_id text not null,
  exported_at timestamptz not null default now(),
  primary key (user_id, moodle_id)
);

comment on table public.google_calendar_events is
  'Tasks a student added to their Google Calendar (US 3.4.1): the event id the backend gave each one, and when.';

alter table public.google_calendar_events enable row level security;

drop policy if exists "Users can manage their own calendar events" on public.google_calendar_events;
create policy "Users can manage their own calendar events"
  on public.google_calendar_events for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Same privileges as the other tables: no TRUNCATE, TRIGGER or REFERENCES, and nothing for anon.
grant select, insert, update, delete on public.google_calendar_events to authenticated;
revoke truncate, trigger, references on table public.google_calendar_events from anon, authenticated;
revoke all on table public.google_calendar_events from anon;
