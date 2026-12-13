"""US 3.4.3 (AB#439, tasks 440-443): the student's notes are encrypted at rest.

The dev-mode MemoryStore stands in for the database: the tests look at what it holds, which is
exactly what SupabaseStore would send to Postgres.
"""
import logging
import time

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import main
from app.config import Settings, get_settings
from app.data_crypto import NOT_CONFIGURED_MESSAGE, EncryptingStore, EncryptionNotConfigured, NotesCipher
from app.db import COMPARE_COLUMNS, MemoryStore

KEY = Fernet.generate_key().decode()
OLD_KEY = Fernet.generate_key().decode()
NOTE = "לזכור לשאול את המתרגל על סעיף 3. Room 204."
DEC_12 = "2026-12-12T23:59:00+02:00"
DEC_15 = "2026-12-15T23:59:00+02:00"


def settings(**overrides) -> Settings:
    return Settings(_env_file=None, **{"supabase_url": "", "gemini_api_key": "", "data_encryption_keys": KEY,
                                       **overrides})


@pytest.fixture
def memory(monkeypatch):
    store = MemoryStore()
    monkeypatch.setattr(main, "_memory_store", store)
    return store


@pytest.fixture
def client(memory):
    main.app.dependency_overrides[get_settings] = lambda: settings()
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def stored(memory, moodle_id="hw3") -> dict:
    """The row as the database would hold it."""
    return next(rows[moodle_id] for rows in memory._data.values() if moodle_id in rows)


def sync(client, due=DEC_12, moodle_id="hw3"):
    r = client.post("/api/tasks/sync", json={"tasks": [{"moodle_id": moodle_id, "title": "HW 3", "due_date": due}]})
    assert r.status_code == 200, r.text


def save_note(client, notes=NOTE, moodle_id="hw3"):
    return client.patch(f"/api/tasks/{moodle_id}", json={"notes": notes})


# --- task 440: what the database holds ----------------------------------------------------------


def test_the_database_holds_only_ciphertext(client, memory):
    sync(client)
    r = save_note(client)
    assert r.status_code == 200
    assert r.json()["notes"] == NOTE
    row = stored(memory)
    assert row["notes"] is None
    assert row["notes_encrypted"] and NOTE not in row["notes_encrypted"]
    assert "סעיף" not in row["notes_encrypted"] and "204" not in row["notes_encrypted"]


def test_the_dashboard_gets_plain_notes_and_never_the_ciphertext(client):
    sync(client)
    save_note(client)
    for task in (client.get("/api/tasks").json()[0], save_note(client).json()):
        assert task["notes"] == NOTE
        assert "notes_encrypted" not in task


def test_search_sees_the_plain_notes(client):
    sync(client)
    save_note(client)
    assert client.get("/api/tasks/search", params={"q": "HW"}).json()[0]["notes"] == NOTE


def test_the_same_note_encrypts_differently_each_time(client, memory):
    sync(client)
    save_note(client)
    first = stored(memory)["notes_encrypted"]
    save_note(client)
    assert stored(memory)["notes_encrypted"] != first  # a new random IV: equal notes can't be spotted


def test_clearing_the_notes_clears_the_ciphertext(client, memory):
    sync(client)
    save_note(client)
    assert save_note(client, "   ").json()["notes"] is None
    assert stored(memory)["notes_encrypted"] is None


def test_the_deadline_notice_still_sees_the_notes(client):
    """US 3.3.3 decides the notice on "has notes", which now needs decrypting (existing_tasks)."""
    sync(client)
    save_note(client)
    sync(client, due=DEC_15)
    task = client.get("/api/tasks").json()[0]
    assert task["deadline_change_pending"] is True
    assert task["notes"] == NOTE


def test_the_sync_reads_the_encrypted_column():
    assert "notes_encrypted" in COMPARE_COLUMNS.split(",")


def test_the_sync_never_writes_notes():
    store = EncryptingStore(MemoryStore(), NotesCipher([KEY]))
    with pytest.raises(ValueError):
        store.upsert("u1", [{"moodle_id": "hw3", "title": "x", "notes": "plain"}])


def test_a_note_copied_onto_another_task_is_refused(client, memory, caplog):
    sync(client, moodle_id="hw3")
    sync(client, moodle_id="hw4")
    save_note(client, moodle_id="hw3")
    stored(memory, "hw4")["notes_encrypted"] = stored(memory, "hw3")["notes_encrypted"]
    with caplog.at_level(logging.ERROR):
        tasks = {t["moodle_id"]: t for t in client.get("/api/tasks").json()}
    assert tasks["hw3"]["notes"] == NOTE
    assert tasks["hw4"]["notes"] is None
    assert "another task" in caplog.text


