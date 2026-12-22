# Adding deadlines to Google Calendar (US 3.4.1, AB#429)

A student who connected a Google account (US 4.4.1, [docs/security/google-oauth.md](../security/google-oauth.md))
can add a deadline to their Google Calendar in one click. A student without Google gets the same
deadline as a calendar file instead.

Code: `backend/app/google_calendar.py`. Endpoints: `POST /api/tasks/calendar`, `GET /api/tasks/calendar`,
`GET /api/tasks/export?format=ics&moodle_id=...` (see `backend/README.md`). Dashboard functions:
`exportTaskToGoogle()`, `fetchTasksInCalendar()`, `downloadTaskIcs()` in `frontend/src/api.js`; the button
on the task card is US 4.4.2, the bulk screen US 4.4.3.

## What happens on an export

1. **Access token.** The backend decrypts the saved refresh token in memory and asks Google for a
   short-lived access token. If Google refuses it (`invalid_grant`: the student removed the app's
   access in their Google account, or the token expired), the answer is 409 with "Your Google
   connection has expired. Please connect your Google account again."
2. **The app's calendar.** The first export creates a calendar named **Moodle deadlines** (Israel time)
   and saves its id with the connection. The scope `calendar.app.created` lets the app manage only
   calendars it created: it can never read or change the student's other calendars.
3. **The event.** Its id is derived from the task (`event_id()`: a SHA-256 of the task's Moodle id, in
   the characters Google accepts). The backend first updates the event with that id (`PUT`); only if
   Google does not have it yet does it create it (`POST`). So exporting the same deadline again updates
   the event and never adds a second one. The sync uses the same id to update the event when Moodle
   changes the task (US 3.3.2, below).
4. **The record.** The task is saved in `google_calendar_events` (task, event id, when), so the
   dashboard can show "In calendar" (`GET /api/tasks/calendar`, US 4.4.2).

The event has the same details as the ICS export of US 3.4.2: the title with the course, the deadline as
the start, half an hour long, the AI summary and the Moodle link, and a pop-up reminder a day before.

## When something goes wrong

| Situation | What the student sees | Status |
|---|---|---|
| No Google account connected | Connect Google first, or download the deadline as a file | 409 |
| The access was removed or expired | Connect your Google account again | 409 |
| The task has no deadline | This task has no deadline to add to a calendar | 422 |
| The student deleted the "Moodle deadlines" calendar | Nothing: it is made again once, and the export goes on | 200 |
| The student deleted the event in Google Calendar | Nothing: exporting again brings it back | 200 |
| Google is busy (rate limit, 5xx, a network timeout) | Google Calendar is busy right now, try again in a minute | 503 |
| Anything else, e.g. the Calendar API is not enabled in Google Cloud | Google Calendar could not add the deadline, try again | 502 |

Each export writes one event, so a failure never leaves part of an event behind. Tokens, the task's
contents and Google's answers are never logged; only Google's short error reason is (for example
`accessNotConfigured`).

## When Moodle changes an exported task (US 3.3.2, AB#413)

The sync (`POST /api/tasks/sync`) sets `tasks.synced_at` on every task it saves from Moodle: a new task,
a changed title, description or deadline, a new link or course, a first AI summary. The student's own
changes (notes, done) do not move it. After saving, `google_calendar.refresh_exported()`:

1. Reads the exported tasks (`google_calendar_events`). Nothing exported: stops, no call to Google.
2. Picks the exported tasks whose `synced_at` is later than their `exported_at`: their event is out of
   date. None: stops, no call to Google.
3. Gets one access token, then writes each event again with the same id (`PUT`), so it is updated, never
   duplicated, and saves the new `exported_at`. The oldest change goes first.

