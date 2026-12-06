# Personal data in server logs

User Story 1.3.4 (AB#241): no personally identifiable information is stored unnecessarily in plain-text server logs.

## Rules

1. **Log events, not content.** Log what happened (a sync failed, how long a Gemini call took, a status code), never the content the student sent: no task descriptions, chat messages, appeal texts, uploaded pages or file names.
2. **Never log credentials.** Passwords, access and refresh tokens, Supabase keys and the Gemini key are never logged, not even partly.
3. **Every log line is sanitized anyway.** `backend/app/log_privacy.py` is attached to the root and uvicorn log handlers on startup and masks, in every message and traceback:

   | Data | Example | Written as |
   |---|---|---|
   | Email address | `dana@g.jct.ac.il` | `d***@g.jct.ac.il` |
   | Authorization / apikey header | `Authorization: Bearer eyJ...` | `Authorization: [REDACTED]` |
   | Bearer token | `bearer abc123` | `Bearer [REDACTED]` |
   | JWT anywhere in the text | `eyJhbGci....` | `[REDACTED_TOKEN]` |
   | Israeli ID number (9 digits standing alone) | `123456782` | `[ID]` |

   This is a safety net for mistakes (a library that logs a request, an exception message that includes an email), not a licence to log personal data.
4. **Errors about content are logged by type only.** A pydantic `ValidationError` quotes the input (`input_value`), which can be the student's text or Gemini's answer about it. Log such errors with `log_privacy.describe_error(e)`, which keeps only the field names and error types (`arguments: list_type`), a JSON error's position, or just the exception's type.
5. **Student identity in logs** is the Supabase user id (a random UUID) when needed, never the email.

## Retention

- The backend writes logs only to stdout (Docker / the hosting platform collects them). It writes no log files of its own.
- Logs are kept only as long as the platform's default retention, for debugging. They are not backed up or copied elsewhere.
- Supabase keeps its own platform logs (Auth, API); they are covered by Supabase's policies and are not exported.

## Database retention

- Tasks are stored per student and protected by row-level security (`docs/security/rls.md`).
- Chat conversations and appeal texts are **not stored** on the server at all (see `docs/ui/chat.md`, `docs/ui/appeal.md`).
- The Gemini step receives anonymized text only (ADR 0003).

## Review of the existing log calls (task 1.3.4.2)

All `log.*` calls in `backend/app` were checked against rule 1:

| Where | Before | Now |
|---|---|---|
| `appeal_letter.py`, letter not valid JSON | `str(e)[:200]`: a pydantic error quoting the letter | `describe_error(e)` |
| `ai_filter.py`, Gemini answer in an unexpected shape | the pydantic error, quoting Gemini's answer about the tasks | `describe_error(e)` |
| `ai_filter.py`, anonymization failed | the error text, which may quote the task | `describe_error(e)` |
| Gemini call failed (`ai_filter`, `chat`, `appeal`) | the SDK error: status and Google's message, no prompt | unchanged |
| `routers/auth.py`, DEV MODE reset token | email and token, only when Supabase is not configured | unchanged (dev only); the email is masked by the filter |
| `log.exception(...)` in `main.py`, `routers/auth.py` | fixed messages + traceback | unchanged; tracebacks are masked by the filter |

### Sync logs (US 3.2.4, AB#402, task 3.2.4.4)

The lines added for the sync were checked against the same rules:

| Where | What it writes | Why it is safe |
|---|---|---|
| `main.py`, `Sync finished` (INFO, every successful sync) | user id, counts (received, unique, new, updated, unchanged, filtered out, rows written), whether the AI step ran, duration in ms | Counts and a UUID only: no title, description, link or course name (rules 1 and 5) |
| `main.py`, `Reading saved tasks failed` / `Saving tasks failed` (ERROR + traceback) | operation, user id, number of rows, error type and code, `db_retry.describe()` of the error, duration | No rows or request data. The error's own message and the traceback pass through the filter |
| `logging_config.py`, `LOG_FORMAT=json` | the same lines, with the `extra=` fields as JSON keys | The filter does not see `extra=` fields, so the JSON formatter masks each one with `log_privacy.sanitize()`, and the traceback too |

The timestamp comes from the log format (`logging_config.py`, UTC, to the millisecond), so the lines do not carry their own. `tests/test_sync_logging.py` runs a sync with an email in a title, private text in a description and a JWT in the `Authorization` header, in both formats, and checks that none of them reach the log.

## Checking

- `backend/tests/test_sync_logging.py` checks the sync lines (US 3.2.4): their fields, and that no task content, email or token reaches them in text or JSON.
- `backend/tests/test_log_privacy.py` checks the masking, including arguments and tracebacks, that uvicorn's own access and startup lines still format (the filter keeps `record.args` as a tuple), and that a bad letter from Gemini is logged without its text.
- In code review, any new `log.*` call that prints user input, a request body or headers should be questioned.

A copy of these rules is in the project wiki (Data privacy compliance).
