-- US 5.1.2 (AB#36): token tracking and the daily AI quota.
--
-- One row per AI request a student makes (the chat, the appeal analysis, the appeal letter): who,
-- when, what for, the model and the tokens. The backend (backend/app/ai_quota.py) counts today's rows
-- before calling Gemini, and refuses the request over the daily limit. Only numbers are stored,
-- never the question, the answer or the appeal texts.
--
-- RLS: a student can insert and read only their own rows. There is no UPDATE or DELETE policy, and
-- those privileges are revoked, so a student cannot reset their own count from the browser.
-- Safe to run twice. Run it BEFORE deploying the backend of US 5.1.2 (without it, the quota is
-- skipped and nothing is tracked: the backend logs the error and lets the request through).

create table if not exists public.ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  purpose text not null
    constraint ai_usage_purpose check (purpose in ('chat', 'appeal-analysis', 'appeal-letter', 'task-filter')),
  model text,
  input_tokens integer not null default 0 constraint ai_usage_input_tokens check (input_tokens >= 0),
  output_tokens integer not null default 0 constraint ai_usage_output_tokens check (output_tokens >= 0),
  total_tokens integer not null default 0 constraint ai_usage_total_tokens check (total_tokens >= 0),
  succeeded boolean not null default true
);

-- "Today's rows of this student": the only query the backend runs on this table.
create index if not exists idx_ai_usage_user_created on public.ai_usage (user_id, created_at);

alter table public.ai_usage enable row level security;

drop policy if exists "Users can read their own AI usage" on public.ai_usage;
create policy "Users can read their own AI usage"
  on public.ai_usage for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own AI usage" on public.ai_usage;
create policy "Users can add their own AI usage"
  on public.ai_usage for insert to authenticated
  with check ((select auth.uid()) = user_id);

-- Like the other tables (20261123173000_rls_hardening.sql): nothing RLS does not protect, and no
-- way to change or remove a row from the client.
revoke all on table public.ai_usage from anon;
revoke update, delete, truncate, trigger, references on table public.ai_usage from authenticated;
grant select, insert on table public.ai_usage to authenticated;

comment on table public.ai_usage is
  'One row per AI request (US 5.1.2): token counts for tracking and the daily quota. No texts are stored.';
comment on column public.ai_usage.succeeded is
  'False when the AI call failed: its tokens count toward the daily token cap, but not as one of the day''s requests.';
