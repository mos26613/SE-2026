# CLAUDE.md

Instructions for Claude Code (and any AI assistant) working in this repository. Claude Code reads this
file at the start of every session. People: [CONTRIBUTING.md](CONTRIBUTING.md) has the same rules in full.

## The project

Smart Student Task Hub (SE-2026, team MASHAB): a Chrome extension reads a student's assignments from
Moodle (moodle.jct.ac.il), a FastAPI backend stores them in Supabase, and a React dashboard shows them,
with an AI assistant (Gemini). Live site: https://taskhub-jct.israelcentral.cloudapp.azure.com/

| Folder | What | Tests |
|---|---|---|
| `backend/` | FastAPI, Python 3.12. `app/main.py` has the task routes, `app/routers/` the rest | `cd backend && python -m pytest && flake8` |
| `frontend/` | React 19 + Vite. Hebrew and English (`src/i18n/he.js`) | `cd frontend && npm test && npm run build` |
| `extension/` | Chrome MV3, no build step, no dependencies | `cd extension && npm test` |
| `frontend/e2e/` | Playwright system tests: real browser, real backend in dev mode | `cd frontend && npm run test:e2e` |
| `supabase/` | `migrations/`, `rollbacks/`, `scripts/check_migrations.py` | `python supabase/scripts/check_migrations.py` |

Run the tests of every part you changed before saying a change is done. CI runs all of them, plus a
Docker build, Gitleaks and the migrations on a real Supabase (`.github/workflows/ci.yml`).

## Rules

**Secrets.** Never read, print or commit `.env` (it is in `.gitignore`, and `.claude/settings.json` denies
reading it). Use `.env.example` to see which settings exist. Never put a key in code, a test, a log or a
commit message; tests build fake tokens from parts so Gitleaks does not flag them. The service_role key,
`GEMINI_API_KEY`, the Google client secret and the encryption keys never leave the server.

**Migrations.** A migration on `main` has already run on the team's databases: never edit, move or
delete it (a hook, `.claude/hooks/guard-migrations.mjs`, blocks it). A change is a new file:
- named `<14-digit UTC timestamp>_<snake_case>.sql`, the timestamp **earlier than now** (the CI test adds
  a file with the current time) and later than every migration on main;
- safe to run twice: `create table/index if not exists`, `add column if not exists`,
  `create or replace function`, `drop policy/trigger if exists` before `create`;
- with a rollback, `supabase/rollbacks/<same name>.down.sql`;
- with Row Level Security on every new table: each student reaches only their own rows.
Say in the PR whether it must run before or after the backend is deployed.

**Hebrew UI text** is genderless and plain: "אפשר לנסות שוב", not "נסה/י"; "יש לחבר", not "חבר". Tasks
are "מטלות". Every new English string in the dashboard gets its Hebrew in `frontend/src/i18n/he.js`.

**The dashboard's size budget:** the first page load stays under 125 kB of JS and 10 kB of CSS, gzipped
(`npm run build` fails above it). Load new pages and big libraries lazily.

**Personal data to the AI:** everything sent to Gemini goes through `backend/app/anonymizer.py` first
(names, emails and ID numbers removed). Do not add a call to Gemini that skips it.

## Git and pull requests

- Branch: `<type>/<story-number>-<short-description>`, e.g. `feature/4.4.5-reminder-calendar`. One User
  Story per branch and per PR.
- Commits: Conventional Commits in English, ending with `Related to AB#<work item id>`.
- PRs: fill in `.github/pull_request_template.md`, write `Related to AB#<id>` (never `Closes`), and
  declare the AI assistance. Every line is the author's responsibility: they read and run it.
- Never push, merge, or change Azure DevOps or GitHub without the person asking for it in this session
  (`git push` asks first, see `.claude/settings.json`). Don't rewrite history on a shared branch.
- Comments to teammates in reviews are written in Hebrew. Code, commits and PRs are in English.

## Style

- Comments say why, in plain English, and name the User Story or bug (`US 4.4.5, AB#668`).
- Messages the student sees say what happened and what to do, without stack traces or codes.
- Prefer a small change that fits the code around it over a new abstraction.
- Keep docs next to the code up to date in the same PR (`backend/README.md`, `extension/README.md`,
  `docs/`).
