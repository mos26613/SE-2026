-- User Story AB#661: the new and changed tasks the student has not looked at yet.
--
-- unseen  'new'      the sync added the task, and the student has not seen it in the dashboard's
--                    "New from Moodle" list yet;
--         'changed'  its title, description or deadline changed on Moodle since the student last looked;
--         null       nothing new to show.
-- The sync sets it (also an automatic sync, when the student opens Moodle). A new task that changes
-- before it was seen stays 'new'. The dashboard clears it with POST /api/tasks/seen, only for the tasks it
-- showed. It is not the status: a task can be done (the student's choice) and changed on Moodle at once.
-- Run this BEFORE deploying the backend that uses it: that backend reads the column in every sync.
-- Safe to run twice.

alter table public.tasks add column if not exists unseen text;

alter table public.tasks drop constraint if exists tasks_unseen_check;
alter table public.tasks add constraint tasks_unseen_check check (unseen is null or unseen in ('new', 'changed'));

comment on column public.tasks.unseen is
  'New (''new'') or changed on Moodle (''changed'') since the student last looked; null when there is nothing new (AB#661)';
