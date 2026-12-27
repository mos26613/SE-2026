-- Rollback of 20261224070000_users_row_is_permanent.sql (Bug AB#655). See the semester_settings rollback
-- for how these files are used. Students can delete and re-create their own users row again.

grant insert, delete on table public.users to authenticated;

do $$
begin
  assert has_table_privilege('authenticated', 'public.users', 'DELETE'), 'rollback failed: no DELETE on users';
end;
$$;
