"""User Story 1.2.3 (AB#216, tasks AB#218, AB#219): the migration files follow the rules the Supabase
CLI and a safe `supabase db push` need (supabase/scripts/check_migrations.py)."""
import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "supabase" / "scripts" / "check_migrations.py"
spec = importlib.util.spec_from_file_location("check_migrations", SCRIPT)
check_migrations = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_migrations)


def test_the_repository_migrations_pass():
    assert check_migrations.check() == []


def test_the_files_are_applied_in_timestamp_order_starting_with_the_initial_schema():
    names = sorted(p.name for p in check_migrations.MIGRATIONS.glob("*.sql"))
    assert names[0].endswith("_initial_schema.sql")


@pytest.mark.parametrize("name", ["001_initial_schema.sql", "2026120820_short.sql", "20261208200000-Dash.sql"])
def test_a_file_without_a_full_timestamp_is_reported(tmp_path, name):
    (tmp_path / name).write_text("select 1;")
    assert any("name must be" in p for p in check_migrations.check(tmp_path, tmp_path / "none"))


def test_two_files_with_the_same_timestamp_are_reported(tmp_path):
    (tmp_path / "20261208200000_a.sql").write_text("select 1;")
    (tmp_path / "20261208200000_b.sql").write_text("select 1;")
    assert any("same timestamp" in p for p in check_migrations.check(tmp_path, tmp_path / "none"))


@pytest.mark.parametrize(
    "sql, problem",
    [
        ("create table public.x (id int);", "create table"),
        ("create index x_idx on public.x (id);", "create index"),
        ("alter table public.x add column y int;", "add column"),
        ("create function public.f() returns int language sql as $$ select 1 $$;", "create function"),
        ('create policy "P" on public.x for all using (true);', "create policy"),
        ("create trigger t before update on public.x for each row execute function f();", "create trigger"),
    ],
)
def test_a_statement_that_fails_the_second_time_is_reported(sql, problem):
    assert any(problem in p for p in check_migrations.check_file("20261208200000_x.sql", sql))


def test_safe_statements_pass_and_comments_and_function_bodies_are_ignored():
    sql = """
    -- create table in a comment
    create table if not exists public.x (id int);
    create index if not exists x_idx on public.x (id);
    alter table public.x add column if not exists y int;
    create or replace function public.f() returns int language plpgsql as $$
    begin create table inside_a_body(i int); return 1; end; $$;
    drop policy if exists "P" on public.x;
    create policy "P" on public.x for all using (true);
    drop trigger if exists t on public.x;
    create trigger t before update on public.x for each row execute function public.f();
    comment on table public.x is 'create table here is text';
    """
    assert check_migrations.check_file("20261208200000_x.sql", sql) == []


def test_a_rollback_must_be_named_after_a_migration(tmp_path):
    migrations, rollbacks = tmp_path / "m", tmp_path / "r"
    migrations.mkdir()
    rollbacks.mkdir()
    (migrations / "20261208200000_a.sql").write_text("select 1;")
    (rollbacks / "20261208200000_a.down.sql").write_text("select 1;")
    assert check_migrations.check(migrations, rollbacks) == []
    (rollbacks / "20261208200001_missing.down.sql").write_text("select 1;")
    assert check_migrations.check(migrations, rollbacks) == [
        "rollbacks/20261208200001_missing.down.sql: must be named <migration name>.down.sql"
    ]
