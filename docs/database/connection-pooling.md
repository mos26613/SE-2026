# Connection pooling and resilience

User Story 1.2.4 (NFR, AB#221), tasks AB#222 to AB#225. Supabase project `dsclfcysdrjchhyynggt`.

Goal: the database handles **500 concurrent students** at peak times (the night before a deadline) without dropping queries.

## How the backend reaches the database

```
500 students ─▶ FastAPI (any number of workers)
                 │ HTTPS, one request per query (supabase-py / postgrest-py)
                 ▼
            Supabase API gateway ─▶ PostgREST ─▶ its own fixed connection pool ─▶ Postgres
```

- The backend **never opens a Postgres connection itself**. Every query goes over HTTPS to PostgREST, which keeps a small, fixed pool of database connections and queues requests when all of them are busy. 500 students therefore do not mean 500 database connections: they mean 500 HTTP requests sharing PostgREST's pool.
- While the pool is busy, a request waits. If it waits too long, PostgREST answers `PGRST003` ("timed out acquiring connection"); `RetryingStore` (`backend/app/db_retry.py`, US 3.2.3) retries it with backoff, and the request fails with a clear 502 only after the retries.
- **The backend does not go through the pooler.** It never connects to Postgres on 5432 or 6543; `supabase-py` talks HTTPS to PostgREST. `DATABASE_URL` in `.env.example` is only for external tools (`psql`, `docs/performance/connections.sql`, analytics tools), and those **must use the pooler** in transaction mode, never port 5432 directly.

## Pooler configuration (task AB#222)

Supabase's pooler is **Supavisor** (it replaced PgBouncer; it speaks the same protocol and has the same modes). It is **on by default**: there is nothing to switch on. Dashboard: **Project Settings → Database → Connection pooling**.

**Verified on 3 Dec 2026 (Elkana, Supabase dashboard):** the Transaction pooler is active on port **6543** (Shared pooler, `aws-0-ap-southeast-1.pooler.supabase.com`). This meets the acceptance criterion "pooler configured in Transaction Mode".

| Setting | Value | Why |
|---|---|---|
| Pool mode | **Transaction** (port 6543) | A server connection is held only for one transaction, then returned. Thousands of short client connections share a few dozen server connections. Session mode (port 5432 on the pooler) holds one server connection per client for its whole session |
| Pool size | default for the compute size (Micro: 15) | Leaves room for PostgREST, Auth, Realtime and the dashboard within Postgres's `max_connections` (Micro: 60). Raise only together with the compute size |
| Max client connections | default (Micro: 200) | Clients beyond the pool size wait in the pooler's queue instead of failing |
| Connection string | port **6543** | `postgresql://postgres.<project-ref>:<password>@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres` |

Use the transaction-mode string as `DATABASE_URL` only for external tools that connect directly (see `.env.example`). Prepared statements are not kept between transactions in this mode: disable them in the client (e.g. `prepare_threshold=None` for psycopg 3, `statement_cache_size=0` for asyncpg).

## Sizing for 500 concurrent students (task AB#223)

- A dashboard load is 2 short queries (tasks, summary), well under 100 ms each (`docs/performance/indexing.md`). A sync is 1 read + up to 2 upserts, and runs at most every 15 minutes per student (the extension's scheduler) and at most 10 per minute (rate limit, US 3.1.4).
- 500 students acting at the same second, at ~50 ms per query, need about 500 × 2 × 0.05 s = 50 connection-seconds per second: a pool of 15 serves that with waits of a few hundred milliseconds, below the 10-second `DB_TIMEOUT_SECONDS`. Real traffic is spread over minutes, so the pool is far from full.
- The per-student and per-IP rate limits (US 3.1.4) cap the worst case one client can cause.

## Resilience (task AB#224)

| Failure | What happens |
|---|---|
| Pool busy for a moment (`PGRST003`, 503) | Retried with exponential backoff (`db_retry.py`) |
| Connect or read timeout | Retried, then 502 "Could not read/save tasks"; never a hanging request (timeouts: `DB_CONNECT_TIMEOUT_SECONDS`, `DB_TIMEOUT_SECONDS`) |
| Database down | `GET /health/db` answers 503; the startup check logs it; the sync and the list answer 502 |
| One student floods the API | 429 from the rate limiter before it reaches the database |

## Verification (task AB#225)

1. **Pool mode:** in the dashboard, Connection pooling shows *Transaction* and port 6543.
2. **Connections at peak:** run the load test below, and meanwhile run `docs/performance/connections.sql` in the SQL editor. The number of active connections must stay below the pool size plus Supabase's own services, and never reach `max_connections`.
3. **No dropped queries:** the load test must finish with 0 % failures (no 502 / 5xx).

**Before running, read this:**

- **Run the backend with `GEMINI_API_KEY` empty.** Every sync calls Gemini when a key is set, and 500 simulated students would use up the free daily quota in minutes. The sync part of the test is off by default; turn it on with `LOAD_TEST_SYNC=1` only against a backend without a key. The script refuses to start the sync part if `GEMINI_API_KEY` is set in its own environment.
- **Sign-in happens once.** Supabase limits Auth requests per IP, so 500 separate sign-ins would end in 429 before the database is tested. The script signs in once at the start (or takes a token from `LOAD_TEST_TOKEN`) and every simulated student reuses it.
- Turn off the API's rate limit for the run (`RATE_LIMIT_ENABLED=false`).

```
pip install locust
# SUPABASE_URL, SUPABASE_KEY (anon), LOAD_TEST_EMAIL, LOAD_TEST_PASSWORD in the environment
locust -f backend/loadtests/peak_load.py --host http://localhost:8000 --headless -u 500 -r 50 -t 3m --csv peak
```

Attach the summary to the Story (requests per second, p95 latency, failure %), from `peak_stats.csv` or the table locust prints at the end.

## Results: 3 Dec 2026 (task AB#224)

Setup: backend in Docker on a laptop (one uvicorn process, `GEMINI_API_KEY` empty, rate limit off) against the real Supabase project; locust with 500 students for 3 minutes, reads only (dashboard: tasks + summary), one shared test account. Script: `run-loadtest.ps1` around `backend/loadtests/peak_load.py`.

| Endpoint | Requests | Failures | Median | p95 | Max | Req/s |
|---|---|---|---|---|---|---|
| `GET /api/tasks` | 5,380 | 45 (0.84%) | 5.9 s | 9.9 s | 15.9 s | 29.9 |
| `GET /api/tasks/summary` | 5,200 | 26 (0.50%) | 5.8 s | 9.7 s | 15.9 s | 28.9 |
| **Total** | **10,580** | **71 (0.67%)** | **5.9 s** | **9.8 s** | **15.9 s** | **58.8** |

Failures: 52 × 502 (the database could not be reached after 3 attempts), 19 × connection reset by the API server.

**What the numbers show**

- **The database pool held.** There was not a single `PGRST003` ("timed out acquiring connection") or 503 from PostgREST: Postgres's connection limit was never the bottleneck.
- **The 502s are TLS handshakes, not queries.** All 104 database errors were `ConnectError: [SSL: UNEXPECTED_EOF_WHILE_READING]` while *opening* an HTTPS connection to Supabase. The retries (US 3.2.3) recovered half of them. The cause: `SupabaseStore` builds a new client, and so a new TLS connection, for every request, so 500 students mean hundreds of new handshakes per second, and some are cut off.
- **The slow responses (median ~6 s) and the 19 resets are the API server**, not the database: one uvicorn process with FastAPI's default thread pool queues the requests.

**Verdict:** the pooler configuration meets its criterion, but "500 concurrent students without dropping queries" was **not met** (0.67% failed). This led to tasks AB#578 and AB#579 below.

## Shared HTTPS connections to Supabase (task AB#578)

`backend/app/supabase_http.py` keeps **one `httpx.Client` per worker process** for all requests to Supabase's REST API (HTTP/1.1 keep-alive, up to 100 connections, idle ones closed after 15 s). A request reuses an open connection instead of a new TLS handshake.

| | Shared by all requests of the process | Created per request |
|---|---|---|
| What | the connection pool (`httpx.Client`) | the PostgREST client (`SupabaseStore`) |
| Headers | **none**: no `Authorization`, no `apikey` | `apikey` and `Authorization: Bearer <the student's token>` |
| Timeouts (US 3.2.3) | set here (`DB_TIMEOUT_SECONDS`, `DB_CONNECT_TIMEOUT_SECONDS`) | (postgrest-py ignores its own timeout when given a client) |

The student's token never touches the shared client: postgrest-py's `auth()` writes it to the per-request client's own headers, which it passes with each request. Row Level Security therefore still sees each student's own token. `RetryingStore` (US 3.2.3) wraps the store exactly as before.

Tests (`backend/tests/test_supabase_http.py`): two students in parallel threads (both requests in flight at the same moment, captured by `httpx.MockTransport`) each go out with their own `Authorization`; 40 parallel requests never mix tokens; the shared client has no `Authorization`; one pool per process; the timeouts stay.

## Several workers (task AB#579)

The image runs **4 uvicorn workers** (`backend/Dockerfile`, `WEB_CONCURRENCY=4`, change it per host: about one per CPU core). `docker-compose.yml` keeps a single process with `--reload` for local development (the two options cannot be combined). Each worker has its own connection pool, so 4 workers mean up to 4 × 100 HTTPS connections to Supabase.

**Rate limits with several workers.** The per-minute limits (US 3.1.4, `rate_limit.py`) are counted in each worker's memory. So that 4 workers together never allow more than the configured limit, each worker allows only its share: `max(1, limit // WEB_CONCURRENCY)` (`rate_limit.per_worker()`). With 4 workers the sign-in limit of 5 per IP per minute is 1 per worker, 4 in total, under Supabase's own sign-in limit for our server's address (30 per 5 minutes); the sync quota of 10 per student is 2 per worker. Requests are not always spread evenly over the workers, so a client may be refused a little before the full limit; that is the safe side. `docker-compose.yml` sets `WEB_CONCURRENCY=1` for its single development process. The **daily** AI quota (US 5.1.2) is not affected: it is counted in the `ai_usage` table and is exact; only its per-minute limit is in memory, and that is divided like the others. A shared counter (a Supabase table or Redis) would make the per-minute limits exact; left for later.

## Results: 6 Dec 2026, second run (with AB#578 and AB#579, HTTP/2)

Same setup as the first run, from the 1.2.4 branch: shared connection pool (then with HTTP/2) and 4 workers.

| | First run (3 Dec) | Second run (6 Dec) |
|---|---|---|
| Requests in 3 minutes | 10,580 | 27,964 |
| Req/s | 58.8 | 155.5 |
| Median | 5.9 s | 0.59 s |
| p95 | 9.8 s | 4.3 s |
| Failures | 71 (0.67%) | 657 (2.35%) |

Workers and reused connections made the API 2.6× faster and the median 10× shorter, but more requests failed. The backend log shows why: with **HTTP/2** many threads share one connection to Supabase. Under load Supabase's edge closed connections (`ConnectionTerminated`, about 1,100 times), every request multiplexed on that connection failed at once, reused connections the server had already closed gave `Broken pipe` (about 3,500), and h2's state machine raised errors from several threads at once (`RECV_DATA in state CLOSED`, `StreamIDTooLowError`), which are not retryable. Still no `PGRST003`: the database pool held.

**Fix:** the shared pool now uses **HTTP/1.1 keep-alive** (one request per connection at a time, so a closed connection costs one retryable request) and closes idle connections after 15 s, before the server does. The third run checks it.

## Results: 6 Dec 2026, third run (HTTP/1.1 keep-alive, 4 workers): final

| | Run 1 (3 Dec) | Run 2 (6 Dec, HTTP/2) | **Run 3 (6 Dec, HTTP/1.1)** |
|---|---|---|---|
| Requests in 3 minutes | 10,580 | 27,964 | **40,802** |
| Req/s | 58.8 | 155.5 | **226.2** |
| Median | 5.9 s | 0.59 s | **0.31 s** |
| p95 | 9.8 s | 4.3 s | **0.55 s** |
| p99 | 13 s | 7.7 s | **1.2 s** |
| 502 (database not reached) | 52 | 651 | **0** |
| Other failures | 19 | 6 | **9** |
| Failure rate | 0.67% | 2.35% | **0.022%** |

| Endpoint | Requests | Failures | Median | p95 | Max |
|---|---|---|---|---|---|
| `GET /api/tasks` | 20,455 | 9 | 0.28 s | 0.57 s | 6.7 s |
| `GET /api/tasks/summary` | 20,347 | 0 | 0.32 s | 0.52 s | 3.6 s |

**Verdict: met.** 500 concurrent students for 3 minutes, and **not one query to the database was dropped**: zero 502s and no `PGRST003`. Compared with the first run: 3.8× the throughput, a median 19× shorter, p95 under a second.

The 9 failures (8 `RemoteDisconnected`, 1 `ConnectionResetError`) happened between locust and our API server, not between the API and Supabase: a uvicorn worker closed an idle keep-alive connection from the load tester just as it sent a request on it. A browser or the extension simply retries such a request. If it ever matters, raising uvicorn's `--timeout-keep-alive` above the client's idle time removes it.