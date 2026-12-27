# Dashboard load time

User Story 4.1.2 (AB#20): the dashboard loads in under 3 seconds, so a student can check their tasks between
classes. Acceptance criterion: the measured load time is under 3 seconds on a standard connection.
Tasks AB#111 to AB#114.

**Load time** here is the time from opening the page until the student sees their task list. The dashboard
marks that moment with `performance.mark('dashboard-ready')`
(read it in the browser console with `performance.getEntriesByName('dashboard-ready')`).

## What a load costs

To show the tasks, the browser has to:

1. Download `index.html` and the JavaScript and CSS it loads.
2. Run React and check the saved Supabase session. This is read from localStorage, with no network call.
3. Ask the backend for the tasks. This is a cross-origin request with the login token, so the browser first
   sends a CORS preflight (`OPTIONS`). The backend checks the token locally (US 1.1.4) and reads Supabase.
4. Draw the cards.

## Measured before the change (`main`, 8ab9f08)

The measurement used `vite preview` of the production build, the backend in dev mode on the same machine,
**200 tasks**, and the built-in browser with no throttling:

| | Before |
|---|---|
| Tasks on screen (`dashboard-ready`) | 180 ms |
| JavaScript before anything shows | one file, 511.6 kB (148.8 kB gzipped) |
| Requests to the API | 2: `GET /api/tasks` and `GET /api/tasks/summary`. Both read the **same tasks**, so there were two Supabase queries |
| Size of the task list | 91 KB of JSON, **not compressed** |

On a local machine, network time is almost zero. The time that matters is on a slow phone connection, so we
estimate it with **"Slow 4G"**, the profile Lighthouse uses for mobile: 150 ms round trip, 1.6 Mbit/s
(200 kB/s) download, and a 4× slower CPU.

| Step | Before |
|---|---|
| Connect to the site (DNS, TCP, TLS: 3 round trips), `index.html` (1), the files (1) | 750 ms |
| Download 152 kB of JS and CSS | 760 ms |
| Start the app (measured 46 ms × 4 CPU) | 184 ms |
| Connect to the API host (3 round trips), preflight (1), request (1) | 750 ms |
| Supabase query (assumed) and 91 KB of JSON | 150 + 455 ms |
| Draw 200 cards (measured 40 ms × 4) | 160 ms |
| **Total** | **≈ 3.2 s: over the limit** |

## What changed

| Task | Change | Where |
|---|---|---|
| AB#111 | **`GET /api/dashboard`**: the list and the widget counts in one request, from one Supabase query. `GET /api/tasks` and `/summary` stay for the calendar, the appeal page and other clients | `backend/app/main.py`, `summary.py` (`DashboardData`) |
| AB#111 | **Responses are gzipped** when they are over 1 KB and the client accepts gzip. The 200-task answer drops from 91 KB to 2.5 KB with the test data; real descriptions vary more, so expect roughly 5× smaller | `GZipMiddleware` in `main.py` |
| AB#111 | **The CORS preflight is cached for 2 hours** (`max_age=7200`, Chrome's own limit) instead of 10 minutes, so opening the dashboard again skips that round trip | `CORSMiddleware` in `main.py` |
| AB#112 | **The last list is shown at once.** The dashboard keeps the last tasks it showed in `sessionStorage` and shows them right away with "Updating your tasks…", while the fresh list loads. If the refresh fails, the saved tasks stay on screen with the error, the time they are from, and a Retry button. The saved list is used only for the same student (the `sub` of the token), only for 12 hours and only in this tab, and it is removed on sign-out and on a 401. No new library: a small module instead of React Query, which would add about 13 kB to the first load | `frontend/src/tasks/dashboardCache.js`, `DashboardPage.jsx` |
| AB#113 | **Only Supabase Auth is in the browser.** The app uses only `supabase.auth`, but `@supabase/supabase-js` also brings the database, storage, realtime and functions clients. `src/supabase.js` now builds the same auth client from `@supabase/auth-js` (the package supabase-js itself uses, same version) with the same settings and the same localStorage key, so signed-in students stay signed in. A one-off comparison showed the same requests, headers and body for sign-in and sign-out, and the same saved session. This saves 32 kB gzipped | `frontend/src/supabase.js`, `package.json` |
| AB#113 | **Pages that are not on the way to the dashboard load when opened:** hiding personal information, forgot password and reset password. The calendar and the appeal page already did | `frontend/src/App.jsx` |
| AB#113 | **The libraries are in their own file** (`vendor-*.js`: React, the router, Supabase Auth). After a deploy of our code the browser keeps them cached and downloads only the small app file again | `frontend/vite.config.js` |
| AB#113 | **`<link rel="preconnect">` to the API** in `index.html` (from `VITE_API_URL`). The connection to the backend is opened while the JavaScript downloads, not after it | `preconnectToApi` in `vite.config.js` |
| AB#113 | **nginx compresses the app.** The Docker image served the JS and CSS uncompressed, because nginx's default has `gzip off`: 380 kB instead of 115 kB on the first load, about 1.3 s more on Slow 4G. Now gzip is on, and `index.html` is `no-cache`, so a new deploy is picked up while the hashed files under `/assets/` stay cached for a year | `frontend/nginx.conf` |
| AB#114 | **Size budget in the build:** `npm run build` fails if the first load is over 125 kB of JS or 10 kB of CSS, gzipped. In CI this runs with the existing `npm run build` step | `frontend/scripts/check-bundle-size.mjs`, `bundleBudget.js` |

## Measured after

Same setup: 200 tasks, `vite preview`, backend in dev mode.

| | Before | After |
|---|---|---|
| Tasks on screen, first visit in the tab | 180 ms | **162 ms** |
| Tasks on screen, next visits (saved list) | 180 ms | **84 ms**, before the API has even answered |
| JavaScript before anything shows (gzipped) | 148.8 kB | **112.3 kB** (vendor 104.2 + app 7.7 + 0.4) |
| Requests to the API, Supabase queries | 2, 2 | **1, 1** |
| Task list on the network | 91 KB | **2.5 KB** gzipped (test data) |

On **Slow 4G**, first visit:

| Step | After |
|---|---|
| Connect, `index.html`, the files | 750 ms |
| Download 115 kB of JS and CSS. Meanwhile, the preconnect opens the API connection | 580 ms |
| Start the app (46 ms × 4) | 184 ms |
| Preflight (1 round trip) and request (1). No new connection | 300 ms |
| Supabase query (assumed) and the list (≈ 18 KB, with 5× compression for real data) | 150 + 90 ms |
| Draw 200 cards (48 ms × 4) | 192 ms |
| **Total** | **≈ 2.2 s: under the limit** |

Next visits in the same tab show the saved list after about 1.5 s (the page and the app start). Within 2 hours
they also skip the preflight. After a deploy, only the app file (7.7 kB) is downloaded again.

The Supabase query time (150 ms) is an assumption. It was not measured against the real project, because
sign-in is not configured on the development machine. The indexes for this query are in
[indexing.md](indexing.md).

## Measuring it yourself (Lighthouse)

1. Build and serve: `npm run build`, then `npm run preview` in `frontend/`, with the backend running.
2. Sign in, open the dashboard, open Chrome DevTools → **Lighthouse**, and choose Mode *Navigation* and
   Device *Mobile*. Mobile uses Slow 4G by default.
3. Look at *Largest Contentful Paint*, which is the task list, and check that it is under 3 s.
4. Or, in the console after a load:
   `performance.getEntriesByName('dashboard-ready')[0].startTime`.
   For a first visit, clear the tab's saved list first with `sessionStorage.removeItem('taskhub.dashboard')`.

## How it is checked

- **Backend** (`backend/tests/test_dashboard_load.py`) checks that `/api/dashboard`:
  - returns the same list and counts as the two old endpoints
  - reads the database **once** (the old way read it twice)
  - leaves out filtered tasks
  - answers 502 when the database fails
  - gzips the 200-task answer, and leaves small answers and clients without gzip alone
  - allows the CORS preflight, which is cached for 2 hours
  - answers within 250 ms on average for 200 tasks (server part only)
- **Frontend:**
  - `dashboardCache.test.jsx`: the saved list appears at once and the fresh one replaces it; a failed
    refresh keeps it and says from when it is; it is used only for the same student and is removed on
    sign-out and on a 401; storage that is full or blocked; the `dashboard-ready` mark.
  - `dashboard.test.jsx`: one request with the token.
  - `app.test.jsx`: the lazily loaded pages still open.
  - `config.test.js`: the auth client settings, and the same sign-in request as before.
  - `bundleBudget.test.js`: the budget script itself.
- **Build:** the size budget runs with every `npm run build`.

## If it gets slow again

- **The budget fails:** a big library was probably imported on the dashboard or login page. Load it with
  `lazy(() => import(...))`, like `AssistantText` (KaTeX) and the PDF reader.
- **The CSS budget fails:** styles for a page that loads later are probably in `styles.css` or `theme.css`, which
  load with the first page. Put them in `frontend/src/lazyPages.css` (or in a CSS file of their own, imported by
  the lazily loaded component, like `SyncNowButton.css`). In December 2026 the first page was at 9.95 of 10 kB;
  moving the rules of the calendar, Google Calendar, export, appeal, hiding details, sign-up, trash and the
  assistant's answers to `lazyPages.css` brought it to 7.7 kB (AB#634). Keep the order of the rules there: the
  file has them in their old order, and a copy of a shared global rule where it named those pages' classes, so
  no rule wins over one that used to win over it. Check the pages by eye after a move, in both languages.
- **The API part is slow:** check the query plan ([indexing.md](indexing.md)), and whether the
  `/api/dashboard` answer is still gzipped (`Content-Encoding: gzip` in the Network tab).
