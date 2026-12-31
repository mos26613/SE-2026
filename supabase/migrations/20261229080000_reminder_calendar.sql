-- US 4.4.5 (AB#668): a reminder the student set goes to their calendar, and can belong to a task.
--
-- moodle_id          the task the reminder is about, when the student set it from the task's card
--                    (PR 2). Not a foreign key: tasks are keyed by (user_id, moodle_id), and a reminder
--                    stays when its task is deleted, unless the student deletes it too.
-- calendar_added_at  when the reminder was added to the student's Google Calendar; null when it is not
--                    there. Deleting the reminder then deletes its event too. The event id is derived from
--                    the reminder's id (google_calendar.reminder_event_id), so it is not stored.
-- Run this BEFORE deploying the backend that uses it: that backend reads both columns. Safe to run twice.

alter table public.personal_reminders add column if not exists moodle_id text;
alter table public.personal_reminders add column if not exists calendar_added_at timestamptz;

alter table public.personal_reminders drop constraint if exists personal_reminders_moodle_id_length;
alter table public.personal_reminders add constraint personal_reminders_moodle_id_length
  check (moodle_id is null or char_length(moodle_id) between 1 and 100);

create index if not exists idx_personal_reminders_user_task
  on public.personal_reminders (user_id, moodle_id) where moodle_id is not null;

comment on column public.personal_reminders.moodle_id is
  'The task the reminder is about, when it was set from the task (US 4.4.5); null for a free reminder';
comment on column public.personal_reminders.calendar_added_at is
  'When the reminder was added to the student''s Google Calendar (US 4.4.5); null when it is not there';
