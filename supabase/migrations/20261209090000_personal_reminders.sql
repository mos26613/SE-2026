-- US 5.3.3 (AB#45): reminders and events the student creates by typing free text in the assistant.
--
-- The assistant only proposes them; a row is written by POST /api/reminders after the student pressed
-- Confirm (backend/app/reminders.py). The semester calendar shows them with the deadlines.
-- The same rules as the API are checked here: an event ends after it starts and lasts at most a day,
-- a reminder has no end, and the title is 1-200 characters.
-- Run this BEFORE deploying the backend of US 5.3.3. Safe to run twice.

create table if not exists public.personal_reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  kind text not null check (kind in ('reminder', 'event')),
  title text not null check (char_length(title) between 1 and 200),
  starts_at timestamptz not null,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  constraint personal_reminders_end check (
    (kind = 'reminder' and ends_at is null)
    or (kind = 'event' and (ends_at is null or (ends_at > starts_at and ends_at - starts_at <= interval '24 hours')))
  )
);

create index if not exists idx_personal_reminders_user_start on public.personal_reminders (user_id, starts_at);

comment on table public.personal_reminders is
  'Reminders and events the student created from free text in the assistant, after confirming them (US 5.3.3).';

alter table public.personal_reminders enable row level security;

drop policy if exists "Users can manage their own reminders" on public.personal_reminders;
create policy "Users can manage their own reminders"
  on public.personal_reminders for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on table public.personal_reminders from anon;
grant select, insert, update, delete on table public.personal_reminders to authenticated;
