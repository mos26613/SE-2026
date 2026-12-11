-- Rollback of 20261208200000_semester_settings.sql (US 1.2.3, task AB#219).
--
-- Supabase migrations only go forward. This file is used in two places:
--   - CI (supabase/scripts/test_migrations.sh): apply it, check the table is gone, apply the
--     migration again, and check the schema - so the migration can be undone and redone cleanly;
--   - in an emergency, as the body of a new forward migration that removes the table
--     (docs/database/migrations.md, "Undoing a migration"). It deletes every student's semester dates.

drop table if exists public.semester_settings;

do $$
begin
  assert to_regclass('public.semester_settings') is null, 'rollback failed: semester_settings still exists';
end;
$$;
