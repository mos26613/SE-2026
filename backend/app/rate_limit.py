"""Rate limiting: the whole API (User Story 1.3.3, AB#236), and lower limits for the sync endpoint
(User Story 3.1.4, AB#381), sign-in (task 1.1.2.5, AB#577) and the AI endpoints (US 5.1.2, AB#36).

The whole API: one IP address may send `api_rate_limit_per_minute` (100) requests per minute, to all
endpoints together, so a new or forgotten endpoint is never unprotected. Only /health is not counted
(Docker's health check must always get an answer), nor are CORS preflights, which CORSMiddleware answers
before they get here. The lower limits below come on top of it.

Requests to the endpoints listed in RULES are counted in a sliding one-minute window. Over the quota the
request is stopped with 429 Too Many Requests and a Retry-After header, before it reaches the (slow,
paid) AI filter or the database. Two counters protect an endpoint, one on each side of the login check:

  * per IP address, in a middleware that runs BEFORE the login check: a higher ceiling
    (`rate_limit_ip_per_minute`) that stops callers who flood the API with invalid or endlessly changing
    tokens, before each of those requests costs an authentication;
  * per student, in the dependency `limit_per_student` that runs AFTER the login check: the quota that
    matters (`sync_rate_limit_per_minute`). It is counted on the verified student id, so it can neither be
    dodged by a new token (tokens are renewed every hour) nor by a forged id.

Every counted answer carries X-RateLimit-Limit / -Remaining / -Reset (seconds until the window frees a
slot): for the per-student quota on an endpoint that has one, otherwise for the whole-API limit. A 429 also
carries Retry-After. Counters live in this process's
memory, so with several workers (the Docker image runs 4, US 1.2.4) each worker counts on its own. To keep
the totals within the configured limits, every worker allows only its share: limit // WEB_CONCURRENCY,
at least 1 (per_worker()). With 4 workers the sign-in limit of 5 per IP per minute becomes 1 per worker,
so 4 at most in total: still under Supabase's own sign-in limit for our server's address. A shared counter
(a Supabase table or Redis) would make the limits exact; that is left for later.

To protect another endpoint: add it to RULES and put `dependencies=[Depends(limit_per_student)]` on it.

Sign-in (POST /api/auth/login) has no student yet, so it is counted per IP address only, with its own,
lower limit (`login_rate_limit_ip_per_minute`, IP_ONLY_RULES). Every sign-in reaches Supabase Auth from
this server's address, so Supabase's per-IP sign-in limit is shared by all students: without this, one
caller guessing passwords could use it up and lock everyone out of signing in.
"""
import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

from fastapi import Depends, HTTPException, Request, Response
from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse

from .auth import CurrentUser, get_current_user
from .config import Settings, get_settings

# Never counted: Docker's health check (backend/Dockerfile) must always get an answer.
UNLIMITED_PATHS = frozenset({"/health"})

WINDOW_SECONDS = 60.0
MAX_TRACKED_KEYS = 10_000  # when exceeded, counters with no recent requests are dropped

# (HTTP method, path) -> name of the Settings field holding the per-student quota per minute.
# Add the next endpoint here (e.g. the chat) to protect it the same way.
RULES: dict[tuple[str, str], str] = {
    ("POST", "/api/tasks/sync"): "sync_rate_limit_per_minute",
    ("GET", "/api/chat/quick"): "quick_question_rate_limit_per_minute",  # US 5.3.5 (AB#572)
    # The AI endpoints (US 5.1.2, AB#36): a per-minute limit on top of the daily quota in ai_quota.py.
    ("POST", "/api/chat"): "ai_rate_limit_per_minute",
    ("POST", "/api/appeals/analyze"): "ai_rate_limit_per_minute",
    ("POST", "/api/appeals/letter"): "ai_rate_limit_per_minute",
    ("POST", "/api/appeals/letter/stream"): "ai_rate_limit_per_minute",
    ("POST", "/api/appeals/analyze-with-pages"): "ai_rate_limit_per_minute",  # US 5.4.5 (AB#585)
    ("POST", "/api/tasks/calendar"): "calendar_export_rate_limit_per_minute",  # US 3.4.1 (AB#429)
}

# (HTTP method, path) -> name of the Settings field holding the per-IP limit per minute, for endpoints
# called before there is a logged-in student. Only the per-IP counter in the middleware applies to them.
IP_ONLY_RULES: dict[tuple[str, str], str] = {
    ("POST", "/api/auth/login"): "login_rate_limit_ip_per_minute",
    ("POST", "/api/auth/signup"): "signup_rate_limit_ip_per_minute",  # US 1.1.5 (AB#580)
}


