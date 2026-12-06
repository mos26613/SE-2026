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

## Decision: no calendar library

Task AB#83 suggested a library such as FullCalendar. The calendar needs only a month grid and a week row with clickable items. A library would add about 250 KB to the bundle, its own CSS to override, and another dependency to keep updated, for two simple layouts. The grid is ~100 lines in `frontend/src/calendar/grid.js` (dates) and `frontend/src/pages/CalendarPage.jsx` (view), loaded only when the page is opened (`React.lazy`). If drag-and-drop or recurring events are needed later, switching to FullCalendar is a contained change to this page.

## Tests

`frontend/src/test/calendar.test.jsx`: week start, month grid, year-end paging, Israel days, events sorted by time, busy days, opening and closing the details, the month/week toggle and paging, and the error state.
