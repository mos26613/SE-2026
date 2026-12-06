-- US 3.3.3 (AB#418): the student's own notes on a task, and the deadline-change notice.
--
-- Moodle owns the title, the description and the deadline: every sync overwrites them, so the
-- official deadline is always the one shown. The student's own text lives in `notes`, which the
-- sync never writes. When Moodle moves the deadline of a task that has notes, the sync keeps the
-- old deadline in `previous_due_date` and sets `deadline_change_pending`, and the dashboard shows
-- "the deadline changed from X to Y" until the student acknowledges it.
--
-- Run this BEFORE deploying the backend of US 3.3.3: the sync reads these columns, and every sync
-- fails while they are missing. Safe to run twice. The existing RLS policy on tasks ("Users can
-- manage their own tasks", for all) already covers the new columns.

alter table public.tasks
  add column if not exists notes text
    constraint tasks_notes_length check (char_length(notes) <= 2000),
  add column if not exists previous_due_date timestamptz,
  add column if not exists deadline_change_pending boolean not null default false;

comment on column public.tasks.notes is
  'The student''s own notes on the task (up to 2000 characters). Written only by PATCH /api/tasks/{moodle_id}, never by the sync (US 3.3.3).';

comment on column public.tasks.previous_due_date is
  'The deadline the student last saw, kept when Moodle moved the deadline of a task with notes. Cleared when the student acknowledges the change (US 3.3.3).';

comment on column public.tasks.deadline_change_pending is
  'True while the dashboard should show "the deadline changed from previous_due_date to due_date" for this task (US 3.3.3).';
