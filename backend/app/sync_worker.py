"""Background workers for the slow part of a sync: the AI step (User Story 3.3.4, AB#423).

A sync can carry up to 200 tasks (MAX_TASKS_PER_SYNC). Sending them to Gemini in one prompt makes one
huge request: slow, memory-hungry, and if it fails, every task loses its AI fields. Instead the tasks
are split into batches of AI_BATCH_SIZE, and the batches are classified at the same time by a small,
shared pool of worker threads:

- **Concurrent, never blocking the event loop.** The sync endpoint is a plain `def`, so FastAPI runs
  it in its thread pool; the Gemini calls run in this module's own pool. The event loop that serves
  every other request never waits for Gemini.
- **Bounded.** One pool for the whole process, AI_BATCH_WORKERS threads (default 4). Many students
  syncing at once queue their batches instead of opening hundreds of connections to Google; the
  memory used is a few small prompts at a time, not one giant one.
- **Isolated failures.** Each batch is a separate job. If one batch fails or Gemini answers garbage for
  it, only those tasks are saved without AI fields; the other batches keep their results and the
  worker pool keeps running.
- **In time for the extension.** The whole AI step gets SYNC_AI_SECONDS (Bug AB#657). Batches that are not
  ready by then are given up on: their tasks are saved without AI fields, and the next sync asks again.

Batches are independent Gemini requests, so each one anonymizes its own text (ai_filter.py).
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout

from . import ai_filter
from .config import Settings
from .models import AIResult, TaskIn

log = logging.getLogger(__name__)

_pool: ThreadPoolExecutor | None = None
_pool_size = 0
_pool_lock = threading.Lock()


def _executor(workers: int) -> ThreadPoolExecutor:
    """The shared pool, created on first use (and re-created if the configured size changes)."""
    global _pool, _pool_size
    with _pool_lock:
        if _pool is None or _pool_size != workers:
            old = _pool
            _pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="ai-batch")
            _pool_size = workers
            if old is not None:
                old.shutdown(wait=False)
        return _pool


def batches(tasks: list[TaskIn], size: int) -> list[list[TaskIn]]:
    size = max(1, size)
    return [tasks[i:i + size] for i in range(0, len(tasks), size)]


def _classify_batch(batch: list[TaskIn], settings: Settings) -> dict[str, AIResult]:
    # Looked up at call time, so tests can replace ai_filter.classify_tasks.
    return ai_filter.classify_tasks(batch, settings)


def classify_in_batches(tasks: list[TaskIn], settings: Settings) -> dict[str, AIResult]:
    """Classify the tasks in concurrent batches. Returns {moodle_id: AIResult} for the batches that worked."""
    if not tasks or not settings.gemini_api_key:
        return ai_filter.classify_tasks(tasks, settings) if tasks else {}

    groups = batches(tasks, settings.ai_batch_size)
    pool = _executor(settings.ai_batch_workers)
    futures = [pool.submit(_classify_batch, group, settings) for group in groups]
    # One deadline for all of them: the extension is waiting for the answer (Bug AB#657).
    deadline = time.monotonic() + settings.sync_ai_seconds
    results: dict[str, AIResult] = {}
    failed = 0
    for number, future in enumerate(futures, start=1):
        try:
            results.update(future.result(timeout=max(0.0, deadline - time.monotonic())))
        except FutureTimeout:
            failed += 1
            future.cancel()
            log.warning("AI batch %d/%d timed out; its tasks are saved without AI fields", number, len(groups))
        except Exception as e:  # a bug or an unexpected error inside one batch
            failed += 1
            log.warning(
                "AI batch %d/%d failed (%s); its tasks are saved without AI fields",
                number, len(groups), type(e).__name__,
            )
    log.info("AI step: %d tasks in %d batches, %d failed", len(tasks), len(groups), failed)
    return results
