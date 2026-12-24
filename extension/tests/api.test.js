// Tests for api.js: secure calls to the Task Hub backend (User Story 2.4.4, AB#485).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
// api.js takes fetch as a parameter, so a fake stands in for the server. How background.js uses it
// is in secure_transport.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const Api = require("../api.js");
const { TEST_JWT } = require("./helpers/background_harness.js");

const BASE = "https://api.example.com/api";

// A fake fetch that records its calls and answers with `answer(url, init)`.
function fakeFetch(answer = () => ({ ok: true, status: 200, json: async () => ({ synced: 1 }) })) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return answer(url, init);
  };
  fn.calls = calls;
  return fn;
}

const call = (fetchImpl, options = {}) =>
  Api.authorizedFetch("/tasks/sync", { body: { tasks: [] }, token: TEST_JWT, fetchImpl, baseUrl: BASE, ...options });

async function rejectsWith(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "ApiError");
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.equal(error.message, Api.MESSAGES[code] ?? error.message);
    return true;
  });
}

// --- Task 498: HTTPS only ----------------------------------------------------------------------

test("https addresses are secure; http only on this computer", () => {
  for (const url of [
    "https://api.example.com/api/tasks/sync",
    "http://localhost:8000/api",
    "http://127.0.0.1:8000/api",
    "http://[::1]:8000/api",
  ]) {
    assert.equal(Api.isSecureApiUrl(url), true, url);
  }
  for (const url of [
    "http://api.example.com/api",
    "http://localhost.evil.com/api", // only the real localhost
    "http://192.168.1.5:8000/api",
    "ftp://api.example.com",
    "not a url",
    "",
  ]) {
    assert.equal(Api.isSecureApiUrl(url), false, url);
  }
});

test("a plain-http address is refused before anything, the token included, is sent", async () => {
  const fetchImpl = fakeFetch();
  await rejectsWith(call(fetchImpl, { baseUrl: "http://api.example.com/api" }), "INSECURE_URL", "ERROR");
  assert.equal(fetchImpl.calls.length, 0);
});

test("the server refusing plain HTTP (403 HTTPS is required) is not taken for an expired login", async () => {
  const fetchImpl = fakeFetch(() => ({ ok: false, status: 403, json: async () => ({ detail: Api.HTTPS_REQUIRED }) }));
  await rejectsWith(call(fetchImpl), "INSECURE_URL", "ERROR");
});

test("the backend address in api.js is https or this computer", () => {
  assert.equal(Api.isSecureApiUrl(Api.API_BASE_URL), true);
});

// --- Task 499: the login token ------------------------------------------------------------------

test("every request carries the token as a Bearer header, as JSON, without cookies or redirects", async () => {
  const fetchImpl = fakeFetch();
  const result = await call(fetchImpl, { body: { tasks: [{ moodle_id: "1" }] } });
  assert.deepEqual(result, { synced: 1 });
  const [{ url, init }] = fetchImpl.calls;
  assert.equal(url, `${BASE}/tasks/sync`);
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, { "Content-Type": "application/json", Authorization: `Bearer ${TEST_JWT}` });
  assert.deepEqual(JSON.parse(init.body), { tasks: [{ moodle_id: "1" }] });
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal, "a signal, so the request can be stopped");
});

test("without a token nothing is sent", async () => {
  for (const token of [undefined, null, ""]) {
    const fetchImpl = fakeFetch();
    await rejectsWith(call(fetchImpl, { token }), "NO_TOKEN", "NO_TOKEN");
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("a token that is not a JWT is not sent", async () => {
  for (const token of ["jwt", "Bearer a.b.c", "a.b", "a.b.c.d", "a..c", "a.b.c ", "a.b.c\n"]) {
    const fetchImpl = fakeFetch();
    await rejectsWith(call(fetchImpl, { token }), "BAD_TOKEN", "NO_TOKEN");
    assert.equal(fetchImpl.calls.length, 0, JSON.stringify(token));
  }
});

test("looksLikeJwt accepts three base64url parts", () => {
  assert.equal(Api.looksLikeJwt(TEST_JWT), true);
  assert.equal(Api.looksLikeJwt("eyJ-a_b.c-d_e.F9"), true);
  assert.equal(Api.looksLikeJwt(42), false);
});

test("401 and 403 mean our login expired", async () => {
  for (const status of [401, 403]) {
    const fetchImpl = fakeFetch(() => ({ ok: false, status, json: async () => ({ detail: "Invalid or expired token" }) }));
    await rejectsWith(call(fetchImpl), "AUTH_EXPIRED", "AUTH_EXPIRED");
  }
});

test("the error never contains the token", async () => {
  const fetchImpl = fakeFetch(() => { throw new TypeError(`Failed to fetch ${TEST_JWT}`); });
  await assert.rejects(call(fetchImpl), (error) => {
    assert.doesNotMatch(JSON.stringify({ ...error, message: error.message }), new RegExp(TEST_JWT));
    return true;
  });
});

// --- Task 501: timeouts and connection errors ----------------------------------------------------

// A server that never answers: the request ends only when it is aborted.
const hangingFetch = () =>
  fakeFetch((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));

test("a server that does not answer is stopped after the timeout", async () => {
  const fetchImpl = hangingFetch();
  const started = Date.now();
  await rejectsWith(call(fetchImpl, { timeoutMs: 30 }), "TIMEOUT", "ERROR");
  assert.ok(Date.now() - started < 2000);
  assert.equal(fetchImpl.calls[0].init.signal.aborted, true);
});

test("the default timeout is 15 seconds; a sync gets more, but less than the 30 seconds Chrome allows", () => {
  assert.equal(Api.REQUEST_TIMEOUT_MS, 15000);
  assert.equal(Api.SYNC_TIMEOUT_MS, 28000); // the backend's AI step takes up to 20 (Bug AB#657)
});

test("an answer that stops half way after the timeout is a timeout too", async () => {
  const fetchImpl = fakeFetch((url, init) => ({
    ok: true,
    status: 200,
    json: () => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  }));
  await rejectsWith(call(fetchImpl, { timeoutMs: 30 }), "TIMEOUT", "ERROR");
});

test("no connection (server down, offline) becomes a clear message", async () => {
  const fetchImpl = fakeFetch(() => { throw new TypeError("Failed to fetch"); });
  await rejectsWith(call(fetchImpl), "NETWORK", "ERROR");
});

test("a broken JSON answer is a connection error, not a crash", async () => {
  const fetchImpl = fakeFetch(() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected end"); } }));
  await rejectsWith(call(fetchImpl), "NETWORK", "ERROR");
});

test("server errors (5xx) and other refusals get their own messages", async () => {
  for (const status of [500, 502, 503]) {
    await rejectsWith(call(fakeFetch(() => ({ ok: false, status }))), "SERVER", "ERROR");
  }
  await assert.rejects(call(fakeFetch(() => ({ ok: false, status: 422 }))), (error) => {
    assert.equal(error.code, "HTTP");
    assert.equal(error.httpStatus, 422);
    assert.match(error.message, /\(422\)/);
    return true;
  });
});

test("the timer is cleared after a quick answer, so it never aborts a finished request", async () => {
  const fetchImpl = fakeFetch();
  await call(fetchImpl, { timeoutMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fetchImpl.calls[0].init.signal.aborted, false);
});

test("every message the student can see is in Hebrew", () => {
  for (const [code, message] of Object.entries(Api.MESSAGES)) {
    assert.match(message, /[֐-׿]/, code);
  }
});
