"""Sanity checks for the GitHub Actions CI workflow (User Story 1.4.2)."""
from pathlib import Path
import re

REPO_ROOT = Path(__file__).resolve().parents[2]
CI_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci.yml"


def _workflow_text() -> str:
    assert CI_WORKFLOW.exists(), f"Missing CI workflow at {CI_WORKFLOW}"
    return CI_WORKFLOW.read_text(encoding="utf-8")


def test_ci_workflow_triggers_on_main_push_and_pr():
    text = _workflow_text()
    assert re.search(r"(?m)^\s*push:\s*$", text)
    assert re.search(r"(?m)^\s*pull_request:\s*$", text)
    assert "branches: [main]" in text


def test_ci_workflow_uses_minimal_permissions_and_concurrency():
    text = _workflow_text()
    assert "contents: read" in text
    assert "cancel-in-progress: true" in text


def test_ci_workflow_defines_expected_jobs():
    text = _workflow_text()
    for job in ("backend:", "frontend:", "extension:", "secret-scan:", "docker-build:"):
        assert re.search(rf"(?m)^  {re.escape(job)}\s*$", text), f"Missing job {job}"


def test_ci_workflow_runs_all_component_checks():
    text = _workflow_text()
    assert 'python-version: "3.12"' in text
    assert "run: pytest" in text
    assert 'node-version: "22"' in text
    assert "run: npm ci" in text
    assert "run: npm test" in text
    assert "run: npm run build" in text
    assert "gitleaks/gitleaks-action@v2" in text
    assert "docker compose config --quiet" in text
    assert "needs: [backend, frontend, extension]" in text
