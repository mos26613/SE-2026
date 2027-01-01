"""Versioned system prompts, managed in one place (User Story 5.1.4, AB#38).

Every system prompt the backend sends to Gemini lives in a file:

    app/prompts/<name>/<version>.md      e.g. app/prompts/chat/v1.md
    app/prompts/<name>/CHANGELOG.md      what changed in each version, and why

`load("chat")` returns the active version of a prompt; `load("chat", "v2")` a given one. The active
versions are in ACTIVE below. To try another version without changing code, set PROMPT_VERSIONS in
.env, for example `PROMPT_VERSIONS=chat:v2,appeal-analysis:v1`, and restart.

A prompt may contain {{placeholders}} for values that live in the code (the [הוסתר] marker, the
letter's blanks); load() fills them in and refuses a prompt with a placeholder left over.

Rules (checked by tests/test_prompts.py):
- A released version file is never edited. To change a prompt, add the next version, describe it
  in CHANGELOG.md, record it in versions.lock.json and switch ACTIVE.
- What each feature sends for fixed sample inputs is recorded in tests/golden/prompts/; a change
  shows up there as a diff to review. scripts/prompt_regression.py compares real Gemini answers.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

PROMPTS_DIR = Path(__file__).parent / "prompts"
LOCK_FILE = PROMPTS_DIR / "versions.lock.json"

# The version each feature uses. Change it here (in a PR) when a new version is ready.
ACTIVE: dict[str, str] = {
    "task-filter": "v2",  # ai_filter.py: sorts the scraped Moodle items (US 3.3.1); v2: same titles are not duplicates
    # chat.py: the study assistant (US 5.3.1); today's date is added after it; v2: reminder rules
    "chat": "v2",
    # appeal.py: grounds for an appeal (US 5.4.1); v2: headings, VERDICT, plain math (Bug AB#640)
    "appeal-analysis": "v2",
    "appeal-pages": "v1",  # appeal.py: added when exam pages are attached (US 5.4.5)
    # appeal_letter.py: the letter (US 5.4.2); v2 streams (US 5.4.3); v3 tones (US 5.4.4); v4 Bug AB#640
    "appeal-letter": "v4",
}

_NAME = re.compile(r"^[a-z0-9-]+$")
_VERSION = re.compile(r"^v[0-9]+$")
_PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")


class PromptError(LookupError):
    """An unknown prompt or version, a bad PROMPT_VERSIONS value, or a placeholder without a value."""


@dataclass(frozen=True)
class Prompt:
    name: str
    version: str
    text: str

    @property
    def id(self) -> str:
        """"chat@v1": for the logs, so every AI call says which prompt version it used."""
        return f"{self.name}@{self.version}"


def parse_overrides(value: str) -> dict[str, str]:
    """PROMPT_VERSIONS ("chat:v2, appeal-analysis:v1") as {name: version}. Empty means none."""
    overrides = {}
    for item in filter(None, (part.strip() for part in (value or "").split(","))):
        name, _, version = item.partition(":")
        name, version = name.strip(), version.strip()
        if name not in ACTIVE or not _VERSION.match(version):
            raise PromptError(f"PROMPT_VERSIONS: {item!r} is not <prompt>:v<number> with a known prompt")
        overrides[name] = version
    return overrides


def active_version(name: str, overrides: str = "") -> str:
    if name not in ACTIVE:
        raise PromptError(f"Unknown prompt {name!r}")
    return parse_overrides(overrides).get(name, ACTIVE[name])


def load(name: str, version: str | None = None, *, overrides: str = "", **values: object) -> Prompt:
    """The prompt `name` at `version` (default: the active one, after `overrides`), filled in with `values`."""
    version = version or active_version(name, overrides)
    text = _read(name, version)

    def fill(match: re.Match) -> str:
        key = match.group(1)
        if key not in values:
            raise PromptError(f"Prompt {name}@{version} needs a value for {{{{{key}}}}}")
        return str(values[key])

    return Prompt(name, version, _PLACEHOLDER.sub(fill, text))


@lru_cache(maxsize=None)
def _read(name: str, version: str) -> str:
    if not _NAME.match(name) or not _VERSION.match(version):
        raise PromptError(f"Bad prompt name or version: {name!r} {version!r}")
    path = PROMPTS_DIR / name / f"{version}.md"
    if not path.is_file():
        raise PromptError(f"No prompt file {path.relative_to(PROMPTS_DIR.parent)}")
    # The file ends with one newline for editors; the prompt itself doesn't.
    return path.read_text(encoding="utf-8").removesuffix("\n")


def versions(name: str) -> list[str]:
    """Every version of a prompt that has a file, oldest first."""
    found = [p.stem for p in (PROMPTS_DIR / name).glob("v*.md") if _VERSION.match(p.stem)]
    return sorted(found, key=lambda v: int(v[1:]))
