"""Change detection comparing incoming Moodle rows against stored tasks."""
from dataclasses import dataclass, field


@dataclass
class SyncDiff:
    new: list[str] = field(default_factory=list)
    modified: list[str] = field(default_factory=list)
    refresh: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)


_TRACKED_FIELDS = ("title", "due_date")
_OPTIONAL_REFRESH_FIELDS = ("course_name", "moodle_course_id", "description", "moodle_url")


def compare_with_stored(stored: dict[str, dict], rows: list[dict]) -> SyncDiff:
    diff = SyncDiff()
    for row in rows:
        moodle_id = row["moodle_id"]
        existing = stored.get(moodle_id)
        if existing is None:
            diff.new.append(moodle_id)
            continue

        is_modified = any(
            row.get(f) is not None and row.get(f) != existing.get(f)
            for f in _TRACKED_FIELDS
        )
        if is_modified:
            diff.modified.append(moodle_id)
            continue

        needs_refresh = any(
            row.get(f) not in (None, "") and existing.get(f) in (None, "")
            for f in _OPTIONAL_REFRESH_FIELDS
        )
        if needs_refresh:
            diff.refresh.append(moodle_id)
        else:
            diff.unchanged.append(moodle_id)

    return diff