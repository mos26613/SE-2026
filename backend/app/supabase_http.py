"""One shared HTTPS connection pool to Supabase per process (User Story 1.2.4, task AB#578).

The load test of 3 Dec 2026 (docs/database/connection-pooling.md) showed the problem: every API
request built a new Supabase client, and with it a new HTTPS connection and TLS handshake. With 500
students that is hundreds of handshakes a second, and some were cut off (52 × 502).

Now each worker process keeps ONE `httpx.Client` for all its requests to Supabase's REST API. Its
connections stay open and are reused (HTTP/1.1 keep-alive), so a request usually skips the handshake.

Why HTTP/1.1 and not HTTP/2: the second load test (6 Dec) ran with HTTP/2, where many threads share one
connection. Under 500 students Supabase's edge closed connections (GOAWAY), every request multiplexed on
that connection failed at once, and h2's state machine raised errors from several threads
("RECV_DATA in state CLOSED", StreamIDTooLow). With HTTP/1.1 each request has a connection to itself;
a closed connection costs one request, which RetryingStore retries.

What is shared, and what is not:
- Shared: only the connection pool (this module's client). It has NO default headers: no
  Authorization, no apikey. It never carries a student's token.
- Per request: the PostgREST client (`SupabaseStore` in db.py). It holds its own headers, including
  `Authorization: Bearer <the student's token>`, and passes them with each request it sends through
  the shared pool. Row Level Security keeps working, because every request still goes out with the
  token of the student who made it. tests/test_supabase_http.py checks this with two students in
  parallel threads.

The timeouts of US 3.2.3 are set on the shared client (postgrest-py ignores its own timeout setting
when it is given a client), and RetryingStore still retries on top.
"""
from __future__ import annotations

import threading

import httpx

from .config import Settings

# Per worker process: up to 100 requests in flight at once (FastAPI's thread pool runs 40 per worker,
# plus headroom). With 4 workers that is up to 400 connections to Supabase's API gateway.
MAX_CONNECTIONS = 100
MAX_KEEPALIVE_CONNECTIONS = 100
# Close idle connections before the server does: reusing a connection the other side already closed
# was the "Broken pipe" in the second load test.
KEEPALIVE_SECONDS = 15

_clients: dict[tuple[float, float], httpx.Client] = {}
_lock = threading.Lock()


def shared_client(settings: Settings) -> httpx.Client:
    """The process-wide client for Supabase's REST API, created on first use.

    One client per timeout setting (in practice: one per process; tests use several settings).
    """
    key = (float(settings.db_timeout_seconds), float(settings.db_connect_timeout_seconds))
    with _lock:
        client = _clients.get(key)
        if client is None or client.is_closed:
            client = httpx.Client(
                timeout=httpx.Timeout(settings.db_timeout_seconds, connect=settings.db_connect_timeout_seconds),
                limits=httpx.Limits(
                    max_connections=MAX_CONNECTIONS,
                    max_keepalive_connections=MAX_KEEPALIVE_CONNECTIONS,
                    keepalive_expiry=KEEPALIVE_SECONDS,
                ),
                http2=False,  # see the module docstring
                follow_redirects=True,
            )
            _clients[key] = client
        return client


def close_all() -> None:
    """Close the shared clients (on shutdown, and in tests)."""
    with _lock:
        for client in _clients.values():
            client.close()
        _clients.clear()
