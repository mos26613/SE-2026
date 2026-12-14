-- Rollback of 20261208160000_task_synced_at.sql (US 1.2.3, task AB#219). See the semester_settings
-- rollback for how these files are used. Removes only the column; the tasks themselves stay.

alter table public.tasks drop column if exists synced_at;

do $$
begin
  assert not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tasks' and column_name = 'synced_at'
  ), 'rollback failed: tasks.synced_at still exists';
end;
$$;
