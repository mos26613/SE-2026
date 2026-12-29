# Chrome extension (Moodle sync)

Manifest V3 extension that reads the student's assignments from Moodle (read-only) and sends them to the backend (`POST /api/tasks/sync`). Epic 2.

## Files

| File | What it does |
|---|---|
| `config.js` | Which server: the API's address and the dashboard's (AB#666). A developer's computer in the repository; the site's in the downloaded zip. Tested in `tests/package.test.js` |
| `scripts/package.mjs` | Makes the zip a student downloads from the site, with the site's addresses (AB#666). Not loaded by Chrome. Tested in `tests/package.test.js` |
| `manifest.json` | Permissions and the Moodle host. Checked against the Manifest V3 rules by `tests/manifest.test.js` (no MV2 keys, a permission for every `chrome.*` API the code uses, every referenced file exists, no remote or inline scripts) |
| `moodle.js` | Pure helpers: asks Moodle's calendar service for deadlines and converts them to the backend's task format; text cleanup. Tested in `tests/` |
| `date_parser.js` | Reads Moodle's date text (numeric, Hebrew, English, Today / מחר, ISO) as Israel time, whatever the browser's time zone, and says how sure it is (US 2.3.3). Loaded before `dom_scraper.js`. Tested in `tests/date_parser.test.js` |
| `dom_scraper.js` | The fallback: reads tasks from the page itself (Timeline / Upcoming events blocks, a single activity page), with ordered selector strategies for each Moodle version and theme (US 2.3.4). Tested with saved Moodle pages in `tests/fixtures/` |
| `assignment_checks.js` | The assignment pages read in the last 24 hours while looking for assignments without a due date (bug AB#598). Kept by the background in `chrome.storage.local`; content.js asks for it and reports the pages it read. Cleared on sign-out and when another student signs in (bug AB#658). Tested in `tests/` |
| `content.js` | Runs on Moodle pages. Gets the tasks (calendar service first, page scraping as fallback); asks the background scheduler before each page-load sync |
| `package.json` | Test tooling only (`jsdom` for the fallback and popup tests). The extension itself has no dependencies |
| `session.js` | Pure helpers: finds the `MoodleSession` cookie, reports whether the student is logged in and when the login expires, and builds the listener for cookie changes. Tested in `tests/` |
| `sync_scheduler.js` | Decides whether a sync may start: one page-load sync per 15 minutes, never two at once (US 2.2.3). Tested in `tests/` |
| `moodle_sites.js` | Which addresses are Moodle, and running the content scripts on a Moodle page, once per page (US 2.2.2). Tested in `tests/navigation.test.js` |
| `sync_queue.js` | The offline queue: keeps scraped tasks in `chrome.storage.local` until the backend has them, and tries again after a failure (US 2.2.4). Tested in `tests/sync_queue.test.js` |
| `messages.js` | The message types the popup, background and content script send each other, what each one carries, and `validate()` for them (US 2.1.4). Tested in `tests/` |
| `api.js` | Every call to the backend: HTTPS only (http just for localhost), the login token in the `Authorization` header, a timeout (15 seconds, 28 for a sync), and clear Hebrew messages for each failure (US 2.4.4). Tested in `tests/` |
| `secure_storage.js` | Keeps secrets (the login token) encrypted in `chrome.storage.local`: AES-GCM, with a non-extractable key in the extension's IndexedDB (US 2.4.3). Loaded by the worker only. Tested in `tests/secure_storage.test.js` |
| `auth.js` | The Task Hub login (US 2.4.5): signing in and out, the saved tokens, and refreshing an expired one. Loaded by the worker only. Tested in `tests/auth.test.js` |
| `consent.js` | The student's consent to what is collected (AB#666). Tested in `tests/consent.test.js` |
| `icons/` | The extension's icons. The 128 px one has the transparent margin the Chrome Web Store asks for |
| `popup_signin.js` | The popup's sign-in form and sign-out button (US 2.4.5) |
| `redact.js` | `Log.error / warn / info / log`: every log line of the extension, with tokens, cookies and sesskeys hidden (US 2.4.3). Tested in `tests/redact.test.js` |
| `background.js` | Owns the scheduler, checks the Moodle session, sends tasks to the backend (through `api.js`), keeps the sync status and the toolbar badge |
| `popup.html`, `popup.js` | The popup: status, last sync time, the due dates to check on Moodle, Sync Now, and the Task Hub login |

## Where the tasks come from (US 2.3.1, AB#478)

1. **Moodle's calendar service** `core_calendar_get_action_events_by_timesort`, the same read-only request Moodle's own Timeline block makes. `content.js` sends it from the Moodle tab with the student's existing session and the page's `sesskey`. It returns every upcoming (and up to 30 days overdue) deadline with the exact due time, course name and id, and link, on any Moodle page or theme.
   - Only activity types with real deadlines are kept (`assign`, `quiz`, `workshop`, ... see `DEADLINE_MODULES` in `moodle.js`); Zoom lessons and the like are skipped.
   - Titles are cleaned: Moodle's "יש להגיש את '…'" / "… is due" wrapper, invisible RTL marks and extra whitespace are removed.
   **Assignments without a due date** have no calendar event, so the calendar never lists them. After it answers, `fetchUndatedAssignments()` (moodle.js) lists the courses in progress (`core_course_get_enrolled_courses_by_timeline_classification`) and their activities (`core_courseformat_get_state`), opens up to 15 assignment pages the calendar did not list and that were not read in the last 24 hours (newest first, at most 45 seconds in all; `assignment_checks.js` in the background remembers which pages were read, so each one is opened once a day and every sync goes on with the next ones; that memory is per student, and nobody signed in to Task Hub means no search, bug AB#658), and sends those whose page shows no due date with `due_date: null` and `no_due_date: true`. That flag tells the backend that a deadline saved earlier was removed on Moodle (bug AB#638); a null date without it never erases one. An assignment whose page has a date (already submitted, or overdue for more than 30 days) or can't be read is not sent. On Moodle older than 4.0 this step fails quietly and the calendar's tasks still go.

2. **Fallback: page scraping** (`dom_scraper.js`: the Timeline / Upcoming events blocks, or a single activity page) if the service isn't available, e.g. an old Moodle version.

### Moodle themes and versions (US 2.3.4, AB#481)

Moodle's markup differs between versions (3.x, 4.x) and themes (Boost, Classic, a university's own theme). So `dom_scraper.js` doesn't rely on one CSS selector per element. Each element it looks for has an **ordered list of strategies** in `SELECTORS`: Moodle 4.x first, then Boost / Classic, then Moodle 3.x.

| Element | Strategies, in order |
|---|---|
| `eventItem` (one deadline) | `[data-region="event-list-item"]` → `.block_calendar_upcoming .event` → `.calendar_event_due` → `.eventlist .card` → `.eventlist .event` (3.x) |
| `eventTitle` | `a[data-action='view-event']` → `h6 a` → `.eventname a, .referer a` → any `a[href*='/mod/']` |
| `eventCourse` | `[data-region='event-course-name']` → `.course a` → `.text-muted` |
| `eventDate` | `[data-region='event-time']` → `time` → `.date` → `.col-11` |
| `activityTitle`, `activityDueRows`, `activityDescription`, `breadcrumbCourse` | The same idea for a single assignment or quiz page |

- **Fallbacks run by themselves (Task 547):** `queryFirst()` tries the strategies in order and returns the first match with the strategy's name. For a single element, the order of the strategies wins, not the order in the page. A selector the browser can't parse is skipped. `queryAll()` (the list of events) joins the matches of every strategy, each element once, because a dashboard can show the Timeline and the Upcoming events block together.
- **When everything fails (Task 549):** `scrapeDomWithDiagnostics()` returns the tasks and `diagnostics`: `status`, which strategy matched each element, which key elements were `missing`, the theme (from the `theme-*` body class), and counts. The statuses:

  | Status | Meaning |
  |---|---|
  | `OK` | The page's parts were found |
  | `EMPTY` | The Timeline / Upcoming block is there but lists nothing: the student has no upcoming deadlines |
  | `NO_MATCH` | No strategy found the page's key elements: a theme or version we don't know |
  | `TRUNCATED` | The page went past a limit |
  | `ERROR` | The scan itself failed |

  For the last three, one structured `console.warn("[TaskHub] scrape-selectors", {...})` is logged, with the page's path but never its content or query string. `content.js` sends the diagnostics with `SCRAPED_DATA` (and in the `FORCE_SCRAPE` answer) as `scrapeDiagnostics`, `messages.js` checks the field, and `background.js` keeps the last one in `chrome.storage.local` as `lastScrapeDiagnostics` and logs the problem statuses.
- **The tab never freezes:** the scan reads at most 500 events (`MAX_EVENT_NODES`) and stops after 250 ms (`TIME_BUDGET_MS`), and each event is read inside its own `try`, so one broken node is skipped and counted (`nodeErrors`).
- **Adding a new theme or version:** open `chrome.storage.local` → `lastScrapeDiagnostics` (or the console warning) to see what was missing, add a strategy with a descriptive `name` to the right list in `SELECTORS`, save the page as a fixture in `tests/fixtures/`, and add a test to `tests/selector_fallbacks.test.js`.

### Due dates in Israel time (US 2.3.3, AB#480)

The calendar service gives each deadline as an exact Unix time, so its dates need no parsing. The fallback reads the date **text** on the page, and that is where it went wrong before: dates were read in the browser's time zone (a laptop set to UTC was 2 hours off), and `new Date("Sunday, 12 June, 11:59 PM")` gave 12 June **2001**. `date_parser.js` now reads every date:

- **Formats:** `30/11/2026 23:59`, `6.12.26, 09:30`, `יום ראשון, 13 בדצמבר 2026, 18:00` (with or without ב, `אחה"צ` / `לפנה"צ`), `Wednesday, 18 November 2026, 11:59 PM`, `Dec 14, 2026`, `Today` / `Tomorrow` / `Yesterday` / `היום` / `מחר` / `אתמול`, and ISO 8601. Labels like `מסתיים:` / `Due:` are ignored. There is no `new Date(text)` anywhere.
- **Israel time, always:** Moodle shows the time of the student's Moodle profile, which for our college is Israel. A date without an offset is read as `Asia/Jerusalem` wall-clock time with `Intl.DateTimeFormat`, so the result is the same in every browser time zone. An ISO date with an offset (`+02:00`, `Z`) keeps its own offset.
- **How sure:** `parseMoodleDate(text, { now })` returns `{ status, iso, reasons }`:

| Status | When | What happens |
|---|---|---|
| `OK` | read exactly | sent |
| `AMBIGUOUS` | `MISSING_YEAR`: the year that puts it between 60 days ago and ~10 months ahead (right across December → January); `MISSING_TIME`: 23:59; `MONTH_DAY_ORDER`: `12/30/2026` can only be month/day; `DST_GAP`: a time that doesn't exist when the clocks go forward (27 March 2026, 02:00 → 03:00) moves forward; `DST_OVERLAP`: a time that happens twice when they go back (25 October 2026, 02:00 → 01:00) is the first one | sent with the best guess, and listed for the student |
| `UNPARSEABLE` | no date we can read, or an impossible one (`31/02`, `25:00`) | **not** sent, and listed for the student |
| `EMPTY` | no date text at all | skipped, as before |

- **The student checks them:** the scan lists those dates in `scrapeDiagnostics.dateIssues` (at most 50; checked by `messages.js`). `background.js` keeps them in `chrome.storage.local` as `dateReview`, merged across pages: a task read again replaces its entry, and a task the calendar service returns (an exact date) clears it. The popup shows "N מועדי הגשה דורשים בדיקה ב-Moodle" with a link to each one on Moodle and the reason.
- **Privacy:** the titles stay in the extension. They are never logged (`lastScrapeDiagnostics` and the console warning keep only the number of dates) and never sent to the server.

Why the calendar service is the main source, and the risk that comes with it: [ADR 0004](../docs/adr/0004-moodle-calendar-service.md).

**Load on Moodle (NFR-9, US 2.2.3 AB#476):** `content.js` runs on every Moodle page, so every page load, reload and new tab could ask Moodle again. `sync_scheduler.js`, run by `background.js`, is the only place that decides whether a sync may start:

- **At most one page-load sync per 15 minutes** (`MIN_INTERVAL_MS`). Before it asks Moodle anything, `content.js` asks the background for a slot (`SYNC_SLOT_REQUEST`). The window counts from the start of the last sync (`lastMoodleFetch` in `chrome.storage.local`), whether it succeeded or failed, so a reload loop never asks Moodle more than once per 15 minutes.
- **Never two syncs at once.** A granted slot holds a lock (`syncLock`: token and start time). Requests while it is held are refused, so 10 tabs loading together give one sync. Inside the service worker the requests are handled one at a time, so two tabs can't both see "nothing is running". If the worker is stopped mid-sync, the lock expires after 3 minutes (`LOCK_TTL_MS`).
- **Sync Now** skips the 15-minute wait but not the lock ("A sync is already running"), and starts a new 15-minute window.
- **The end of a sync is one write:** the final `syncStatus`, `lastSyncTime` (only after a successful sync) and the freed lock are saved together, so the popup never shows a new time with an old status.
- Scraped data has to come back with the slot's token; data without a valid token is not sent to the backend.
- **A sync that was cut off does not stay on "מסנכרן..."** (bug AB#596). While the tasks are sent, `syncStatus` is `SYNCING` and the status from before is kept in `statusBeforeSync`. If the worker stops in the middle, the end of the sync never comes, so that status is put back (or `ERROR`, when there is none) once the sync is known to be gone: when a worker starts, on Chrome start and install/update, when the popup opens and before the next sync. A sync still sending in the same worker, with its lock not expired, is left alone. Tested in `tests/stale_syncing.test.js`.
- **Moodle has 15 seconds to answer** each calendar request (`REQUEST_TIMEOUT_MS` in `moodle.js`, like most backend calls in `api.js`). After that the request is cancelled and `content.js` reads the page instead.

We use stored timestamps rather than `chrome.alarms`: syncing needs an open Moodle tab anyway, and alarms would add a permission.

When there are no upcoming assignments, Sync Now shows "אין מטלות קרובות" (a normal state, Scenario 1), not an error.

Checked on moodle.jct.ac.il (Nov 2026): the service returned all 24 upcoming events. The JCT dashboard shows a month calendar whose items carry no due time or course, so scraping alone can't produce complete tasks there.

## Moodle login detection (US 2.4.1, AB#482)

The extension needs to know whether the student is logged in to Moodle. `session.js` reads the `MoodleSession` cookie with `chrome.cookies` (on moodle.jct.ac.il the name has a suffix, so it matches by prefix) and `background.js` keeps the result in `chrome.storage.local` as `moodleSession`:

| `state` | Meaning |
|---|---|
| `ACTIVE` | The cookie exists, has not expired, and Moodle or a sync confirmed it (AB#595, below). `expiresAt` is its expiration date (ISO), or `null` for a cookie that lasts until the browser closes |
| `MISSING` | No cookie: not logged in |
| `EXPIRED` | The cookie is there but its expiration date has passed |

When it is read: when the extension is installed, when Chrome starts, before every sync, and **whenever the cookie is added or removed** (`chrome.cookies.onChanged`). Each real change:
- updates `moodleSession`,
- sets the sync status to `LOGGED_OUT` (no cookie) or `SESSION_EXPIRED` (expired cookie) when the login is gone, and clears it again after logging in (see US 2.4.2 below),
- sends `{ type: "AUTH_STATE_CHANGED", state }` inside the extension; the popup uses it to update while it is open.

Renewing the cookie with the same expiry (the browser reports it as remove + add) is not a change and fires nothing. The Moodle site is `MOODLE_URL` in `background.js`, the same host as `host_permissions` in `manifest.json`.

## Session expired and logged out alerts (US 2.4.2, AB#483)

The cookie alone can't tell whether the student is logged in: Moodle keeps `MoodleSession` after the login timed out on the server, and sets one for visitors who never logged in. So every sync also checks what the page and Moodle itself say (`moodle.js`):

| Signal | Where | Result |
|---|---|---|
| `<body class="... notloggedin ...">` (a visitor's page) | `sessionProblemFromPage` | `LOGGED_OUT` |
| The page is `/login/index.php` | `sessionProblemFromPage` | `LOGGED_OUT` |
| Moodle's calendar service answers `401` | `sessionProblemFromResponse` | `SESSION_EXPIRED` |
| A redirect (the request doesn't follow it, so it arrives as `opaqueredirect`) | `sessionProblemFromResponse` | `SESSION_EXPIRED` |
| The service answers `requireloginerror`, `servicerequireslogin` or `invalidsesskey` | `sessionProblemFromErrorCode` | `SESSION_EXPIRED` |
| No `MoodleSession` cookie / an expired one (US 2.4.1) | `session.js` | `LOGGED_OUT` / `SESSION_EXPIRED` |

Other errors (a `503`, another error code, no `sesskey` on the page) still fall back to reading the page, as before.

What happens then:
- `content.js` does **not** fall back to reading the page (on a login page it would just find no tasks, and the student would never know why). It sends `SCRAPED_DATA` with `sessionProblem: { state, reason }`, so the sync slot is still freed. Sync Now gets the same in the `FORCE_SCRAPE` answer.
- `background.js` sends nothing to the backend, saves the status (`syncStatus`: `LOGGED_OUT` or `SESSION_EXPIRED`) and `moodleSession` with `source: "moodle"` and the reason, and **gives the 15-minute window back** (`lastMoodleFetch: 0`), so the first page after logging in syncs right away.
- **The toolbar badge:** an orange `!`, with the tooltip "Logged Out of Moodle…" or "Moodle Session Expired…". Chrome forgets the badge when it restarts, so it is drawn again from the saved status on start-up. The other badges stay as they were: a green `✓` after a sync, a red `!` after an error.
- **The popup:** the status reads "מנותק מ-Moodle (Logged Out)" or "פג תוקף ההתחברות (Session Expired)", with a sentence that syncing is paused and a link, "התחבר ל-Moodle", that opens `https://moodle.jct.ac.il/login/index.php` in a new tab.

**When the warning goes away:** when the student logs in again: Moodle confirms the new session cookie, or the next sync works. The cookie alone never clears a problem Moodle reported.

### Behind the JCT Microsoft sign-in (bug AB#595)

At JCT, a student who is not signed in is sent from Moodle straight to `login.microsoftonline.com`, where the extension does not run, and Moodle gives visitors a `MoodleSession` cookie too. So the background asks Moodle itself (`askMoodle` in `session.js`): one `GET /my/` with the student's cookies, without following redirects.

| Moodle's answer | Meaning |
|---|---|
| A redirect, `401`, or a page with `notloggedin` | Not signed in: `SESSION_EXPIRED`, with the badge and the login link |
| Any other Moodle page | Signed in |
| Offline, a 10-second timeout, `5xx`, not a Moodle page | Unknown: nothing changes |

It asks when the extension or Chrome starts, when the session cookie's value changes, when Microsoft's sign-in page opens in a tab, when the popup opens, on Sync Now away from Moodle, and on a Moodle page load while the login is not known to work. There is no timer: a login that expires while nothing is opened shows at the next of these. One check runs at a time, and the same cookie is asked about at most once in 30 seconds. The extension needs no new permission, and reads nothing on Microsoft's page.

## Consent before collecting data (AB#666)

The Chrome Web Store requires a clear notice inside the extension, and the student's agreement, before personal data is collected. Until the student clicks "I agree" in the popup, `background.js` does nothing: no script runs on Moodle, the login cookie is not read, and nothing is sent. The toolbar icon shows "!", and the dashboard's "Sync from Moodle" answers `NOT_SIGNED_IN`, which sends the student to the extension.

- Saved as `dataConsent: { version, at }` in `chrome.storage.local`. A student who updates from an older version is asked once.
- Signing out takes the consent back, so the next student on a shared computer is asked too.
- **When what we collect changes:** change the notice in `popup.html` and [`docs/privacy-policy.md`](../docs/privacy-policy.md) together, and raise `VERSION` in `consent.js`. Every student is then asked again.

## Secure calls to the backend (US 2.4.4, AB#485)

Every request to our backend goes through `authorizedFetch()` in `api.js`:

- **HTTPS only (Task 498):** the address must be `https://`. Plain `http://` is allowed only for `localhost`, `127.0.0.1` and `[::1]`, while developing. Any other `http://` address is refused **before** anything is sent, so the token never travels in the clear. The request also uses `credentials: "omit"` (no cookies go to the API) and `redirect: "error"` (a redirect could carry the token to another address). The backend's address is `apiUrl` in `config.js` (see "The server it talks to" below).
- **The login token (Task 499):** the student's access token (US 2.4.5) goes in `Authorization: Bearer <token>`. Without a token, or with something that is not shaped like a JWT (three base64url parts), **nothing is sent**: the status becomes `NO_TOKEN` ("לא מחובר/ת ל-Task Hub" in the popup, a red `!` on the icon), and the 15-minute window is given back, so the first page after signing in syncs right away. One exception: a `dev-access-…` token, which the backend gives out when it runs without Supabase, is sent to a backend on this computer. The token is never written to the console.
- **Timeouts and connection errors (Task 501):** an `AbortController` stops a request that has no answer after 15 seconds, or 28 for a sync (the backend waits up to 20 for the AI, and Chrome stops the extension at 30, AB#657). Each failure has its own message in Hebrew, shown in the popup after Sync Now, and the sync lock is always freed:

| What happened | Status | Message (start) |
|---|---|---|
| No token / not a JWT | `NO_TOKEN` | "לא מחובר/ת ל-Task Hub…" / "ההתחברות… אינה תקינה…" |
| `401` / `403` | `AUTH_EXPIRED` | "ההתחברות ל-Task Hub פגה…" |
| `403 HTTPS is required` (the backend refused plain HTTP) | `ERROR` | "החיבור לשרת Task Hub אינו מאובטח…" |
| No answer in time | `ERROR` | "שרת Task Hub לא ענה בזמן…" |
| No connection (server down, offline) | `ERROR` | "אין חיבור לשרת Task Hub…" |
| `5xx` | `ERROR` | "שרת Task Hub נתקל בשגיאה…" |

The backend side (HTTPS with HSTS in production, CORS only for our extension's ID) is in `backend/README.md`, "Secure transport".

## Secrets at rest and in the console (US 2.4.3, AB#484)

**Encrypted token (Task 494).** The Task Hub login token is never written to `chrome.storage.local` as text. `secure_storage.js` saves it as

```
"secret:jwtToken": { "v": 1, "iv": "<base64, 12 random bytes>", "data": "<base64 AES-GCM ciphertext>" }
```

- The key is AES-GCM 256, made by the extension with `extractable: false`: no code, ours included, can read its bytes; Web Crypto can only use it. It is kept in the extension's own IndexedDB (`taskhub-keys`), not in `chrome.storage`, so a copy of the storage file alone decrypts nothing.
- Every write uses a new random IV, and the secret's name is bound to the ciphertext (AES-GCM additional data), so a value copied under another name does not decrypt.
- The worker decrypts the token only right before the request to the backend, and does not keep it.
- A value that cannot be decrypted (browser data cleared, or the value was changed) is deleted and counts as no token: status `NO_TOKEN`, and the student signs in again.
- If the key itself cannot be read for a moment (IndexedDB error), nothing is deleted: that sync ends in `ERROR` and the next one tries again.
- A plain-text `jwtToken` saved by an older version is encrypted, and the plain copy deleted, when the extension updates or Chrome starts (or the first time it is read).
- The popup never reads the tokens: only the worker does (US 2.4.5).

This protects against reading the profile's files or the storage of the extension from outside it. It cannot protect against code running inside the extension itself, which can always ask Web Crypto to decrypt: that is what the next two points limit.

**No secrets in the console (Task 495).** No file calls `console.*` directly (a test checks this); everything goes through `Log` from `redact.js`, which hides JWTs, `Bearer …`, `MoodleSession…=…`, `sesskey=…`, `token= / password= / secret=` pairs, and in objects every field named like a secret. An `Error` is logged as its name, code and redacted message only.

**Data stays in the extension (Task 496).**

- The content scripts on Moodle pages use no storage at all: no `chrome.storage`, `localStorage`, cookies or IndexedDB, and they never load `secure_storage.js` or `api.js`. Everything they need comes in messages.
- When the worker starts, `chrome.storage.local` is set to `TRUSTED_CONTEXTS` (where Chrome supports it), so only the popup and the worker can read it.
- `manifest.json` has no `web_accessible_resources` and no `externally_connectable`: no web page or other extension can load our files or message the worker.

Tests: `tests/secure_storage.test.js`, `tests/redact.test.js`, `tests/storage_isolation.test.js` (the static checks, and the real `background.js`: the saved token is decrypted for the request, nothing readable in storage after a sync, an update encrypts an old token, a lost key means `NO_TOKEN`, and nothing logged contains a secret) and `tests/auth.test.js`.

## Signing in to Task Hub (US 2.4.5, AB#590)

The popup has a sign-in form instead of a field to paste a token in. `popup_signin.js` sends the email and password to the worker, and `auth.js` does the rest, so closing the popup doesn't stop a sign-in half way.

- **Signing in:** `POST /api/auth/login`. A wrong password, an unverified email, too many attempts and a server that can't be reached each have their own message in Hebrew. The password is cleared from the form when it is sent, and never saved or logged.
- **What is saved:** the access token, the refresh token and the email, as one secret (`secret:authSession`), encrypted as in US 2.4.3.
- **Refresh:** when a sync gets `401`, the worker calls `POST /api/auth/refresh`, saves the new pair and sends the sync again, once. A refresh token works once, so only one refresh runs at a time.
- **When the refresh fails:** refused (`401`) means the tokens are deleted, the status becomes `AUTH_EXPIRED`, and the popup shows the form again. Offline, `429` or a server error keeps the tokens, and the next sync tries again.
- **Signing out:** deletes the tokens, the last sync time and the dates to check from this computer. The backend has no sign-out endpoint, so the tokens themselves are not revoked.
- Only the popup may use these messages: one from a Moodle page's content script is refused.
- A token pasted in an older version keeps working until it expires. Signing in replaces it.

## Messages between the parts of the extension (US 2.1.4, AB#473)

The popup, the background service worker and the content script talk with `chrome.runtime` / `chrome.tabs` messages. Every type is listed in `messages.js` (`MSG`), with what it carries and what it answers:

| Message | From → to | Carries | Answer |
|---|---|---|---|
| `SYNC_SLOT_REQUEST` | content → background | - | `{ granted, token?, reason? }` |
| `SCRAPED_DATA` | content → background | `payload` (tasks), `token`, `isManual?`, `sessionProblem?` (US 2.4.2), `scrapeDiagnostics?` (US 2.3.4) | `{ success, data?, error? }` |
| `MANUAL_SYNC_TRIGGER` | popup → background | - | `{ success, data?, error? }` |
| `CHECK_SESSION` | popup → background | `domain` | `{ isValid }` |
| `SIGN_IN` | popup → background | `email`, `password` | `{ success, data?: { signedIn, email }, error? }` |
| `SIGN_OUT`, `GET_SIGN_IN_STATE` | popup → background | - | the same |
| `FORCE_SCRAPE` | background → content | - | `{ tasks, source, sessionProblem?, scrapeDiagnostics? }` or `{ error }` |
| `AUTH_STATE_CHANGED` | background → popup | `state` | - |

- The background checks every message with `validate()` first. A malformed one (unknown type, `payload` that isn't a list, ...) gets `{ success: false, error: "Invalid message: ..." }` and is logged; a broken `SCRAPED_DATA` still frees its sync lock.
- Async answers keep the channel open (`return true`) and always answer, also on errors.
- A message that can't be delivered (worker restarting, page not refreshed after an update) is logged, and in the popup shown as a readable error, never swallowed.

Tests: `tests/messages.test.js` (the message types, `validate()`, how the background answers malformed and valid messages, `content.js` answering Sync Now when reading the page fails) and `tests/popup.test.js` (a Sync Now message that never reaches the background is shown).

## Service worker lifecycle (US 2.2.1, AB#474)

Chrome stops the background worker when it is idle and starts it again for the next event. So:

- Every listener is registered at the top level of `background.js`, on every start: `runtime.onInstalled`, `runtime.onStartup`, `runtime.onMessage`, `cookies.onChanged`, `alarms.onAlarm` (the offline queue, US 2.2.4), and `webNavigation.onCompleted` (Moodle pages and Microsoft's sign-in page only, top frame: checks the Moodle login again so the popup is right even if the worker was asleep).
- No state that matters lives in variables between events (only the 30-second limit of AB#595). The sync status, last sync time, token, Moodle login and sync lock are in `chrome.storage.local`, so a restart loses nothing.
- `onInstalled` sets the defaults only on a first install. An extension or Chrome update keeps the student's token and last sync, and only fills in missing keys.
- Every handler catches its own errors, and an unhandled promise rejection is logged, so a failed event never crashes the worker.

Tests: `tests/lifecycle.test.js` (the listeners, install vs. update, and stop/restart cycles with the same storage: a sync in progress, a dead worker's lock, the 15-minute window).

## Detecting Moodle pages (US 2.2.2, AB#475)

The student does nothing: opening a Moodle page is enough to sync. The manifest lists no content scripts; `background.js` runs them with `chrome.scripting` (`moodle_sites.js`):

- **When:** a Moodle page finished loading (`webNavigation.onCompleted`, the page itself and not its frames). Also in Moodle tabs that were already open when the extension was installed or updated, and on Sync Now when the page doesn't have them yet, so no refresh is needed.
- **Where:** only when the address's host is exactly `moodle.jct.ac.il`. Microsoft's sign-in page wakes the worker (AB#595), but nothing runs there. The page is checked again from inside, and the scripts go to exactly the page that was checked, in case the tab moved on meanwhile.
- **Once per page:** the page is claimed first, so two calls at the same moment add the scripts once. `content.js` also refuses to start twice.
- **Another Moodle site:** add its host to `MOODLE_HOSTS` in `moodle_sites.js` and to `host_permissions`. Chrome has no pattern for "any Moodle" (`*://*.moodle.*/*` is not valid). The login check still knows one site (`MOODLE_URL`).

## Offline queue (US 2.2.4, AB#477)

Scraped tasks are saved in `chrome.storage.local` (`syncQueue`) **before** they are sent, so a lost connection, a server that is down or a worker that Chrome stops in the middle loses nothing (`sync_queue.js`). There is one item per assignment (`moodle_id`); a newer copy replaces the older one.

| `status` | Meaning |
|---|---|
| `PENDING` | Waiting to be sent |
| `SYNCED` | The backend has it. Removed at the next change of the queue |
| `FAILED` | The last try failed; `error` says why. Sent again, unless `rejected` is true |

| What happened | What the queue does |
|---|---|
| No connection, timeout, `5xx`, `429` | `FAILED`. A `chrome.alarms` alarm tries again after 1, 2, 4, 8, 16, then every 30 minutes, also when the worker was stopped. Chrome starting, an extension update and the next sync try too |
| `400`, `413`, `422` | The batch is split in two until the bad assignment is alone. Only that one is `FAILED` and `rejected`: it is sent again only if it changes. After 40 refused requests the rest waits for the next try |
| The Task Hub login expired | `PENDING` with no alarm: the queue goes out as soon as the same student signs in again |
| Nobody is signed in to Task Hub | Nothing is saved, as we can't know whose tasks they are. The first sync after signing in reads them from Moodle again |
| The storage is full | The tasks are sent directly, without the queue |

- At most 200 tasks per request (the backend's limit), 1000 tasks in the queue, and 7 days in it.
- A retry saves the sync status and the badge, but never hides a Moodle Logged Out / Session Expired warning.
- **One student's tasks are never sent with another's login:** signing out empties the queue, and so does a different student signing in after a login that expired (the queue's owner is kept encrypted). A request that is being refreshed while someone else signs in is not sent again.
- This is why the manifest asks for the `alarms` permission.

## Sync from the dashboard (US 2.2.5, AB#634)

The dashboard has a **Sync from Moodle** button: the refresh icon in the "Last update from Moodle" badge, with a short answer next to the time (a success goes away after 5 seconds). The dashboard cannot read Moodle itself, so it asks the extension:

- `background.js` runs `messages.js` and `dashboard_bridge.js` on the dashboard's own pages (`config.js`: http://localhost:3000 and http://localhost:5173 in the repository, the site in the downloaded zip), the same way it runs `content.js` on Moodle's: when a page loads, and on tabs that are open when the extension is installed or updated. They are not in the manifest's `content_scripts`.
- The page and the bridge talk with `window.postMessage`, same origin only (`SYNC_NOW` → `SYNC_RESULT`). The bridge sets `data-taskhub-extension="ready"` on `<html>`, so the page knows the extension is there without its id.
- The bridge sends `DASHBOARD_SYNC` to the background, which accepts it only from those two origins. It reads an open Moodle tab; with none open, it opens Moodle in a background tab, reads it and closes it (30 seconds at most). A tab that has just loaded may still be getting its content scripts when it is asked; the background then asks it again every 250 ms, for up to 5 seconds, instead of failing (found in the review of PR 147).
- The answer is `SYNCED` (with how many tasks were read, how many are new and how many changed on Moodle), `NOT_SIGNED_IN` (sign in to the extension first), `MOODLE_LOGIN` (log in to Moodle first) or `BUSY` (another sync is running). Like **Sync Now**, it skips the 15-minute wait but never runs next to another sync.
- This is why the manifest has `http://localhost:3000/*` and `http://localhost:5173/*` in `host_permissions`.

## The server it talks to (AB#666)

`config.js` holds the API's address and the dashboard's. In the repository they are a developer's computer: the API on `localhost:8000`, the dashboard on 3000 (`docker compose up`) or 5173 (`npm run dev`). So **Load unpacked** of this folder works locally, as before.

A student does not load this folder. They download the extension from the site: **`https://<site>/task-hub-extension.zip`**, also linked from the dashboard when the extension is missing ("Sync from Moodle"). The dashboard's Docker image makes that zip at build time with `scripts/package.mjs`, which:

- writes the site's addresses into `config.js` (no second dashboard address);
- sets `host_permissions` to Moodle and the site only (no `localhost`). With the site in `host_permissions`, the extension's calls need no CORS, so the server needs no `EXTENSION_ORIGINS`, and the extension's id does not matter;
- leaves out what Chrome does not load: `tests/`, `scripts/`, `node_modules/`, `package.json`, this README.

So the zip always matches the site it came from: `docker compose up` serves one for `localhost`, the production server one for its own address. To make one by hand, from `extension/`:

```bash
node scripts/package.mjs --api https://<site>/api --dashboard https://<site> --out task-hub-extension.zip
```

**Installing the zip** (for the user guide): unzip it to a folder that stays (not Downloads, which people empty) → Chrome → `chrome://extensions` → **Developer mode** on → **Load unpacked** → that folder. An update is a new zip unzipped over the same folder, then the reload arrow on the extension. The Chrome Web Store copy (AB#666) is made with the same command and the production address.

## Trying it

1. Start the backend (`backend/README.md`).
2. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → this `extension/` folder.
3. Click the extension icon and sign in with your Task Hub email and password (US 2.4.5). Until then nothing is sent and the popup says "לא מחובר/ת ל-Task Hub" (US 2.4.4). To see what is stored: right-click the popup → Inspect → Application → Storage → Extension storage → Local: only `secret:authSession` with `iv` and `data`.
4. Open Moodle, click the extension icon → **Sync Now**. The tasks appear on the dashboard (http://localhost:3000, from `docker compose up` in the root README). **Open Dashboard** and **forgot password** in the popup open the dashboard that is running: port 3000 (Docker), or port 5173 (`npm run dev`) when nothing answers on 3000 (bug AB#641).
5. To see the connection errors (US 2.4.4): stop the backend and click **Sync Now**. The popup says there is no connection to the Task Hub server.
6. To see the session alerts (US 2.4.2): log out of Moodle and open any Moodle page, or click **Sync Now**. The icon gets an orange `!`, and the popup says Logged Out or Session Expired, with a link to the login page. At JCT the tab goes to Microsoft's sign-in, and the `!` appears there (AB#595). Log in again: the warning goes away.
7. To see the offline queue (US 2.2.4): stop the backend and click **Sync Now**, then start the backend again and wait a minute or two. The badge turns to a green `✓` by itself.
8. To sync from the dashboard (US 2.2.5): after reloading the extension, refresh the dashboard tab and click the refresh icon in the "Last update from Moodle" badge. With no Moodle tab open, a Moodle tab opens in the background for a moment and closes again.

After changing a file, click the reload arrow on the extension in `chrome://extensions` and refresh the Moodle tab.

## Tests

Node's built-in test runner, plus `jsdom` for the fallback tests that load saved Moodle pages and for the popup tests. From `extension/`:

```
npm install
npm test
```

`tests/navigation.test.js` covers US 2.2.2: which addresses are Moodle (Microsoft's sign-in pages, misleading addresses), the scripts running once per page (repeated calls, calls at the same moment, a new worker), a tab that moves to Microsoft meanwhile, and the real `background.js` (page loads, frames, open tabs after an install, Sync Now); `tests/sync_queue.test.js` covers US 2.2.4: the queue with fakes (a lost connection, a stopped worker, batches, a refused task, a missing login, a copy replaced while sending, clearing, damaged data) and the real `background.js` (the alarm, a new worker, the status and badge, full storage); `tests/api.test.js` covers `api.js` (US 2.4.4): which addresses count as secure, the `Authorization` header, no request without a valid token, the 15-second timeout, and the message for each failure; `tests/secure_transport.test.js` runs the real `background.js` for US 2.4.4: what a sync sends, the `NO_TOKEN` status and the window given back, a timeout (with mocked timers), the backend down, a 500 and a 401, and no token in the console; `tests/auth.test.js` covers US 2.4.5 with the real `background.js`: signing in and each refusal, the automatic refresh and its failures, signing out, and no password or token saved as text or logged; `tests/selector_fallbacks.test.js` covers US 2.3.4: every element has named fallback strategies, `queryFirst` / `queryAll` (order, `accept`, an invalid selector skipped), new fixtures for Moodle 3.x Classic, a Moodle 4.x university theme and a page no strategy knows, a Moodle 3.x assignment page, the `EMPTY` / `NO_MATCH` / `TRUNCATED` / `ERROR` statuses and the single warning, the node and time limits, a node that throws, the 5 earlier fixtures giving the same tasks, and the background keeping `lastScrapeDiagnostics`; `tests/moodle.test.js` covers the calendar service, the throttle and the session signals of US 2.4.2 (401, a redirect to the login page, the login error codes, a visitor's page and the login page); `tests/session_alerts.test.js` runs the real `background.js` for US 2.4.2: the status and the toolbar badge for each case, nothing sent to the backend, the 15-minute window given back, the warning kept on a page reload and cleared by a new login or a working sync, Sync Now, and the badge after a restart; `tests/sso_session.test.js` covers AB#595: Moodle's answers, a redirect to Microsoft's sign-in, a visitor's cookie, a real login, and no request loops; `tests/messages.test.js` also checks that `content.js` reports a session problem instead of falling back to the page; `tests/session.test.js` covers the login cookie (active, missing, expired, browser-session cookie, and the add/remove/overwrite events, with a fake `chrome`); `tests/popup.test.js` loads the real `popup.html` and `popup.js` with a fake `chrome` and checks the badge and text for every sync status, the last sync time, Sync Now (success and error), the live update when the Moodle login changes, the Logged Out / Session Expired alert with its login link, and Open Dashboard; `tests/date_parser.test.js` covers US 2.3.3: every date format, a missing year across December → January, a missing time, month/day order, both 2026 clock changes, an explicit offset, Today / מחר, impossible and unreadable dates, all with a fixed `now`, and runs the parser in a child Node with `TZ` set to UTC, Asia/Jerusalem and America/Los_Angeles to check the answers are identical; `tests/date_review.test.js` covers what the scan flags (`dateIssues`, unreadable dates not sent, titles never logged), the message check, and `dateReview` in the background (merged, cleared by the calendar service), and `tests/popup.test.js` the popup's list of dates to check; the expected dates in every test are written as UTC instants, so the suite passes in any time zone; `tests/dom_scraper.test.js` runs the fallback on the pages in `tests/fixtures/` (Timeline block, Upcoming events block in Hebrew, an assignment page, empty placeholders, and a month calendar without due times like JCT's dashboard). `node_modules/` is ignored by Git; loading the folder unpacked in Chrome works with or without it.
