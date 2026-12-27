"""Encryption at rest for the student's notes (User Story 3.4.3, AB#439, tasks 440-443).

What is encrypted, and why only that:
- tasks.notes_encrypted holds the student's own notes (US 3.3.3), the only free text in the tasks
  table that the student writes. The backend encrypts it before saving and decrypts it after
  reading, so the database (a backup, a leaked dump, someone with SQL access) holds only ciphertext.
- The title, description and course come from Moodle and stay plain: search (US 4.3.1) runs inside
  Postgres and needs them. Supabase encrypts the whole disk (AES-256) and every connection (TLS).
  See docs/security/data-at-rest.md.

How:
- Fernet (AES-128-CBC with HMAC-SHA256, a new random IV each time), the same as the Google
  refresh tokens (google_oauth.py). The plaintext also carries the user and task ids, and they are
  checked on reading, so a value copied onto another row (or another student's) is refused.
- The keys come from DATA_ENCRYPTION_KEYS in the server's environment, never from the database
  (task 441). Several keys, comma-separated: the first encrypts, all of them decrypt, so a key can be
  rotated without losing old notes (MultiFernet). A note moves to the new key whenever the student
  saves it again.
- EncryptingStore wraps any TaskStore (like RetryingStore), so the rest of the code sees plain
  `notes` and never the ciphertext.

Without a key (dev mode without one): notes are kept in memory as plain text, as before. With a
database and no key, saving a note is refused (503) instead of storing it in the clear.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from .config import Settings
from .models import TaskOut

log = logging.getLogger(__name__)

NOT_CONFIGURED_MESSAGE = "Notes can't be saved right now. Please try again later."


class EncryptionNotConfigured(RuntimeError):
    """The server has a database but no DATA_ENCRYPTION_KEYS: a setup problem, never the student's."""


class NotesCipher:
    def __init__(self, keys: list[str]) -> None:
        if not keys:
            raise EncryptionNotConfigured("DATA_ENCRYPTION_KEYS is empty")
        try:
            self._fernet = MultiFernet([Fernet(k.encode()) for k in keys])
        except (ValueError, TypeError) as e:  # never echo the key
            raise EncryptionNotConfigured("DATA_ENCRYPTION_KEYS holds a key that is not a Fernet key") from e

    @classmethod
    def from_settings(cls, settings: Settings) -> Optional["NotesCipher"]:
        keys = settings.data_encryption_key_list
        return cls(keys) if keys else None

    def encrypt(self, user_id: str, moodle_id: str, notes: str) -> str:
        plain = json.dumps({"u": user_id, "t": moodle_id, "n": notes}, ensure_ascii=False)
        return self._fernet.encrypt(plain.encode()).decode()

    def decrypt(self, user_id: str, moodle_id: str, token: str) -> Optional[str]:
        """The notes, or None when the value can't be read (wrong key, damaged, or not this task's)."""
        try:
            data = json.loads(self._fernet.decrypt(token.encode()))
        except (InvalidToken, ValueError):
            log.error("Notes of a task could not be decrypted (wrong DATA_ENCRYPTION_KEYS or damaged value)")
            return None
        if data.get("u") != user_id or data.get("t") != moodle_id:
            log.error("Encrypted notes belong to another task; ignored")
            return None
        return data.get("n")

    def rotate(self, token: str) -> str:
        """The same value under the current (first) key."""
        return self._fernet.rotate(token.encode()).decode()


class EncryptingStore:
    """A TaskStore whose `notes` are encrypted in the inner store's `notes_encrypted` column.

    The inner store never gets plain notes to write. A legacy plain `notes` value (from before this
    story) is still shown, and moves to the encrypted column the next time the student saves.
    """

    def __init__(self, store, cipher: Optional[NotesCipher]) -> None:
        self._store = store
        self._cipher = cipher

    # --- reads -----------------------------------------------------------------------------------

    def _notes(self, user_id: str, moodle_id: str, encrypted: Optional[str], legacy: Optional[str]) -> Optional[str]:
        if encrypted:
            if self._cipher is None:
                log.error("A task has encrypted notes but DATA_ENCRYPTION_KEYS is not set")
                return None
            return self._cipher.decrypt(user_id, moodle_id, encrypted)
        return legacy

    def _task(self, user_id: str, task: Optional[TaskOut]) -> Optional[TaskOut]:
        if task is None:
            return None
        notes = self._notes(user_id, task.moodle_id, task.notes_encrypted, task.notes)
        return task.model_copy(update={"notes": notes, "notes_encrypted": None})

    def existing_tasks(self, user_id: str, moodle_ids: list[str]) -> dict[str, dict]:
        found = self._store.existing_tasks(user_id, moodle_ids)
        for moodle_id, row in found.items():
            row["notes"] = self._notes(user_id, moodle_id, row.pop("notes_encrypted", None), row.get("notes"))
        return found

    def list_tasks(self, user_id: str, include_filtered: bool, due_from=None, due_to=None) -> list[TaskOut]:
        tasks = self._store.list_tasks(user_id, include_filtered, due_from=due_from, due_to=due_to)
        return [self._task(user_id, t) for t in tasks]

    def search_tasks(self, user_id: str, terms: list[str], include_filtered: bool, limit: int) -> list[TaskOut]:
        return [self._task(user_id, t) for t in self._store.search_tasks(user_id, terms, include_filtered, limit)]

    def last_synced_at(self, user_id: str) -> Optional[datetime]:
        return self._store.last_synced_at(user_id)

    # --- writes ----------------------------------------------------------------------------------

    def upsert(self, user_id: str, rows: list[dict]) -> None:
        # The sync never writes notes (US 3.3.3); refuse to pass any on, rather than store them plain.
        if any("notes" in row for row in rows):
            raise ValueError("The sync must not write notes")
        self._store.upsert(user_id, rows)

    def set_last_synced_at(self, user_id: str, when: datetime) -> None:
        self._store.set_last_synced_at(user_id, when)

    def update_task(self, user_id: str, moodle_id: str, changes: dict) -> Optional[TaskOut]:
        changes = dict(changes)
        if "notes" in changes:
            notes = changes.pop("notes")
            if notes is None:
                changes["notes_encrypted"] = None
            elif self._cipher is None:
                raise EncryptionNotConfigured("DATA_ENCRYPTION_KEYS is not set")
            else:
                changes["notes_encrypted"] = self._cipher.encrypt(user_id, moodle_id, notes)
            changes["notes"] = None  # clears a legacy plain value
        return self._task(user_id, self._store.update_task(user_id, moodle_id, changes))

    def empty_trash(self, user_id: str, before) -> None:
        self._store.empty_trash(user_id, before)

    def mark_seen(self, user_id: str, moodle_ids: list[str]) -> None:
        self._store.mark_seen(user_id, moodle_ids)
