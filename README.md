# Smart Student Task Hub

> **Status:** 🚧 Sprint 1 in progress. The backend sync API (FastAPI, Gemini filter, Supabase storage) is in [`backend/`](backend/README.md). The Chrome extension and the React dashboard are still to come.

**Smart Student Task Hub** (Azure DevOps project: *Academic Task Manager & AI Assistant*) brings every assignment, quiz and deadline from a student's Moodle courses into one dashboard.

A Chrome extension quietly collects tasks while the student browses Moodle. A FastAPI backend stores them in Supabase. A React dashboard shows them in date order with countdown timers and flags deadlines the lecturer has changed. An AI assistant built on Google Gemini answers questions about the student's tasks, creates reminders, and drafts formal grade appeals. Personal details are removed on the server before anything is sent to the AI.

Developed by the **MASHAB** team as the Software Engineering course project (SE-2026).

## Table of contents

- [The problem](#the-problem)
- [Key features](#key-features)
- [Tech stack](#tech-stack)
- [Architecture at a glance](#architecture-at-a-glance)
- [Project management](#project-management)
- [Repository structure](#repository-structure)
- [Getting started](#getting-started)
- [Development workflow](#development-workflow)
- [Deployment](#deployment)
- [Documentation](#documentation)
- [Team](#team)
- [License](#license)

## The problem

Students juggle many courses whose assignments are spread across several Moodle sites. Lecturers move deadlines or post announcements without any central notification. Moodle has no single date-ordered view and no countdowns. The result is missed deadlines and unnecessary stress.

## Key features

| Area | What it does |
|---|---|
| **Automatic Moodle sync** | A Chrome extension (Manifest V3) reads assignments from Moodle pages in the background, using the student's own logged-in session. No Moodle password is ever sent to or stored on our server. |
| **Unified dashboard** | All tasks from every course in date order, with live countdown timers, summary widgets (due today / this week / overdue), search, course filters and a semester calendar view. Loads in under 3 seconds. |
| **"Recently Modified" alerts** | When a lecturer changes or postpones a deadline, the task gets a red badge until the student has seen it. |
| **AI assistant** | A chat that answers questions about the student's real tasks and creates reminders from free text such as *"Add a quiz for Thursday at 20:00"* (using Gemini function calling). |
| **AI Appeal Assistant** | Turns the grader's comments and the student's answer into a formal appeal letter in under 5 seconds, ready to edit and copy. |
| **Google Calendar export** | Export one deadline or all upcoming deadlines to Google Calendar, kept in sync when Moodle changes. |
| **Privacy by design** | Strict data separation between users (row-level security), and removal of names, ID numbers and emails before any request to the AI. |

**Scope:** the system only **reads** from Moodle. It never submits assignments or changes grades.

## Tech stack

| Layer | Technology |
|---|---|
| Data collection | Chrome Extension, Manifest V3 (service worker plus content scripts that read Moodle pages) |
| Frontend | React |
| Backend | Python, FastAPI |
| Database and auth | Supabase: PostgreSQL with row-level security, Supabase Auth with JWT |
| AI | Google AI Studio / Gemini API (system instructions, function calling) |
| Integrations | Google Calendar API |
| Infrastructure | Docker / Docker Compose, GitHub Actions for CI/CD |
| Testing | Pytest, Playwright / Selenium |

The reasons for these choices are in [ADR 0002](docs/adr/0002-technology-stack.md).

## Architecture at a glance

```mermaid
flowchart LR
    Moodle[(Moodle portal)] -- "page data, read passively" --> Ext[Chrome extension]
    Ext -- "REST over HTTPS + JWT" --> API[FastAPI backend<br/>in Docker]
    UI[React dashboard] -- "REST over HTTPS + JWT" --> API
    API -- "SQL with row-level security" --> DB[(Supabase<br/>PostgreSQL + Auth)]
    API -- "anonymized prompts" --> AI[Google Gemini API]
    API -- "OAuth2 event export" --> Cal[Google Calendar API]
```

The full description is in [docs/architecture.md](docs/architecture.md).

## Project management

Planning and tracking happen in **Azure DevOps** (organization `mogrossm`), using the **Agile** process template and working in Scrum-style sprints. GitHub holds the source code and the documentation.

- **Backlog:** 5 epics, 20 features, 80 user stories and their tasks, organized by the five subsystems below.
- **Sprints:** implementation is planned as three one-week sprints. Dates will be set when implementation starts.
- **Wiki:** the Project Initiation Document, the context diagram, user scenarios and the AI Studio prototype live in the Azure DevOps wiki.
- **Linking:** put `AB#<id>` in a commit message or pull request description to link it to an Azure Boards work item, for example `AB#183`. This needs the [Azure Boards app for GitHub](https://learn.microsoft.com/azure/devops/boards/github/).

| Epic | Subsystem | Lead |
|---|---|---|
| [Epic 1](https://dev.azure.com/mogrossm/_workitems/edit/464) | Infrastructure, Database & Authentication | Elkana Drin |
| [Epic 2](https://dev.azure.com/mogrossm/_workitems/edit/8) | Moodle Scraping & Extension Core | Shoham Kaminetzky |
| [Epic 3](https://dev.azure.com/mogrossm/_workitems/edit/9) | Backend Sync & Moodle Integration | Benaya Birnbaum |
| [Epic 4](https://dev.azure.com/mogrossm/_workitems/edit/10) | User Interface, Dashboard & Time Management | Moshe Grossman (with Shoham Kaminetzky) |
| [Epic 5](https://dev.azure.com/mogrossm/_workitems/edit/6) | AI Layer & Academic Automation | Moshe Grossman |

Prototype: [academic-task-manager.ai.studio](https://academic-task-manager.ai.studio/)

## Repository structure

Current:

```
.
├── .github/                # Issue and PR templates, code owners
├── backend/                # FastAPI server (Docker): sync logic, AI gateway
│   ├── app/                # Endpoints, models, Gemini filter, Supabase access
│   ├── tests/              # Pytest API tests
│   ├── Dockerfile
│   ├── README.md           # How the backend works and how to run it
│   ├── requirements.txt    # What the API needs to run (the image installs only this)
│   └── requirements-dev.txt  # Plus the test tools
├── frontend/               # Dashboard (placeholder Node server; React comes in Epic 4)
│   ├── Dockerfile
│   ├── package.json
│   └── server.js
├── docs/                   # Project documentation
│   ├── adr/                # Architecture Decision Records
│   ├── architecture.md     # System overview
│   └── requirements.md     # Functional and non-functional requirements
├── .env.example            # Template for local environment variables
├── docker-compose.yml      # Local development environment
├── .editorconfig
├── .gitattributes
├── .gitignore
├── CODE_OF_CONDUCT.md
├── CONTRIBUTING.md         # How to contribute (branches, commits, PRs)
├── SECURITY.md
└── README.md
```

The system (end-to-end) tests are in Playwright, in `frontend/e2e/`, and run with `npm run test:e2e` from `frontend/`. See [docs/testing/system-tests.md](docs/testing/system-tests.md).

Planned folders, to be added as each subsystem starts:

| Folder | Contents | Epic |
|---|---|---|
| `extension/` | Chrome extension (Manifest V3) | 2 |
| `supabase/` | Database migrations and row-level security policies | 1 |

## Getting started

### Prerequisites

- Git
- Docker Desktop (includes Docker Compose)
- Google Chrome, for loading the extension (once it exists)

### Run locally

```bash
git clone https://github.com/mos26613/SE-2026.git
cd SE-2026
cp .env.example .env        # then fill in your own Supabase values; never commit .env
docker compose up --build
```

| Service | URL |
|---|---|
| Backend API | http://localhost:8000 |
| API documentation (Swagger) | http://localhost:8000/docs |
| Frontend | http://localhost:3000 |

The first build takes a few minutes. The frontend starts only after the backend answers on `/health`, so give it a few seconds. Without a filled-in `.env` the backend runs in **dev mode** (data kept in memory, no login needed), which is enough to try the API from `/docs`.

The backend reloads automatically when you edit files in `backend/`. The frontend is built into static files, so after you change the code in `frontend/` or a `VITE_*` value in `.env`, run `docker compose up --build` again.

#### Docker commands

| What you want | Command |
|---|---|
| Start everything (rebuild if the code or `.env` changed) | `docker compose up --build` |
| Start in the background | `docker compose up --build -d` |
| See the backend log | `docker compose logs -f backend` |
| Run the backend tests inside the container | `docker compose exec backend pytest` |
| Is everything healthy? | `docker compose ps` (the backend shows `healthy`) |
| Stop everything | `docker compose down` |

The ports are open only on this computer (`127.0.0.1`), not to others on the same network, and the dashboard is served with security headers (Bug AB#642, see `docs/security/web-headers.md`).

If a port is already in use (8000 or 3000), stop the other program first. An old container from a previous version of the project can hold port 8000: check with `docker ps`, then `docker compose down`.

### Secrets and environment variables

All settings and secrets live in one file at the repository root: `.env`. It is listed in `.gitignore`, so it is never committed, and every team member keeps their own copy. `.env.example` is the template without secret values; copy it and fill it in.

| Variable | What it is | Secret? |
|---|---|---|
| `SUPABASE_URL` | Address of the Supabase project | No |
| `SUPABASE_KEY` | The **anon/public** key (never `service_role`) | Yes |
| `GEMINI_API_KEY` | Google AI key. Empty = run without the AI step | Yes |
| `GEMINI_MODEL`, `GEMINI_THINKING_LEVEL`, `GEMINI_TIMEOUT_SECONDS`, `GEMINI_MAX_ATTEMPTS`, `GEMINI_TOTAL_SECONDS` | Gemini behavior. A call times out after `GEMINI_TIMEOUT_SECONDS` (20); timeouts and busy answers are retried up to `GEMINI_MAX_ATTEMPTS` calls (3) while another fits in `GEMINI_TOTAL_SECONDS` (45). Keep the timeout under half the total (minus the backoff), or a timed-out call is never retried | No |
| `SYNC_AI_SECONDS` | How long a sync waits for the AI (20, at most 25). Tasks without an answer by then are saved without AI fields, and the next sync asks again | No |
| `CORS_ORIGINS` | Browser addresses allowed to call the API. Exact addresses only, no wildcards (US 1.3.3) | No |
| `API_RATE_LIMIT_PER_MINUTE` | Requests per minute from one IP address, to the whole API (US 1.3.3). Default 100 | No |
| `PROMPT_VERSIONS` | Use another version of an AI prompt, e.g. `chat:v2` (see `docs/prompts.md`). Empty = the active versions | No |
| `EXTENSION_ORIGINS` | Chrome extension IDs allowed to call the API (US 2.4.4). Empty in dev mode = any extension, empty in production = none | No |
| `ENFORCE_HTTPS`, `HSTS_MAX_AGE_SECONDS` | HTTPS only, with HSTS, for production behind a TLS proxy (US 2.4.4) | No |
| `FRONTEND_URL` | Dashboard address the verification and password reset emails link back to (the reset link opens `FRONTEND_URL/reset-password`). `http://localhost:3000` with docker compose (also its default there). Also add it in Supabase, Authentication, URL Configuration, Redirect URLs. Empty: the emails link to the Supabase Site URL and the reset cannot finish | Yes, outside dev mode |
| `PORT`, `ENVIRONMENT` | Server settings | No |

The backend reads them with `pydantic-settings` (`backend/app/config.py`), so the code contains no key. In GitHub Actions, secrets come from GitHub Secrets, not from files.

**Secret scanning.** Install the commit hook once, on your computer:

```bash
pip install pre-commit
pre-commit install
```

From then on, `git commit` is stopped if a file contains something that looks like a key or a password (the tool is [gitleaks](https://github.com/gitleaks/gitleaks); settings in `.gitleaks.toml`). To check all files now: `pre-commit run --all-files`. To scan the whole Git history (every commit and branch), with Docker running:

```bash
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest git /repo
```

If a real secret was ever committed, deleting it in a new commit is not enough: it stays in the history. Create a new key in the provider's dashboard (Supabase or Google), put it in `.env`, and tell the team lead.

## Development workflow

In short: pick a work item in Azure Boards, branch from `main`, make small focused commits that reference `AB#<id>`, open a pull request, get a review, merge. The full rules are in [CONTRIBUTING.md](CONTRIBUTING.md).

Every push and pull request runs GitHub Actions CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)), which checks backend linting (`flake8`), runs backend/frontend/extension tests, scans for secrets, and validates Docker image builds.

## Deployment

The live site (https://taskhub-jct.israelcentral.cloudapp.azure.com/) runs on one Azure VM with Docker: Caddy serves https and sends `/api/*` to the backend and everything else to the dashboard. The full guide, with every setting: [docs/infrastructure/production.md](docs/infrastructure/production.md). Why it is built this way: [ADR 0005](docs/adr/0005-hosting-on-an-azure-vm.md).

All commands run on the server, in the repository's folder. The settings are in `.env` there, never in Git.

| What | Command |
|---|---|
| Update to the latest `main` | `git pull`, then `docker compose -f compose.prod.yaml up -d --build` |
| Go back to an earlier release | `git checkout <tag>` (e.g. `v0.3.0`), then `docker compose -f compose.prod.yaml up -d --build` |
| Is everything running? | `docker compose -f compose.prod.yaml ps` |
| Backend log | `docker compose -f compose.prod.yaml logs -f backend` |
| https / certificate log | `docker compose -f compose.prod.yaml logs caddy` |
| Stop | `docker compose -f compose.prod.yaml down` (never with `-v`: it deletes the certificate) |

> ⚠️ **Going back to an earlier tag:** the database is not rolled back with the code. If migrations were added to `supabase/migrations` after that tag, the database may no longer fit the old version. Check `git diff --stat <tag> HEAD -- supabase/migrations` first.

**After every update** open `https://<site>/health`: it must say `"mode": "supabase"` and `"ai": "on"`. `"dev (in-memory)"` means `.env` still has the placeholder `SUPABASE_URL`, and nothing is saved.

**The extension for students** is built into the site at `/task-hub-extension.zip`, with the site's address inside. It is rebuilt with every `--build`, so after a change in `extension/` students download it again.

## Documentation

| Document | Purpose |
|---|---|
| [docs/requirements.md](docs/requirements.md) | What the system must do: features, user scenarios, NFRs |
| [docs/architecture.md](docs/architecture.md) | How the system is structured: components, data, security |
| [docs/adr/](docs/adr/) | Why key technical decisions were made |

## Team

**MASHAB Systems**

| Name | Role |
|---|---|
| Elkana Drin | Team Lead & Architecture: Supabase Auth, row-level security, DevOps |
| Benaya Birnbaum | Backend & Database Lead: FastAPI, sync algorithms, caching |
| Moshe Grossman | AI Integration & Frontend Lead: Gemini API, PII anonymization, function calling, Appeal Assistant; lead for the React dashboard |
| Shoham Kaminetzky | Chrome Extension Lead: Manifest V3 extension, background sync, Moodle page scraping, session/cookie handling; supports the React dashboard |

## License

_TODO: The team still has to choose a license (for example MIT) and add a `LICENSE` file. Until then, all rights are reserved by the authors._
