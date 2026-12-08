#!/usr/bin/env python3
"""Static checks of the migration files (User Story 1.2.3, AB#216, task AB#218).

Run from the repository root:  python3 supabase/scripts/check_migrations.py
Also run by CI (job "database") and by backend/tests/test_migration_files.py.

Every file in supabase/migrations must:
  - be named <14-digit timestamp>_<snake_case_name>.sql (YYYYMMDDHHMMSS), with a unique timestamp,
    so the Supabase CLI applies the files in the right order and `supabase db push` knows which
    ones are pending;
  - be safe to run twice, because the real project was built by hand before the CLI kept a history,
    and a first `supabase db push` there runs every file again. So: `create table/index if not
    exists`, `add column if not exists`, `create or replace function`, and `drop ... if exists`
    before `create policy` and `create trigger`.
Every file in supabase/rollbacks must be named after a migration: <migration name>.down.sql.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "migrations"
ROLLBACKS = ROOT / "rollbacks"
NAME = re.compile(r"^(\d{14})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$")


def _statements(sql: str) -> list[str]:
    """The SQL without comments and dollar-quoted bodies, split into lower-case statements."""
    sql = re.sub(r"--[^\n]*", "", sql)
    sql = re.sub(r"\$(\w*)\$.*?\$\1\$", "$$", sql, flags=re.S)
    sql = re.sub(r"'(?:[^']|'')*'", "''", sql)
    return [" ".join(s.split()).lower() for s in sql.split(";") if s.strip()]


def _quoted_name(statement: str, keyword: str) -> str | None:
    m = re.search(rf"create {keyword} (\"[^\"]+\"|[\w.]+)", statement)
    return m.group(1) if m else None


def check_file(name: str, sql: str) -> list[str]:
    problems: list[str] = []
    statements = _statements(sql)
    dropped = " ".join(s for s in statements if s.startswith("drop "))
    for s in statements:
        if re.match(r"create table (?!if not exists)", s):
            problems.append(f"{name}: 'create table' without 'if not exists'")
        if re.match(r"create (unique )?index (?!(concurrently )?if not exists)", s):
            problems.append(f"{name}: 'create index' without 'if not exists'")
        if re.match(r"create function", s):
            problems.append(f"{name}: 'create function' without 'or replace'")
        if re.search(r"\badd column (?!if not exists)", s):
            problems.append(f"{name}: 'add column' without 'if not exists'")
        for keyword in ("policy", "trigger"):
            if s.startswith(f"create {keyword} "):
                obj = _quoted_name(s, keyword)
                if obj and f"drop {keyword} if exists {obj}" not in dropped:
                    problems.append(f"{name}: 'create {keyword} {obj}' without 'drop {keyword} if exists' first")
    return problems


def check(migrations: Path = MIGRATIONS, rollbacks: Path = ROLLBACKS) -> list[str]:
    problems: list[str] = []
    seen: dict[str, str] = {}
    files = sorted(p for p in migrations.iterdir() if p.is_file())
    for path in files:
        m = NAME.match(path.name)
        if not m:
            problems.append(f"{path.name}: name must be <YYYYMMDDHHMMSS>_<snake_case_name>.sql")
            continue
        version = m.group(1)
        if version in seen:
            problems.append(f"{path.name}: same timestamp as {seen[version]}")
        seen[version] = path.name
        problems += check_file(path.name, path.read_text(encoding="utf-8"))
    names = {p.name[: -len(".sql")] for p in files}
    if rollbacks.is_dir():
        for path in sorted(rollbacks.iterdir()):
            if not path.name.endswith(".down.sql") or path.name[: -len(".down.sql")] not in names:
                problems.append(f"rollbacks/{path.name}: must be named <migration name>.down.sql")
    return problems


def main() -> int:
    problems = check()
    for p in problems:
        print(f"ERROR {p}")
    count = len(list(MIGRATIONS.glob("*.sql")))
    print(f"{count} migration files checked: {'OK' if not problems else f'{len(problems)} problem(s)'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
