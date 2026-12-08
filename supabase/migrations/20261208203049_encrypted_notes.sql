-- US 3.4.3 (AB#439, task 440): the student's notes are stored encrypted.
--
-- The backend (app/data_crypto.py) encrypts the notes with Fernet before saving them in
-- notes_encrypted, and decrypts them after reading. The key is in the server's environment
-- (DATA_ENCRYPTION_KEYS), never in the database, so this column holds only ciphertext.
--
-- Harmless for older backends, which don't know the column. Run it before deploying the backend of
-- US 3.4.3. Then, once that backend is deployed, 20261208210000_plain_notes_empty.sql makes the
-- database refuse plain notes. Safe to run twice.

alter table public.tasks
  add column if not exists notes_encrypted text;

-- A 2,000-character note (the limit of tasks_notes_length) encrypts to at most about 11,000
-- characters (4 bytes per character in UTF-8, the ids, base64 and Fernet's header).
alter table public.tasks drop constraint if exists tasks_notes_encrypted_length;
alter table public.tasks
  add constraint tasks_notes_encrypted_length check (char_length(notes_encrypted) <= 12000);

comment on column public.tasks.notes_encrypted is
  'The student''s notes (US 3.3.3), Fernet-encrypted by the backend with a key kept outside the database (US 3.4.3)';
