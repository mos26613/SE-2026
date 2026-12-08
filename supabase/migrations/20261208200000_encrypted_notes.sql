-- US 3.4.3 (AB#439, task 440): the student's notes are stored encrypted.
--
-- The backend (app/data_crypto.py) encrypts the notes with Fernet before saving them in
-- notes_encrypted, and decrypts them after reading. The key is in the server's environment
-- (DATA_ENCRYPTION_KEYS), never in the database, so this table holds only ciphertext.
--
-- The plain notes column stays (old backends and COMPARE_COLUMNS read it) but must be empty:
-- the check below makes the database itself refuse a plain note. On 8 Dec 2026 no task had notes,
-- so nothing needs moving.
--
-- Run it together with deploying the backend of US 3.4.3: an older backend saves notes in the
-- plain column, which this check refuses. Safe to run twice.

alter table public.tasks
  add column if not exists notes_encrypted text;

-- A 2,000-character note (the limit of tasks_notes_length) encrypts to at most about 11,000
-- characters (4 bytes per character in UTF-8, the ids, base64 and Fernet's header).
alter table public.tasks drop constraint if exists tasks_notes_encrypted_length;
alter table public.tasks
  add constraint tasks_notes_encrypted_length check (char_length(notes_encrypted) <= 12000);

alter table public.tasks drop constraint if exists tasks_notes_plain_empty;
alter table public.tasks
  add constraint tasks_notes_plain_empty check (notes is null);

comment on column public.tasks.notes_encrypted is
  'The student''s notes (US 3.3.3), Fernet-encrypted by the backend with a key kept outside the database (US 3.4.3)';
comment on column public.tasks.notes is
  'Not used since US 3.4.3: always null (tasks_notes_plain_empty). The notes are in notes_encrypted';