@dataclass(frozen=True)
class Decision:
    allowed: bool
    limit: int
    remaining: int
    retry_after: int  # whole seconds until a request would be accepted (when allowed: until a slot frees up)


class SlidingWindowLimiter:
    """Allows at most `limit` hits per key in any `window` seconds."""

    def __init__(self, window: float = WINDOW_SECONDS, clock: Callable[[], float] = time.monotonic) -> None:
        self._window = window
        self._clock = clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, limit: int) -> Decision:
        now = self._clock()
        with self._lock:
            if len(self._hits) > MAX_TRACKED_KEYS:
                self._sweep(now)
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= now - self._window:
                hits.popleft()
            if len(hits) >= limit:
                return Decision(False, limit, 0, max(1, math.ceil(hits[0] + self._window - now)))
            hits.append(now)
            retry = max(1, math.ceil(hits[0] + self._window - now))
            return Decision(True, limit, limit - len(hits), retry)

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()

    def _sweep(self, now: float) -> None:
        for key in [k for k, h in self._hits.items() if not h or h[-1] <= now - self._window]:
            del self._hits[key]


_limiter = SlidingWindowLimiter()


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _too_many(decision: Decision) -> str:
    return f"Too many requests. Please wait {decision.retry_after} seconds and try again."


def _headers(decision: Decision) -> dict[str, str]:
    return {
        "X-RateLimit-Limit": str(decision.limit),
        "X-RateLimit-Remaining": str(decision.remaining),
        "X-RateLimit-Reset": str(decision.retry_after),
    }


def per_worker(limit: int, settings: Settings) -> int:
    """This worker's share of a limit, so that all workers together stay within it (at least 1)."""
    return max(1, int(limit) // settings.web_concurrency)


def _refusal(decision: Decision) -> JSONResponse:
    return JSONResponse(
        status_code=429,
        content={"detail": _too_many(decision)},
        headers={**_headers(decision), "Retry-After": str(decision.retry_after)},
    )


def _with_headers(send, decision: Decision):
    """`send` that adds the X-RateLimit headers, unless the endpoint set its own (the per-student quota)."""
    async def send_with_headers(message):
        if message["type"] == "http.response.start":
            headers = MutableHeaders(scope=message)
            if "X-RateLimit-Limit" not in headers:
                headers.update(_headers(decision))
        await send(message)

    return send_with_headers


def _ip_limit(method: str, path: str, settings: Settings) -> int | None:
    """The per-IP limit for this endpoint, or None when the endpoint is not limited."""
    if not settings.rate_limit_enabled:
        return None
    if (method, path) in RULES:
        return per_worker(settings.rate_limit_ip_per_minute, settings)
    if (method, path) in IP_ONLY_RULES:
        return per_worker(getattr(settings, IP_ONLY_RULES[(method, path)]), settings)
    return None


class RateLimitMiddleware:
    """Pure ASGI middleware: the per-IP limits, before the login check. Add it with add_middleware."""

    def __init__(
        self,
        app,
        limiter: SlidingWindowLimiter | None = None,
        settings_provider: Callable[[], Settings] | None = None,
    ) -> None:
        self.app = app
        self._limiter = limiter or _limiter
        self._settings = settings_provider or (lambda: get_settings())

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request = Request(scope)
        path = request.url.path
        settings = self._settings()
        if not settings.rate_limit_enabled or path in UNLIMITED_PATHS:
            await self.app(scope, receive, send)
            return

        ip = _client_ip(request)
        # The whole API (US 1.3.3), then the endpoint's own lower limit, if it has one.
        overall = self._limiter.hit(f"*|ip:{ip}", per_worker(settings.api_rate_limit_per_minute, settings))
        if not overall.allowed:
            await _refusal(overall)(scope, receive, send)
            return

        limit = _ip_limit(request.method, path, settings)
        if limit is not None:
            decision = self._limiter.hit(f"{path}|ip:{ip}", limit)
            if not decision.allowed:
                await _refusal(decision)(scope, receive, send)
                return
        await self.app(scope, receive, _with_headers(send, overall))


def limit_per_student(
    request: Request,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> None:
    """Dependency: count this request for the logged-in student (see the module docstring)."""
    field = RULES.get((request.method, request.url.path))
    if field is None or not settings.rate_limit_enabled:
        return
    decision = _limiter.hit(f"{request.url.path}|user:{user.id}", per_worker(getattr(settings, field), settings))
    if not decision.allowed:
        raise HTTPException(
            status_code=429,
            detail=_too_many(decision),
            headers={**_headers(decision), "Retry-After": str(decision.retry_after)},
        )
    response.headers.update(_headers(decision))
