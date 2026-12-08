# Semester calendar

User Story 4.3.3 (AB#29), tasks AB#83 to AB#86. Page: `/calendar` (link "Calendar" in the dashboard header).

## Wireframe

```
┌──────────────────────────────────────────────────────────┐
│ Semester calendar                       Back to my tasks │
│ [‹] [Today] [›]  December 2026            [Month] [Week] │
├────────┬────────┬────────┬────────┬────────┬──────┬──────┤
│ Sun    │ Mon    │ Tue    │ Wed    │ Thu    │ Fri  │ Sat  │
│ 29     │ 30     │ 1      │ 2      │ 3      │ 4    │ 5 ▀▀ │  ▀▀ busy day (3+ deadlines)
│        │        │09:00   │        │ (today)│      │08:00 │
│        │        │Midterm │        │        │      │12:00 │
│        │        │        │        │        │      │23:59 │
├────────┴────────┴────────┴────────┴────────┴──────┴──────┤
│ ...                                                      │
└──────────────────────────────────────────────────────────┘
Click a deadline → dialog: title, course, deadline, status, AI summary, "Open in Moodle", Close (or Esc)
```

## Rules

| Rule | How |
|---|---|
| Data | The same `GET /api/tasks` as the dashboard (filtered-out items excluded). Tasks without a due date are not on the calendar |
| Days | Calendar days in Israel time, wherever the browser is. A deadline at 00:30 on Saturday is on Saturday |
| Weeks | Start on Sunday |
| Month view | Full weeks covering the month (4 to 6 rows); days of the next/previous month are faded |
| Week view | One row, Sunday to Saturday, taller cells |
| Busy weeks | A day with 3 or more deadlines gets an amber mark, so busy weeks stand out in the month view |
| Order in a day | By time; each item shows `HH:MM` and the title. Done tasks are struck through |
| Details | Clicking an item opens a dialog; closes with Close, Esc or a click outside |

## Semester dates (US 4.3.4, AB#30)

Tasks AB#87 to AB#90. Above the calendar: "Semester: 25 Oct 2026 – 29 Jan 2027" with **Edit semester dates** and **Show all months** (or **Set semester dates** when none are saved).

| Rule | How |
|---|---|
| Stored | Table `semester_settings`, one row per student, Row Level Security (`supabase/migrations/20261208200000_semester_settings.sql`). API: `GET`, `PUT`, `DELETE /api/semester` |
| Valid dates | Both days set, end on or after start, at most 366 days, years 2000–2100. Checked in the form (`calendar/semester.js`), in the API (`app/semester.py`, 422 with the reason) and by the table's constraints |
| Range limit (the acceptance criterion) | Paging stops at the first and last month (or week) that has a semester day: the ‹ › buttons are disabled there |
| Days outside the semester | Faded and striped, with no deadlines on them; a line says how many deadlines are outside the semester and hidden |
| Opening | The calendar opens on the nearest semester day; "Today" goes to today, or to the nearest semester day when today is outside it |
| No dates saved | Every month is shown, as before |
| Dates cannot be loaded | The calendar still works, unlimited, with a short note (no error) |

## Decision: no calendar library

Task AB#83 suggested a library such as FullCalendar. The calendar needs only a month grid and a week row with clickable items. A library would add about 250 KB to the bundle, its own CSS to override, and another dependency to keep updated, for two simple layouts. The grid is ~100 lines in `frontend/src/calendar/grid.js` (dates) and `frontend/src/pages/CalendarPage.jsx` (view), loaded only when the page is opened (`React.lazy`). If drag-and-drop or recurring events are needed later, switching to FullCalendar is a contained change to this page.

## Tests

`frontend/src/test/calendar.test.jsx`: week start, month grid, year-end paging, Israel days, events sorted by time, busy days, opening and closing the details, the month/week toggle and paging, and the error state. `frontend/src/test/semester.test.jsx` and `backend/tests/test_semester.py`: the semester date rules, the form, and the range limit.
