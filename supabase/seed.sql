-- Local seed data (US 1.2.3). Runs after the migrations on `supabase db reset`, never on the real
-- project. Kept empty on purpose: tests create their own students through auth.users, and real
-- Moodle data must never be committed.
select 1;
