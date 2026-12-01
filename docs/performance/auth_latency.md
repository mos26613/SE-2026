# Login-token check: latency (US 1.1.4, AB#201)

**Requirement (NFR):** checking the login token (JWT) on an API request takes under 50 ms on average and
makes no network call.

## How it works

Supabase signs every access token with a private key (ES256). The matching **public** keys are published at
`<SUPABASE_URL>/auth/v1/.well-known/jwks.json` (JWKS). The backend (`app/auth.py`):

1. downloads the key set the first time it is needed and keeps it in memory (`JwksCache`);
2. checks every token locally: signature, issuer (`<SUPABASE_URL>/auth/v1`), audience (`authenticated`),
   expiry and that `sub` exists. No network call, a fraction of a millisecond;
3. downloads the keys again after `JWKS_CACHE_SECONDS` (1 hour), or when a token names a key we do not know
   (a key rotation), at most once per 30 seconds, so garbage tokens cannot flood Supabase;
4. keeps using the cached keys if a download fails.

Fallback to the old way (ask Supabase `get_user` for every token): tokens signed with the old shared secret
(HS256), a project whose key set is empty, or keys that cannot be downloaded and are not cached yet.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `JWKS_LOCAL_VERIFY` | `true` | `false` = ask Supabase about every token (the old behaviour) |
| `JWKS_CACHE_SECONDS` | `3600` | how long downloaded keys are kept |
| `JWT_AUDIENCE` | `authenticated` | the `aud` claim accepted |

## Trade-off

A locally checked token cannot know that its session was **revoked**. After the global sign-out of a password
reset (US 1.1.3) the old access token keeps working until it expires, **at most one hour** (refresh tokens
are revoked at once, so no new tokens are issued). Set `JWKS_LOCAL_VERIFY=false` if a revoked session must stop
working immediately, at the price of one Supabase call per request. Decision for now: accept the one-hour
limit. The same limit is described from the password reset side in `docs/security/password-reset.md`
(US 1.1.3), together with the other option: a shorter *JWT expiry* in the Supabase dashboard.

## How it was measured

- **Unit test** (`tests/test_auth_jwks.py::test_verification_takes_well_under_50_ms_on_average`): 300
  verifications of a real ES256 token must average under 50 ms. Runs in the normal test suite.
- **Load test** (`loadtests/locustfile.py`, Locust): the same API call with `JWKS_LOCAL_VERIFY=true` and
  `false`. The difference is the cost of the token check. Fill in the table after running it:

Setup: 20 simulated students (spawn rate 5 per second), 60 seconds, `GET /api/tasks`, one run each, on the
same machine (backend in Docker, real Supabase project). Run on 1 Dec 2026.

| Run | Median | 95th percentile | Requests in 60 s | Failed |
| --- | --- | --- | --- | --- |
| `JWKS_LOCAL_VERIFY=false` (ask Supabase) | 880 ms | 2100 ms | 774 (about 13/s) | 2 (HTTP 401) |
| `JWKS_LOCAL_VERIFY=true` (local) | 400 ms | 1400 ms | 1263 (21.2/s) | 0 |

Local verification cut the median by about 55 %, the 95th percentile by about a third and raised the
throughput by about 60 %. The backend log of the "ask Supabase" run holds about two `/auth/v1/user` calls per
request (1547 for 774 requests); the local run downloads the key set once and makes none.

These numbers are the **whole** API call, which also reads the tasks from Supabase over the network, so they
are not the cost of the token check alone: that part is measured by the unit test (well under 50 ms) and is
what the difference between the two rows shows. One run each on a laptop: expect some variation.
