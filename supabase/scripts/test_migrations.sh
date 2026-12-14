#!/usr/bin/env bash
# Forward, re-run and rollback test of the migrations on a local Supabase database
# (User Story 1.2.3, AB#216, task AB#219). Run from the repository root after `supabase db start`.
# CI runs it in the "database" job (.github/workflows/ci.yml). Steps:
#   1. `supabase db reset`: every migration applied by the CLI on an empty database, in order.
#   2. Some data: a student, a course and a task with notes (encrypted, as since US 3.4.3).
#   3. A pending migration, applied with `supabase migration up` (what `supabase db push` does on the
#      real project): it is applied, recorded, and the data is still there.
#   4. Every migration run again by hand, as a first `supabase db push` does on a database built
#      before the CLI kept a history: nothing fails and no data is lost.
#   5. Each rollback in supabase/rollbacks, newest first, then the migrations forward again.
#   6. The schema checks (supabase/tests/*.sql) after all that.
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
MIGRATIONS=supabase/migrations
psql_run() { psql "$DB_URL" -v ON_ERROR_STOP=1 -q -X "$@"; }
value() { psql "$DB_URL" -v ON_ERROR_STOP=1 -X -At -c "$1"; }
step() { echo; echo "==> $*"; }

step "1. supabase db reset: all migrations from an empty database"
supabase db reset --local
files=$(ls "$MIGRATIONS"/*.sql | wc -l)
recorded=$(value "select count(*) from supabase_migrations.schema_migrations")
echo "migration files: $files, recorded by the CLI: $recorded"
[ "$files" -eq "$recorded" ] || { echo "FAIL: not every migration was applied"; exit 1; }

step "2. Sample data"
psql_run <<'SQL'
insert into auth.users (id, email) values ('99999999-9999-9999-9999-999999999999', 'migration-test@example.test');
insert into public.courses (user_id, moodle_course_id, name)
  values ('99999999-9999-9999-9999-999999999999', 500, 'Migration course');
-- Since US 3.4.3 the notes are kept only encrypted: `notes` must stay null (tasks_notes_plain_empty).
-- Any text stands in for the ciphertext here; the database does not decrypt it.
insert into public.tasks (user_id, moodle_id, moodle_course_id, title, notes_encrypted)
  values ('99999999-9999-9999-9999-999999999999', 'm-1', 500, 'Migration task', 'gAAAAA-ci-ciphertext-keep-me');
SQL
fingerprint() { value "select count(*) || ':' || string_agg(moodle_id || '/' || title || '/' || coalesce(notes_encrypted, ''), ',') from public.tasks"; }
before=$(fingerprint)
echo "tasks: $before"

step "3. A pending migration, applied with supabase migration up"
pending="$MIGRATIONS/$(date -u +%Y%m%d%H%M%S)_ci_pending_check.sql"
cat > "$pending" <<'SQL'
alter table public.tasks add column if not exists ci_pending_check text;
SQL
trap 'rm -f "$pending"' EXIT
supabase migration up --local
[ "$(value "select count(*) from information_schema.columns where table_name = 'tasks' and column_name = 'ci_pending_check'")" = 1 ] \
  || { echo "FAIL: the pending migration was not applied"; exit 1; }
[ "$(fingerprint)" = "$before" ] || { echo "FAIL: data changed after supabase migration up"; exit 1; }
supabase migration list --local
psql_run -c "alter table public.tasks drop column ci_pending_check"
psql_run -c "delete from supabase_migrations.schema_migrations where name = 'ci_pending_check'"
rm -f "$pending"

step "4. Every migration again (safe to run twice, no data lost)"
for f in "$MIGRATIONS"/*.sql; do
  echo "   $(basename "$f")"
  psql_run -f "$f"
done
[ "$(fingerprint)" = "$before" ] || { echo "FAIL: data changed when the migrations ran again"; exit 1; }

step "5. Rollbacks, newest first, then forward again"
for down in $(ls supabase/rollbacks/*.down.sql | sort -r); do
  echo "   rollback $(basename "$down")"
  psql_run -f "$down"
done
for down in $(ls supabase/rollbacks/*.down.sql | sort); do
  up="$MIGRATIONS/$(basename "$down" .down.sql).sql"
  echo "   forward  $(basename "$up")"
  psql_run -f "$up"
done
[ "$(fingerprint)" = "$before" ] || { echo "FAIL: task data changed after rollback and forward"; exit 1; }

step "6. Schema checks"
psql_run -f supabase/tests/schema_validation.sql
psql_run -f supabase/tests/rls_check.sql

echo
echo "migrations test passed"
