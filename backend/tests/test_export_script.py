"""The maintenance export script, backend/scripts/export_tasks.py (User Story 3.4.4, AB#444).

The database is replaced by httpx.MockTransport, so the tests need no Supabase project.
"""
import csv

import httpx
import pytest

from scripts import export_tasks

URL = "https://replica.example.supabase.co"


@pytest.fixture(autouse=True)
def env(monkeypatch):
    # main() reads the repo's .env into os.environ; in the tests that would leak the developer's own
    # settings (e.g. FRONTEND_URL) into every test that runs afterwards, so it is switched off here.
    monkeypatch.setattr(export_tasks, "load_dotenv", lambda path: None)
    monkeypatch.setenv("SUPABASE_READ_REPLICA_URL", URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-key")
    monkeypatch.delenv("SUPABASE_URL", raising=False)


def rows(n, start=0):
    return [
        {"id": f"id-{i}", "user_id": "u1", "moodle_id": str(i), "title": f"מטלה {i}", "status": "open"}
        for i in range(start, start + n)
    ]


def client_for(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


def args(tmp_path, *extra):
    return export_tasks.parse_args(["--out", str(tmp_path), *extra])


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def test_exports_all_pages_from_the_read_replica_to_a_csv(tmp_path):
    seen = []

    def handler(request):
        seen.append(request)
        start = int(request.headers["Range"].split("-")[0])
        return httpx.Response(200, json=rows(3, start) if start < 6 else rows(1, start))

    path, count = export_tasks.export(args(tmp_path, "--page-size", "3"), client_for(handler))

    assert count == 7
    assert path.parent == tmp_path and path.name.startswith("tasks-") and path.suffix == ".csv"
    data = read_csv(path)
    assert [r["moodle_id"] for r in data] == [str(i) for i in range(7)]
    assert data[0]["title"] == "מטלה 0"
    assert list(data[0].keys()) == export_tasks.COLUMNS
    assert all(str(r.url).startswith(f"{URL}/rest/v1/tasks") for r in seen)  # the replica, not the primary
    assert [r.headers["Range"] for r in seen] == ["0-2", "3-5", "6-8"]


def test_filters_are_sent_to_the_database(tmp_path):
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json=[])

    export_tasks.export(args(tmp_path, "--user", "abc", "--since", "2026-11-01"), client_for(handler))
    assert seen[0].url.params["user_id"] == "eq.abc"
    assert seen[0].url.params["updated_at"] == "gte.2026-11-01"


def test_falls_back_to_the_primary_url_without_a_replica(monkeypatch):
    monkeypatch.delenv("SUPABASE_READ_REPLICA_URL")
    monkeypatch.setenv("SUPABASE_URL", "https://primary.example.supabase.co/")
    assert export_tasks.settings_from_env() == ("https://primary.example.supabase.co", "service-key")


def test_an_unreachable_database_exits_cleanly_with_a_message(tmp_path, monkeypatch, capsys):
    def handler(request):
        raise httpx.ConnectError("name resolution failed")

    real_client = httpx.Client
    monkeypatch.setattr(export_tasks.httpx, "Client", lambda **kw: real_client(transport=httpx.MockTransport(handler)))

    code = export_tasks.main(["--out", str(tmp_path)])

    err = capsys.readouterr().err
    assert code == 1
    assert "Could not reach the database" in err
    assert "Traceback" not in err and "service-key" not in err
    assert list(tmp_path.iterdir()) == []  # no half-written file is left behind


def test_a_refused_key_is_reported(tmp_path):
    with pytest.raises(export_tasks.ExportError, match="refused the key"):
        export_tasks.export(args(tmp_path), client_for(lambda r: httpx.Response(401, json={})))
    assert list(tmp_path.iterdir()) == []


def test_missing_settings_exit_with_code_2(monkeypatch, tmp_path, capsys):
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY")
    assert export_tasks.main(["--out", str(tmp_path)]) == 2
    assert "SUPABASE_SERVICE_ROLE_KEY" in capsys.readouterr().err


def test_bad_arguments_are_rejected_by_argparse():
    with pytest.raises(SystemExit) as caught:
        export_tasks.parse_args(["--since", "yesterday"])
    assert caught.value.code == 2


def test_the_script_does_not_import_the_web_app():
    import re

    source = open(export_tasks.__file__, encoding="utf-8").read()
    imports = re.findall(r"^\s*(?:from|import)\s+([\w.]+)", source, flags=re.MULTILINE)
    assert not [name for name in imports if name.split(".")[0] in ("app", "fastapi", "supabase", "uvicorn")]
