# Responsive and accessible dashboard

User Story 4.1.4 (AB#22), tasks AB#55 to AB#58. Styles: the "Responsive and accessible dashboard"
section at the end of `frontend/src/styles.css`. Tests: `frontend/src/test/accessibility.test.jsx`.

## Breakpoints (task 55)

| Screen | Width | Layout |
|---|---|---|
| Mobile | up to 599px | One column of task cards, 12px side margins, smaller title and counts. The header links wrap onto their own lines; the filter buttons and the course list take the full width. The assistant opens full screen. In the calendar, cells are shorter and only titles are shown (no times) |
| Tablet | 600px to 1023px | One column, page up to 760px wide |
| Desktop | 1024px and wider | Page up to 1120px wide, task cards in two columns (`repeat(auto-fill, minmax(26rem, 1fr))`) |

Width-based breakpoints, not device names: a tablet held sideways gets the desktop layout, which fits it.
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
| 360 × 800 | Android phone | No horizontal scroll; header links wrap; filter buttons fill the width; long Hebrew titles wrap; the assistant opens full screen |
| 390 × 844 | iPhone 14 | As above |
| 768 × 1024 | iPad portrait | One column, centred |
| 1024 × 768 | iPad landscape | Two columns of cards |
| 1440 × 900 | Laptop | Two columns, page 1120px wide |

To repeat the check: `npm run dev`, open DevTools → Toggle device toolbar (Ctrl+Shift+M), choose each size,
and Tab through the page from the top.
