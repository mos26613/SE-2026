# AI prompts (User Story 5.1.4, AB#38)

Every system prompt the backend sends to Gemini is a versioned file under
[`backend/app/prompts/`](../backend/app/prompts/). Nothing is written in the Python code any more.

## The prompts

| Prompt | Active | Used by | What it does |
|---|---|---|---|
| `task-filter` | v1 | `ai_filter.py` (US 3.3.1) | Sorts the items the extension scrapes from Moodle: relevant or not, category, priority, a one-line summary. JSON out |
| `chat` | v1 | `chat.py` (US 5.3.1) | The study assistant: answers from the student's own tasks via `get_tasks` / `get_deadlines`, scope rules, never reveals its instructions. Today's date and time are added after it |
| `appeal-analysis` | v2 | `appeal.py` (US 5.4.1, Bug AB#640) | Grounds for an appeal from the grader's comments and the student's answer; respects `[הוסתר]`. v2: headings in the language of the comments, plain-text math (no LaTeX), and a last `VERDICT: APPEAL` / `VERDICT: NO_APPEAL` line that the backend reads and takes off |
| `appeal-pages` | v1 | `appeal.py` (US 5.4.5) | Added after `appeal-analysis` when exam pages are attached: read the pages, cite page numbers, never guess under a black box |
| `appeal-letter` | v4 | `appeal_letter.py` (US 5.4.2, 5.4.3, 5.4.4, Bug AB#640) | The Hebrew letter as plain text with `OPENING:` / `ARGUMENT:` / `REQUEST:` markers, so it can be streamed (v1 wrote the same parts as JSON); no names, IDs or dates. v3: formal or brief. v4: addressed to the lecturer (never about them in the third person), clearly different lengths, plain-text math |

Each prompt's folder has `CHANGELOG.md`: what changed in each version and why.

## How it works

- Files: `backend/app/prompts/<name>/<version>.md`, for example `chat/v1.md`.
- Code: `prompts.load("chat")` gives the active version, `prompts.load("chat", "v1")` a given one.
  The active versions are the `ACTIVE` table in `backend/app/prompts.py`.
- Placeholders: `{{hidden_text}}`, `{{blank_lecturer}}`, `{{max_arguments}}` are values that live in the
  code; `load()` fills them in and refuses a prompt with one missing.
- Logs: every AI call's log line names the prompt version, e.g. `AI gateway: chat [chat@v1] call to ... took 812 ms`.
- Trying a version without a code change: set `PROMPT_VERSIONS=chat:v2` (comma-separated for several)
  in `.env` and restart.

## Changing a prompt

1. Copy the active file to the next version (`chat/v1.md` to `chat/v2.md`) and edit the copy.
   **Never edit a released version**: `tests/test_prompts.py` fails if a version file changes.
2. Add a `## v2 (date)` entry to the prompt's `CHANGELOG.md`: what changed and why.
3. Add `"chat@v2": "<sha256>"` to `backend/app/prompts/versions.lock.json`. The failing test prints
   which file to add; the hash is `sha256` of the file with `\n` line endings.
4. Compare on real Gemini (backend\, venv active):
   `python -m scripts.prompt_regression chat v1 v2 --out compare.md`, then read the report.
5. Switch `ACTIVE` in `prompts.py` to `v2`, run `python -m tests.prompt_samples --update` to record the
   new requests, and review the diff of `tests/golden/prompts/` in the PR.

## Tests (task 130)

| Test | What it checks |
|---|---|
| Recorded requests | For fixed sample inputs (`tests/prompt_samples.py`), each feature sends exactly the request in `tests/golden/prompts/`: the instructions and the contents. Recorded before the prompts moved out of the code, so the move changed nothing |
| Frozen versions | Every version file matches its hash in `versions.lock.json` |
| Changelog | Every version has a `CHANGELOG.md` entry; every active version exists |
| No prompts in code | No `*PROMPT* = """..."""` left in `backend/app/*.py` |
| Loading | By name and version, placeholders, bad names, `PROMPT_VERSIONS`, the version in the log |
| Comparison script | `scripts/prompt_regression.py` runs each version and writes the report (with a fake Gemini) |
