"""Shared test setup.

Rate limiting (US 3.1.4) is switched off for the whole test run: the older tests call the sync
endpoint many times from one test client and must not trip the quota. tests/test_rate_limit.py
switches it on explicitly. The variable is set here, before the app is imported, and wins over .env.
"""
import os

os.environ["RATE_LIMIT_ENABLED"] = "false"
