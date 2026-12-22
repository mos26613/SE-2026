# System tests (Sprint 4)

System-level tests written in [Playwright](https://playwright.dev): a real Chromium browser uses the
real dashboard (React + Vite), which calls the real FastAPI backend. Every test case has a Test Case
work item in Azure DevOps (steps, expected result of each step, pre/post-conditions and test data in
its Summary tab), linked to the User Story it tests, and one code file here.

## Run all the system tests

One command runs every test; Playwright starts the backend and the dashboard itself and stops them
at the end. From the project folder (where you cloned the repository):

```
cd frontend
npm ci
npx playwright install chromium
npm run test:e2e
npm run test:e2e:report
```

`test:e2e:report` opens the HTML report: each test with its steps, the time of each, and a screenshot
of the last screen. The same run also writes `frontend/test-results/system-tests.xml` (JUnit), which
Azure DevOps can import. In CI, the **System Tests (Playwright)** job runs on every pull request and
keeps the report as the `system-tests-report` artifact for 30 days.

The backend is started with `backend\venv` if it exists (set `E2E_PYTHON` to use another Python).
Ports 8765 (API) and 5199 (dashboard) must be free.

## Where the tests run: Vite, not Docker Compose

The system tests run against the dashboard's **Vite dev server** and the backend started with
**uvicorn**, both started by Playwright on ports 5199 and 8765. They do **not** use `docker compose up`
(nginx on port 3000, the production images). So:

- `npm run test:e2e` needs Python with the backend's requirements and Node, not Docker.
- The Docker images are checked separately, by the CI job **Docker Build & Compose Validation**
  (image size, contents, and that `/health` answers). Running the system tests against the Docker
  stack is not set up.

## What is real and what stands in

| Part | In the test run |
|---|---|
| Browser, dashboard, all its code | Real (Chromium + Vite dev server) |
| Backend API, search, quick questions, sync | Real (`uvicorn app.main:app`) |
| Database | The backend's own in-memory store (dev mode, no `SUPABASE_URL`): empty at the start of every run |
| Test data | Sent through the real sync endpoint `POST /api/tasks/sync`, as the Chrome extension does (`frontend/e2e/global-setup.js`, `frontend/e2e/test-data.js`). Deadlines are relative to the run time |
| AI (Gemini) | Off (no `GEMINI_API_KEY`). The quick-questions test relies on this to show they need no AI |
| Supabase Auth | Answered by the test (`frontend/e2e/auth.js`): the real login page is used, but the browser's sign-in, sign-out and reset-link session calls do not reach Supabase |
| Sign-up and forgot password | Real backend endpoints (`/api/auth/signup`, `/api/auth/reset-password-request`, `/api/auth/reset-password-confirm`), in dev mode: accounts kept in memory, no email is sent. The browser never calls Supabase's `/signup` or `/recover` |
| The reset email | Dev mode sends no email. It keeps the reset token, and `GET /api/auth/dev/reset-link?email=` (dev mode only, 404 otherwise) gives the test the token the email would carry: `resetLinkFor()` in `e2e/auth.js`, then `openPasswordResetLink(page, email, token)` |
| Sign-in of a student registered through the backend | The fake sign-in asks the real backend (`POST /api/auth/login`, dev mode) for any address that is not one of its own accounts, so after a reset the old password is refused and the new one works |
| The Chrome extension (popup test) | Real: the extension is loaded into Chromium (`channel: 'chromium'`, since the headless shell cannot load extensions) and its background worker signs in with the real backend. The test loads a copy whose built-in addresses (API `localhost:8000`, dashboard `localhost:5173`) point at this run's ports; nothing else changes |
| Rate limits on sign-up and sign-in | Raised for the run (`SIGNUP_RATE_LIMIT_IP_PER_MINUTE`, `LOGIN_RATE_LIMIT_IP_PER_MINUTE` in `playwright.config.js`): every test signs up and signs in from the same address, and the real limits (3 sign-ups and 5 sign-ins a minute) would refuse the 4th sign-up of a run. The limits themselves are tested in `backend/tests/test_rate_limit.py` |

The real keys in the root `.env` are never used: the test run overrides them with empty values.

## Test cases

| Test Case | User Story | Code |
|---|---|---|
| AB#599 TC 4.3.1: Free-text search finds tasks while typing, with partial words | AB#27 US 4.3.1 Free-text task search | `frontend/e2e/free-search.e2e.js` |
| AB#600 TC 5.3.5: Quick questions in the chat answer from the synced tasks without AI | AB#572 US 5.3.5 Quick questions in the chat without AI | `frontend/e2e/quick-questions.e2e.js` |
| AB#609 TC 3.4.2: Export the upcoming deadlines as an ICS calendar file and as a CSV file | AB#434 US 3.4.2 Bulk export of upcoming deadlines | `frontend/e2e/export-deadlines.e2e.js` |
| AB#610 TC 4.2.2 + 4.3.2: Filter the dashboard by deadline range and by course, alone and together | AB#24 US 4.2.2 Filter tasks by deadline range, AB#28 US 4.3.2 Filter tasks by course | `frontend/e2e/filters.e2e.js` |
| AB#611 TC 3.3.3: A note on a task is saved, kept when Moodle changes the deadline, and can be cleared | AB#418 US 3.3.3 Conflict resolution between local edits and Moodle updates | `frontend/e2e/task-notes.e2e.js` |
| AB#612 TC 1.1.3: A student who forgot the password resets it with the emailed link and signs in | AB#189 US 1.1.3 Password reset | `frontend/e2e/password-reset.e2e.js` |
| AB#613 TC 4.1.1: The dashboard shows every task in deadline order, with widgets, countdowns and urgency | AB#19 US 4.1.1, AB#21 US 4.1.3, AB#23 US 4.2.1, AB#25 US 4.2.3, AB#26 US 4.2.4 | `frontend/e2e/dashboard-view.e2e.js` |
| AB#614 TC 2.4.5: A student signs in to Task Hub from the extension popup, stays signed in, and signs out | AB#590 US 2.4.5 Sign in from the extension popup | `frontend/e2e/extension-popup-signin.e2e.js` |
| AB#629 TC 1.1.1: A new student creates an account step by step and signs in with it | AB#183 US 1.1.1 Student registration, AB#580 US 1.1.5 Sign-up page | `frontend/e2e/signup.e2e.js` |
| AB#630 TC 1.1.2: A student signs in, stays signed in, signs out, and the dashboard is closed again | AB#188 US 1.1.2 Student sign-in | `frontend/e2e/signin-signout.e2e.js` |

Each `test.step()` in a file is one step of its Test Case, with the same number.

## Adding a test case

1. Create the Test Case in Azure DevOps (Sprint 4, tag `System Test`), link it to its User Story
   ("Tests"), and fill in the steps and the Summary tab.
2. Add `frontend/e2e/<name>.e2e.js` (the `.e2e.js` ending keeps it out of Vitest). From `e2e/auth.js`:
   `signIn(page)` signs in the test student; after a test signs up a new student through the sign-up
   page, `addAccount(email, password)` lets that student sign in; `openPasswordResetLink(page)` opens the
   reset page the way the email link does. Add any data you need to `e2e/test-data.js`. Remember that every test sees
   all the test data, so a new task can change another test's counts.
3. Add a row to the table above.
