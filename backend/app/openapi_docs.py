"""The API's security policies in the OpenAPI documentation (User Story 1.3.3, AB#236, task AB#240).

/docs and /openapi.json show, next to the endpoints themselves:

  * the policies that hold for the whole API (login, rate limit, CORS, HTTPS), in the description;
  * 429 Too Many Requests, with its headers, on every endpoint the rate limit covers (rate_limit.py);
  * 401 on every endpoint that needs a login.

FastAPI cannot know the 429: a middleware sends it, before the request reaches an endpoint.
"""
from fastapi import FastAPI

from .config import Settings
from .rate_limit import UNLIMITED_PATHS

RATE_LIMIT_HEADERS = {
    "X-RateLimit-Limit": "How many requests are allowed per minute",
    "X-RateLimit-Remaining": "How many are left right now",
    "X-RateLimit-Reset": "Seconds until a request slot frees up",
}
RETRY_AFTER = {"Retry-After": "Seconds to wait before trying again"}

_METHODS = ("get", "post", "put", "patch", "delete")
_ERROR_SCHEMA = {
    "type": "object",
    "properties": {"detail": {"type": "string"}},
    "required": ["detail"],
}


def security_description(settings: Settings) -> str:
    return f"""
## Security policies

- **Login:** endpoints marked with a lock need `Authorization: Bearer <Supabase access token>`. Without a
  valid token the answer is `401`.
- **Rate limit:** up to **{settings.api_rate_limit_per_minute} requests per minute** from one IP address, to all
  endpoints together (except `/health`). Sync, sign-in, the chat and the appeal pages have lower limits of their
  own. Over a limit the answer is `429 Too Many Requests` with a `Retry-After` header (seconds). Answers carry
  `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.
- **CORS:** in a browser, only the dashboard's own addresses and our own Chrome extension may call the API.
  Wildcard origins are not accepted.
- **HTTPS:** in production, plain HTTP is refused with `403`, and answers carry `Strict-Transport-Security`.
"""


def _header_docs(descriptions: dict[str, str]) -> dict:
    return {name: {"description": text, "schema": {"type": "integer"}} for name, text in descriptions.items()}


def _error(description: str, detail: str) -> dict:
    return {
        "description": description,
        "content": {"application/json": {"schema": _ERROR_SCHEMA, "example": {"detail": detail}}},
    }


def add_security_responses(schema: dict) -> dict:
    """Adds the 429 and 401 answers to an OpenAPI schema. What an endpoint already documents is kept."""
    for path, operations in schema.get("paths", {}).items():
        for method in _METHODS:
            operation = operations.get(method)
            if operation is None:
                continue
            responses = operation.setdefault("responses", {})
            if operation.get("security"):
                responses.setdefault("401", _error(
                    "Missing, invalid or expired login token", "Invalid or expired token",
                ))
            if path not in UNLIMITED_PATHS:
                too_many = responses.setdefault("429", _error(
                    "Too many requests", "Too many requests. Please wait 30 seconds and try again.",
                ))
                too_many.setdefault("headers", _header_docs({**RETRY_AFTER, **RATE_LIMIT_HEADERS}))
    return schema


def document_security(app: FastAPI, settings: Settings) -> None:
    """Call once, when the app is set up."""
    app.description = app.description.rstrip() + "\n" + security_description(settings)
    build = app.openapi

    def openapi() -> dict:
        if app.openapi_schema is None:
            app.openapi_schema = add_security_responses(build())
        return app.openapi_schema

    app.openapi = openapi
