# Backend (FastAPI)

The server in the middle of the system:

```
Chrome extension ──POST /api/tasks/sync──▶ FastAPI ──▶ Gemini (AI filter)
                                              │
                                              ▼
React dashboard  ◀──GET /api/tasks──────── Supabase
```

1. The extension sends every assignment it scraped from Moodle.
2. The API validates the data and asks Gemini which items are real tasks, plus a category, a priority and a one-line summary for each.
3. Everything is saved to Supabase, one row per student per Moodle assignment, so a re-sync updates instead of duplicating.
4. The dashboard reads the student's tasks back, soonest deadline first.

Related work items: US 3.1.1 (AB#366), US 3.1.2 (AB#371), US 5.1.3 (AB#37), US 5.2.1 (AB#39). Partly covers US 3.1.3, 3.2.1, 3.2.2 and 5.1.1 (see "Not done yet").

## Layout

| File | What it does |
|---|---|
| `app/main.py` | The endpoints |
| `app/body_limit.py` | Refuses a request body over its size limit (413) before it is read (US 1.4.3, AB#256): `MAX_REQUEST_BYTES`, 8 MB by default; the appeal with pages about 54 MB. See `docs/infrastructure/docker.md` |
| `app/models.py` | Request/response shapes. Bad data is rejected automatically (422). Dates without a time zone are treated as Israel time |
| `app/anonymizer.py` | Removes personal data (Israeli ID numbers so far) before anything is sent to Gemini, and puts it back in Gemini's answer. See "Anonymization" below |
| `app/ai_gateway.py` | The AI Gateway (US 5.1.1, AB#35): the only module that talks to Gemini. Creates the client from `GEMINI_API_KEY`, retries timeouts and busy answers with exponential backoff within a time budget (US 5.1.3, AB#37), logs each call without its content (a failure with its kind and attempts), counts failures for `GET /health` (`ai_errors`) and has the student-facing message for each kind of error (`student_message`). Every AI feature calls Gemini through it; `tests/test_ai_gateway.py` fails if another module calls Gemini directly |
| `app/sync_worker.py` | Runs the AI step of a sync in batches of 25 on a shared pool of 4 worker threads (US 3.3.4, AB#423): faster for big syncs, and one failed batch loses only its own AI fields. See `docs/performance/sync_workers.md` |
| `app/google_oauth.py`, `app/google_store.py`, `app/routers/google.py` | Connecting a Google account (US 4.4.1, AB#31): the consent URL with PKCE and an encrypted state, the token exchange, the encrypted refresh token and where it is kept. See `docs/security/google-oauth.md` |
| `app/google_calendar.py` | Adding a deadline to the student's Google Calendar (US 3.4.1, AB#429): the app's own "Moodle deadlines" calendar, one event per task with an id derived from the task (so exporting again updates it), and clear messages for Google's errors. See `docs/integrations/google-calendar.md` |
| `app/ai_filter.py` | The Gemini step. Anonymizes the prompt first. Never blocks saving: if Gemini is missing, busy or fails, tasks are saved without AI fields (one automatic retry on 5xx) |
| `app/prompts.py`, `app/prompts/` | Versioned system prompts (US 5.1.4, AB#38): one file per prompt and version, `load(name, version)`, the active versions, `PROMPT_VERSIONS`. See `docs/prompts.md` |
| `app/db.py` | Saving and reading. `SupabaseStore` for the real database, `MemoryStore` for dev mode and tests. The only file to change if the table's columns differ |
| `app/db_retry.py` | Retries database calls that fail for a passing reason (network drop, timeout, Supabase busy), with exponential backoff. See "Timeouts and retries" below |
| `app/logging_config.py` | The log format (US 3.2.4, AB#402): a UTC timestamp on every line, `LOG_LEVEL` and `LOG_FORMAT` (text or JSON), with the privacy filter of `app/log_privacy.py`. See "Server logs" below |
| `app/auth.py` | Checks the student's Supabase login token |
| `app/transport.py` | Secure transport (US 2.4.4, AB#485): HTTPS only with HSTS when `ENFORCE_HTTPS` is on, and which Chrome extensions CORS lets in (`EXTENSION_ORIGINS`). See "Secure transport" below |
| `app/rate_limit.py` | Rate limits: 100 requests per minute per IP address for the whole API (US 1.3.3, AB#236), and lower ones for sync, sign-in and the AI endpoints. See "CORS and rate limiting" below |
| `app/openapi_docs.py` | Adds the security policies and the 429 / 401 answers to `/docs` (US 1.3.3) |
| `app/config.py` | Settings from the root `.env` |
| `app/db_health.py` | Checks on startup that Supabase answers with our URL and key, and logs the result |
| `tests/test_api.py` | End-to-end API tests with an in-memory store and a fake Gemini |
| `tests/test_query_shape.py` | Checks the task queries keep the shape the database indexes expect ([docs/performance/indexing.md](../docs/performance/indexing.md)) |
| `tests/test_rls.py` | Row Level Security tests against the real Supabase project with two test students. Skipped unless configured, see [docs/security/rls.md](../docs/security/rls.md) |
| `tests/test_anonymizer.py` | Tests for the anonymization rules |
| `tests/test_db_health.py` | Connection diagnostics: connected, wrong key, wrong URL, no network, SSL error, timeout, dev mode (Supabase faked, no internet needed) |
| `tests/test_db_retry.py` | Timeouts and retries: which errors are retried, the backoff, and simulated network failures against `SupabaseStore` and the API (no internet needed) |
| `tests/test_transport.py` | Secure transport: CORS preflight from our extension, another extension and the dashboard, dev mode vs. production, a mistyped extension ID, and HTTPS only with HSTS (plain HTTP refused, `X-Forwarded-Proto`, `Host: localhost` behind a proxy still refused, only the direct Docker health check answered over HTTP) |
| `tests/test_api_rate_limit.py` | US 1.3.3: the 101st request in a minute gets 429 on the real app, what the limit covers, which CORS origins are accepted, and the OpenAPI documentation |
| `tests/test_sync_logging.py` | Sync logs: the summary line, the traceback and details of a database failure, no task content or tokens in them, the JSON format and `LOG_LEVEL` |

## Endpoints

| Method | Path | Caller | What it does |
|---|---|---|---|
| GET | `/` | anyone | Welcome message |
| GET | `/health` | anyone | Whether Supabase and Gemini are configured, and `database`: the result of the startup connection check. `ai_errors`: failed Gemini calls since the server started, by kind (timeout, busy, quota, auth, other), and `last_failure_at` (US 5.1.3). Always 200 while the server runs (Docker's health check uses it) |
| GET | `/health/db` | anyone | Checks the Supabase connection now: 200 `{"status": "connected"}` (or `"not configured"` in dev mode), 503 `{"status": "rejected"}` (wrong key or URL) or `"unreachable"` (no network, SSL or timeout). The detailed reason is written to the server log only, because anyone can call this |
| POST | `/api/tasks/sync` | Chrome extension | Receives `{"tasks": [...]}`, runs the AI filter, saves. Returns how many were created / updated (details changed on Moodle, flagged `is_modified`) / unchanged (not rewritten) / filtered out. An empty or missing description, link or course is "unknown": it never counts as a change and never erases a saved value. Every saved task gets `synced_at`; then the Google Calendar events of exported tasks that changed are updated (`calendar_updated`, `calendar_failed`), and a Google failure never fails the sync (US 3.3.2, see docs/integrations/google-calendar.md). Every sync with at least one task also sets `users.last_synced_at`, even when nothing changed (Bug AB#637). A new task is saved with `unseen: "new"` and a changed one with `unseen: "changed"` (still `new` if the student has not seen it); not on the student's first sync (no tasks saved and no sync recorded), which fills an empty dashboard, for the dashboard's "New from Moodle" notice (AB#661) |
| POST | `/api/auth/signup` | Registration page | Creates a student in Supabase Auth from `{"email", "password"}` (password: 8+ characters, one uppercase letter, one digit) and Supabase sends the verification email. 201 on success, 400 if the email is already registered or the password is weak, 422 for invalid input, 429 after more than `SIGNUP_RATE_LIMIT_IP_PER_MINUTE` sign-ups (default 3) in a minute from one IP address, with a `Retry-After` header (US 1.1.5), or when Supabase's email limit is hit. The "already registered" answer tells anyone whether an email has an account (required by AC 4) |
| POST | `/api/auth/login` | Clients that cannot use supabase-js, e.g. the Chrome extension (US 1.1.2, AB#188) | `{"email", "password"}`. Returns `{access_token, refresh_token, token_type: "bearer", expires_in, expires_at, user_id, email}`: send `access_token` as `Authorization: Bearer <access_token>`. 401 for a wrong email or password (the same answer for both, so it never tells whether an email has an account), 403 if the email is not verified yet, 429 after more than `LOGIN_RATE_LIMIT_IP_PER_MINUTE` attempts (default 5) in a minute from one IP address, with a `Retry-After` header (task 1.1.2.5), or when Supabase's sign-in limit is hit, 502 if Supabase Auth is unreachable. The answer carries `Cache-Control: no-store`. The dashboard signs in with supabase-js directly and does not use this |
| POST | `/api/auth/refresh` | Same clients (US 1.1.2, AB#188) | `{"refresh_token"}` from the last `/login` or `/refresh` answer. Returns a new pair in the same shape. A refresh token works once: always keep the new one. 401 when the token is unknown, already used, or revoked (for example by a password reset): sign in again |
| GET | `/api/tasks` | Dashboard, other clients | The student's tasks, soonest deadline first. `?include_filtered=true` also returns items Gemini marked as not relevant. **Deadline range (US 4.2.2, AB#24):** `?due_from=2026-12-06T00:00:00%2B02:00&due_to=2026-12-12T23:59:59%2B02:00` keeps only the tasks due inside the range, both ends included; either end may be left out. With a range, tasks without a deadline are left out. Filtered in the database (`due_date >= / <=`, still on `idx_tasks_user_due`). Each end must carry its offset (`+02:00` or `Z`; a `+` must be sent as `%2B` in a URL): without one, or with `due_from` after `due_to`, the answer is 422. Combines with `include_filtered` |
| GET | `/api/tasks/search?q=` | Dashboard search box (US 4.3.1, AB#27) | Up to 50 of the student's tasks that contain **every** word of `q` in the title, the description or the course name, also inside a word (`בחינה` finds `הבחינה`, `alg` finds `Algorithms`), case-insensitive. Best match first: every word in the title, then the full-text rank, then the sooner deadline. Same task shape as `GET /api/tasks`; `?include_filtered=true` as there. Only letters and digits are searched for (`app/search.py`): niqqud is removed, `% _ ' \ ; & \| ! : * ( )` and the like are dropped, at most 8 words. An empty `q`, or one with no letters or digits, returns `[]` without reading the database. 422 when `q` is over 100 characters, 502 when the database fails (the search text is not logged). **Run `supabase/migrations/20261206120000_task_search.sql` before deploying:** without it this endpoint answers 502 (nothing else is affected) |
| PATCH | `/api/tasks/{moodle_id}` | Dashboard task card (US 3.3.3, AB#418) | `{"notes": "..."}` (up to 2,000 characters; empty or `null` clears) and/or `{"acknowledge_deadline_change": true}`, `{"status": "open" \| "done" \| "dismissed"}` (`dismissed` = in the trash) or `{"hidden": true}` (deleted from the trash for good, US 4.1.6; needs `supabase/migrations/20261222090000_task_trash.sql`, without which every task list answers 502). Any other field (title, deadline) is rejected with 422, because the title, the description and the deadline come from Moodle. Returns the saved task; 404 for a task the student does not have. A task moved to the trash (or deleted from it) is removed from the student's Google Calendar if it was added there (US 4.4.5); restoring it does not add it back, and a Google failure is only logged. **Run `supabase/migrations/20261229080000_reminder_calendar.sql` before deploying** (reminders read its columns). The sync never writes `notes`; when Moodle moves the deadline of a task with notes, or with an upcoming reminder set from the task (US 4.4.5), it sets `deadline_change_pending` and `previous_due_date` so the dashboard can say from when to when, and offer to move the reminder by as much. **Run `supabase/migrations/20261203180000_task_notes.sql` before deploying:** the sync reads the new columns. The notes are stored encrypted (US 3.4.3, AB#439): `DATA_ENCRYPTION_KEYS` must be set, or saving notes answers 503; run `supabase/migrations/20261208203049_encrypted_notes.sql` before the deploy and `20261208210000_plain_notes_empty.sql` after it. See `docs/security/data-at-rest.md` |
| GET | `/api/courses` | Course filter (US 4.3.2, AB#28) | The student's courses, built from the same tasks the dashboard shows: `[{key, name, moodle_course_id, task_count}]`, sorted by name, "No course" last. `key` is `id:<moodle_course_id>`, `name:<name>` or `none` |
| GET | `/api/semester` | Semester dates (US 4.3.4, AB#30) | `{start_date, end_date}` (YYYY-MM-DD), or `null` when none are saved |
| PUT | `/api/semester` | Semester dates (US 4.3.4, AB#30) | Save `{start_date, end_date}`. 422 with the reason when the end is before the start, the semester is longer than 366 days, or a year is outside 2000–2100 |
| DELETE | `/api/semester` | Semester dates (US 4.3.4, AB#30) | Forget the dates (204); the calendar shows every month again |
| GET | `/api/reminders` | Reminders and events (US 5.3.3, AB#45) | The student's reminders and events, soonest first: `[{id, kind, title, starts_at, ends_at, created_at, moodle_id, calendar_added_at}]` |
| POST | `/api/reminders` | Reminders and events (US 5.3.3, AB#45) | Save one the student confirmed in the chat: `{kind: reminder\|event, title, starts_at, ends_at, moodle_id?}` (`moodle_id`: the task it is about, US 4.4.5). 422 with the reason when the time has passed, the title is empty or longer than 200, or an event ends before it starts or lasts more than 24 hours. 201 |
| POST | `/api/reminders/{id}/calendar` | "Add to calendar" on the confirm card (US 4.4.5, AB#668) | Add it to the student's Google Calendar (the app's "Moodle deadlines" calendar), with an alert at its time (an event: 30 minutes before). Adding again updates the same event. Returns the reminder with `calendar_added_at`. 409 when Google is not connected or needs connecting again, 503 when Google is busy, 404/422 as below |
| DELETE | `/api/reminders/{id}` | Reminders and events (US 5.3.3, AB#45) | Remove one (204, 404 if not the student's, 422 if the id is not a UUID). If it was added to Google Calendar, its event is deleted too (US 4.4.5); a Google failure is only logged. The task is not touched |
| GET | `/api/dashboard` | Dashboard, when it opens (US 4.1.2, AB#20) | `{tasks, summary}`: the list of `GET /api/tasks` and the counts of `GET /api/tasks/summary`, from **one** database query and one request. 502 when the database fails. See [docs/performance/dashboard_load.md](../docs/performance/dashboard_load.md). Also `calendar: {connected, in_calendar: {moodle_id: added_at}}` for the "Add to calendar" button (US 4.4.2), or `null` if it could not be read. `last_synced_at` is the student's last sync (Bug AB#637; needs `supabase/migrations/20261222071500_users_last_synced_at.sql`, `null` without it). `unseen_hidden`: the `moodle_id` of the new or changed tasks the AI hid that the student has not looked at yet (AB#661); the rest are the tasks with `unseen`. `task_reminders`: the upcoming reminders set from tasks (US 4.4.5, with `moodle_id`), for the task cards; `[]` if they could not be read |
| GET | `/api/tasks/summary` | Dashboard widgets (before US 4.1.2), other clients | `{overdue, due_today, due_this_week, as_of}` for open, relevant tasks. Windows run from the moment of the request: overdue = the deadline has passed; due today = within the next 24 hours (the dashboard shows this card as "Next 24 hours"); due this week = within the next 7 days (the 24-hour ones included). Tasks without a due date are not counted. Counted from the same tasks as `GET /api/tasks`, so the numbers match the list |
| GET | `/api/tasks/export` | Dashboard header (US 3.4.2, AB#434); a task card without Google (US 3.4.1) | `?format=ics` (default) or `?format=csv`. With `&moodle_id=...` (US 3.4.1): only that task, whatever its state, as `deadline.ics`, for a student who has not connected Google; 404 when the task is unknown or has no deadline. Without it: All upcoming deadlines (deadline still ahead, not done, not filtered out) as a file download (`Content-Disposition: attachment`). ICS: one event per task at the deadline with a reminder a day before and a stable `UID`, so importing again updates instead of duplicating; opens in Google Calendar, Outlook and Apple Calendar. The whole ICS file also holds the student's upcoming reminders and events (US 4.4.5), each with an alert at its time (an event: 30 minutes before). CSV: UTF-8 with a BOM for Excel, deadlines in Israel time, formula-like cells neutralized. The file is streamed in ~64 KB chunks (`app/export.py`); the task list itself is read in one query, like the dashboard, which is fine at our size |
| GET | `/api/google/status` | Google Calendar page (US 4.4.1, AB#31) | `{connected, google_email, connected_at, available, reconnect_needed, has_calendar, calendar_checked_at}`. `available` is false when the server has no Google OAuth settings. The last three feed the status panel (US 4.4.4): Google refused the access, the app's calendar exists, when a sync last found it up to date. `Cache-Control: no-store` on all four `/api/google` answers |
| GET | `/api/google/connect` | Same page | `{authorization_url}`: Google's consent screen, to send the browser to. Asks only for `openid email` and `calendar.app.created` (the app's own calendar, not the student's other calendars), with PKCE and an encrypted `state` that holds the student's id and expires after 10 minutes. 503 when the server has no Google settings |
| POST | `/api/google/callback` | The dashboard's `/google/callback` page | `{"code", "state"}` from Google's redirect. Checks that the state is valid, not expired and was made for this student, exchanges the code, checks that the calendar permission was granted, and saves the refresh token **encrypted** (`GOOGLE_TOKEN_ENCRYPTION_KEY`). Connecting the same account again keeps its access and its "Moodle deadlines" calendar; connecting another account revokes the old access and starts a new calendar. Returns the status. 400 with a message for the student for an invalid or expired state or code, or a missing permission; 502 when Google or the database fails (a token that could not be saved is revoked at once) |
| POST | `/api/google/disconnect` | Google Calendar page | Revokes the access at Google (best effort) and deletes the saved token, and forgets which deadlines were added to the calendar. Returns the status. Harmless when nothing is connected |
| POST | `/api/tasks/calendar` | Task card (US 3.4.1, AB#429; the button is US 4.4.2) | `{"moodle_id"}`. Adds the task's deadline to the student's Google Calendar, in the app's own "Moodle deadlines" calendar (made the first time), or updates it if it is already there. Returns `{"moodle_id", "status": "created" \| "updated"}`. 409 with a message for the student when no Google account is connected or its access expired (connect again; `GET /api/tasks/export?moodle_id=` gives the file instead), 404 for an unknown task, 422 for a task without a deadline, 503 when Google is busy, 502 for other failures. Per-student limit `CALENDAR_EXPORT_RATE_LIMIT_PER_MINUTE` (default 60). Needs `supabase/migrations/20261208140000_google_calendar.sql` |
| GET | `/api/tasks/calendar` | Task cards (US 4.4.2) | `[{"moodle_id", "exported_at"}]`: the tasks already added to Google Calendar |
| GET | `/api/tasks/calendar/updates` | Google Calendar page, status panel (US 4.4.4, AB#459) | `[{"moodle_id", "title", "course_name", "due_date", "updated_at"}]`: the events the sync updated because Moodle changed, since the student last pressed "Got it", newest first; `[]` when not connected. 502 when the database fails. Needs `supabase/migrations/20261208230000_google_calendar_status.sql` |
| POST | `/api/tasks/seen` | Dashboard, "New from Moodle" notice: "Show all" or × (AB#661) | Body `{moodle_ids: [...]}` (up to 1000), the tasks the notice showed. 204. Their `unseen` is cleared: the sync sets it to `new` for a new task and `changed` for a changed one (a new one stays `new`). Other ids are ignored. Needs `supabase/migrations/20261227160000_task_unseen.sql` |
| POST | `/api/tasks/calendar/updates/seen` | Same panel, "Got it" | 204. The updates so far are not listed again |
| POST | `/api/chat` | Dashboard chat window (US 5.3.1, AB#43) | `{"messages": [{"role": "user" \| "assistant", "content"}]}`: the recent conversation (1 to 20 messages, each up to 2,000 characters, the student's question last). Returns `{"reply"}` from Gemini, in Markdown (math as LaTeX). For questions about the student's tasks, Gemini calls `get_tasks` / `get_deadlines` (`app/chat_tools.py`, US 5.3.2, AB#44); the backend runs them on the student's own tasks (the same store and RLS as `GET /api/tasks`, filtered-out items excluded) and sends the results back, up to 3 rounds per question. Nothing is stored: the dashboard keeps the conversation for the browser tab's session and sends it each time. Scope and misuse (US 5.3.4, AB#46, see `docs/ui/chat.md`): only the last 10 messages go to Gemini, answers are capped at 2,048 tokens, off-topic questions get a one-sentence refusal, and an obvious prompt-injection attempt gets a fixed refusal without calling Gemini. 503 with a message for the student when there is no Gemini key or Gemini fails (after one retry when it is busy); 422 for invalid input. Daily AI quota (US 5.1.2, AB#36): 429 with a message for the student over `AI_DAILY_REQUEST_LIMIT` requests or `AI_DAILY_TOKEN_LIMIT` tokens today (shared by the chat and the appeal pages, resets at midnight Israel time), or over `AI_RATE_LIMIT_PER_MINUTE`; a successful answer carries `X-AI-Requests-Remaining` |
| GET | `/api/chat/quick?q=` | Chat quick-question buttons (US 5.3.5, AB#572) | `q` is `next`, `week`, `month` or `overdue`. Answered from the student's own tasks (same store as `GET /api/tasks`, filtered-out items excluded) with **no AI call**, so it never counts toward the AI quota. Windows match `GET /api/tasks/summary`: overdue = deadline passed, week = next 7 days, month = next 30 days, next = soonest deadline not yet passed; only open tasks with a due date. Returns `{"question", "reply", "count"}`, `reply` in Markdown (course, linked title, due date with weekday, Israel time; up to 10 tasks, then "…and N more"). Own per-student limit `QUICK_QUESTION_RATE_LIMIT_PER_MINUTE` (default 30); 422 for an unknown `q`; 502 when the database can't be read, like `GET /api/tasks` |
| POST | `/api/appeals/analyze` | Appeal page (US 5.4.1, AB#47) | `{"course", "assignment", "grader_comments", "my_answer", "confirmed": true}` (up to 200 / 300 / 4,000 / 8,000 characters, all required). The texts arrive already marked by the student, with hidden parts as `[הוסתר]` (or `[hidden]` from the English dashboard, read as the same marker). `confirmed` must be the JSON value `true`: the dashboard sends it only after the student reviewed exactly this text and ticked the confirmation box. Returns `{"analysis", "has_grounds"}`: possible grounds for an appeal, weak points and a recommendation, from Gemini, with math as plain text; `has_grounds` is false when Gemini found nothing worth arguing, and the dashboard then offers no letter (Bug AB#640). Nothing is stored. 422 for missing, too long or unconfirmed input; 503 with a message for the student when Gemini is unavailable. Daily AI quota (US 5.1.2, AB#36): 429 with a message for the student over `AI_DAILY_REQUEST_LIMIT` requests or `AI_DAILY_TOKEN_LIMIT` tokens today (shared by the chat and the appeal pages, resets at midnight Israel time), or over `AI_RATE_LIMIT_PER_MINUTE`; a successful answer carries `X-AI-Requests-Remaining` |
| POST | `/api/appeals/analyze-with-pages` | Appeal page, with exam pages (US 5.4.5, AB#585) | The same body as `/api/appeals/analyze`, plus `"pages"`: 1 to 20 flattened pages as base64 PNG, in order. Here `grader_comments` and `my_answer` may be empty: they can be on the pages (Bug AB#640). `content_guard` (US 5.2.4) checks the confirmation and every page before any AI call: a PDF, JPEG, other format, PNG with text/EXIF/time chunks, data after the image, more than 20 pages, a page over 10 MB or more than 40 MB of pages in all gives 422 with a message for the student. The pages go to Gemini as images with the texts. Nothing is stored or logged; a refused request does not use the quota. Per-minute limit and daily quota as `/api/appeals/analyze` (`{"analysis", "has_grounds"}`, 503, 429, `X-AI-Requests-Remaining`) |
| POST | `/api/appeals/letter` | Appeal page (US 5.4.2, AB#48) | The same body as `/api/appeals/analyze`, plus an optional `"analysis"` (up to 20,000 characters, the text that endpoint returned; the analysis is capped at 4,000 tokens, so it always fits). Returns `{"letter", "blanks"}`: a formal Hebrew appeal letter. Gemini writes only the opening, the arguments and the request (plain text with markers, prompt `appeal-letter` v4); the backend adds the fixed header, greeting and closing, and the blanks `[שם המרצה]`, `[תאריך]`, `[שם הסטודנט]`, `[מספר זהות]`, which the dashboard fills in the browser, so these details are never sent. With an `analysis`, `grader_comments` and `my_answer` may be empty (an analysis of the exam pages carries them). Nothing is stored. 422 / 503 as for `/api/appeals/analyze`, and 422 with a message for the student when Gemini found no argument to write (trying again would only make one up, Bug AB#640). Daily AI quota (US 5.1.2, AB#36): 429 with a message for the student over `AI_DAILY_REQUEST_LIMIT` requests or `AI_DAILY_TOKEN_LIMIT` tokens today (shared by the chat and the appeal pages, resets at midnight Israel time), or over `AI_RATE_LIMIT_PER_MINUTE`; a successful answer carries `X-AI-Requests-Remaining` |
| POST | `/api/appeals/letter/stream` | Appeal page (US 5.4.3, AB#49) | The same body and checks as `/api/appeals/letter`, answered as Server-Sent Events while Gemini writes: `partial` `{"letter"}` (the letter so far, in its fixed frame; the first comes at once), then `done` `{"letter", "blanks"}` or `error` `{"detail", "retryable", "code"}` (with no argument to write, `retryable` is false and `code` is `"no_arguments"`; the dashboard then offers no letter). 401 / 422 / 429 come before the stream starts, as plain answers. Same quota and per-minute limit as `/letter`. The whole letter must arrive within `GEMINI_TOTAL_SECONDS`; if the student closes the page, Gemini is no longer read and the request does not count as a success |

Every `/api` request except the `/api/auth/...` endpoints (signup, login, refresh, password reset) must send the student's Supabase login token: `Authorization: Bearer <access_token>`. The token comes from Supabase Auth in the dashboard, or from `POST /api/auth/login` for other clients.

Answers over 1 KB are gzipped when the client sends `Accept-Encoding: gzip` (browsers and `httpx` do), and browsers may keep the CORS preflight answer for 2 hours (US 4.1.2).
In **dev mode** (`SUPABASE_URL` empty or still the placeholder) no token is needed and data is kept in memory until the server restarts, so you can try everything from `/docs` right away.

Example sync body:

```json
{
  "tasks": [
    {
      "moodle_id": "48213",
      "title": "תרגיל בית 3",
      "course_name": "מבני נתונים",
      "moodle_course_id": 1234,
      "description": "Submit a PDF...",
      "due_date": "2026-12-05T23:59:00+02:00",
      "moodle_url": "https://moodle.example.ac.il/mod/assign/view.php?id=48213"
    }
  ]
}
```

`moodle_course_id` (Moodle's numeric course ID) is optional but recommended: it links the task to the student's row in the `courses` table, which is where the course name is stored. Without it the task is saved, but its course name isn't.

Dates are ISO 8601. A date without a time zone is treated as Israel time. The dashboard should convert returned dates to local time for display.

## Running it

**With Docker** (from the repo root): `docker compose up --build`, then open http://localhost:8000/docs.

**Without Docker** (Windows):

```
cd backend
python -m venv venv
venv\Scripts\activate
pip install -r requirements-dev.txt
python -m uvicorn app.main:app --reload
```

The backend reads the `.env` file at the repo root (copy it from `.env.example`).

**Tests:** from `backend/`, run `python -m pytest -v`. `requirements-dev.txt` is what the API needs plus the test tools; the Docker image installs only `requirements.txt` (US 1.4.3, see docs/infrastructure/docker.md).

**Techloq users:** if `pip install` or the Gemini/Supabase calls fail with an SSL / certificate error, set up the Techloq certificate as admin, then open a new terminal:

```
setx REQUESTS_CA_BUNDLE "C:\certs\BundledCertificate.crt" /m
setx SSL_CERT_FILE "C:\certs\BundledCertificate.crt" /m
pip config set global.cert "C:\certs\BundledCertificate.crt"
```

## Getting a Gemini API key

1. Go to https://aistudio.google.com/app/apikey and sign in with a Google account.
2. Click **Create API key**, then **Create API key in new project** (or pick the team's project).
3. Copy the key (it starts with `AIza...`) into the root `.env`: `GEMINI_API_KEY=AIza...`
4. Restart the server. `GET /health` should show `"ai": "on"`.

Notes:

- **Keep the key secret.** Only in `.env`, which git ignores. Never commit it, paste it in a chat, or put it in the extension. Each teammate can create their own key.
- **Free tier:** no credit card, but rate-limited, and on the free tier Google may use prompts to improve its products.
- **Model:** `GEMINI_MODEL` picks the model (default `gemini-3.5-flash-lite`). `gemini-2.5-flash` is no longer available to new users, and `gemini-3.8-flash` kept timing out on the free tier. If you get "model not found", pick a current Flash model from https://ai.google.dev/gemini-api/docs/models.
- `504 DEADLINE_EXCEEDED` / `503 UNAVAILABLE`: Gemini was busy; the API retries once. `429 RESOURCE_EXHAUSTED`: free-tier limit, wait a minute. In all cases tasks are still saved, just without AI fields.

## Anonymization (before Gemini)

ADR 0003 says no personal data may reach the AI provider. `app/anonymizer.py` does this on our server:

1. Before the Gemini call, every free-text field (title, course name, description) goes through one `Anonymizer`. Each piece of personal data is replaced with a placeholder such as `[ID_1]`. The same value gets the same placeholder everywhere in the request.
2. Gemini only ever sees the placeholders. `moodle_id` is not changed, because it is Moodle's own number and we need it to match answers back.
3. When the answer comes back, the placeholders in Gemini's summary are replaced with the real values. The database always keeps the original text.
4. If anonymization fails for any reason, Gemini is **not called**. The sync still saves the tasks, just without AI fields (`ai_applied: false`), like any other AI failure.

What is removed so far:

| Kind | Placeholder | Rule | Story |
|---|---|---|---|
| Israeli ID number | `[ID_n]` | 9 digits written as `123456782`, `12345678-2`, `123 456 782` or `123-456-782`, standalone, with a valid check digit. Numbers with a wrong check digit, digits inside longer numbers (phones, timestamps) and short numbers (grades, course codes) are left alone. **Not detected on purpose:** old 8-digit IDs without the leading zero, because about 1 in 10 random 8-digit numbers would pass the check | US 5.2.1 (AB#39) |
| Names, emails | | Not yet | US 5.2.2 (AB#40) |

**Adding a new kind (US 5.2.2):** write a class with a `label` (e.g. `"EMAIL"`), a `find(text)` method that returns the `(start, end)` positions it found, and a `key(value)` method that says when two values are the same (e.g. `value.lower()` for emails). Add it to `DEFAULT_REDACTORS` in `app/anonymizer.py`. Placeholders, the same-value-same-placeholder rule and restoring come for free. If `find` raises, the whole text is refused (`AnonymizationError`) rather than sent half-cleaned.

**The mandatory middleware (US 5.2.3, AB#41)** can wrap any AI call the same way `ai_filter.py` does: create an `Anonymizer`, call `anonymize()` on everything sent, `restore()` on what comes back, and refuse the call on `AnonymizationError`.

### Student content: only confirmed, flattened pages (US 5.2.4, AB#567)

What the student uploads (exam pages, graded work) goes through a stricter lock than the scraped Moodle text: `app/content_guard.py`. Before anything is sent through the AI Gateway:

- The request must carry `confirmed: true` (the JSON value, not `"true"` or `1`): the student reviewed exactly what will be sent.
- Every page must be a flattened PNG, checked by its bytes; the dashboard's flattening step (US 5.2.2) always produces PNG. PDFs are refused because they have a text layer under the picture; JPEG and any other format are refused too (JPEG allows segments after the image where text can hide).
- Images with metadata are refused: PNG `tEXt` / `zTXt` / `iTXt` / `eXIf` / `tIME` chunks and any unknown chunk.
- Bytes after the end of the image are refused: a PNG must end right after its first `IEND`.
- `content_guard.to_gemini_parts()` is the only place that turns image bytes into Gemini parts; a test fails if `Part.from_bytes` appears in any other module, so every future upload endpoint (US 5.2.2 / 5.2.3) has to go through `confirmed_images()`.
- The content, the file name (never sent to the server) and the marks are never stored or logged. Error messages describe the problem, never the content.

**Limitation of the scraped Moodle text flow:** the task filter (`ai_filter.py`) keeps the automatic ID-number redaction above, but it does **not** hide names or emails. Moodle titles and descriptions rarely contain them, but if one does, it reaches Gemini as is.

## Connecting to Supabase

1. In the Supabase dashboard open **Settings → API** and copy the **Project URL** and the **anon public** key into the root `.env` (`SUPABASE_URL`, `SUPABASE_KEY`). Never the `service_role` key.
2. Restart. The first log lines should say `Supabase connection OK`, and `GET /health` should show `"mode": "supabase"` and `"database": "connected"`. If it says `Supabase connection FAILED`, the reason follows: `rejected` means the key or URL is wrong, `unreachable` means no network, an SSL problem (Techloq: set `SSL_CERT_FILE`) or a timeout. Fix `.env` and open `GET /health/db` to check again without restarting (the reason appears in the log).

**Decision:** a missing `SUPABASE_URL` is logged as info, not as a critical error, because it means dev mode on purpose (that is how the tests and a fresh clone run). Everything else that stops the connection (a URL without a key, a refused key, no network) is logged as an error.

### Connection pooling (US 1.2.4)

The API reaches Postgres only through Supabase's REST API (PostgREST and its connection pool), never with a direct connection, so 500 concurrent students share a small fixed pool. Anything that does connect directly must use the pooler in transaction mode (port 6543). Configuration, sizing, failure handling and the 500-user load test (`loadtests/peak_load.py`): `docs/database/connection-pooling.md`.

### Timeouts and retries (US 3.2.3)

- **Timeouts:** every request to Supabase gives up after 5 seconds without a connection or 10 seconds without an answer (`DB_CONNECT_TIMEOUT_SECONDS`, `DB_TIMEOUT_SECONDS`). Without them a request could hang for 120 seconds, the postgrest-py default.
- **Retries:** a call that fails for a transient reason is tried again, 3 times in total (`DB_MAX_ATTEMPTS`), after 0.5 s and then 1 s (`DB_RETRY_BASE_DELAY_SECONDS`, doubling up to `DB_RETRY_MAX_DELAY_SECONDS`), plus up to 10% random jitter. Transient: connection errors and timeouts, PostgREST `PGRST000`-`PGRST003` (no database connection), Postgres connection errors (class `08`, `53300`, `57P01`-`57P03`, `40001`, `40P01`) and 502/503/504 from the gateway. Anything else (a refused permission, an expired login, bad data) fails at once.
- **Writes too:** the task upsert is retried as well. It is safe, because it writes the same rows with `on_conflict`. postgrest-py's own retry (reads only, no timeouts) is turned off so the two do not multiply.
- **When it gives up:** the endpoint answers as before (502 with a short message such as "Could not read tasks from the database"). Every retry is logged as a warning and the final failure as an error, with the operation, the attempt and the error code, never the data.

The worst case for one database call is about 30 seconds (three tries of 10 seconds plus the waits); a sync makes two calls.

### Secure transport (US 2.4.4)

- **CORS:** besides the dashboard's addresses (`CORS_ORIGINS`), only the Chrome extension IDs in `EXTENSION_ORIGINS` may call the API from an extension (comma-separated, the bare 32-letter ID or `chrome-extension://<id>`; a mistyped ID stops the app at startup). Before, any installed extension could. While `EXTENSION_ORIGINS` is empty in dev mode, any extension is still allowed, because "Load unpacked" gives the extension a new ID on every computer; in production an empty list allows none. The preflight (`OPTIONS`) is answered by `CORSMiddleware` with the allowed methods and the `Authorization` header.
- **HTTPS only:** with `ENFORCE_HTTPS=true` (production), a request that came over plain HTTP gets `403 {"detail": "HTTPS is required"}`, and every answer carries `Strict-Transport-Security: max-age=31536000; includeSubDomains` (`HSTS_MAX_AGE_SECONDS`). TLS ends at the proxy in front of the app, so the scheme is read from its `X-Forwarded-Proto` header. The only plain-HTTP request answered is the Docker health check: `GET /health` sent straight to the app, without `X-Forwarded-Proto`. The `Host` header never switches the check off, because a proxy such as nginx with `proxy_pass http://localhost:8000` sends `Host: localhost:8000` on every request. There is no redirect to HTTPS: a POST has already sent its token by then.
- **The token:** every endpoint except `/`, `/health` and sign-in needs `Authorization: Bearer <Supabase access token>` (`app/auth.py`, US 1.1.4).
- **Not covered by CORS:** Chrome does not apply CORS to an extension's background worker when the API's address is in the extension's `host_permissions`. CORS protects against other websites and extensions; what protects the data is the token.

### CORS and rate limiting (US 1.3.3)

- **Rate limit:** one IP address may send 100 requests per minute (`API_RATE_LIMIT_PER_MINUTE`), to all endpoints together, in a sliding window. Every endpoint is covered, also one that does not exist; only `/health` is not counted, and neither are CORS preflights. The lower limits (sync, sign-in, chat, appeals) come on top.
- **Over the limit:** `429 {"detail": "Too many requests. Please wait 30 seconds and try again."}` with `Retry-After`. The request reaches neither the login check nor the database. Every counted answer carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`, and browsers may read them.
- **Several workers:** each worker allows only its share, so with the image's 4 workers that is 25 per worker and a client may be refused before its 100th request ([docs/database/connection-pooling.md](../docs/database/connection-pooling.md)).
- **Students on one network** (the campus Wi-Fi) share an IP address, and so the limit. Raise `API_RATE_LIMIT_PER_MINUTE` if that happens.
- **Behind a proxy:** the app sees the proxy's address unless uvicorn trusts it. Set `FORWARDED_ALLOW_IPS` to the proxy's address, or all clients count as one.
- **CORS origins:** `CORS_ORIGINS` takes exact addresses only. `*`, `https://*.example.com`, `null` or an address with a path stops the app at startup. Which extensions may call is under "Secure transport" above.
- **Documentation:** `/docs` describes these policies and shows the 429 and 401 answers on the endpoints.

### Server logs (US 3.2.4)

The backend logs to stdout only (`docker compose logs backend`). Every line starts with a UTC timestamp, to the millisecond:

```
2026-12-03T18:04:11.532Z INFO task-api: Sync finished: user_id=6f1c...e2 received=12 skipped=0 unique=12 new=2 updated=1 unchanged=9 filtered_out=1 ai_applied=True rows_written=3 duration_ms=840
2026-12-03T18:05:02.107Z ERROR task-api: Saving tasks failed: operation=upsert user=6f1c...e2 rows=3 error=APIError [PGRST000]: ... duration_ms=31250
Traceback (most recent call last): ...
```

- **Every successful sync** writes one `Sync finished` line: the student's user id (a UUID, never the email), what arrived, what was new, changed or unchanged, how many rows were written and how long it took.
- **A database failure during a sync** writes the full traceback, with the operation (`existing_tasks` or `upsert`), the user id, the number of rows, the error type and code, and the time until it failed (retries included). The student still gets the same 502 answer.
- **Never in the logs:** task titles, descriptions, links, emails or tokens. The rules: [docs/security/logging-privacy.md](../docs/security/logging-privacy.md).
- **Settings:** `LOG_LEVEL` (default `INFO`; `WARNING` hides the sync summaries) and `LOG_FORMAT` (`text` by default, or `json`: one object per line, with the fields above as separate keys, e.g. `{"time": "...", "level": "INFO", "logger": "task-api", "message": "Sync finished: ...", "event": "sync_finished", "user_id": "...", "new": 2, ...}`).

The schema is owned by Epic 1 (project `dsclfcysdrjchhyynggt`). What the backend relies on:

- `tasks`: the columns in `app/db.py` (`COLUMNS`) plus `user_id`, a unique constraint on `(user_id, moodle_id)`, and a foreign key `(user_id, moodle_course_id)` → `courses`.
- `courses`: `user_id`, `moodle_course_id`, `name`, unique on `(user_id, moodle_course_id)`. The backend creates or renames a course when a task arrives with a `moodle_course_id`.
- `users`: one row per student, created automatically on sign-up by the `on_auth_user_created` trigger (`tasks.user_id` references it).
- Row-level security on all three, and `grant ... to authenticated` so the Data API can reach them (the project doesn't expose new tables automatically). How RLS is set up and tested: [docs/security/rls.md](../docs/security/rls.md).

## Maintenance backup script (US 3.4.4)

`scripts/export_tasks.py` copies the whole `tasks` table to a CSV file, for backups and quick checks. It is standalone: it does not start or import the API, and needs only Python and `httpx` (in `requirements.txt`). It reads from the **read replica**, so a backup does not load the primary database.

1. In the repo's `.env` (or the shell), set `SUPABASE_READ_REPLICA_URL` (Supabase: Database, Replicas; leave it empty to use `SUPABASE_URL`) and `SUPABASE_SERVICE_ROLE_KEY` (Project Settings, API keys). The service key reads every student's rows: keep it on your machine only.
2. From `backend/`:

   ```
   python scripts/export_tasks.py                                   # -> backups/tasks-<UTC time>.csv
   python scripts/export_tasks.py --out D:/backups                  # another folder
   python scripts/export_tasks.py --user <user uuid> --since 2026-11-01
   python scripts/export_tasks.py --help
   ```

- The file is UTF-8 with a BOM (opens in Excel with Hebrew), one row per task, all columns of the table.
- Rows are read 1,000 at a time and written as they arrive. The file gets its final name only when the export is complete; a failed run leaves nothing behind.
- If the database is unreachable or refuses the key, the script prints one line to stderr and exits with code 1 (code 2 for bad arguments or missing settings). It never prints the key.
- `backups/` is for local use; do not commit backup files (they contain students' data).

## Not done yet

- **PII anonymization (US 5.2.2, 5.2.3, ADR 0003):** ID numbers are now removed before Gemini (see "Anonymization"). Names and email addresses are still sent as they are, so US 5.2.2 must be done before this goes to production.
- **Real Supabase test (US 3.1.3, 3.2.1, 3.2.2):** the Supabase code matches Epic 1's schema and is unit-tested with fakes, but hasn't run against the real project yet.
- **"Recently Modified" badge (Epic 3):** the backend sets `is_modified` (US 3.3.1), but nothing clears it yet. Clearing it after the student first views the task, and showing the red badge, belong to the dashboard.
- **Large syncs:** all tasks go to Gemini in one request, and Gemini is called again on every re-sync. Fine for tens of tasks; batching the AI call, and not sending unchanged tasks to Gemini, would help once real extension data arrives. (Unchanged tasks are already not rewritten in the database, see `app/change_detection.py`.)
