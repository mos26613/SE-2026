"""Load test for the login-token check (User Story 1.1.4, AB#201, task 1.1.4.3).

Compares the time of an API call with local JWT verification (JWKS_LOCAL_VERIFY=true, the default)
and with asking Supabase about every token (JWKS_LOCAL_VERIFY=false). Everything else in the call is
the same, so the difference between the two runs is the cost of the token check.

Setup (once):   pip install locust
Needs a test student that exists in Supabase. Put the details in the environment, not in this file:

  PowerShell:
    $env:SUPABASE_URL="https://xxxx.supabase.co"; $env:SUPABASE_KEY="<anon key>"
    $env:LOAD_TEST_EMAIL="student@example.com";   $env:LOAD_TEST_PASSWORD="..."
    locust -f backend/loadtests/locustfile.py --host http://localhost:8000 --headless -u 20 -r 5 -t 60s

Run it twice (JWKS_LOCAL_VERIFY=true, then false, restarting the backend in between) and compare the
median and 95th percentile of "GET /api/tasks" in the printed table. Details: docs/performance/auth_latency.md
"""
import os

from locust import HttpUser, between, task


class Student(HttpUser):
    wait_time = between(0.1, 0.5)

    def on_start(self):
        # Sign in once per simulated student, the way the dashboard does.
        url = os.environ["SUPABASE_URL"].rstrip("/") + "/auth/v1/token?grant_type=password"
        response = self.client.post(
            url,
            json={"email": os.environ["LOAD_TEST_EMAIL"], "password": os.environ["LOAD_TEST_PASSWORD"]},
            headers={"apikey": os.environ["SUPABASE_KEY"]},
            name="(sign in to Supabase)",
        )
        response.raise_for_status()
        self.headers = {"Authorization": f"Bearer {response.json()['access_token']}"}

    @task
    def read_tasks(self):
        self.client.get("/api/tasks", headers=self.headers, name="GET /api/tasks")
