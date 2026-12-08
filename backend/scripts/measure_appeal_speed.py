"""How fast is the appeal letter on the real Gemini? (User Story 5.4.3, AB#49, task 173)

Writes the sample letter of tests/prompt_samples.py several times through the real feature code
and prints each time, the median and the slowest. The acceptance criterion is under 5 seconds for
typical input. Uses GEMINI_API_KEY from .env; the calls don't count toward any student's quota.

Run in backend\\ with the venv active:
    python -m scripts.measure_appeal_speed            # 5 letters
    python -m scripts.measure_appeal_speed --runs 10
"""
from __future__ import annotations

import argparse
import statistics
import sys
import time

from app import appeal_letter
from app.config import get_settings
from tests import prompt_samples as samples

TARGET_SECONDS = 5.0


def time_letter(settings) -> float:
    req = appeal_letter.AppealLetterRequest(**samples.APPEAL, analysis=samples.ANALYSIS)
    started = time.perf_counter()
    appeal_letter.write_letter(req, settings)
    return time.perf_counter() - started


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--runs", type=int, default=5)
    args = parser.parse_args(argv)

    settings = get_settings()
    if not settings.gemini_api_key:
        sys.exit("GEMINI_API_KEY is not set in .env")
    print(f"Model: {settings.gemini_model}, {args.runs} letters")

    times = []
    for run in range(1, args.runs + 1):
        try:
            seconds = time_letter(settings)
        except Exception as e:  # a failed run is reported, not timed
            print(f"  run {run}: failed ({e})")
            continue
        times.append(seconds)
        print(f"  run {run}: {seconds:.2f} s")

    if not times:
        print("No letter was written.")
        return 1
    median, slowest = statistics.median(times), max(times)
    verdict = "OK" if slowest < TARGET_SECONDS else "too slow"
    print(f"Median {median:.2f} s, slowest {slowest:.2f} s: {verdict} (target under {TARGET_SECONDS:.0f} s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
