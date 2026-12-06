#!/usr/bin/env python3
"""Maintenance backup: export the tasks table to a CSV file (User Story 3.4.4, AB#444).

A small standalone script. It does not import the FastAPI app or need Docker: only Python 3.10+
and httpx (already in backend/requirements.txt). It reads from the database **read replica**
through Supabase's REST API, so a backup never adds load to the primary database.

Usage (from backend/):

    python scripts/export_tasks.py                         # all tasks -> ./backups/tasks-<time>.csv
    python scripts/export_tasks.py --out D:/backups        # another folder
    python scripts/export_tasks.py --user <uuid> --since 2026-11-01

Settings come from the environment (or the repo's .env, read automatically):

    SUPABASE_READ_REPLICA_URL   the replica's API URL (Supabase: Database -> Replicas).
                                Falls back to SUPABASE_URL when there is no replica.
    SUPABASE_SERVICE_ROLE_KEY   a server-side key that can read every student's rows. Keep it
                                secret; never put it in the frontend or commit it.

Exit codes: 0 done, 1 database unreachable or refused, 2 bad arguments or missing settings.
Errors print one clear line to stderr, never a traceback, and never the key.
"""
from __future__ import annotations

import argparse
import csv
import os
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import httpx

COLUMNS = [
    "id", "user_id", "moodle_id", "moodle_course_id", "title", "description", "moodle_url", "due_date",
    "status", "is_modified", "is_relevant", "ai_category", "ai_priority", "ai_summary", "created_at", "updated_at",
]
PAGE_SIZE = 1000
TIMEOUT_SECONDS = 30


class ExportError(Exception):
    """A problem to report in one line, with the exit code to use."""

    def __init__(self, message: str, code: int = 1):
        super().__init__(message)
        self.code = code


def load_dotenv(path: Path) -> None:
    """Read KEY=value lines from a .env file into os.environ (values already set win)."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export the tasks table from the read replica to a CSV backup.")
    parser.add_argument("--out", default="backups", help="folder for the CSV file (default: ./backups)")
    parser.add_argument("--user", help="only this student's tasks (their user id, a UUID)")
    parser.add_argument(
        "--since", type=date.fromisoformat, help="only tasks updated on or after this date (YYYY-MM-DD)"
    )
    parser.add_argument("--page-size", type=int, default=PAGE_SIZE, help=argparse.SUPPRESS)
    return parser.parse_args(argv)


def settings_from_env() -> tuple[str, str]:
    url = (os.environ.get("SUPABASE_READ_REPLICA_URL") or os.environ.get("SUPABASE_URL") or "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not url.startswith("http"):
        raise ExportError("Set SUPABASE_READ_REPLICA_URL (or SUPABASE_URL) to the database API URL.", 2)
    if not key:
        raise ExportError("Set SUPABASE_SERVICE_ROLE_KEY to a key that can read the tasks table.", 2)
    return url, key


def fetch_pages(client: httpx.Client, url: str, args: argparse.Namespace):
    """Yield the rows page by page (Range headers), so a big table is never held in memory at once."""
    params = {"select": ",".join(COLUMNS), "order": "created_at.asc,id.asc"}
    if args.user:
        params["user_id"] = f"eq.{args.user}"
    if args.since:
        params["updated_at"] = f"gte.{args.since.isoformat()}"
    start = 0
    while True:
        end = start + args.page_size - 1
        try:
            response = client.get(f"{url}/rest/v1/tasks", params=params, headers={"Range": f"{start}-{end}"})
        except httpx.TimeoutException:
            raise ExportError("The database did not answer in time. Check the replica URL and try again.") from None
        except httpx.HTTPError as e:
            raise ExportError(
                f"Could not reach the database ({type(e).__name__}). Check the URL and your connection."
            ) from None
        if response.status_code in (401, 403):
            raise ExportError("The database refused the key. Check SUPABASE_SERVICE_ROLE_KEY.")
        if response.status_code == 416:  # asked past the last row
            return
        if response.status_code >= 400:
            raise ExportError(f"The database answered with HTTP {response.status_code}.")
        rows = response.json()
        if not rows:
            return
        yield rows
        if len(rows) < args.page_size:
            return
        start += args.page_size


def export(args: argparse.Namespace, client: httpx.Client | None = None) -> tuple[Path, int]:
    url, key = settings_from_env()
    out_dir = Path(args.out)
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise ExportError(f"Cannot create the output folder {out_dir}: {e.strerror}.", 2) from None
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    final_path = out_dir / f"tasks-{stamp}.csv"
    partial_path = final_path.with_suffix(".csv.partial")

    own_client = client is None
    client = client or httpx.Client(
        timeout=TIMEOUT_SECONDS, headers={"apikey": key, "Authorization": f"Bearer {key}", "Accept": "application/json"}
    )
    count = 0
    try:
        with partial_path.open("w", newline="", encoding="utf-8-sig") as handle:
            writer = csv.DictWriter(handle, fieldnames=COLUMNS, extrasaction="ignore")
            writer.writeheader()
            for page in fetch_pages(client, url, args):
                writer.writerows(page)
                count += len(page)
        partial_path.replace(final_path)  # only a complete export gets the final name
    except BaseException:
        try:
            partial_path.unlink()
        except OSError:
            pass
        raise
    finally:
        if own_client:
            client.close()
    return final_path, count


def main(argv: list[str] | None = None) -> int:
    load_dotenv(Path(__file__).resolve().parents[2] / ".env")
    args = parse_args(argv)
    try:
        path, count = export(args)
    except ExportError as e:
        print(f"export failed: {e}", file=sys.stderr)
        return e.code
    except KeyboardInterrupt:
        print("export cancelled", file=sys.stderr)
        return 1
    print(f"Exported {count} tasks to {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
