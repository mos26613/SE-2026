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
- Direct Postgres connections (migrations, `psql`, analytics tools, any future worker that uses a Postgres driver) **must go through the pooler** in transaction mode, never straight to port 5432.

## Pooler configuration (task AB#222)

Supabase runs the pooler (Supavisor, PgBouncer-compatible) in front of Postgres. In the dashboard: **Project Settings → Database → Connection pooling**.

| Setting | Value | Why |
|---|---|---|
| Pool mode | **Transaction** | A server connection is held only for one transaction, then returned. Thousands of short client connections share a few dozen server connections. Session mode would hold one server connection per client for its whole session |
| Pool size | default for the compute size (Micro: 15) | Leaves room for PostgREST, Auth, Realtime and the dashboard within Postgres's `max_connections` (Micro: 60). Raise only together with the compute size |
| Max client connections | default (Micro: 200) | Clients beyond the pool size wait in the pooler's queue instead of failing |
| Connection string | port **6543** (transaction mode) | `postgresql://postgres.<project>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres` |

Use the transaction-mode string in `.env` as `DATABASE_URL` for any tool that connects directly (see `.env.example`). Prepared statements are not kept between transactions in this mode: disable them in the client (e.g. `prepare_threshold=None` for psycopg 3, `statement_cache_size=0` for asyncpg).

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

```
pip install locust
# same environment variables as backend/loadtests/locustfile.py
locust -f backend/loadtests/peak_load.py --host http://localhost:8000 --headless -u 500 -r 50 -t 3m
```
