-- Rollback of 20261220090000_task_status_dismissed.sql (Bug AB#597).
--
-- Supabase migrations only go forward. This file is used in two places:
--   - CI (supabase/scripts/test_migrations.sh): apply it, check the result, apply the migration again;
--   - in an emergency, as the body of a new forward migration (docs/database/migrations.md).
-- The removed tasks come back as open tasks: their status can only be 'open' or 'done' again.

update public.tasks set status = 'open' where status = 'dismissed';
alter table public.tasks drop constraint if exists tasks_status_check;
alter table public.tasks add constraint tasks_status_check check (status in ('open', 'done'));

do $$
begin
  assert not exists (select 1 from public.tasks where status = 'dismissed'), 'rollback failed: dismissed tasks remain';
end;
$$;
