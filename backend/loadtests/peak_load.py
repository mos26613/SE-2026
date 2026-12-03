"""Peak-load test: 500 students at once (User Story 1.2.4, AB#221, task AB#224).

Every simulated student loads the dashboard (tasks + summary), like the night before a deadline, and,
when LOAD_TEST_SYNC=1, also syncs from time to time. The run passes when there are 0 failures: no 502
(the database could not be reached in time) and no other 5xx. While it runs, watch the database
connections with docs/performance/connections.sql. Details: docs/database/connection-pooling.md

READ BEFORE RUNNING
- Run the backend with GEMINI_API_KEY empty. With a key, every sync calls Gemini and 500 students use
  up the free daily quota in minutes. Syncs are off unless LOAD_TEST_SYNC=1, and this script refuses
  to start them if GEMINI_API_KEY is set in its own environment.
- Sign-in happens ONCE for the whole run (Supabase limits Auth requests per IP: 500 sign-ins would end
  in 429 before the database is tested). Every simulated student reuses the same access token.
  Either set LOAD_TEST_TOKEN to an access token, or LOAD_TEST_EMAIL + LOAD_TEST_PASSWORD (plus
  SUPABASE_URL and SUPABASE_KEY, the anon key) and the script signs in once at the start.
- Turn off the API's rate limit for the run (RATE_LIMIT_ENABLED=false on the backend).

  pip install locust
  locust -f backend/loadtests/peak_load.py --host http://localhost:8000 --headless -u 500 -r 50 -t 3m --csv peak

Supabase access tokens last an hour, so keep each run shorter than that (3 minutes is enough).
"""
import os
import random

import requests
from locust import HttpUser, between, events, task

SYNC_ENABLED = os.environ.get("LOAD_TEST_SYNC") == "1"
_token = {"value": os.environ.get("LOAD_TEST_TOKEN", "")}


@events.init.add_listener
def check_settings(environment, **kwargs):
    """Stop before any request if the run would burn the Gemini quota."""
    if SYNC_ENABLED and os.environ.get("GEMINI_API_KEY"):
        raise SystemExit(
            "LOAD_TEST_SYNC=1 with GEMINI_API_KEY set: the syncs would call Gemini 500 times a minute and use up "
            "the daily quota. Run the backend without GEMINI_API_KEY, unset it here, and try again."
        )


@events.test_start.add_listener
def sign_in_once(environment, **kwargs):
    """One sign-in for the whole run; all simulated students share the token."""
    if _token["value"]:
        return
    url = os.environ["SUPABASE_URL"].rstrip("/") + "/auth/v1/token?grant_type=password"
    response = requests.post(
        url,
        json={"email": os.environ["LOAD_TEST_EMAIL"], "password": os.environ["LOAD_TEST_PASSWORD"]},
        headers={"apikey": os.environ["SUPABASE_KEY"]},
        timeout=30,
    )
    if response.status_code != 200:
        try:
            body = response.json()
            reason = body.get("error_code") or body.get("error") or ""
            detail = body.get("msg") or body.get("error_description") or ""
        except ValueError:
            reason, detail = "", ""
        raise SystemExit(
            f"Sign-in for the load test failed (HTTP {response.status_code} {reason}: {detail}). "
            "Check the email and password, and that the account signs in with a password (not only Google)."
        )
    _token["value"] = response.json()["access_token"]


class Student(HttpUser):
    wait_time = between(1, 5)

    @property
    def headers(self):
        return {"Authorization": f"Bearer {_token['value']}"}

    @task(5)
    def open_dashboard(self):
        self.client.get("/api/tasks", headers=self.headers, name="GET /api/tasks")
        self.client.get("/api/tasks/summary", headers=self.headers, name="GET /api/tasks/summary")

    @task(1)
    def sync(self):
        if not SYNC_ENABLED:
            return
        tasks = [
            {"moodle_id": f"load-{i}", "title": f"Load test task {i}", "due_date": "2026-12-31T23:59:00+02:00"}
            for i in random.sample(range(50), 10)
        ]
        self.client.post("/api/tasks/sync", json={"tasks": tasks}, headers=self.headers, name="POST /api/tasks/sync")


@events.quitting.add_listener
def fail_on_errors(environment, **kwargs):
    """Exit code 1 if any request failed, so the run can be used as a pass/fail check."""
    if environment.stats.total.fail_ratio > 0:
        environment.process_exit_code = 1
