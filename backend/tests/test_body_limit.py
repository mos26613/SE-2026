"""The size limit on request bodies (User Story 1.4.3, AB#256): a body over the limit is answered 413
before the app reads it. Run:  python -m pytest tests/test_body_limit.py -v
"""
import asyncio
import json

from fastapi.testclient import TestClient

from app import appeal, body_limit, main
from app.body_limit import PAGES_PATH, PAGES_REQUEST_BYTES, BodySizeLimitMiddleware, limit_for
from app.config import Settings, get_settings

MB = 1024 * 1024


def settings(**overrides) -> Settings:
    return Settings(_env_file=None, supabase_url="", gemini_api_key="", **overrides)


def test_the_limits():
    assert Settings(_env_file=None).max_request_bytes == 8 * MB
    assert limit_for("/api/tasks/sync", 8 * MB) == 8 * MB
    # The appeal with pages may carry 40 MB of pages as base64 (US 5.4.5), plus room for the text.
    assert limit_for(PAGES_PATH, 8 * MB) == PAGES_REQUEST_BYTES
    assert PAGES_REQUEST_BYTES > appeal.MAX_TOTAL_PAGE_BASE64_CHARS
    assert PAGES_REQUEST_BYTES < 60 * MB


def test_a_big_body_is_refused_through_the_real_app_with_cors(monkeypatch):
    monkeypatch.setenv("MAX_REQUEST_BYTES", "1000")
    get_settings.cache_clear()  # the middleware reads get_settings() on every request
    try:
        client = TestClient(main.app)
        r = client.post(
            "/api/tasks/sync",
            content=b"x" * 2000,
            headers={"Content-Type": "application/json", "Origin": "http://localhost:5173"},
        )
        assert r.status_code == 413
        assert r.json() == {"detail": body_limit.TOO_LARGE_MESSAGE}
        assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"  # readable by the page
    finally:
        monkeypatch.delenv("MAX_REQUEST_BYTES")
        get_settings.cache_clear()


def test_a_chunked_body_is_refused_through_the_real_app_with_cors(monkeypatch):
    # No Content-Length: FastAPI is already reading the body when the limit is passed. Any error other
    # than an HTTPException would become 400 "There was an error parsing the body" there.
    monkeypatch.setenv("MAX_REQUEST_BYTES", "1000")
    get_settings.cache_clear()
    sent = 0

    def chunks():
        nonlocal sent
        for _ in range(50):  # 20,000 bytes in all
            sent += 400
            yield b"x" * 400

    try:
        client = TestClient(main.app)
        r = client.post(
            "/api/tasks/sync",
            content=chunks(),
            headers={"Content-Type": "application/json", "Origin": "http://localhost:5173"},
        )
        assert r.status_code == 413
        assert r.json() == {"detail": body_limit.TOO_LARGE_MESSAGE}
        assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"
    finally:
        monkeypatch.delenv("MAX_REQUEST_BYTES")
        get_settings.cache_clear()


# --- the middleware alone, with a fake app that records what it read -----------------------------


class App:
    def __init__(self):
        self.read = 0
        self.called = False

    async def __call__(self, scope, receive, send):
        self.called = True
        while True:
            message = await receive()
            self.read += len(message.get("body", b""))
            if not message.get("more_body"):
                break
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})


def run(path, chunks, content_length=None, limit=1000):
    app = App()
    middleware = BodySizeLimitMiddleware(app, lambda: settings(max_request_bytes=limit))
    headers = [] if content_length is None else [(b"content-length", str(content_length).encode())]
    scope = {"type": "http", "method": "POST", "path": path, "headers": headers}
    queue = [
        {"type": "http.request", "body": chunk, "more_body": i < len(chunks) - 1} for i, chunk in enumerate(chunks)
    ]
    sent = []

    async def receive():
        return queue.pop(0)

    async def send(message):
        sent.append(message)

    asyncio.run(middleware(scope, receive, send))
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    return status, app, sent


def test_a_content_length_over_the_limit_is_refused_before_anything_is_read():
    status, app, sent = run("/api/tasks/sync", [b"x" * 10], content_length=5000)
    assert status == 413
    assert app.called is False
    assert json.loads(sent[-1]["body"]) == {"detail": body_limit.TOO_LARGE_MESSAGE}


def test_a_chunked_body_is_stopped_once_it_passes_the_limit():
    chunks = [b"x" * 400] * 10  # 4,000 bytes in all, no Content-Length
    status, app, _ = run("/api/tasks/sync", chunks)
    assert status == 413
    assert app.read <= 1200  # stopped at the chunk that passed 1,000, not after all 4,000


def test_a_body_within_the_limit_reaches_the_app():
    status, app, _ = run("/api/tasks/sync", [b"x" * 500, b"x" * 500], content_length=1000)
    assert status == 200 and app.read == 1000


def test_the_appeal_with_pages_has_its_own_bigger_limit():
    status, app, _ = run(PAGES_PATH, [b"x" * 10], content_length=20 * MB, limit=8 * MB)
    assert status == 200 and app.called is True
    status, app, _ = run(PAGES_PATH, [b"x" * 10], content_length=PAGES_REQUEST_BYTES + 1, limit=8 * MB)
    assert status == 413 and app.called is False


def test_other_scopes_pass_untouched():
    app = App()
    middleware = BodySizeLimitMiddleware(app, lambda: settings(max_request_bytes=1))
    calls = []

    async def inner(scope, receive, send):
        calls.append(scope["type"])

    middleware.app = inner
    asyncio.run(middleware({"type": "lifespan"}, None, None))
    assert calls == ["lifespan"]