def test_another_students_ciphertext_is_refused():
    cipher = NotesCipher([KEY])
    token = cipher.encrypt("student-a", "hw3", NOTE)
    assert cipher.decrypt("student-a", "hw3", token) == NOTE
    assert cipher.decrypt("student-b", "hw3", token) is None


def test_a_legacy_plain_note_is_shown_and_moves_when_saved(client, memory):
    sync(client)
    stored(memory)["notes"] = "from before US 3.4.3"
    assert client.get("/api/tasks").json()[0]["notes"] == "from before US 3.4.3"
    save_note(client, "edited")
    assert stored(memory)["notes"] is None
    assert client.get("/api/tasks").json()[0]["notes"] == "edited"


def test_the_longest_note_fits_the_database_limit():
    """The migration allows notes_encrypted up to 12,000 characters (tasks_notes_encrypted_length)."""
    from app.models import MAX_NOTES_CHARS

    worst = "𝄞" * MAX_NOTES_CHARS  # 4 bytes per character in UTF-8
    token = NotesCipher([KEY]).encrypt("0" * 36, "m" * 100, worst)
    assert len(token) <= 12000


# --- task 441: the keys -------------------------------------------------------------------------


def test_rotation_new_key_first_old_notes_still_read(client, memory):
    main.app.dependency_overrides[get_settings] = lambda: settings(data_encryption_keys=OLD_KEY)
    sync(client)
    save_note(client)
    old_token = stored(memory)["notes_encrypted"]

    main.app.dependency_overrides[get_settings] = lambda: settings(data_encryption_keys=f"{KEY}, {OLD_KEY}")
    assert client.get("/api/tasks").json()[0]["notes"] == NOTE
    save_note(client)  # saved again: now under the new key
    new_token = stored(memory)["notes_encrypted"]
    assert NotesCipher([KEY]).decrypt(memory_user(memory), "hw3", new_token) == NOTE
    assert NotesCipher([KEY]).decrypt(memory_user(memory), "hw3", old_token) is None


def memory_user(memory) -> str:
    return next(iter(memory._data))


def test_without_a_key_and_with_a_database_notes_are_refused_not_stored_plain(memory):
    store = EncryptingStore(memory, None)
    main.app.dependency_overrides[get_settings] = lambda: settings(data_encryption_keys="")
    main.app.dependency_overrides[main.get_store] = lambda: store
    try:
        client = TestClient(main.app)
        sync(client)
        r = save_note(client)
        assert r.status_code == 503
        assert r.json()["detail"] == NOT_CONFIGURED_MESSAGE
        assert stored(memory).get("notes") is None and stored(memory).get("notes_encrypted") is None
        assert client.patch("/api/tasks/hw3", json={"acknowledge_deadline_change": True}).status_code == 200
    finally:
        main.app.dependency_overrides.clear()


def test_get_store_encrypts_on_the_database_path():
    from app.auth import CurrentUser

    store = main.get_store(CurrentUser(id="u", access_token="t"),
                           settings(supabase_url="https://x.supabase.co", supabase_key="k"))
    assert isinstance(store, EncryptingStore) and store._cipher is not None
    no_key = main.get_store(CurrentUser(id="u", access_token="t"),
                            settings(supabase_url="https://x.supabase.co", supabase_key="k", data_encryption_keys=""))
    assert isinstance(no_key, EncryptingStore) and no_key._cipher is None


def test_a_broken_key_is_logged_never_echoed(caplog):
    from app.auth import CurrentUser

    with caplog.at_level(logging.ERROR):
        store = main.get_store(CurrentUser(id="u", access_token="t"),
                               settings(supabase_url="https://x.supabase.co", supabase_key="k",
                                        data_encryption_keys="not-a-real-key"))
    assert store._cipher is None
    assert "not a valid Fernet key" in caplog.text and "not-a-real-key" not in caplog.text
    with pytest.raises(EncryptionNotConfigured):
        NotesCipher(["not-a-real-key"])


def test_dev_mode_without_a_key_keeps_working_as_before(memory):
    main.app.dependency_overrides[get_settings] = lambda: settings(data_encryption_keys="")
    try:
        client = TestClient(main.app)
        sync(client)
        assert save_note(client).json()["notes"] == NOTE
    finally:
        main.app.dependency_overrides.clear()


# --- task 442: the cost ---------------------------------------------------------------------------


def test_decrypting_300_notes_adds_little_time():
    """One student has at most a few hundred tasks. Decrypting all their notes must not be noticeable."""
    cipher = NotesCipher([KEY])
    tokens = [cipher.encrypt("u1", f"t{i}", NOTE * 10) for i in range(300)]
    started = time.perf_counter()
    for i, token in enumerate(tokens):
        assert cipher.decrypt("u1", f"t{i}", token)
    assert time.perf_counter() - started < 0.15  # typically about 10 ms
