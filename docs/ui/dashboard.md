# Dashboard: wireframe and components

User Story 4.1.1 (AB#19), task 4.1.1.1 (AB#107); summary widgets: User Story 4.1.3 (AB#21), task AB#53. Flow: `uml-sprint1/e_dashboard` (process e).

## Wireframe

```
┌──────────────────────────────────────────────────────────┐
│ My tasks                                       Sign out  │  header
├──────────────────────────────────────────────────────────┤
│ [ Overdue ] [ Next 24 hours ] [ This week ]              │  summary widgets: US 4.1.3 (AB#21)
├──────────────────────────────────────────────────────────┤
│ [ Search by title, course or description          × ]    │  search box: US 4.3.1 (AB#27)
│ [All|Today|This week|This month|Custom] From[ ] To[ ]    │  deadline filter: US 4.2.2 (AB#24)
│ 12 tasks from 4 courses                                  │  (filtered: "3 of 12 tasks due this week, …")
│ ┌──────────────────────────────────────────────┐         │
│ │ Midterm exam                            Open │         │  task card (AB#109)
│ │ Calculus 1                                   │         │
│ │ Tue, 1 Dec 2026, 09:00                       │         │
│ │ Study chapters 1-5          (AI summary)     │         │
│ └──────────────────────────────────────────────┘         │
│ ┌──────────────────────────────────────────────┐         │
│ │ ...                                          │         │  soonest deadline first;
│ └──────────────────────────────────────────────┘         │  date sections: US 4.2.1 (AB#23)
└──────────────────────────────────────────────────────────┘
```

Other states replace the list (AB#110):

| State | When | Shows |
|---|---|---|
| Loading | While `GET /api/dashboard` runs, the first time in this tab | "Loading your tasks…" |
| Updating | Opened again in the same tab (US 4.1.2): the last list is shown at once while the fresh one loads | The saved list + "Updating your tasks…" |
| Refresh failed | The fresh list failed while a saved list is on screen | The saved list + the error, the time it is from, and **Retry** |
| Empty | The API returns no tasks | "No tasks yet" + how to sync with the extension |
| Error | Network error or 5xx | The error + **Retry** |
| Signed out | No session, or the API answers 401 | Redirect to `/login` |

## Components

```
App (routes, session)
├── /login → LoginPage            placeholder until US 1.1.2 (AB#188)
├── /signup → SignupPage         US 1.1.5: create account, then "Confirm your email"
└── /      → DashboardPage        loads tasks, picks the state
             ├── SummaryWidgets    US 4.1.3: overdue / next 24 hours / this week
             ├── "Last update from Moodle"  US 3.3.2, Bug AB#637: the last sync, even with no changes
             ├── SearchBar         US 4.3.1: the search box (debounce 250 ms, × / Escape clears)
             ├── DeadlineFilter    US 4.2.2: All / Today / This week / This month / Custom (From, To)
             ├── SearchResults     US 4.3.1: the matching tasks while the box has text (filtered by the range too)
             ├── Trash (n)         US 4.1.6: opens /trash → TrashPage (Restore, Delete)
             └── TaskCard × n      title, course, deadline, status, AI summary,
                                   the student's notes and the "deadline changed" notice (US 3.3.3),
                                   "Updated on Moodle <time>" on a changed task (US 3.3.2),
                                   the searched words marked (US 4.3.1)
```

## Search (US 4.3.1, AB#27)

Acceptance criterion: results appear as I type and include partial matches.

| Step | What happens | Where |
|---|---|---|
| Typing | The box waits 250 ms after the last key press, then searches once (`SEARCH_DELAY_MS`). At most 100 characters | `components/SearchBar.jsx` |
| Searching | `GET /api/tasks/search?q=...`. A newer text cancels the request of the older one (`AbortController`), so an older, slower answer never replaces the newer results. The previous results stay on screen with "Searching…" | `tasks/useTaskSearch.js`, `api.js` |
| Results | One list instead of the date sections, best match first: "N tasks match "…"". The searched words are marked with `<mark>` in the title, the course and the AI summary; when they are only in the description (which the card does not show), a short piece of it is shown with the words marked | `pages/DashboardPage.jsx` (`SearchResults`), `components/TaskCard.jsx`, `tasks/highlight.js` |
| Nothing found | "No tasks found" + "Nothing matches "…". Try fewer words, or part of a word." | |
| Only punctuation | A text with no letters or digits (`%`, `*`, `'`) sends no request and finds nothing | `searchWords()` in `tasks/highlight.js`, the same rules as `search_terms()` in `backend/app/search.py` |
| Error | The error above the box; the text stays. 401 signs out like everywhere else | |
| Clearing | × or Escape: the whole list with its sections is back at once, without a request | |

The search box appears only when there are tasks. Marking never uses `dangerouslySetInnerHTML`: `highlight()` returns text and `<mark>` elements, so a title such as `<img onerror=…>` stays text.

## Deadline filter (US 4.2.2, AB#24)

Under the search box: **All · Today · This week · This month · Custom**. Custom adds **From** and **To** date fields; both are optional and both days are included.

| | What it does | Where |
|---|---|---|
| Ranges | Calendar days in **Israel time**, like the date sections, wherever the browser is. Today = today. This week = **Sunday to Saturday** (the Israeli week), the days that already passed included. This month = the 1st to the last day. Custom = From to To; typed the wrong way round, they are swapped. A deadline at 23:59 on the last day is in | `tasks/filters.js` (`dayRange`, `matchesFilter`) |
| In the URL | `/?due=today`, `/?due=week`, `/?due=month`, `/?due=custom&from=2026-12-01&to=2026-12-15`. A reload, a bookmark or a shared link shows the same view. The URL is replaced, not pushed, so Back does not step through every click. An unknown value or a day that does not exist (`2026-02-30`) is ignored | `readFilter` / `writeFilter`, `useSearchParams` in `pages/DashboardPage.jsx` |
| What it filters | The date sections, and the **search results** (the two combine). Tasks without a deadline are left out while a range is on. The summary widgets keep counting every task | `pages/DashboardPage.jsx` |
| Summary line | "3 of 12 tasks due this week, from 2 courses"; in search: "2 tasks match “hw” due this week" | `describeFilter` |
| Nothing in range | "No tasks due …" + **Show all tasks**. In search, when the range hides every match: "N tasks match … outside this range" + **Show all tasks** | |

The dashboard already has all the tasks (`GET /api/dashboard`), so it filters them in the browser, with no request. Other clients can ask the server for a range: `GET /api/tasks?due_from=…&due_to=…` (see `backend/README.md`).

## Summary widgets (US 4.1.3, AB#21)

| Widget | Counts | Backend rule (`summary` of `GET /api/dashboard`, the same as `GET /api/tasks/summary`) |
|---|---|---|
| Overdue | open tasks whose deadline has passed | `due < now` |
| Next 24 hours (API key `due_today`) | open tasks due within 24 hours | `now <= due < now + 24 h` |
| This week | open tasks due within 7 days (the 24-hour ones included) | `now <= due < now + 7 days` |

- The windows run from the moment of the request, not from calendar days. This is why the second card is called "Next 24 hours" and not "Due today": the task list sections of US 4.2.1 may follow calendar days.
- **Known limit:** Overdue also counts tasks the student already handed in, because no task is ever marked done yet (every task keeps the status `open`). Tracking submissions needs its own User Story.
- Tasks without a due date, tasks marked done and tasks Gemini filtered out are not counted, so the numbers match the list below.
- The dashboard loads the summary together with the list. If the summary fails, the widgets show a dash and the list still works; **Retry** reloads both. The numbers are read again on every load, so they change after the next sync.

## Date sections (US 4.2.1, AB#23)

The list is sorted by deadline (soonest first, no deadline last) and split into sections, in this order. Empty sections are hidden. Each section heading shows how many tasks it has.

| Section | Tasks whose deadline is... |
|---|---|
| Overdue | already passed (heading in red, US 4.2.4) |
| Today | later today |
| Tomorrow | on the next calendar day |
| This week | 2 to 6 calendar days ahead |
| Later | 7 or more calendar days ahead |
| No deadline | missing |

- Days are calendar days in **Israel time**, wherever the browser is (Moodle deadlines are Israel time). A deadline at 00:30 on Friday is "Tomorrow" on Thursday, even for a browser set to UTC.
- The rules are in `frontend/src/tasks/sections.js` and tested in `src/test/sections.test.js`. The backend already returns tasks soonest first (`GET /api/tasks`); the dashboard sorts again so the sections never depend on the order it received.

## Urgent and overdue tasks (US 4.2.4, AB#26)

Each card gets a coloured left border and a badge with text (colour is never the only sign):

| Level | Time left until the deadline | Badge |
|---|---|---|
| Overdue | the deadline passed | red "Overdue", the card's background is red too |
| Critical | under 24 hours | red "Due in under 24h" |
| Soon | under 3 days (72 hours) | amber "Due in under 3 days" |
| Normal | 3 days or more, or no deadline | none |

- The thresholds count hours from now, like the summary widgets; the sections above count calendar days. A task due tomorrow at 09:00 can be in "Tomorrow" and still be "Due in under 24h".
- Tasks marked done are never highlighted.
- The rules are in `frontend/src/tasks/urgency.js`, tested in `src/test/urgency.test.jsx` (including the exact 24-hour and 72-hour boundaries). The dashboard reads the clock once per render, so the sections and the badges always agree.

## Live countdown (US 4.2.3, AB#25)

Every open task with a deadline shows the time left next to its date, updated live: `3d 4h left`, `5h 12m left`, `45m 09s left` (seconds only in the last hour), `Due now`, `Overdue by 2h 5m` (in red).

- **Correct across time zones and DST:** the time left is the difference between two exact moments (the deadline with its offset, and `Date.now()`), so it is the same in any browser time zone and is not shifted when the clocks change before the deadline.
- **One shared clock:** all timers subscribe to one interval (`frontend/src/tasks/countdown.js`). It ticks every second while any timer is in its last hour, otherwise every 30 seconds, and stops when no timer is on the screen.
- **Sections and badges follow the same clock.** The dashboard reads the time from the shared clock (`useNow()`, every 30 s), so a task that passes its deadline while the page is open moves to Overdue and gets the red badge without a reload. Each subscriber is woken at its own pace: the dashboard every 30 s, a timer in its last hour every second.
- The component is `CountdownTimer` (`frontend/src/components/CountdownTimer.jsx`), reusable anywhere with `<CountdownTimer dueDate={...} />`. Tests: `src/test/countdown.test.jsx` (edge cases: past due, under one hour, other time zones, a DST change).

## Notes and moved deadlines (US 3.3.3, AB#418)

Moodle owns the title, the description and the deadline: every sync overwrites them, so the card always shows the official deadline. The student's own text goes in **notes**, which the sync never touches.

```
│ ┌──────────────────────────────────────────────┐ │
│ │ Homework 3                              Open │ │
│ │ Algorithms                                   │ │
│ │ Sat, 12 Dec 2026, 23:59 · 11d 11h left       │ │
│ │ ┌ The deadline changed on Moodle: from ────┐ │ │  only when Moodle moved the deadline
│ │ │ Sun, 20 Dec 2026, 23:59 to Sat, 12 Dec … │ │ │  of a task that has notes
│ │ │ Check your notes.              [Got it]  │ │ │
│ │ └──────────────────────────────────────────┘ │ │
│ │ My notes                                     │ │
│ │ Plan: start on the 18th                      │ │
│ │ Edit notes                                   │ │  "Add a note" when there are none
│ └──────────────────────────────────────────────┘ │
```

| Action | Request | After |
|---|---|---|
| Add a note / Edit notes → Save | `PATCH /api/tasks/{moodle_id}` `{"notes": "..."}` (up to 2,000 characters; empty clears) | The card shows the saved task |
| Got it | `PATCH /api/tasks/{moodle_id}` `{"acknowledge_deadline_change": true}` | The notice disappears, and stays hidden on the next sync |

- **When the notice appears:** the sync sees a new deadline on a task with notes. Tasks without notes only get the "Recently Modified" flag. If the deadline moves again before "Got it", the notice still starts from the deadline the student last saw; if it moves back to that deadline, the notice is withdrawn.
- **Errors:** while saving, the buttons are disabled ("Saving…"). A failure shows a message on the card (`role="alert"`) and keeps what was typed. A 401 signs out and goes to `/login`, like the rest of the dashboard.
- Tests: `src/test/taskNotes.test.jsx` (frontend), `backend/tests/test_task_notes.py` (several syncs in a row).

## Course filter (US 4.3.2, AB#28)

A **Course** dropdown under the deadline filter: "All courses" and each of the student's courses with its number of tasks, sorted by name ("No course" last). Choosing a course shows only its tasks; "Show all courses" clears it.

- **Remembered between sessions** (the acceptance criterion): the chosen course is kept in this browser's `localStorage` under a key for each student (`taskhub.courseFilter.<user id>`, the id read from the access token), so it is still chosen after closing the tab, a reload or signing in again, and another student who signs in on the same browser does not get it. If that course has no tasks any more, the dashboard shows all courses instead of an empty list.
- **Combines** with the deadline filter and with the search: the line above the list says both ("2 of 9 tasks due this week in Algorithms").
- A course is identified by Moodle's course id when the task has one, else by its name (`frontend/src/tasks/courseFilter.js`, the same rule as `backend/app/courses.py`).
- The list is built from the tasks the dashboard already has, so the page still loads with one request (US 4.1.2) and the filter works on the saved tasks offline. `GET /api/courses` returns the same list, in the same order (case-insensitive, by character code, like the server's `casefold()` sort), for other clients.
- Hidden when all the tasks are from one course.
- Tests: `frontend/src/test/courseFilter.test.jsx`, `backend/tests/test_courses.py`.

## "Add to calendar" on the task card (US 4.4.2, AB#449)

Tasks AB#450 to AB#453. Uses the single-deadline export of US 3.4.1 (`POST /api/tasks/calendar`).

```
┌───────────────────────────────────────────────┐
│ Homework 3                               Open │
│ Algorithms                                    │
│ 10 Dec 23:59 · 1 day 13 hours                 │
│ [Add to calendar]                             │   ← before
│ (✓ In calendar) [Update in calendar]          │   ← after a successful export
│ Google Calendar is busy. Please try again…    │   ← after a failure (the button works again)
└───────────────────────────────────────────────┘
```

| Rule | How |
|---|---|
| When it shows | On every card with a deadline, when a Google account is connected (US 4.4.1). Hidden when Google is not connected, when the task has no deadline, and while the dashboard shows its saved copy before the fresh answer arrives |
| Where the state comes from | `GET /api/dashboard` returns `calendar: { connected, in_calendar: { moodle_id: added_at } }` with the tasks, so the dashboard still loads with one request (US 4.1.2). `calendar` is `null` if it could not be read: the tasks still load and the button is hidden |
| While adding | "Adding…", disabled |
| After it worked | The green "✓ In calendar" badge (the time it was added in its tooltip); the button becomes "Update in calendar", since exporting again updates the event if Moodle moved the deadline |
| When it fails | The server's message under the button (`role="alert"`), and the button can be clicked again. If Google's access expired (409), a "Connect Google again" link to `/google`. A failure on one card leaves the others alone |
| Session expired (401) | Signs out, like the rest of the dashboard |
| In search results | The same button |

Code: `frontend/src/components/CalendarButton.jsx`, `TaskCard.jsx`, `DashboardPage.jsx`, and `_calendar_status` in
`backend/app/main.py`. Tests: `frontend/src/test/calendarButton.test.jsx`, `backend/tests/test_dashboard_calendar.py`.

## Trash (US 4.1.6, AB#639)

For a task that is not relevant to the student. **Move to trash** is in the ⋯ menu of an open task's card; **Trash (n)**, a tile next to Calendar and Appeal a grade, opens the Trash page (`/trash`, loaded when first opened).

| Where the task is | In the database | Shown |
|---|---|---|
| Dashboard | `status` is `open` or `done` | Everywhere |
| Hidden by the AI (Bug AB#655) | `is_relevant = false` | Only on the Trash page, under **Hidden by the AI**, with **Restore** (`is_relevant` becomes `true`, `status` stays). Counted in **Trash (n)** |
| Trash | `status = 'dismissed'`, `trashed_at` = when it was moved | Only on the Trash page, with **Restore** (back to `open`) and **Delete** |
| Deleted | also `hidden = true` | Nowhere, and it can't be restored |

- **Nothing is deleted from the `tasks` table.** The sync recognises an assignment by its row; without the row it would add the task again. The sync writes none of these three fields, so a change on Moodle never brings a task back.
- **Delete asks first**, because it can't be undone.
- **Emptied once a semester**, by the sync (`backend/app/trash.py`): it hides what was moved to the trash before the current semester started, or before the last one ended, by the student's own semester dates (US 4.3.4). A task stays in the trash for 180 days at most, also when no dates are saved.

Code: `frontend/src/pages/TrashPage.jsx`, `TaskCard.jsx`, `inTrash()` in `tasks/sections.js`; migration `20261222090000_task_trash.sql`.

## "New from Moodle" (AB#661)

What the syncs added or changed since the student last looked, at the top of the list, until the student looks at it. Also after an automatic sync (opening Moodle) while the dashboard was closed.

| | |
|---|---|
| Where it comes from | The sync saves `unseen` on each task: `new` for a new task, `changed` for one whose title, description or deadline changed on Moodle (a new one stays `new`). Not on the student's first sync, which fills an empty dashboard (it could be dozens of tasks). `GET /api/dashboard` also returns `unseen_hidden`, the new tasks the AI hid. A task in the trash is not counted |
| The notice | "חדש מ-Moodle: 2 מטלות חדשות · מטלה אחת השתנתה · אחת הוסתרה על ידי ה-AI", with "הצגה" and × |
| "הצגה" | The list shows only those tasks (taken when it was pressed), the Done ones too, without the filters and the search; under them, the tasks the AI hid, each with Restore. A restored task joins the list |
| "הצגת הכול" or × | Back to the usual list. Those tasks are seen (`POST /api/tasks/seen`, only their ids, so one a sync added meanwhile stays new; up to 1000 ids a request, more go in several). If saving fails, the list loads again and the notice is back |
| Not done | No "new" tag on the cards: the "Recently modified" tag and "Last update" are there already |

Code: `NewFromMoodle.jsx` (loaded after the dashboard, with its own CSS), `SyncHiddenTasks.jsx`, `DashboardPage.jsx`; migration `20261227160000_task_unseen.sql`.

## Decisions

- **The backend is the only data source.** The dashboard sends the Supabase session token to `GET /api/tasks`; it never queries tables directly. The same rules (validation, AI filter, RLS) apply to every client.
- **Order comes from the backend** (`due_date` ascending, no date last), which the `idx_tasks_user_due` index returns without sorting (docs/performance/indexing.md).
- **Deadlines are shown in Israel time** (`Asia/Jerusalem`), matching Moodle, whatever the browser's time zone.
- **Hidden tasks:** items Gemini marked "not relevant" are not on the dashboard, only on the Trash page. Gemini can hide a task only when the task is first saved: one that is already on the dashboard, or was restored, stays there. That includes a task saved while Gemini was unavailable, which gets its AI fields in a later sync.
- **Hebrew:** titles, course names and summaries use `dir="auto"`, so Hebrew text is right-aligned.
