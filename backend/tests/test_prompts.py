"""Tests for versioned system prompts (User Story 5.1.4, AB#38, task 130).

- Every AI feature still sends exactly the request recorded in tests/golden/prompts/ (recorded
  before the prompts moved out of the code), for fixed sample inputs. See tests/prompt_samples.py.
- A released version is never edited: versions.lock.json holds the hash of every version file.
- Prompts load by name and version; PROMPT_VERSIONS switches a version without code changes.
Run:  python -m pytest -v tests/test_prompts.py
"""
import hashlib
import json
import logging
import pathlib
import re
from types import SimpleNamespace

import pytest
from google import genai

from app import chat, prompts
from app.config import Settings
from tests import prompt_samples

APP_DIR = pathlib.Path(prompts.__file__).parent


def file_hash(path: pathlib.Path) -> str:
    # The same on Windows (CRLF checkout) and Linux.
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


# --- regression: the same request for the same input ------------------------------------------

@pytest.fixture(scope="module")
def captured():
    with pytest.MonkeyPatch.context() as mp:
        yield prompt_samples.capture_all(mp)


@pytest.mark.parametrize(
    "sample", ["task-filter", "chat", "appeal-analysis", "appeal-analysis-with-pages", "appeal-letter"]
)
def test_every_feature_sends_the_recorded_request(captured, sample):
    expected = prompt_samples.golden(sample)
    assert captured[sample]["system_instruction"] == expected["system_instruction"], (
        f"The {sample} instructions changed. If that is on purpose (a new prompt version), run "
        "`python -m tests.prompt_samples --update` and review the diff."
    )
    assert captured[sample]["contents"] == expected["contents"]


# --- released versions are frozen ---------------------------------------------------------------

def lock() -> dict:
    return json.loads(prompts.LOCK_FILE.read_text(encoding="utf-8"))


def version_files() -> dict:
    return {f"{p.parent.name}@{p.stem}": p for p in prompts.PROMPTS_DIR.glob("*/v*.md")}


def test_a_released_version_is_never_edited():
    recorded = lock()
    for key, path in version_files().items():
        assert key in recorded, f"{key} is new: add it to app/prompts/versions.lock.json (see app/prompts.py)"
        assert file_hash(path) == recorded[key], (
            f"{path.relative_to(APP_DIR)} was edited. Released versions are frozen: add the next version instead."
        )
    assert set(recorded) == set(version_files()), "versions.lock.json lists a version file that doesn't exist"


def test_every_prompt_has_its_active_version_and_a_changelog_entry_for_each_version():
    for name, version in prompts.ACTIVE.items():
        assert version in prompts.versions(name)
        changelog = (prompts.PROMPTS_DIR / name / "CHANGELOG.md").read_text(encoding="utf-8")
        for v in prompts.versions(name):
            assert f"## {v} " in changelog or f"## {v}\n" in changelog, f"{name}/CHANGELOG.md has no entry for {v}"


def test_no_system_prompt_is_written_in_the_code_any_more():
    for path in APP_DIR.glob("*.py"):
        source = path.read_text(encoding="utf-8")
        assert not re.search(r"^\w*(PROMPT|RULES)\w* = f?\"\"\"", source, re.M), (
            f"{path.name} has a prompt in the code: move it to app/prompts/ (US 5.1.4)"
        )


# --- loading ------------------------------------------------------------------------------------

def test_load_by_name_and_version():
    active = prompts.load("chat")
    assert (active.name, active.version, active.id) == ("chat", "v2", "chat@v2")
    assert prompts.load("chat", "v2") == active
    assert "study assistant" in active.text and not active.text.endswith("\n")


def test_placeholders_are_filled_and_none_may_be_missing():
    text = prompts.load("appeal-analysis", hidden_text="[הוסתר]").text
    assert "[הוסתר]" in text and "{{" not in text
    with pytest.raises(prompts.PromptError, match="hidden_text"):
        prompts.load("appeal-analysis")


@pytest.mark.parametrize("name, version", [("chat", "v99"), ("nope", "v1"), ("../config", "v1"), ("chat", "1")])
def test_unknown_or_bad_names_and_versions_are_refused(name, version):
    with pytest.raises(prompts.PromptError):
        prompts.load(name, version)


