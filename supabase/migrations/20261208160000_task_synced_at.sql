-- US 3.3.2 (AB#413): when the sync last saved Moodle's details of a task.
--
-- The sync sets synced_at on every task it writes (a new task, a change on Moodle, a new link or
-- course, a first AI verdict). It is not changed when the student edits notes or the status, so the
-- dashboard can show when a task was last updated from Moodle. After the sync, a task exported to
-- Google Calendar whose synced_at is later than its exported_at (google_calendar_events) has an out of
-- date event, and the backend updates it.
--
-- Run this BEFORE deploying the backend of US 3.3.2: the sync writes this column, and every sync that
-- saves a task fails while it is missing. Safe to run twice. The existing RLS policy on tasks covers it.
-- Existing tasks start with null ("not known"): they get a value at their next change on Moodle.

alter table public.tasks
  add column if not exists synced_at timestamptz;

comment on column public.tasks.synced_at is
  'When POST /api/tasks/sync last saved Moodle''s details of this task (US 3.3.2). Not changed by notes or status.';
