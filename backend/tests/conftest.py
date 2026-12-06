"""Shared test setup.

Rate limiting (US 3.1.4) is switched off for the whole test run: the older tests call the sync
endpoint many times from one test client and must not trip the quota. tests/test_rate_limit.py
switches it on explicitly. The variable is set here, before the app is imported, and wins over .env.

The daily AI quota (US 5.1.2) stays on, but its dev-mode usage rows are cleared before every test,
so each test starts the day with no AI requests used. tests/test_ai_quota.py tests the quota itself.
"""
import os

import pytest

os.environ["RATE_LIMIT_ENABLED"] = "false"


@pytest.fixture(autouse=True)
def _fresh_ai_usage():
    from app import ai_quota

    ai_quota._memory_usage.clear()
    yield
    ai_quota._memory_usage.clear()