def test_prompt_versions_overrides():
    assert prompts.parse_overrides("") == {}
    assert prompts.parse_overrides(" chat:v2 , appeal-letter:v1") == {"chat": "v2", "appeal-letter": "v1"}
    assert prompts.active_version("chat", "chat:v3") == "v3"
    assert prompts.active_version("task-filter", "chat:v3") == prompts.ACTIVE["task-filter"]
    for bad in ["chat", "chat:2", "unknown:v1", "chat=v2"]:
        with pytest.raises(prompts.PromptError):
            prompts.parse_overrides(bad)


@pytest.fixture
def chat_v50(tmp_path, monkeypatch):
    """A copy of the prompts folder with a chat v50, so a test can switch to it."""
    for path in prompts.PROMPTS_DIR.glob("*/v*.md"):
        target = tmp_path / path.parent.name / path.name
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(path.read_bytes())
    (tmp_path / "chat" / "v50.md").write_text("You are the TEST v50 assistant.\n", encoding="utf-8")
    monkeypatch.setattr(prompts, "PROMPTS_DIR", tmp_path)
    prompts._read.cache_clear()
    yield
    prompts._read.cache_clear()


def test_prompt_versions_switches_the_prompt_a_feature_sends_and_the_log_says_which(chat_v50, monkeypatch, caplog):
    sent = []
    fake = SimpleNamespace(models=SimpleNamespace(generate_content=lambda **kw: sent.append(kw) or SimpleNamespace(
        text="ok", function_calls=None, candidates=[], usage_metadata=None
    )))
    monkeypatch.setattr(genai, "Client", lambda **kwargs: fake)
    settings = Settings(_env_file=None, supabase_url="", gemini_api_key="k", prompt_versions="chat:v50")

    with caplog.at_level(logging.INFO, logger="app.ai_gateway"):
        chat.answer([chat.ChatMessage(role="user", content="Hi")], settings)

    instructions = sent[0]["config"].system_instruction
    assert instructions.startswith("You are the TEST v50 assistant.\nToday is")
    assert any("chat [chat@v50]" in r.getMessage() for r in caplog.records)


def test_the_log_names_the_prompt_version_by_default(captured, caplog):
    # capture_all already ran every feature; run the chat once more to look at its log line.
    sent = []
    fake = SimpleNamespace(models=SimpleNamespace(generate_content=lambda **kw: sent.append(kw) or SimpleNamespace(
        text="ok", function_calls=None, candidates=[], usage_metadata=None
    )))
    with pytest.MonkeyPatch.context() as mp, caplog.at_level(logging.INFO, logger="app.ai_gateway"):
        mp.setattr(genai, "Client", lambda **kwargs: fake)
        settings = Settings(_env_file=None, supabase_url="", gemini_api_key="k")
        chat.answer([chat.ChatMessage(role="user", content="Hi")], settings)
    assert any("chat [chat@v2]" in r.getMessage() for r in caplog.records)


def test_the_comparison_script_runs_each_version_and_writes_a_report(chat_v50, monkeypatch, tmp_path):
    from scripts import prompt_regression

    sent = []
    fake = SimpleNamespace(models=SimpleNamespace(generate_content=lambda **kw: sent.append(kw) or SimpleNamespace(
        text=f"answer {len(sent)}", function_calls=None, candidates=[], usage_metadata=None
    )))
    monkeypatch.setattr(genai, "Client", lambda **kwargs: fake)
    monkeypatch.setattr(prompt_regression, "get_settings", lambda: Settings(
        _env_file=None, supabase_url="", gemini_api_key="k"
    ))
    out = tmp_path / "report.md"
    assert prompt_regression.main(["chat", "v1", "v50", "--out", str(out)]) == 0

    report = out.read_text(encoding="utf-8")
    assert "### chat@v1" in report and "### chat@v50" in report
    assert "answer 1" in report and "answer 2" in report
    assert sent[1]["config"].system_instruction.startswith("You are the TEST v50 assistant.")


def test_task_filter_does_not_hide_activities_that_share_a_title():
    """Lecturers reuse one name for several submissions; each moodle_id is its own activity (task-filter v2)."""
    text = prompts.load("task-filter").text
    assert "duplicates of another item" not in text
    assert "NOT duplicates" in text
