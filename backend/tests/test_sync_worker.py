"""Background AI workers for the sync (User Story 3.3.4, AB#423).

Gemini is replaced by fakes that sleep or fail, so the tests measure the batching and the pool,
not Google.
"""
import threading
import time
import tracemalloc

import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main, sync_worker
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.models import AIResult, TaskIn


def settings(**overrides):
    values = {"supabase_url": "", "gemini_api_key": "fake-key", "ai_batch_size": 25, "ai_batch_workers": 4, **overrides}
    return Settings(_env_file=None, **values)


def make_tasks(n):
    return [TaskIn(moodle_id=str(i), title=f"Task {i}") for i in range(n)]


def verdicts(batch):
    return {t.moodle_id: AIResult(moodle_id=t.moodle_id, is_relevant=True, summary=f"Do {t.title}") for t in batch}


def test_tasks_are_split_into_batches_of_the_configured_size():
    groups = sync_worker.batches(make_tasks(60), 25)
    assert [len(g) for g in groups] == [25, 25, 10]


def test_batches_run_concurrently_and_every_task_gets_its_result(monkeypatch):
    active, peak, lock = 0, 0, threading.Lock()

    def slow_classifier(batch, s):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.2)
        with lock:
            active -= 1
        return verdicts(batch)

    monkeypatch.setattr(ai_filter, "classify_tasks", slow_classifier)
    started = time.perf_counter()
    results = sync_worker.classify_in_batches(make_tasks(200), settings())
    elapsed = time.perf_counter() - started

    assert len(results) == 200
    assert peak == 4  # bounded by AI_BATCH_WORKERS
    # 8 batches on 4 workers = 2 rounds of 0.2 s; one after another it would take 1.6 s.
    assert elapsed < 1.0, f"took {elapsed:.2f}s"


def test_a_failing_batch_is_isolated(monkeypatch):
    def flaky(batch, s):
        if batch[0].moodle_id == "25":  # the second batch
            raise RuntimeError("Gemini exploded")
        return verdicts(batch)

    monkeypatch.setattr(ai_filter, "classify_tasks", flaky)
    results = sync_worker.classify_in_batches(make_tasks(75), settings())

    assert len(results) == 50
    assert "25" not in results and "49" not in results
    assert "0" in results and "74" in results
    # The pool still works after the failure.
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, s: verdicts(batch))
    assert len(sync_worker.classify_in_batches(make_tasks(75), settings())) == 75


def test_a_batch_that_hangs_is_given_up_on(monkeypatch):
    release = threading.Event()

    def hangs_on_first(batch, s):
        if batch[0].moodle_id == "0":
            release.wait(10)
            return {}
        return verdicts(batch)

    monkeypatch.setattr(ai_filter, "classify_tasks", hangs_on_first)
    try:
        results = sync_worker.classify_in_batches(make_tasks(50), settings(sync_ai_seconds=0.3))
    finally:
        release.set()
    assert len(results) == 25  # the second batch still arrived


@pytest.mark.parametrize("count", [1, 200])
def test_the_whole_ai_step_ends_in_time_for_the_extension(monkeypatch, count):
    # Bug AB#657: the extension gave up while the server was still waiting for Gemini.
    release = threading.Event()
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, s: release.wait(10) and {})
    started = time.perf_counter()
    try:
        assert sync_worker.classify_in_batches(make_tasks(count), settings(sync_ai_seconds=0.3)) == {}
        assert time.perf_counter() - started < 1.5
    finally:
        release.set()


def test_small_syncs_and_syncs_without_a_key_make_one_call(monkeypatch):
    calls = []
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, s: calls.append(len(batch)) or {})
    sync_worker.classify_in_batches(make_tasks(10), settings())
    sync_worker.classify_in_batches(make_tasks(100), settings(gemini_api_key=""))
    assert calls == [10, 100]


