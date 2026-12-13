-- US 3.4.3 (AB#439, task 440), step 2: the database refuses plain notes.
--
-- The plain notes column stays (older code reads it) but must be empty: the notes live in
-- notes_encrypted (20261208203049_encrypted_notes.sql). On 8 Dec 2026 no task had notes, so
-- nothing needs moving; if one ever had, save it again through the new backend first.
--
-- Run it only AFTER the backend of US 3.4.3 is deployed: an older backend saves notes in the plain
-- column, which this check refuses. Safe to run twice.

alter table public.tasks drop constraint if exists tasks_notes_plain_empty;
alter table public.tasks
  add constraint tasks_notes_plain_empty check (notes is null);

comment on column public.tasks.notes is
  'Not used since US 3.4.3: always null (tasks_notes_plain_empty). The notes are in notes_encrypted';
