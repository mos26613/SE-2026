"""Compare two versions of a prompt on real Gemini (User Story 5.1.4, AB#38, task 130).

Sends the fixed sample inputs of tests/prompt_samples.py through the real feature code, once per
version, and writes the answers side by side to a Markdown report. Uses GEMINI_API_KEY from .env and
real Gemini calls (they don't count toward any student's quota). Not run in CI.

Run in backend\\ with the venv active:
    python -m scripts.prompt_regression chat v1 v2
    python -m scripts.prompt_regression appeal-analysis v1 v2 --out compare.md

Gemini's answers vary a little from run to run even for the same prompt, so read the report for
real differences (scope, tone, format, invented facts), not for exact words.
"""
from __future__ import annotations

import argparse
import base64
import json
import sys
from pathlib import Path

from app import ai_filter, appeal, appeal_letter, chat, prompts
from app.config import get_settings
from app.models import TaskIn
from tests import prompt_samples as samples

# Which samples use each prompt.
SAMPLES_FOR = {
    "task-filter": ["task-filter"],
    "chat": ["chat"],
    "appeal-analysis": ["appeal-analysis", "appeal-analysis-with-pages"],
    "appeal-pages": ["appeal-analysis-with-pages"],
    "appeal-letter": ["appeal-letter"],
}


def run_sample(sample: str, settings) -> str:
    if sample == "task-filter":
        results = ai_filter.classify_tasks([TaskIn(**t) for t in samples.TASKS], settings)
        return json.dumps({k: v.model_dump() for k, v in results.items()}, ensure_ascii=False, indent=2)
    if sample == "chat":
        return chat.answer([chat.ChatMessage(**m) for m in samples.CHAT], settings)
    if sample == "appeal-analysis":
        return appeal.analyze(appeal.AppealRequest(**samples.APPEAL), settings)
    if sample == "appeal-analysis-with-pages":
        page = base64.b64encode(samples.PAGE_PNG).decode()
        return appeal.analyze_with_pages(appeal.AppealWithPagesRequest(**samples.APPEAL, pages=[page]), settings)
    if sample == "appeal-letter":
        req = appeal_letter.AppealLetterRequest(**samples.APPEAL, analysis=samples.ANALYSIS)
        return appeal_letter.write_letter(req, settings).letter
    raise ValueError(sample)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("prompt", choices=sorted(prompts.ACTIVE))
    parser.add_argument("versions", nargs="+", help="e.g. v1 v2")
    parser.add_argument("--out", type=Path, help="write the report here instead of printing it")
    args = parser.parse_args(argv)

    base = get_settings()
    if not base.gemini_api_key:
        sys.exit("GEMINI_API_KEY is not set in .env")
    missing = [v for v in args.versions if v not in prompts.versions(args.prompt)]
    if missing:
        have = ", ".join(prompts.versions(args.prompt))
        sys.exit(f"No such version of {args.prompt}: {', '.join(missing)} (have {have})")

    lines = [f"# Prompt comparison: {args.prompt} ({', '.join(args.versions)})", f"Model: {base.gemini_model}", ""]
    for sample in SAMPLES_FOR[args.prompt]:
        lines += [f"## Sample: {sample}", ""]
        for version in args.versions:
            settings = base.model_copy(update={"prompt_versions": f"{args.prompt}:{version}"})
            try:
                answer = run_sample(sample, settings)
            except Exception as e:  # show the failure in the report and go on with the others
                answer = f"(failed: {e})"
            lines += [f"### {args.prompt}@{version}", "", "```", answer.strip(), "```", ""]
            print(f"{sample} with {version}: done", file=sys.stderr)

    report = "\n".join(lines)
    if args.out:
        args.out.write_text(report, encoding="utf-8")
        print(f"Report written to {args.out}", file=sys.stderr)
    else:
        print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
