-- Bug AB#597 (review of PR #121): the student can remove a task that is not relevant to them.
--
-- A third status, 'dismissed', next to 'open' and 'done'. Like 'done', it is set only by the student
-- (PATCH /api/tasks/{moodle_id}) and the sync never writes it, so a removed task stays removed when
-- Moodle changes it. (is_relevant is not used for this: the sync writes it again from the AI.)
-- A removed task is in no widget, export or assistant answer; the dashboard shows it only under
-- "Show removed", with "Restore".
-- Run this BEFORE deploying the backend of PR #121. Safe to run twice.

alter table public.tasks drop constraint if exists tasks_status_check;
alter table public.tasks
  add constraint tasks_status_check check (status in ('open', 'done', 'dismissed'));
