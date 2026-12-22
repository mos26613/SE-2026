-- Rollback of 20261222090000_task_trash.sql (US 4.1.6, AB#639).
--
-- Supabase migrations only go forward. This file is used in two places:
--   - CI (supabase/scripts/test_migrations.sh): apply it, check the result, apply the migration again;
--   - in an emergency, as the body of a new forward migration (docs/database/migrations.md).
-- No task is lost. Tasks that were deleted from the trash are "removed" tasks again (status 'dismissed'),
-- which the app before US 4.1.6 lists under "Show removed tasks".

alter table public.tasks drop constraint if exists tasks_hidden_check;
alter table public.tasks drop column if exists hidden;
alter table public.tasks drop column if exists trashed_at;

do $$
begin
  assert not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks' and column_name in ('hidden', 'trashed_at')
  ), 'rollback failed: tasks.hidden or tasks.trashed_at still exists';
end;
$$;
