"""One shared HTTPS connection pool to Supabase per process (User Story 1.2.4, task AB#578).

Only the connections are shared. Each request's PostgREST client carries its own student's token, and
the shared client never does: two students in parallel threads must each reach Supabase with their own
`Authorization`, or Row Level Security would show one student the other's tasks.
"""
import threading

import httpx
import pytest

from app import supabase_http
from app.config import Settings
from app.db import SupabaseStore

SETTINGS = Settings(_env_file=None, supabase_url="https://p.supabase.co", supabase_key="anon-key",
                    db_timeout_seconds=7, db_connect_timeout_seconds=3)


@pytest.fixture(autouse=True)
def fresh_pool():
    supabase_http.close_all()
    yield
    supabase_http.close_all()


def test_every_store_in_a_process_uses_the_same_connection_pool():
    first = SupabaseStore(SETTINGS, "token-a")
    second = SupabaseStore(SETTINGS, "token-b")
    assert first._client.session is second._client.session
    assert first._client.session is supabase_http.shared_client(SETTINGS)


def test_the_shared_client_carries_no_token_and_keeps_the_timeouts():
    store = SupabaseStore(SETTINGS, "token-a")
    shared = store._client.session
    assert "authorization" not in {k.lower() for k in shared.headers}
    assert "apikey" not in {k.lower() for k in shared.headers}
    assert shared.timeout == httpx.Timeout(7, connect=3)  # US 3.2.3
    # The token is on this request's PostgREST client only.
    assert store._client.headers["Authorization"] == "Bearer token-a"


def test_two_students_in_parallel_each_send_their_own_token():
    seen: list[tuple[str, str]] = []
    both_inside = threading.Barrier(2, timeout=5)
    lock = threading.Lock()

    def supabase(request: httpx.Request) -> httpx.Response:
        both_inside.wait()  # both requests are in flight at the same moment
        with lock:
            seen.append((request.url.params.get("user_id", ""), request.headers.get("Authorization", "")))
        return httpx.Response(200, json=[])

    shared = httpx.Client(transport=httpx.MockTransport(supabase))
    errors = []

    def student(user: str, token: str) -> None:
        try:
            SupabaseStore(SETTINGS, token, http_client=shared).list_tasks(user, include_filtered=True)
        except Exception as e:  # pragma: no cover - reported below
            errors.append(e)

    students = (("alice", "token-alice"), ("bob", "token-bob"))
    threads = [threading.Thread(target=student, args=(user, token)) for user, token in students]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)

    assert errors == []
    assert sorted(seen) == [("eq.alice", "Bearer token-alice"), ("eq.bob", "Bearer token-bob")]
    assert "authorization" not in {k.lower() for k in shared.headers}


def test_many_parallel_requests_never_mix_tokens():
    seen = []
    lock = threading.Lock()

    def supabase(request: httpx.Request) -> httpx.Response:
        with lock:
            seen.append((request.url.params["user_id"], request.headers["Authorization"]))
        return httpx.Response(200, json=[])

    shared = httpx.Client(transport=httpx.MockTransport(supabase))

    def student(i: int) -> None:
        SupabaseStore(SETTINGS, f"token-{i}", http_client=shared).list_tasks(f"user-{i}", True)

    threads = [threading.Thread(target=student, args=(i,)) for i in range(40)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(10)

    assert len(seen) == 40
    assert all(auth == f"Bearer token-{user.removeprefix('eq.user-')}" for user, auth in seen)


def test_requests_carry_the_apikey_and_go_to_the_rest_api():
    requests = []

    def supabase(request):
        requests.append(request)
        return httpx.Response(200, json=[])

    shared = httpx.Client(transport=httpx.MockTransport(supabase))
    SupabaseStore(SETTINGS, "t", http_client=shared).list_tasks("u", True)
    assert requests[0].headers["apikey"] == "anon-key"
    assert str(requests[0].url).startswith("https://p.supabase.co/rest/v1/tasks")


def test_close_all_closes_and_a_new_client_is_made_after():
    first = supabase_http.shared_client(SETTINGS)
    supabase_http.close_all()
    assert first.is_closed
    assert supabase_http.shared_client(SETTINGS) is not first


def test_a_store_never_closes_the_shared_pool():
    """postgrest-py marks a session it was given as its own; SupabaseStore undoes that."""
    store = SupabaseStore(SETTINGS, "token-a")
    assert store._client._owns_session is False
    store._client.aclose()  # what a future `with` block would call
    assert not supabase_http.shared_client(SETTINGS).is_closed
