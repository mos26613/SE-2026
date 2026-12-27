# Database schema

The core PostgreSQL schema in Supabase (User Story 1.2.1, AB#206). It is created by
[`20261101000000_initial_schema.sql`](../../supabase/migrations/20261101000000_initial_schema.sql). Later migrations
add security rules and indexes; this page covers the three core tables.

## Entity relationship diagram

```mermaid
erDiagram
    AUTH_USERS ||--|| USERS : "id"
    USERS ||--o{ COURSES : "user_id"
    USERS ||--o{ TASKS : "user_id"
    COURSES ||--o{ TASKS : "user_id + moodle_course_id"
    USERS ||--o{ AI_USAGE : "user_id"

    AUTH_USERS {
        uuid id PK
    }
    USERS {
        uuid id PK "same value as auth.users.id"
        text email
        timestamptz created_at
    }
    COURSES {
        uuid id PK
        uuid user_id FK
        int moodle_course_id "unique with user_id"
        text name
        timestamptz created_at
    }
    TASKS {
        uuid id PK
        uuid user_id FK
        text moodle_id "unique with user_id"
        int moodle_course_id "optional, FK with user_id"
        text title
        text description
        text moodle_url
        timestamptz due_date
        text status "open, done or dismissed (in the trash)"
        timestamptz trashed_at "when it was moved to the trash"
        boolean hidden "deleted from the trash, never shown again"
        boolean is_modified
        text unseen "new or changed since the student last looked (AB#661)"
        boolean is_relevant
        text ai_category
        smallint ai_priority "1 to 5"
        text ai_summary
        text notes "the student's own, up to 2000"
        timestamptz previous_due_date
        boolean deadline_change_pending
        timestamptz created_at
        timestamptz updated_at
    }
    AI_USAGE {
        bigint id PK
        uuid user_id FK
        timestamptz created_at
        text purpose "chat, appeal-analysis, appeal-letter, task-filter"
        text model
        int input_tokens
        int output_tokens
        int total_tokens
        boolean succeeded
    }
```

`auth.users` belongs to Supabase Auth. We never write to it directly.

## Tables

| Table | Purpose | Uniqueness |
|---|---|---|
| `users` | Student profile, one row per Supabase Auth user. Filled automatically by the `on_auth_user_created` trigger. | `id` |
| `courses` | A Moodle course of one student. | `(user_id, moodle_course_id)` |
| `tasks` | An assignment collected from Moodle. The app never deletes a row: a task deleted from the trash gets `hidden = true` (US 4.1.6), because the next sync would add a missing row again. | `(user_id, moodle_id)` |
| `ai_usage` | One row per AI request: token counts for tracking and the daily AI quota (US 5.1.2). No texts. A student can insert and read only their own rows, never change or delete them. | `id` |
| `personal_reminders` | Reminders and events the student created from free text in the assistant, after confirming them (US 5.3.3). Checks: kind, title 1–200 characters, an event ends after it starts and lasts at most 24 hours. RLS. Added by `20261209090000_personal_reminders.sql`. | `id` |
| `semester_settings` | The student's semester first and last day (US 4.3.4); the calendar shows only these days. Checks: end on or after start, at most 366 days. Row Level Security: a student reaches only their own row. Added by `20261208200000_semester_settings.sql`. | `user_id` |

## Delete behavior

All foreign keys use `ON DELETE CASCADE`:

- Deleting a user in Supabase Auth deletes their `users` row, and with it their courses and tasks.
- Deleting a course deletes the tasks that point to it.

## Decisions

**Course name and course link.** The course name is stored once in `courses.name`. A task points to
its course with `moodle_course_id`, and the foreign key is `(user_id, moodle_course_id)`, so a task
can only point to a course of the same student. The backend reads the name through this link
(`backend/app/db.py`). An earlier version of the User Story mentioned `course_name` and a
`course_id` column in `tasks`; the schema above replaces them.

**Tasks without a course.** `moodle_course_id` may be empty. Postgres does not check a composite foreign
key when one of its columns is empty, so a task without a course is allowed.

**`is_modified`.** It means that the task details changed on Moodle after we first saved them, for
example the lecturer moved the due date. The dashboard uses it for the "Recently Modified" badge. The sync
sets it (User Story 3.3.1) when a task comes back with a different title, description or due date.
Nothing clears it yet.

**`notes`, `previous_due_date`, `deadline_change_pending` (US 3.3.3).** `notes` is the student's own
text on a task, written only through `PATCH /api/tasks/{moodle_id}`; the sync never writes it. The title,
the description and the due date always come from Moodle. When Moodle moves the due date of a task with
notes, the sync keeps the old date in `previous_due_date` and sets `deadline_change_pending`, and the
dashboard shows "the deadline changed from X to Y" until the student acknowledges it (both are cleared).
Added by `20261203180000_task_notes.sql`, which must run **before** the backend that reads them is
deployed: the sync reads these columns, so every sync fails without them.

**One row per assignment.** The `(user_id, moodle_id)` uniqueness lets the sync update an existing task
instead of creating a duplicate.

## Migrations

How to add, apply and undo a schema change, and what CI checks: [migrations.md](migrations.md) (US 1.2.3).

## Check the schema

[`supabase/tests/schema_validation.sql`](../../supabase/tests/schema_validation.sql) is a script that
checks the foreign keys, the cascade deletes and the uniqueness rules. It changes nothing: it runs
inside a transaction that is rolled back at the end.

1. Open the Supabase project, then **SQL Editor**.
2. Paste the script and run it.
3. A successful run ends with the message `schema validation passed`. Any failed check stops the
   script with an error that names the check.
