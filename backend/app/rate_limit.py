"""Rate limiting for the sync endpoint (User Story 3.1.4, AB#381).

A middleware counts the requests to the endpoints listed in RULES in a sliding one-minute window.
Over the quota the request is stopped with 429 Too Many Requests and a Retry-After header, before
it reaches the (slow, paid) AI filter or the database.

Two counters protect an endpoint:
  * per student (the bearer token): the quota that matters, `sync_rate_limit_per_minute`;
  * per IP address: a higher ceiling (`rate_limit_ip_per_minute`) that also catches callers who send
    garbage or endlessly changing tokens, which would otherwise each get a fresh per-student counter.

Every answer from a limited endpoint carries X-RateLimit-Limit / -Remaining / -Reset (seconds until the
window frees a slot). Counters live in this process's memory: right for one backend process (our
Docker setup); with several workers each would count separately.
"""
import hashlib
import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable

from starlette.requests import Request
from starlette.responses import JSONResponse

from .config import Settings, get_settings

WINDOW_SECONDS = 60.0
MAX_TRACKED_KEYS = 10_000  # when exceeded, counters with no recent requests are dropped

# (HTTP method, path) -> name of the Settings field holding the per-student quota per minute.
# Add the next endpoint here (e.g. the chat) to protect it the same way.
RULES: dict[tuple[str, str], str] = {
    ("POST", "/api/tasks/sync"): "sync_rate_limit_per_minute",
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


def _identity(request: Request) -> str:
    """Who is calling: a short hash of the bearer token (never stored in clear), else the IP address."""
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer ") and header[7:].strip():
        return "token:" + hashlib.sha256(header[7:].strip().encode()).hexdigest()[:16]
    return "ip:" + _client_ip(request)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _headers(decision: Decision) -> dict[str, str]:
    return {
        "X-RateLimit-Limit": str(decision.limit),
        "X-RateLimit-Remaining": str(decision.remaining),
        "X-RateLimit-Reset": str(decision.retry_after),
    }


class RateLimitMiddleware:
    """Pure ASGI middleware. Create it with add_middleware(RateLimitMiddleware)."""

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
        field = RULES.get((request.method, request.url.path))
        settings = self._settings()
        if field is None or not settings.rate_limit_enabled:
            await self.app(scope, receive, send)
            return

        path = request.url.path
        quota = int(getattr(settings, field))
        ip_decision = self._limiter.hit(f"{path}|ceiling:{_client_ip(request)}", settings.rate_limit_ip_per_minute)
        decision = ip_decision
        if ip_decision.allowed:
            decision = self._limiter.hit(f"{path}|{_identity(request)}", quota)

        if not decision.allowed:
            response = JSONResponse(
                status_code=429,
                content={"detail": f"Too many requests. Please wait {decision.retry_after} seconds and try again."},
                headers={**_headers(decision), "Retry-After": str(decision.retry_after)},
            )
            await response(scope, receive, send)
            return

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                for name, value in _headers(decision).items():
                    headers.append((name.lower().encode(), value.encode()))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)
