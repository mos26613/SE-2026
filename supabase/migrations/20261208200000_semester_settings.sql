-- US 4.3.4 (AB#30, task AB#87): the student's semester dates.
--
-- One row per student. The semester calendar (/calendar) shows only the days from start_date to
-- end_date, both included. Dates are calendar days (no time, no time zone), like the dashboard's
-- Israel days.
--
-- The same rules as the API (backend/app/semester.py) are checked here too, so a row can never be
-- invalid: the end is not before the start, and a semester lasts at most a year.
-- Safe to run twice.

create table if not exists public.semester_settings (
  user_id uuid primary key references public.users (id) on delete cascade,
  start_date date not null,
  end_date date not null,
  updated_at timestamptz not null default now(),
  constraint semester_settings_order check (end_date >= start_date),
  constraint semester_settings_length check (end_date - start_date <= 366)
);

comment on table public.semester_settings is
  'The student''s semester start and end dates; the calendar shows only this period (US 4.3.4).';

alter table public.semester_settings enable row level security;

drop policy if exists "Users can manage their own semester settings" on public.semester_settings;
create policy "Users can manage their own semester settings"
  on public.semester_settings for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on table public.semester_settings from anon;
grant select, insert, update, delete on table public.semester_settings to authenticated;
