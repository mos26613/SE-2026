"""Secure transport between the extension, the dashboard and this API (US 2.4.4, AB#485).

Two parts:

* HTTPS only (Task 2.4.4.1). With ENFORCE_HTTPS=true (production), a request that reached us over plain
  HTTP is refused with 403, and every answer carries Strict-Transport-Security, so the browser uses
  HTTPS for this host from then on. TLS normally ends at a proxy or load balancer in front of the app,
  so the scheme is read from its X-Forwarded-Proto header when there is one. Requests to localhost are
  always allowed: the Docker health check and local development talk to http://localhost:8000.
  A refused request is not redirected: a POST has already sent its token and body in the clear, and a
  redirect would only teach the client that plain HTTP works.

* CORS for the extension (Task 2.4.4.3). Only the Chrome extension IDs listed in EXTENSION_ORIGINS may
  call the API from an extension page. Before, any installed extension could. While EXTENSION_ORIGINS
  is empty in dev mode, any extension is still allowed, because an extension loaded with "Load
  unpacked" gets a different ID on every computer. In production an empty list allows no extension.
"""
from __future__ import annotations

import json
import re

from .config import Settings

# A Chrome extension ID: 32 letters from a to p.
_EXTENSION_ID = re.compile(r"^[a-p]{32}$")
EXTENSION_SCHEME = "chrome-extension://"
# Any extension, used only in dev mode when no ID is configured.
ANY_EXTENSION_REGEX = r"chrome-extension://[a-p]{32}"

LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "[::1]", "::1"})
HTTPS_REQUIRED = "HTTPS is required"


def extension_origin(value: str) -> str:
    """`abc...` or `chrome-extension://abc...` -> `chrome-extension://abc...`. Raises ValueError."""
    raw = value.strip().rstrip("/")
    ext_id = raw[len(EXTENSION_SCHEME):] if raw.startswith(EXTENSION_SCHEME) else raw
    if not _EXTENSION_ID.match(ext_id):
        raise ValueError(f"not a Chrome extension ID: {value!r} (expected 32 letters a-p)")
    return EXTENSION_SCHEME + ext_id


def cors_options(settings: Settings) -> dict:
    """The origins part of the CORS setup: the dashboard's origins and the allowed extensions."""
    extensions = settings.extension_origin_list
    origins = settings.cors_origin_list + [o for o in extensions if o not in settings.cors_origin_list]
    regex = ANY_EXTENSION_REGEX if settings.dev_mode and not extensions else None
    return {"allow_origins": origins, "allow_origin_regex": regex}


def _header(scope, name: bytes) -> str | None:
    for key, value in scope.get("headers", []):
        if key == name:
            return value.decode("latin-1")
    return None


def _hostname(host_header: str | None) -> str:
    if not host_header:
        return ""
    host = host_header.strip().lower()
    if host.startswith("["):  # [::1]:8000
        return host[: host.find("]") + 1]
    return host.split(":", 1)[0]


def request_scheme(scope) -> str:
    """http or https, as the client used it. The proxy's X-Forwarded-Proto wins over our own socket."""
    forwarded = _header(scope, b"x-forwarded-proto")
    if forwarded:
        return forwarded.split(",", 1)[0].strip().lower()
    return scope.get("scheme", "http")


def is_local(scope) -> bool:
    return _hostname(_header(scope, b"host")) in LOCAL_HOSTS


class HttpsOnlyMiddleware:
    """Refuses plain HTTP and adds Strict-Transport-Security, when ENFORCE_HTTPS is on."""

    def __init__(self, app, settings_provider):
        self.app = app
        self._settings = settings_provider

    async def __call__(self, scope, receive, send):
        settings = self._settings()
        if scope["type"] != "http" or not settings.enforce_https or is_local(scope):
            await self.app(scope, receive, send)
            return

        if request_scheme(scope) != "https":
            body = json.dumps({"detail": HTTPS_REQUIRED}).encode()
            await send({
                "type": "http.response.start",
                "status": 403,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            })
            await send({"type": "http.response.body", "body": body})
            return

        hsts = f"max-age={settings.hsts_max_age_seconds}; includeSubDomains".encode()

        async def send_with_hsts(message):
            if message["type"] == "http.response.start":
                message = {**message, "headers": [*message.get("headers", []), (b"strict-transport-security", hsts)]}
            await send(message)

        await self.app(scope, receive, send_with_hsts)
