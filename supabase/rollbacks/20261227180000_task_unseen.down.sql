-- Rollback of 20261227180000_task_unseen.sql (AB#661).
--
-- Supabase migrations only go forward. This file is used in two places:
--   - CI (supabase/scripts/test_migrations.sh): apply it, check the result, apply the migration again;
--   - in an emergency, as the body of a new forward migration (docs/database/migrations.md).
-- No task is lost: only which tasks the student had not looked at yet. Deploy the backend without
-- AB#661 first; the one with it reads this column in every sync.

alter table public.tasks drop constraint if exists tasks_unseen_check;
alter table public.tasks drop column if exists unseen;

do $$
begin
  assert not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks' and column_name = 'unseen'
  ), 'rollback failed: tasks.unseen still exists';
end;
$$;
