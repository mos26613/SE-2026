# Responsive and accessible dashboard

User Story 4.1.4 (AB#22), tasks AB#55 to AB#58. Styles: the "Responsive and accessible dashboard"
section at the end of `frontend/src/styles.css`. Tests: `frontend/src/test/accessibility.test.jsx`.

User Story 4.1.7 (AB#672) added the app-style layout of phones and tablets: `frontend/src/compact/`. Tests:
`frontend/src/test/compactLayout.test.jsx`.

## Breakpoints (task 55)

| Screen | Width | Layout |
|---|---|---|
| Phone | up to 599px | The app-style layout, with the menu bar at the bottom. One column of task cards, 12px side margins. The assistant opens full screen above the bar. In the calendar, cells are shorter and only titles are shown (no times) |
| Tablet | 600px to 1023px, and touch screens up to 1400px | The app-style layout, with a round menu button in the lower corner (right in Hebrew, left in English). Task cards in two columns. The assistant fills the screen |
| Desktop | 1024px and wider | Page up to 1120px wide, task cards in two columns (`repeat(auto-fill, minmax(26rem, 1fr))`) |

A tablet held sideways is as wide as a small laptop, so `pointer: coarse` (a finger is the main pointer) tells
them apart. A laptop with a touch screen has a mouse as its main pointer, and keeps the desktop layout. A
narrow browser window on a computer gets the app-style layout. The query is `COMPACT_QUERY` in
`compact/useCompact.js`.

The login, sign-up and password pages have no menu bar. They use the same layout as before on every screen.

## The app-style layout (US 4.1.7)

| Part | Where | What it holds |
|---|---|---|
| Menu | `CompactShell.jsx` | Tasks, Calendar, AI Assistant, Appeal, Trash, on every page of a signed-in student. A bar on a phone; on a tablet a round button opens the links above it, and a link, a tap outside or Escape closes them (US 4.1.8, AB#674) |
| Top of the dashboard | `CompactTop.jsx` | Title and last update, search, settings; under them the counts, which are also filters: All, Overdue, 24 hours, This week, This month (open tasks only, and the text says so: finished tasks are listed too, in their own section) |
| Filter panel | `CompactTop.jsx`, `Sheet.jsx` | Every date range, Overdue and 24 hours included, and the courses. On a computer those two are buttons only while a link such as `/?due=overdue` turns one on. A filter chosen there replaces the counts with a tag; a tap on it removes it |
| Settings panel | `CompactTop.jsx`, `Sheet.jsx` | Sync from Moodle, language, colour theme, sign out |

The search, the filters and the counts are the desktop's own code; only the arrangement is different. `CompactShell`
marks `<html data-compact="page">` (or `"chat"` while the assistant is open), and every page rule in `compact.css`
starts from that mark, so the desktop layout cannot change by accident. The layout is a chunk of its own:
a computer does not download it, and `main.jsx` loads it before the first render on a small screen.

On touch screens (`pointer: coarse`) buttons, links in the header, selects and inputs are at least
44px high, the size recommended for a finger, whatever the width.

## Accessibility (task 58)

| Check | What was found | Fix |
|---|---|---|
| Contrast, dark mode buttons | White text on the light-blue dark-mode accent: 2.5:1 | New `--on-accent` token: white in light mode, dark in dark mode (7.4:1). Used by buttons, the chat bubbles, the selected tab, the skip link |
| Contrast, calendar items | Calendar deadlines inherited the buttons' white text on a pale blue background: 1.1:1, in both themes | Dark text in light mode (13.8:1), a dark-blue background with light text in dark mode (9.5:1) |
| Contrast, dark mode backgrounds | Overdue cards and busy calendar days kept their light backgrounds in dark mode under light text: 1.05:1 | Dark backgrounds in dark mode (6.2:1 and 11.3:1) |
| Contrast, red text | Fixed `#c62828` text (overdue countdown, "Past" section, export and semester errors) was 2.9:1 on the dark card | Uses `--danger`, which each theme sets |
| Keyboard | The focus outline was the browser default, hard to see on some controls | `:focus-visible` outline, 3px in the accent colour, everywhere |
| Keyboard | Reaching the tasks took a Tab through six header links | "Skip to tasks" link, the first thing Tab reaches, moves the focus to `<main id="main-content">` |
| ARIA | The header navigation had no name | `aria-label="Dashboard"` |
| Motion | Only the chat dots respected "reduce motion" | All animations and transitions respect it |

Every text colour token is checked against the backgrounds it is used on, in both themes, by
`accessibility.test.jsx` (WCAG AA, 4.5:1, computed by `frontend/src/a11y/contrast.js`). A new colour
that is too faint fails the tests. The same file checks that every button, link and form field has an
accessible name, that there is one `h1`, a named navigation and a `main` region, and that the search and the
filters can be reached with Tab.

## Screen sizes (task 57)

The tests check the stylesheet's rules for each breakpoint; jsdom cannot measure a layout, so the
layout itself is checked by hand in the browser's device toolbar (Chrome DevTools, light and dark mode) at:

| Size | Device | Check |
|---|---|---|
| 360 × 800 | Android phone | No horizontal scroll; the menu bar at the bottom; the filter and settings panels rise from the bottom; long Hebrew titles wrap; the assistant opens full screen |
| 390 × 844 | iPhone 14 | As above |
| 768 × 1024 | iPad portrait | The round button opens and closes the menu, two columns of cards, the last card can be scrolled clear of the button, the assistant fills the screen |
| 1024 × 768 | iPad landscape (touch on) | As above |
| 1440 × 900 | Laptop | Two columns, page 1120px wide |

To repeat the check: `npm run dev`, open DevTools → Toggle device toolbar (Ctrl+Shift+M), choose each size,
and Tab through the page from the top.
