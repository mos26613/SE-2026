# Smart Student Task Hub

> **Status:** the backend ([`backend/`](backend/README.md)), the React dashboard ([`frontend/`](frontend/)) and the Chrome extension ([`extension/`](extension/README.md)) all work. To run the project on your own computer, follow [Installation](#installation).

> **Want to just use the app?** Visit the deployed site at https://taskhub-jct.israelcentral.cloudapp.azure.com/ and read the User Guide *(the link will be added soon)*. The [Installation](#installation) steps below are for developers and testers who run the app on their own computer.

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
- [Installation](#installation)
- [Development setup](#development-setup)
- [Running the tests](#running-the-tests)
- [Development workflow](#development-workflow)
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

## Installation

<a id="getting-started"></a>

These steps take you from an empty computer to the running app and the Chrome extension, with your own (free) database. You need no programming tools: everything runs inside Docker. Plan for about 30 minutes, most of it the first build and the database setup.

| Step | What you do |
|---|---|
| [1. Install the tools](#1-install-the-tools) | Docker Desktop, Git and Chrome |
| [2. Download the code](#2-download-the-code) | `git clone` |
| [3. Create a Supabase project](#3-create-a-supabase-project) | The database and the sign-in, in your own free project |
| [4. Create the `.env` file](#4-create-the-env-file) | Your settings and keys, which never go into Git |
| [5. Start the app](#5-start-the-app) | `docker compose up`, then open http://localhost:3000 |
| [6. Load the Chrome extension](#6-load-the-chrome-extension) | The extension that reads Moodle |
| [7. Optional: AI and Google Calendar](#7-optional-ai-and-google-calendar) | The study assistant, the appeal assistant and calendar export |
| [8. Troubleshooting](#8-troubleshooting) | Common problems and how to fix them |

### 1. Install the tools

| Tool | Why | Download |
|---|---|---|
| **Docker Desktop** | Runs the backend and the dashboard. Includes Docker Compose | https://www.docker.com/products/docker-desktop/ |
| **Git** | Downloads the code | https://git-scm.com/downloads |
| **Google Chrome** | Runs the extension | https://www.google.com/chrome/ |

After installing Docker Desktop, open it once and wait until it says **Engine running**. On Windows it may ask to install WSL 2 and restart the computer: say yes.

### 2. Download the code

Open a terminal (on Windows: **PowerShell**, or **Git Bash** that comes with Git) and run:

```bash
git clone https://github.com/mos26613/SE-2026.git
cd SE-2026
```

All the commands below are run from this `SE-2026` folder.

### 3. Create a Supabase project

Supabase holds the database (your tasks, notes and settings) and the sign-in. Each person creates a free project of their own. This takes about 10 minutes.

1. **Create the project.** Sign up at https://supabase.com and choose **New project**. Fill in the form:
   - **Project name:** any name.
   - **Database password:** any strong password (keep it; the app itself does not need it).
   - **Region:** **Frankfurt** (Central EU), the closest to Israel. If the field shows **Auto**, choose **Need a specific region?** under it to pick one.
   - **Data access:** leave **Enable Data API** on, and also turn on **Grant API access to new tables automatically**. It is off by default; the team's project has it on, so turning it on makes yours work the same way.

   Choose **Create new project** and wait until the project is ready.

   ![The New project form: organization, project name, database password, region and the Data access options](docs/images/install/supabase-new-project.png)

2. **Create the tables.** Open **SQL Editor** in the project's left menu. Run every file in [`supabase/migrations`](supabase/migrations) **in the order of their names** (they start with a date, so the alphabetical order is the right one), starting with `20261101000000_initial_schema.sql`: open the file, copy all of it, paste it into a new query in the SQL Editor and click **Run**. Wait for **Success** before you go on to the next file. Running a file twice by mistake does no harm. Do not run the files in `supabase/rollbacks` or `supabase/tests`.

   ![The SQL Editor after a successful Run: the query, the Run button and the Results below](docs/images/install/supabase-sql-editor.png)

3. **Copy the address and the key.** The **Project URL** is under **Integrations → Data API** (the **API URL** field; in older dashboards **Project Settings → API**). For the key open **Project Settings → API Keys**. If the page shows **Publishable** and **Secret** keys, choose **View legacy API keys**: the key you need is the one named `anon` `public`. Copy both into a text file for the next step.
   > ⚠️ Use only the **anon / public** key. Never the **service_role** key: it can read every user's data. It never goes in `.env`, in the README or in a screenshot.

   ![Project Settings → API Keys → legacy keys: the anon public key (marked in red, hidden in this picture) and the service_role key, which you never copy](docs/images/install/supabase-api-keys.png)

4. **Allow the links in the emails.** Open **Authentication → URL Configuration**. Under **Redirect URLs** choose **Add URL**, add `http://localhost:3000/**` and save. Without it, the link in the sign-up email and in the password reset email does not open the app.

   ![Authentication → URL Configuration: the Redirect URLs list and the Add URL button](docs/images/install/supabase-redirect-urls.png)

   The picture is from the team's project, whose list has `http://localhost:3000/reset-password`. In your own project add `http://localhost:3000/**`: it covers that page and every other one.

### 4. Create the `.env` file

All settings live in one file, `.env`, at the root of the project. Git ignores it, so your keys stay on your computer.

1. Copy the example file:

   ```bash
   cp .env.example .env
   ```

   (In PowerShell `cp` works too. Or copy the file in the file explorer and name the copy `.env`.)
2. Open `.env` in any text editor (Notepad is fine) and fill in these values. Everything else can stay as it is.

   | Variable | What to put there |
   |---|---|
   | `SUPABASE_URL` | The **Project URL** from step 3, e.g. `https://abcdefgh.supabase.co` |
   | `SUPABASE_KEY` | The **anon / public** key from step 3 |
   | `VITE_SUPABASE_URL` | The same value as `SUPABASE_URL` |
   | `VITE_SUPABASE_ANON_KEY` | The same value as `SUPABASE_KEY` |
   | `DATA_ENCRYPTION_KEYS` | A key you make with the command below. Without it, notes on tasks cannot be saved |
   | `FRONTEND_URL` | `http://localhost:3000` (already there) |

   To make the key for `DATA_ENCRYPTION_KEYS` (Docker Desktop must be running):

   ```bash
   docker run --rm python:3.12-slim python -c "import base64,os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
   ```

   Copy the line it prints (44 characters) after `DATA_ENCRYPTION_KEYS=`. Keep a copy: if you lose it, the notes you saved cannot be read again.

Every other variable is explained in `.env.example` itself and in [Secrets and environment variables](#secrets-and-environment-variables).

> 🔒 Real keys go only in `.env`. Never put them in a file that goes into Git, in a chat, or in a screenshot (blur them).

### 5. Start the app

With Docker Desktop running:

```bash
docker compose up --build
```

The first build takes a few minutes. When the log shows the frontend has started, open **http://localhost:3000**. Choose **Create account**, sign up with your email, click the link in the email Supabase sends you, and sign in.

| Service | Address |
|---|---|
| Dashboard | http://localhost:3000 |
| Backend API | http://localhost:8000 |
| API documentation (Swagger) | http://localhost:8000/docs |

To stop the app, press `Ctrl+C` in that terminal, or run `docker compose down`. Your data stays in Supabase. After you change `.env`, run `docker compose up --build` again: the dashboard reads its settings when it is built.

### 6. Load the Chrome extension

The extension is not installed by Docker: you load it into Chrome yourself, once.

1. In Chrome, open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder inside `SE-2026`.
4. Pin the extension (the puzzle icon in the toolbar) and open it. The first time, it shows what it collects (**לפני שמתחילים: אילו נתונים נאספים**): read it and click **אני מסכים/ה (I agree)**. Until you agree, the extension does not sync. Then sign in with the same email and password as on the dashboard.
5. Open Moodle (https://moodle.jct.ac.il) and sign in as usual. The extension reads your assignments and sends them to the app. You can also click **סנכרן מטלות עכשיו (Sync Now)** in the extension. **פתח לוח בקרה (Dashboard)** opens http://localhost:3000.

![chrome://extensions: Developer mode on (top right), the Load unpacked button (top left) and the loaded Task Hub extension](docs/images/install/chrome-load-unpacked.png)

After you `git pull` a new version, click the reload icon on the extension's card in `chrome://extensions`, then press `F5` on any open Moodle tab.

More about the extension: [extension/README.md](extension/README.md).

### 7. Optional: AI and Google Calendar

The app works without these. Add them when you want to.

- **AI (Gemini).** Without a key, the study assistant's free questions, the AI filtering of Moodle tasks and the appeal assistant do not work; everything else does, including the quick questions in the chat. To turn it on, create a free key at https://aistudio.google.com/app/apikey, put it in `.env` as `GEMINI_API_KEY=...`, and run `docker compose up --build` again. Details: [backend/README.md](backend/README.md#getting-a-gemini-api-key).
- **Google Calendar.** Adding deadlines straight to Google Calendar needs a Google Cloud project: follow [docs/security/google-oauth.md](docs/security/google-oauth.md). Without it, you can still export your deadlines as an ICS or CSV file (Calendar → Export) and import them into any calendar.

### 8. Troubleshooting

| Problem | What to do |
|---|---|
| **Docker is not running**: `failed to connect to the docker API` or `Cannot connect to the Docker daemon` | Open Docker Desktop, wait for **Engine running**, and run the command again |
| **A port is already in use**: `port is already allocated` (3000 or 8000) | Another program, or an old container of this project, uses the port. Run `docker ps` to see the containers and `docker compose down` to stop this project's. Otherwise close the program that uses the port, or restart the computer |
| **The sign-in page says "Sign-in is not configured"** (in Hebrew: "ההתחברות לא מוגדרת") | The `VITE_*` values in `.env` are empty, or the dashboard was built before you filled them in. Fill them in (step 4) and run `docker compose up --build` |
| **The link in the sign-up or reset email does not open the app, or gives an error** | Add `http://localhost:3000/**` to Redirect URLs (step 3.4), check `FRONTEND_URL=http://localhost:3000` in `.env`, and ask for a new email |
| **Sync fails after you updated or reloaded the extension** | The open Moodle tab still runs the old version. Press `F5` on the Moodle tab and sync again |
| **Notes on a task cannot be saved** | `DATA_ENCRYPTION_KEYS` is empty. Make a key (step 4), then `docker compose up --build` |
| **The assistant says it is not available right now** | There is no `GEMINI_API_KEY`, or Gemini's free tier is busy. See step 7, or try again in a minute |
| **Something else** | `docker compose ps` shows whether the backend is `healthy`, and `docker compose logs -f backend` shows its log |

## Development setup

The rest of this part is for people who work on the code.

Without a filled-in `.env` (`SUPABASE_URL` left as the placeholder) the backend runs in **dev mode**: the data is kept in memory and no login is needed, which is enough to try the API from http://localhost:8000/docs. The dashboard's sign-in needs the real Supabase values.

The backend reloads automatically when you edit files in `backend/`. The frontend is built into static files, so after you change the code in `frontend/` or a `VITE_*` value in `.env`, run `docker compose up --build` again. For quick work on the dashboard you can also run it with `npm run dev` in `frontend/` (port 5173).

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

## Running the tests

The tests run on your computer, not in Docker, so first install **Python 3.12** (https://www.python.org/downloads/, on Windows tick *Add python.exe to PATH*) and **Node.js 22** (https://nodejs.org). These are the same commands and versions that CI runs on every pull request ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)). None of them needs a `.env` or a Supabase project.

**Backend** (pytest and the `flake8` style check), from `backend/`:

```bash
cd backend
python -m venv venv
venv\Scripts\activate          # macOS/Linux: source venv/bin/activate
pip install -r requirements-dev.txt flake8
flake8
pytest
```

If PowerShell stops at `activate` with *running scripts is disabled on this system*, allow scripts for your user once with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` and run `venv\Scripts\activate` again. If `python` opens the Microsoft Store or is not found, Python is not on the PATH: install it again with *Add python.exe to PATH* ticked, or use `py` instead of `python`.

**Frontend** (Vitest), from `frontend/`:

```bash
cd frontend
npm ci
npm test
```

**Extension** (Node's own test runner), from `extension/`:

```bash
cd extension
npm ci
npm test
```

**End-to-end system tests** (Playwright, a real Chromium against the real dashboard and backend), from `frontend/`. They need the backend's packages in `backend/venv` (the backend step above) and the frontend's (`npm ci`). Playwright starts both servers itself, in dev mode, on their own ports, so the app in Docker can keep running:

```bash
cd frontend
npx playwright install chromium   # once
npm run test:e2e
```

The report with a screenshot of every test opens with `npm run test:e2e:report`. More about the system tests: [`docs/testing/system-tests.md`](docs/testing/system-tests.md).

## Development workflow

In short: pick a work item in Azure Boards, branch from `main`, make small focused commits that reference `AB#<id>`, open a pull request, get a review, merge. The full rules are in [CONTRIBUTING.md](CONTRIBUTING.md).

Every push and pull request runs GitHub Actions CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)), which checks backend linting (`flake8`), runs backend/frontend/extension tests, scans for secrets, and validates Docker image builds.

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
