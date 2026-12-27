-- Bug AB#655: a student could reset their daily AI quota.
--
-- Deleting your own row in public.users through the Data API also deletes your ai_usage rows (on delete
-- cascade), and inserting it again gave you a new quota. The app does neither: the trigger
-- on_auth_user_created creates the row (security definer, so it does not need these privileges), and
-- deleting the account in Supabase Auth still deletes everything.
-- SELECT and UPDATE stay: the sync saves last_synced_at. Safe to run twice.

revoke insert, delete on table public.users from anon, authenticated;
