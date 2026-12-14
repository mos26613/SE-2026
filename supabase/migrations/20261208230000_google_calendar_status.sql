-- US 4.4.4 (AB#459): the Google Calendar status panel.
--
-- google_connections:
--   reconnect_needed     Google refused the saved token (the access was removed or expired). The sync
--                        stops calling Google until the student connects again; a new connection
--                        saves false.
--   calendar_checked_at  When a sync last found the "Moodle deadlines" calendar up to date (the panel's
--                        "last sync").
--   notices_seen_at      When the student last dismissed "updated because Moodle changed".
-- google_calendar_events:
--   sync_updated_at      When the sync last updated the event because its task changed on Moodle
--                        (US 3.3.2); cleared when the student exports the task again.
--
-- The existing "own rows only" policies of both tables cover the new columns.
-- Run this BEFORE deploying the backend of US 4.4.4: the backend reads and writes these columns.
-- Safe to run twice.

alter table public.google_connections
  add column if not exists reconnect_needed boolean not null default false,
  add column if not exists calendar_checked_at timestamptz,
  add column if not exists notices_seen_at timestamptz;

alter table public.google_calendar_events
  add column if not exists sync_updated_at timestamptz;

comment on column public.google_connections.reconnect_needed is
  'Google refused the saved token: the student must connect again; until then no sync calls Google (US 4.4.4).';
comment on column public.google_connections.calendar_checked_at is
  'When a sync last found the app''s calendar up to date with Moodle (US 4.4.4).';
comment on column public.google_connections.notices_seen_at is
  'When the student last dismissed the "updated because Moodle changed" notice (US 4.4.4).';
comment on column public.google_calendar_events.sync_updated_at is
  'When the sync last updated this event because its task changed on Moodle; null after an export by the student (US 4.4.4).';
