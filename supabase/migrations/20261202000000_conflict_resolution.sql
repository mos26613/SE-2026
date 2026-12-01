-- US 3.3.3: Conflict resolution between local student edits and Moodle sync.
-- Idempotent: safe to re-run on an existing database.

alter table public.tasks
  add column if not exists edited_fields text[] not null default '{}',
  add column if not exists has_conflict boolean not null default false,
  add column if not exists conflict_data jsonb;

comment on column public.tasks.edited_fields is
  'Task fields (title, description, due_date) edited locally by the student (US 3.3.3).';
comment on column public.tasks.has_conflict is
  'True when Moodle sync sent a new value for a locally edited field (US 3.3.3).';
comment on column public.tasks.conflict_data is
  'Incoming Moodle values waiting for conflict resolution (US 3.3.3).';
