# Sync performance: AI batches on a worker pool

User Story 3.3.4 (AB#423), tasks AB#424 to AB#427. Code: `backend/app/sync_worker.py`.

## Profile (task AB#424)

Almost all the time of a sync is the Gemini call. Database work is one read and up to two upserts for the whole batch (US 3.2.2, 3.3.1), a few tens of milliseconds. Before this story, the whole sync (up to 200 tasks) went to Gemini as **one prompt**: the request took as long as the slowest, largest answer, the prompt for 200 tasks with descriptions was large, and one bad answer meant no AI fields for any task.

## What changed (task AB#425)

| | Before | After |
|---|---|---|
| Gemini requests per 200-task sync | 1 huge prompt | 8 prompts of 25 tasks |
| How they run | one after the other (just one) | 4 at a time on a shared thread pool |
| One bad answer | all 200 tasks without AI fields | only that batch's 25 |
| A hanging request | the whole sync waits for the timeout | that batch is given up after `SYNC_AI_SECONDS`, the rest are saved |
| Event loop | free (the endpoint is a plain `def`) | still free; the Gemini calls run on the pool |

Syncs of 25 tasks or fewer (the usual case: one Moodle page) make a single call.

## Pool sizes (task AB#426)

| Setting | Default | Why |
|---|---|---|
| `AI_BATCH_SIZE` | 25 | Small prompts answer faster and fail alone |
| `AI_BATCH_WORKERS` | 4 | One pool for the whole process, so many students syncing at once queue instead of opening hundreds of requests to Google (free-tier per-minute limits). 4 × 25 = 100 tasks in flight |
| `SYNC_AI_SECONDS` | 20 | How long a sync waits for all its batches (Bug AB#657). Tasks without an answer by then are saved without AI fields, and the next sync asks again. The extension waits 28 s for a sync: Chrome stops an extension worker whose request has no answer after 30 s |
| Database | PostgREST's pool | The workers never touch the database: the endpoint saves once, after all batches. So the AI pool adds no database connections (see `docs/database/connection-pooling.md`) |

## Benchmark (task AB#427)

`backend/tests/test_sync_worker.py` replaces Gemini with a fake that takes 0.2 s per call:

- 200 tasks: **~0.4 s** (2 rounds of 4 batches) instead of 1.6 s one after another; never more than 4 batches at once.
- Peak memory of the AI step for 200 tasks: under 5 MB.
- While a sync waits 1 s for the fake Gemini, `GET /health` still answers in well under 0.5 s.
- A failing or hanging batch loses only its own results, and the pool keeps working.

Real numbers depend on Gemini's latency; with the free-tier flash-lite model a 200-task sync drops from one long call to about two rounds of short ones.
