-- Rollback of 20261222071500_users_last_synced_at.sql (US 1.2.3, task AB#219). See the semester_settings
-- rollback for how these files are used. Removes only the time of the last sync.

alter table public.users drop column if exists last_synced_at;

do $$
begin
  assert not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'users' and column_name = 'last_synced_at'
  ), 'rollback failed: users.last_synced_at still exists';
end;
$$;
