-- User Story 4.1.6 (AB#639): the trash.
--
-- A task the student moves to the trash keeps the status 'dismissed' (20261220090000). Two new fields:
--   trashed_at  when it was moved there. The trash is emptied once a semester, by this date.
--   hidden      true once it was deleted from the trash (by the student, or when the trash was emptied).
--               The app never shows it again. The row must stay: if it were deleted, the next sync
--               would find the assignment on Moodle and add it as a new task. The sync writes neither field.
-- Tasks that were removed before this migration are in the trash from the moment it runs.
-- Run this BEFORE deploying the backend that uses it (the old backend ignores the new fields).
-- Safe to run twice.

alter table public.tasks add column if not exists trashed_at timestamptz;
alter table public.tasks add column if not exists hidden boolean not null default false;

comment on column public.tasks.trashed_at is 'When the student moved the task to the trash; null when it is not there (US 4.1.6)';
comment on column public.tasks.hidden is 'Deleted from the trash: never shown again. The row stays so the sync does not add it again (US 4.1.6)';

update public.tasks set trashed_at = now() where status = 'dismissed' and trashed_at is null;

-- Only a task that was in the trash can be hidden.
alter table public.tasks drop constraint if exists tasks_hidden_check;
alter table public.tasks add constraint tasks_hidden_check check (not hidden or status = 'dismissed');
