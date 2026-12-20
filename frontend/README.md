# Frontend (React dashboard)

The student's dashboard: all upcoming tasks from all synced Moodle courses on one screen (User Story 4.1.1, AB#19). Built with React + Vite.

```
Browser ──sign in──▶ Supabase Auth (session token)
        ──GET /api/tasks (Bearer token)──▶ FastAPI backend ──▶ Supabase (RLS)
```

The dashboard never reads the database directly: it only calls our backend, with the student's token.

## Layout

| Path | What it does |
|---|---|
| `src/App.jsx` | Routes: `/` dashboard (signed-in only), `/login` sign-in, `/signup` create account (signed-out only), `/redact` marking screen (signed-in only) |
| `src/pages/DashboardPage.jsx` | Loads the tasks and shows the loading, error, empty or list state |
| `src/components/TaskCard.jsx` | One task: title (links to Moodle), course, deadline in Israel time, status |
| `src/pages/RedactionPage.jsx` | Marking screen: the student marks what must not be sent to the AI (US 5.2.1, AB#552). See [docs/ui/redaction.md](../docs/ui/redaction.md) |
| `src/components/PageMarker.jsx` | One page with its black marks; drag to add, × to remove |
| `src/components/TextMarker.jsx` | Pasted text; selected parts become `[הוסתר]` |
| `src/redaction/` | `loadPages.js` draws PDF/JPG/PNG pages in the browser (pdf.js), `marks.js` holds the mark rules |
| `src/pages/LoginPage.jsx` | **Placeholder** email/password sign-in until US 1.1.2 (AB#188) |
| `src/pages/SignupPage.jsx` | Create account (US 1.1.5, AB#580): email and password checked in the browser with the server's rules, `POST /api/auth/signup`, then "Confirm your email" with a link back to sign in |
| `src/styles.css`, `src/theme.css` | Layout rules, then the look on top of them: colours, cards, buttons, inputs (Bug AB#616). Both are checked for contrast by `test/accessibility.test.jsx` |
| `src/api.js` | Calls the backend |
| `src/supabase.js` | Supabase client, used only for sign-in |
| `src/config.js` | Settings from the root `.env` |
| `src/test/` | Tests (Vitest + React Testing Library) |

Design notes and the wireframe: [docs/ui/dashboard.md](../docs/ui/dashboard.md).

## Setup

Needs Node.js 20 or newer.

1. Add the dashboard settings to the **root** `.env` (see `.env.example`). Use the same values as `SUPABASE_URL` and `SUPABASE_KEY`:
   ```
   VITE_API_URL=http://localhost:8000
   VITE_SUPABASE_URL=https://<project>.supabase.co
   VITE_SUPABASE_ANON_KEY=<the anon public key>
   ```
   Only `VITE_*` values reach the browser, and they end up in the JavaScript anyone can read. That's fine for the anon key (Row Level Security protects the data), but **never** put the `service_role` key or `GEMINI_API_KEY` in a `VITE_` variable.
2. Install: `npm install` (in `frontend/`).

## Running it

Start the backend first (see `backend/README.md`), then in `frontend/`:

```
npm run dev
```

Open http://localhost:5173 and sign in with a Supabase test user. The backend already allows this origin (`CORS_ORIGINS`).

With Docker, `docker compose up --build` from the repo root builds the app and serves it on http://localhost:3000. The `VITE_*` values are read from the root `.env` at build time, so rebuild after changing them.

## Building

`npm run build` builds into `dist/` and then checks the size budget of the first page load (US 4.1.2): it fails when the JavaScript that `index.html` loads up front is over 125 kB gzipped, or the CSS over 10 kB. A heavy library that only one page needs should be loaded with `lazy(() => import(...))`. See [docs/performance/dashboard_load.md](../docs/performance/dashboard_load.md).

## Tests

```
npm test
```

| Test | Covers |
|---|---|
| `dashboard.test.jsx` | One request, `GET /api/dashboard`, with the token (US 4.1.2). Summary widgets above the list (AC of 4.1.3: the counts that came with the list, dashes without them, Retry refreshes both). Tasks from all courses shown in API order (AC 1), empty state (AC 2), loading, error + Retry, unreachable server, 401 → sign-in page |
| `dashboardCache.test.jsx` | The last list is shown at once and the fresh one replaces it, a failed refresh keeps it and says from when, a saved note is kept in it (US 3.3.3), same student only, removed on sign-out and 401, full storage, the `dashboard-ready` mark (US 4.1.2) |
| `search.test.jsx` | Free-text search (US 4.3.1, AB#27): one search 250 ms after the last key press, × and Escape clear at once, 100-character limit, results replace the sections with the word marked, a Hebrew title found by part of a word, "found in the description", "No tasks found", no request for only special characters, the text URL-encoded, the older request cancelled so its late answer is ignored, error, 401 → sign-in page, no box without tasks |
| `highlight.test.js` | The searched words (same rules as the backend `search_terms`: letters and digits, niqqud removed, at most 8) and marking them: original case kept, every place, inside a Hebrew word, the longer word wins, regular-expression characters as text, task text never turned into HTML; the description snippet (US 4.3.1) |
| `bundleBudget.test.js` | The first-load size budget that `npm run build` checks (US 4.1.2) |
| `config.test.js` | `.env` placeholders count as not set; the Supabase Auth client settings and its sign-in request (US 4.1.2) |
| `summaryWidgets.test.jsx` | Widget counts, 0 vs dash, Overdue highlight, `fetchSummary` request and errors (US 4.1.3) |
| `taskCard.test.jsx` | Card fields, Israel-time deadline, Moodle link, missing course/deadline, done status, Hebrew titles |
| `app.test.jsx` | Signed-out → sign-in page, signed-in → dashboard, `/signup` only when signed out |
| `signup.test.jsx` | Sign-up (US 1.1.5): linked from sign-in, success → confirm-your-email screen, weak password / bad email / passwords that differ caught in the browser, the server's message for a weak password, an existing email and too many attempts, server error and no connection, the browser rules match the server's |
| `redaction.test.jsx` | Marking screen (US 5.2.1): pages and page navigation, a drag draws a black mark, a click does not, × removes a mark, marks per page, Continue flattens the pages and hands over only the flattened images (US 5.2.2), "Preparing pages…" and flattening errors, unsupported files, pasted text → `[הוסתר]`, showing a part again, editing clears marks |
| `flatten.test.js` | Flattening (US 5.2.2): every pixel under a mark becomes opaque black and nothing else changes (AB#561), marks rounded outward at any page size, PNG text/EXIF/time/ICC chunks and trailing bytes dropped (AB#559), neutral names (AB#560), shrinking a page over 10 MB, the 20-page limit |
| `marks.test.js` | Mark rules: rectangles in any drag direction and inside the page, merging text ranges, `[הוסתר]` in Hebrew and English text |

## Not done yet (other stories)

- After flattening, the confirm screen (US 5.2.3, AB#562, `components/ConfirmSend.jsx`) shows exactly the images or text and asks for the responsibility statement; the appeal page uses the same screen. The AI Gateway check (US 5.2.4, AB#567) enforces it again on the server.

- Date sections (US 4.2.1, AB#23). The list already comes sorted by deadline from the backend.
- Real sign-in (US 1.1.2, AB#188). Sign-up (US 1.1.5) and password reset (US 1.1.3) are done.