def test_memory_stays_small_for_a_full_sync(monkeypatch):
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, s: verdicts(batch))
    tracemalloc.start()
    sync_worker.classify_in_batches(make_tasks(200), settings())
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert peak < 5 * 1024 * 1024  # well under 5 MB for the largest allowed sync


@pytest.fixture
def sent(monkeypatch):
    """A client, and the moodle_ids sent to Gemini, one list per sync. IDs starting with "x" are not relevant."""
    calls = []

    def classify(batch, s):
        calls.append([t.moodle_id for t in batch])
        return {
            t.moodle_id: AIResult(moodle_id=t.moodle_id, is_relevant=not t.moodle_id.startswith("x")) for t in batch
        }

    monkeypatch.setattr(ai_filter, "classify_tasks", classify)
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    main.app.dependency_overrides[get_settings] = lambda: settings()
    client = TestClient(main.app)

    def sync(*tasks):
        calls.clear()
        r = client.post("/api/tasks/sync", json={"tasks": list(tasks)})
        assert r.status_code == 200, r.text
        return r.json(), sorted(i for call in calls for i in call)

    yield sync
    main.app.dependency_overrides.clear()


def test_unchanged_tasks_are_not_sent_to_gemini_again(sent):
    # Bug AB#644: every sync used to send all the tasks again.
    tasks = [{"moodle_id": "1", "title": "HW 1"}, {"moodle_id": "x2", "title": "Forum"}]
    first, ids = sent(*tasks)
    assert ids == ["1", "x2"]
    again, ids = sent(*tasks)
    assert ids == []
    assert again["unchanged"] == 2
    assert (again["ai_applied"], again["filtered_out"]) == (first["ai_applied"], first["filtered_out"]) == (True, 1)


def test_new_changed_and_first_described_tasks_are_sent_to_gemini(sent):
    sent({"moodle_id": "1", "title": "HW 1"}, {"moodle_id": "2", "title": "HW 2"}, {"moodle_id": "3", "title": "HW 3"})
    _, ids = sent(
        {"moodle_id": "1", "title": "HW 1"},
        {"moodle_id": "2", "title": "HW 2 (updated)"},
        {"moodle_id": "3", "title": "HW 3", "description": "Read chapter 4"},
        {"moodle_id": "4", "title": "HW 4"},
    )
    assert ids == ["2", "3", "4"]


def test_a_task_without_a_verdict_is_sent_again(sent, monkeypatch):
    classify = ai_filter.classify_tasks
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, s: {})  # Gemini is down
    first, _ = sent({"moodle_id": "1", "title": "HW 1"})
    assert first["ai_applied"] is False
    monkeypatch.setattr(ai_filter, "classify_tasks", classify)
    assert sent({"moodle_id": "1", "title": "HW 1"})[1] == ["1"]


def test_a_slow_sync_does_not_block_other_requests(monkeypatch):
    """The event loop keeps serving while a sync waits for Gemini."""
    main.app.dependency_overrides[get_settings] = lambda: settings()
    monkeypatch.setattr(main, "_memory_store", MemoryStore())

    def slow(batch, s):
        time.sleep(1.0)
        return verdicts(batch)

    monkeypatch.setattr(ai_filter, "classify_tasks", slow)
    client = TestClient(main.app)
    sync_thread = threading.Thread(
        target=lambda: client.post(
            "/api/tasks/sync", json={"tasks": [{"moodle_id": str(i), "title": "x"} for i in range(60)]}
        )
    )
    try:
        sync_thread.start()
        time.sleep(0.2)  # the sync is now waiting for the fake Gemini
        started = time.perf_counter()
        assert client.get("/health").status_code == 200
        assert time.perf_counter() - started < 0.5
    finally:
        sync_thread.join()
        main.app.dependency_overrides.clear()


@pytest.mark.parametrize("bad", [{"ai_batch_size": 0}, {"ai_batch_workers": 0}, {"ai_batch_workers": 100}])
def test_batch_settings_are_validated(bad):
    with pytest.raises(Exception):
        settings(**bad)
