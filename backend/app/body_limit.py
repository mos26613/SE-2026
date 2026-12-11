"""A size limit on request bodies, before the app reads them (User Story 1.4.3, AB#256).

FastAPI reads the whole body into memory before any check of the app runs, so a request of 2 GB
would be read in full and only then refused. This middleware refuses it first:

- With a Content-Length header over the limit: 413 at once, nothing is read.
- Without one (a chunked body): the bytes are counted as they arrive, and the request is answered
  413 as soon as the limit is passed; the rest is never read into memory. This goes through FastAPI's
  own HTTPException handler (see BodyTooLarge).

The limit is MAX_REQUEST_BYTES (8 MB by default: a sync of 200 tasks with full Hebrew descriptions is
about 4.4 MB). The one bigger request is the appeal with the exam pages (US 5.4.5): its own limit
follows from the 40 MB of pages it may carry as base64 (appeal.MAX_TOTAL_PAGE_BASE64_CHARS), plus
room for the text fields.

The frontend's nginx serves only the static app: the browser calls the API directly, so a
client_max_body_size there would not protect it. That is why the limit is here.
"""
import json

from starlette.exceptions import HTTPException

from . import appeal

TOO_LARGE_MESSAGE = "The request is too large."

# The appeal with pages: all the pages as base64, plus the text fields and the JSON around them.
PAGES_PATH = "/api/appeals/analyze-with-pages"
PAGES_REQUEST_BYTES = appeal.MAX_TOTAL_PAGE_BASE64_CHARS + 1024 * 1024


class BodyTooLarge(HTTPException):
    """Raised while the body is read, once it passes the limit.

    It is an HTTPException on purpose: FastAPI turns any other error raised while it reads the body
    into 400 "There was an error parsing the body", but raises an HTTPException on as it is, so the
    app's own handler answers 413 (and the CORS headers are added on the way out). The middleware
    also catches it, for an app that does not handle HTTPException.
    """

    def __init__(self) -> None:
        super().__init__(status_code=413, detail=TOO_LARGE_MESSAGE)


def limit_for(path: str, default: int) -> int:
    return PAGES_REQUEST_BYTES if path == PAGES_PATH else default


class BodySizeLimitMiddleware:
    """Answers 413 to a request whose body is bigger than its path's limit, without reading it all."""

    def __init__(self, app, settings_provider):
        self.app = app
        self._settings = settings_provider

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = limit_for(scope.get("path", ""), self._settings().max_request_bytes)

        length = _content_length(scope)
        if length is not None and length > limit:
            await _too_large(send)
            return

        received = 0
        started = False

        async def counting_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise BodyTooLarge
            return message

        async def tracking_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counting_receive, tracking_send)
        except BodyTooLarge:
            if not started:  # the app was still reading the body: nothing was sent yet
                await _too_large(send)


def _content_length(scope) -> int | None:
    for name, value in scope.get("headers", []):
        if name == b"content-length":
            try:
                return int(value)
            except ValueError:
                return None
    return None


async def _too_large(send) -> None:
    body = json.dumps({"detail": TOO_LARGE_MESSAGE}).encode()
    await send({
        "type": "http.response.start",
        "status": 413,
        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
    })
    await send({"type": "http.response.body", "body": body})
