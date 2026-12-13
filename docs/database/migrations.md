# Database migrations

User Story 1.2.3 (AB#216), tasks AB#217 to AB#220. Every change to the database schema is a SQL file in
[`supabase/migrations`](../../supabase/migrations), applied with the
[Supabase CLI](https://supabase.com/docs/guides/cli), so every environment (each developer's local
database, CI, and the real project) has the same schema.

## Files

| Path | What |
|---|---|
| `supabase/config.toml` | CLI settings for the local database (ports, Postgres 15). Nothing secret |
| `supabase/migrations/<YYYYMMDDHHMMSS>_<name>.sql` | One schema change per file, applied in timestamp order. The first is `20261101000000_initial_schema.sql` |
| `supabase/rollbacks/<migration name>.down.sql` | How to undo a migration (tested in CI, see below) |
| `supabase/seed.sql` | Local seed data, empty on purpose: never real Moodle data |
| `supabase/tests/*.sql` | Schema and RLS checks, run in CI and by hand in the SQL Editor |
| `supabase/scripts/check_migrations.py` | Checks the file names and that each file is safe to run twice |
| `supabase/scripts/test_migrations.sh` | The forward, re-run and rollback test on a local database |

## Rules for a new migration

1. **Create it with the CLI**, so the name has the current UTC time:
   `supabase migration new add_task_reminders` → `supabase/migrations/20261209083000_add_task_reminders.sql`.
   Never rename or edit a migration that is already on `main`: write a new one.
2. **One change, one file, one PR.** The migration goes in the same PR as the code that needs it.
3. **Safe to run twice.** Use `create table if not exists`, `create index if not exists`,
   `add column if not exists`, `create or replace function`, and `drop policy/trigger if exists` before
   `create policy/trigger`. `check_migrations.py` (run by CI and by `backend/tests/test_migration_files.py`)
   rejects a file that would fail the second time.
4. **Row Level Security** on every new table, with a policy limited to `auth.uid()`, as in
   `20261208200000_semester_settings.sql`. Add the table to `supabase/tests/rls_check.sql`.
5. **Comment the file**: the User Story, what it changes, and whether it must run before the backend
   that uses it is deployed (it usually must).
6. **Removing a column or a table** loses data: write a rollback file next to the migration
   (`supabase/rollbacks/<migration name>.down.sql`) and say in the PR what is deleted.
7. Update `docs/database/schema.md`.

## Working locally

```bash
supabase db start                 # a local Postgres with Supabase's auth schema (Docker)
supabase db reset                 # empty it and apply every migration, then seed.sql
supabase migration up             # apply only the new (pending) migrations, keeping the data
supabase migration list --local   # which migrations are applied
supabase db stop
```

The local database is at `postgresql://postgres:postgres@127.0.0.1:54322/postgres`.

## Applying to the real project

```bash
supabase link --project-ref dsclfcysdrjchhyynggt   # once; asks for the database password
supabase migration list                            # local vs remote: which ones are pending
supabase db push                                   # apply the pending migrations, in order
```

`supabase db push` applies only the migrations that are not yet recorded in the project's
`supabase_migrations.schema_migrations` table. It never drops or empties anything unless a migration
says so, so the data stays.

**The first time.** The project's schema was created by hand in the SQL Editor before we used the CLI,
so its history table is empty and the first `db push` would run every file again. That is safe, because
every file is safe to run twice (rule 3, checked in CI on every PR: step 4 below). To skip it instead,
mark the existing files as applied once:

```bash
supabase migration repair --status applied 20261101000000 20261123173000 20261123190000 ...
```

Only one person pushes migrations, after the PR is merged to `main`, and says so in the team channel.

## Undoing a migration

Supabase migrations only go forward: there is no `db rollback`. To undo a migration that is already
on the real project, write a **new** migration with the contents of its rollback file
(`supabase migration new revert_semester_settings`), review it like any change, and push it. Locally,
`supabase db reset` rebuilds the database from the files.

## What CI checks (job "Database Migrations")

On every PR, on a fresh local Supabase database (`supabase/scripts/test_migrations.sh`):

1. `supabase db reset` applies every migration from an empty database, and the CLI records all of them.
2. A student, a course and a task with (encrypted) notes are added.
3. A new pending migration is applied with `supabase migration up`, as `db push` would: it is
   applied and recorded, and the data is unchanged.
4. Every migration runs again by hand, as the first `db push` on the real project would: nothing fails
   and the data is unchanged.
5. Each rollback runs, newest first, and checks its object is gone; then the migrations run forward again,
   and the data is unchanged.
6. `supabase/tests/schema_validation.sql` and `rls_check.sql` pass.