A task whose deadline was removed on Moodle (bug AB#638) has no date to write, so its event keeps the old
date until the student deletes it in Google Calendar.

The sync has already succeeded at this point, so nothing here can fail it. An event that could not be
updated stays out of date, and the next sync tries again, even if nothing new came from Moodle. The sync's
answer says how many events were updated (`calendar_updated`) and how many are still behind
(`calendar_failed`), and so does its log line.

| Situation | What happens |
|---|---|
| Google is busy | Stops; the rest waits for the next sync |
| One event fails | It waits for the next sync; the others go on |
| No connection | Nothing is updated |
| Google refuses the token (access removed or expired) | Nothing is updated, and `reconnect_needed` is saved: no later sync calls Google, and the status panel asks the student to connect again (US 4.4.4). Connecting again clears it |
| The student deleted the "Moodle deadlines" calendar | It is not made again by the sync (maybe the student meant it). Its id and the exported list are forgotten (its events are gone with it), so no later sync calls Google; the next export makes the calendar again (US 4.4.4) |
| The task's deadline was removed on Moodle | The event keeps its last deadline |
| More than 50 out-of-date events, or more than 15 seconds | The rest waits for the next sync, so the extension never waits long |

What is not covered: a task removed from Moodle. Its event stays. The backend can't tell a removed
task from one that is only missing from this sync: the extension sends what Moodle's calendar service
returned (upcoming deadlines and up to 30 days overdue, and an assignment disappears from it once the
student submits it), or, as a fallback, only what is on the page that is open. So a missing task is
far more often submitted or out of range than deleted, and deleting on absence would remove real
deadlines. Lecturers usually extend a deadline rather than delete an assignment; whether removals are
worth a story of their own (e.g. a full list per course from the calendar service) will be decided
after the release, from real use.

The dashboard shows "Last update from Moodle" above the list (the last sync, `users.last_synced_at`, which also moves when nothing changed), and "Updated on
Moodle" with the time on the card of a task that changed.

## The status panel (US 4.4.4, AB#459)

On the Google Calendar page (`/google`), for a connected student (`CalendarStatusPanel.jsx`):

- **The calendar and its last sync (AC 1):** "last synced with Moodle on <time>" from
  `calendar_checked_at`, saved when a sync finds every exported event up to date (nothing changed, or
  every change written). Not moved while an event is still behind. Before the first export: "No
  'Moodle deadlines' calendar yet".
- **The events the sync updated (AC 2):** `GET /api/tasks/calendar/updates` lists the events the sync
  updated (`google_calendar_events.sync_updated_at`) since the student last pressed "Got it"
  (`POST /api/tasks/calendar/updates/seen`, saved as `notices_seen_at`), newest first, with the task's
  title, course and new deadline. Exporting a task again by hand takes it off the list. Removed events
  are never listed, because the sync never removes one (see above).
- **Connect again (AC 3):** when `reconnect_needed` is set, the page shows "Your Google connection has
  expired or was removed" with a "Connect again" button, which runs the usual connect flow. Connecting
  the same account again keeps the calendar, its last sync time and the notices already seen.

`GET /api/google/status` returns `reconnect_needed`, `has_calendar` and `calendar_checked_at` for it.
Migration: `supabase/migrations/20261208230000_google_calendar_status.sql`, run it before deploying.

## The connection and the calendar

- **Connecting the same account again** keeps its calendar and the list of added deadlines, so no second
  calendar is made.
- **Connecting another account** starts over: a new calendar the first time something is exported.
- **Disconnecting** forgets the calendar id and the list. The calendar itself stays in the student's
  Google account, with the events; the student can delete it there.

## Many deadlines at once (US 4.4.3, AB#454)

`/google/export`, linked from `/google` (`pages/BulkExportPage.jsx`, `calendar/bulkExport.js`). The student
chooses from the upcoming deadlines; with a course filter, "Select all" selects only the ones shown.
There is no batch endpoint: the page calls the same `POST /api/tasks/calendar`, one deadline after the
other, because the first export makes the calendar and two at once could make two.

| What happens | What the page does |
| --- | --- |
| Stop | finishes and counts the one being sent; the others are "not exported" and can be sent later |
| 429 | waits as `Retry-After` says (10 seconds without it, at most 60), up to 5 times for one deadline |
| 409 (Google needs permission again) | ends, with a link to connect |
| 401 | signs out |
| any other error | the deadline is "failed", with the reason; the rest go on, and the failed can be tried again |

Leaving the page stops the export. What was already exported stays in the calendar.

## Setting up

- **Google Cloud:** the project's **Google Calendar API** must be enabled (APIs & Services → Library →
  Google Calendar API → Enable). Without it Google answers 403 `accessNotConfigured`, and the student
  sees the general message (502). The OAuth client and the scope are already set up for US 4.4.1.
- **Database:** run `supabase/migrations/20261208140000_google_calendar.sql` in the Supabase SQL Editor.
  It adds `google_connections.calendar_id` and the table `google_calendar_events`, with Row Level
  Security ("own rows only") and the same privileges as the other tables. Safe to run twice.
  For US 3.3.2 also run `supabase/migrations/20261208160000_task_synced_at.sql` (the column
  `tasks.synced_at`) before deploying: every sync that saves a task writes it.
- **Rate limit:** `CALENDAR_EXPORT_RATE_LIMIT_PER_MINUTE` (default 60) per student, divided between the
  API workers like the other limits. The bulk screen waits and goes on by itself when it is reached.

## Tests

`backend/tests/test_google_calendar.py` (Google replaced by a fake, no network): the event's details and
id, creating and updating without duplicates, a deleted calendar or event, an expired connection, every
kind of Google error, the API's answers, the single-deadline ICS file, keeping or clearing the calendar
when reconnecting, the Supabase store, the migration's RLS, and that no token or task content is logged.
`frontend/src/test/calendarExport.test.js`: the three dashboard functions.
`frontend/src/test/bulkExport.test.jsx`: the bulk screen (US 4.4.3).
`backend/tests/test_calendar_sync.py` (US 3.3.2): which events are out of date, updating the same event,
no call to Google when nothing changed or nothing was exported, no connection, a refused token, Google
busy, one failed event, a deleted calendar, the 50-event and 15-second limits, a database failure, and
end to end through the sync: a moved deadline moves the event, notes don't touch it, Google down never
fails the sync and the next sync catches up, `synced_at` on the dashboard.
`frontend/src/test/syncedAt.test.jsx`: "Last update from Moodle" and "Updated on Moodle".
`backend/tests/test_calendar_status.py` (US 4.4.4): a refused token asks to connect again and stops the
calls to Google (Google busy does not), the same on export, a deleted calendar is forgotten and made
again by the next export, the last sync time, the updated events and "Got it", reconnecting the same
account, a database failure, the migration.
`frontend/src/test/calendarStatus.test.jsx`: every state of the panel: last sync, not synced yet, no
calendar, the updated events and "Got it", connect again, a failed load, an expired session, not connected.
