-- User Story 4.4.1 (AB#31): a student's connected Google account.
--
-- One row per student. The backend writes it as the student (anon key + the student's login token),
-- so Row Level Security allows each student only their own row, like users, courses and tasks.
--
-- refresh_token_encrypted holds the Google refresh token encrypted by the backend with
-- GOOGLE_TOKEN_ENCRYPTION_KEY (Fernet). The key is not in the database, so a leaked row, a backup
-- or the student's own read of it gives nothing usable. See docs/security/google-oauth.md.
--
-- Safe to run again: every statement is idempotent.

create table if not exists public.google_connections (
  user_id uuid primary key references public.users(id) on delete cascade,
  google_email text,
  refresh_token_encrypted text not null,
  scopes text not null default '',
  connected_at timestamptz not null default now()
);

comment on table public.google_connections is
  'A student''s connected Google account (US 4.4.1). The refresh token is encrypted by the backend; the key is not in the database.';
comment on column public.google_connections.refresh_token_encrypted is
  'Fernet ciphertext of the Google refresh token. Only the backend, with GOOGLE_TOKEN_ENCRYPTION_KEY, can read it.';

alter table public.google_connections enable row level security;

drop policy if exists "Users can manage their own Google connection" on public.google_connections;
create policy "Users can manage their own Google connection"
  on public.google_connections for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- The Data API does not expose new tables by itself. Same privileges as the other tables after
-- 20261123173000_rls_hardening.sql: no TRUNCATE, TRIGGER or REFERENCES, and nothing for anon.
grant select, insert, update, delete on public.google_connections to authenticated;
revoke truncate, trigger, references on table public.google_connections from anon, authenticated;
revoke all on table public.google_connections from anon;
