"""Peak-load test: 500 students at once (User Story 1.2.4, AB#221, task AB#225).

Every simulated student signs in, then loads the dashboard (tasks + summary) and syncs from time to
time, like the night before a deadline. The run passes when there are 0 failures: no 502 (the
database could not be reached in time) and no other 5xx. While it runs, watch the database
connections with docs/performance/connections.sql. Details: docs/database/connection-pooling.md

Setup (once):   pip install locust
Environment (never in this file): SUPABASE_URL, SUPABASE_KEY (anon), LOAD_TEST_EMAIL, LOAD_TEST_PASSWORD.
All simulated students share that one test account, so every request reads and writes the same rows:
a harder case for the database than 500 different students.

  locust -f backend/loadtests/peak_load.py --host http://localhost:8000 --headless -u 500 -r 50 -t 3m

Switch off the rate limit for the run (RATE_LIMIT_ENABLED=false), otherwise one account is limited
to 10 syncs a minute and the run measures the limiter instead of the database.
"""
import os
import random

from locust import HttpUser, between, events, task


class Student(HttpUser):
    wait_time = between(1, 5)

    def on_start(self):
        url = os.environ["SUPABASE_URL"].rstrip("/") + "/auth/v1/token?grant_type=password"
        response = self.client.post(
            url,
            json={"email": os.environ["LOAD_TEST_EMAIL"], "password": os.environ["LOAD_TEST_PASSWORD"]},
            headers={"apikey": os.environ["SUPABASE_KEY"]},
            name="(sign in to Supabase)",
        )
        response.raise_for_status()
        self.headers = {"Authorization": f"Bearer {response.json()['access_token']}"}

    @task(5)
    def open_dashboard(self):
        self.client.get("/api/tasks", headers=self.headers, name="GET /api/tasks")
        self.client.get("/api/tasks/summary", headers=self.headers, name="GET /api/tasks/summary")

    @task(1)
    def sync(self):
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
