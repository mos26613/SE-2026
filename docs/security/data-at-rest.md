# Data at rest: encryption and audit

User Story 3.4.3 (AB#439), tasks AB#440 to AB#443. Supabase project `dsclfcysdrjchhyynggt`. Audited 8 December 2026.

## What is protected, and how

| Data | Where | Protection at rest |
|---|---|---|
| The student's notes on a task (US 3.3.3) | `tasks.notes_encrypted` | **Encrypted by our backend** before saving (Fernet), with a key that is not in the database. Postgres, its backups and anyone with SQL access see only ciphertext |
| Google refresh tokens (US 4.4.1) | `google_connections.refresh_token_encrypted` | Encrypted by our backend the same way, with `GOOGLE_TOKEN_ENCRYPTION_KEY` (see [google-oauth.md](google-oauth.md)) |
| Task title, description, deadline, Moodle link, AI fields, course names | `tasks`, `courses` | Supabase's disk encryption (AES-256) and RLS. Kept plain on purpose: search (US 4.3.1) runs inside Postgres on the title, description and course name |
| AI usage counts | `ai_usage` | Token counts only, never the texts (US 5.1.2) |
| Appeal texts, exam pages, chat messages | Nowhere | Never stored |
| Passwords | Supabase Auth | Hashed by Supabase (bcrypt); our backend never sees them stored |

The plain `tasks.notes` column is kept only so that older code that reads it still works. The check `tasks_notes_plain_empty` makes the database refuse any plain note.

## How the notes are encrypted (task 440)

`backend/app/data_crypto.py`:

- **Fernet** from `cryptography`: AES-128-CBC with a new random IV for every value, plus HMAC-SHA256, so a changed value is detected and refused. The same note saved twice gives two different ciphertexts.
- The encrypted text is `{"u": user id, "t": Moodle task id, "n": notes}`. When the notes are read, the ids are checked, so a value copied onto another task, or onto another student's task, is refused and logged.
- `EncryptingStore` wraps the task store (like `RetryingStore`). It encrypts in `update_task`, decrypts in `list_tasks`, `search_tasks` and `existing_tasks`, and refuses a sync that tries to write notes. The rest of the code, and the dashboard, only ever see plain `notes`. `notes_encrypted` is never sent to the browser.
- Migrations: `supabase/migrations/20261208203049_encrypted_notes.sql` adds the column, and `20261208210000_plain_notes_empty.sql` adds the check on the plain column. On 8 December 2026 no task had notes (a read-only count), so nothing needed moving. A legacy plain note would still be shown, and would move to the encrypted column the next time it is saved.

## Keys (task 441)

| Rule | How |
|---|---|
| Outside the database | The decision for task 441 ("external key vaults"): an environment variable on the server, not a cloud key vault. It meets the criterion (the key is not in the database) at no cost and with no new service for a student project; moving the same value into a vault (Azure Key Vault, AWS KMS) later changes only where the server reads it from. `DATA_ENCRYPTION_KEYS` is in the server's environment (`.env`, or the host's secret settings). It is never written to Supabase, to git or to the logs; a broken key is reported without echoing it |
| Rotation | Comma-separated keys: the first encrypts, all of them decrypt (`MultiFernet`). To rotate: put a new key first and keep the old one after it. Each note moves to the new key when it is saved again. Remove the old key only when no note uses it |
| Missing key | With a database and no key, saving a note answers 503 "Notes can't be saved right now" and nothing is stored plain. The tasks still load. In dev mode without a database and without a key, notes stay in memory as before |
| Lost key | The notes encrypted with it can't be read again (they show as empty and the error is logged). Keep a copy of the key in the team's password manager |

Make a key with:

```
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

We chose this over Supabase's own options: `pgsodium` column encryption is [pending deprecation](https://supabase.com/docs/guides/database/extensions/pgsodium), and Supabase Vault keeps its key inside the same database, which the story's acceptance criteria rule out.

## Performance (task 442)

`python -m scripts.measure_notes_crypto` reads 300 tasks with a 400-character note through the store code, with plain and with encrypted notes (median of 20 reads). On the development machine:

| | Time |
|---|---|
| Plain | 0.31 ms |
| Encrypted | 4.20 ms |
| Extra | 3.9 ms for 300 tasks, about 13 µs per task |

A student has at most a few hundred tasks, and only tasks with notes are decrypted, so the extra time is far below the database round trip (tens of milliseconds). The query itself doesn't change: the same single request, with one more column. CI checks the limit (`test_decrypting_300_notes_adds_little_time`).

## Audit checklist (task 443)

Checked on 8 December 2026 with read-only queries and Supabase's security advisor.

| Check | Result |
|---|---|
| Disk encryption | Supabase encrypts all project data at rest with AES-256 (platform default) |
| Connections | `ssl = on`, `ssl_min_protocol_version = TLSv1.2`. Our backend reaches Supabase over HTTPS only; `ENFORCE_HTTPS` and HSTS for our own API (US 1.3.3) |
| Row Level Security | Enabled on all 7 tables in `public` (`ai_usage`, `courses`, `google_calendar_events`, `google_connections`, `semester_settings`, `tasks`, `users`), each with its policies. See [rls.md](rls.md) |
| Database passwords | `password_encryption = scram-sha-256` |
| Who can read raw rows | The backend acts as the student (anon key + their token), never `service_role`, so RLS always applies |
| Student-written text | Notes encrypted with a key outside the database; appeal texts and chat never stored |
| Secrets in the repository | Gitleaks runs in CI on every PR. `.env` is in `.gitignore`; `.env.example` has empty values |
| Logs | No notes, texts or tokens in the logs ([logging-privacy.md](logging-privacy.md)) |
| Security advisor | One warning, not about data at rest: **Leaked password protection is disabled** in Supabase Auth ([how to enable](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)). Suggested as a follow-up |

## Deploying

1. Add `DATA_ENCRYPTION_KEYS` to the server's environment (and to your own `.env`).
2. Before deploying this backend: `supabase/migrations/20261208203049_encrypted_notes.sql` (the new column; harmless for older backends). Applied on 8 Dec 2026; the file carries the version Supabase recorded for it, so `supabase db push` sees it as done.
3. After deploying it: `supabase/migrations/20261208210000_plain_notes_empty.sql` (the database refuses plain notes). An older backend saves notes in the plain column, which this check refuses.

If step 3 fails with "check constraint tasks_notes_plain_empty is violated", an older backend saved a plain note before the deploy. Find them with `select user_id, moodle_id from tasks where notes is not null;`. With the new backend running, each of those notes is still shown on the dashboard: ask the student to open it and save it again (it moves to `notes_encrypted`), or, if it is a test note, clear it with `update tasks set notes = null where ...`. Then run step 3 again.
