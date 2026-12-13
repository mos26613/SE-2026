"""What does encrypting the notes cost? (User Story 3.4.3, AB#439, task 442)

Reads 300 tasks, each with a long note, through the same store code as GET /api/tasks, once with
plain notes and once encrypted, and prints the difference. The database round trip is the same in
both cases (one query, a little more data), so only the decryption is measured here.

Run in backend\\ with the venv active:
    python -m scripts.measure_notes_crypto
"""
from __future__ import annotations

import statistics
import time

from cryptography.fernet import Fernet

from app.data_crypto import EncryptingStore, NotesCipher
from app.db import MemoryStore

TASKS = 300
NOTE = "לזכור לשאול את המתרגל על סעיף 3, ולהגיש עד חמישי. " * 8  # about 400 characters
RUNS = 20


def fill(store, user: str) -> None:
    store.upsert(user, [{"moodle_id": f"t{i}", "title": f"Task {i}"} for i in range(TASKS)])
    for i in range(TASKS):
        store.update_task(user, f"t{i}", {"notes": NOTE})


def time_list(store, user: str) -> float:
    times = []
    for _ in range(RUNS):
        started = time.perf_counter()
        tasks = store.list_tasks(user, include_filtered=True)
        times.append(time.perf_counter() - started)
        assert len(tasks) == TASKS and tasks[0].notes == NOTE
    return statistics.median(times)


def main() -> int:
    plain = MemoryStore()
    fill(plain, "u1")
    encrypted = EncryptingStore(MemoryStore(), NotesCipher([Fernet.generate_key().decode()]))
    fill(encrypted, "u1")

    before, after = time_list(plain, "u1"), time_list(encrypted, "u1")
    extra = after - before
    print(f"{TASKS} tasks with a {len(NOTE)}-character note, median of {RUNS} reads:")
    print(f"  plain     {before * 1000:7.2f} ms")
    print(f"  encrypted {after * 1000:7.2f} ms")
    print(f"  extra     {extra * 1000:7.2f} ms in all, {extra / TASKS * 1e6:.0f} µs per task")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
