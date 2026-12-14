# The production Docker images (US 1.4.3, AB#256)

How the backend image is kept small, what CI checks on every pull request, and the request size limit.
The local Docker Compose setup is in the main README (US 1.4.1).

## The backend image

`backend/Dockerfile`, two stages on `python:3.12-slim`:

1. **builder:** `pip wheel --only-binary=:all:` downloads every package of `requirements.txt` as a
   ready-made wheel. Nothing is compiled, so no stage needs a compiler: a package without a wheel for
   Linux fails the build instead of quietly pulling in `build-essential`. pip's cache is a BuildKit
   cache mount, kept between builds and never part of an image.
2. **runtime:** installs those wheels offline (`--no-index`). They are mounted for that one command
   only, so they don't stay in a layer. Then the code, a non-root user and the health check.

What stays out of the image:

| Left out | How |
|---|---|
| Test tools (pytest) | They are in `backend/requirements-dev.txt`, which the image never installs |
| Tests, scripts, load tests, README | `backend/.dockerignore` |
| Compilers, pip's cache, the wheels | Never installed; cache and wheels are build mounts |
| `.env` | `backend/.dockerignore`: settings come from the environment at run time |
| `backups/` and `*.csv` | `backend/.dockerignore`: the local CSV backups of `scripts/export_tasks.py` hold students' data; an image built on a developer's machine took them in before |

**For developers:** to run the tests locally, install `requirements-dev.txt` (what the API needs plus
pytest). `requirements.txt` is what the API needs to run, and nothing else.

## What CI checks

The job "Docker Build & Compose Validation" builds both images, then runs
`.github/scripts/check_backend_image.sh` on the backend image:

- **Size:** under 250 MB (the story's acceptance criterion), as `docker images` counts it. Over the
  limit, CI fails.
- **Contents:** no pytest, no `tests/` or `scripts/`, no compiler.
- **Startup:** the time from `docker run` until `/health` answers, at most 30 s. The image runs with no
  settings (dev mode, in-memory storage), so no secret is needed and the time is the app's own.

The numbers are printed in that step's log. Before US 1.4.3 the image also held pytest (about 7.5 MB)
and the tests; the Python packages it needs are about 54 MB on top of the base image.

**Layer cache:** each image has its own cache in GitHub Actions (`scope=backend`, `scope=frontend`).
Before, both used the same one, and the frontend's build replaced the backend's every time, so the
backend was mostly built from scratch.

## Request size limit

`backend/app/body_limit.py` refuses a request body that is too big **before** the app reads it:
413 at once when `Content-Length` is over the limit, and as soon as the limit is passed when the body
comes in chunks without one. FastAPI would otherwise read the whole body into memory first.

| Requests | Limit |
|---|---|
| All | `MAX_REQUEST_BYTES`, 8 MB by default (a sync of 200 tasks with full Hebrew descriptions is about 4.4 MB) |
| `POST /api/appeals/analyze-with-pages` | The 40 MB of pages as base64 plus 1 MB for the text (about 54 MB), from `appeal.MAX_TOTAL_PAGE_BASE64_CHARS` |

Why here and not in nginx (`client_max_body_size`): the frontend's nginx only serves the built app; the
browser and the extension call the API directly (`VITE_API_URL`), so a limit in that nginx would not
protect the API.
