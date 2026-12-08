// Session expiry behind JCT's Microsoft sign-in (bug AB#595).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// A signed-out student has a visitor's MoodleSession cookie, and Moodle sends them to
// login.microsoftonline.com, where the extension does not run. Part 1 tests Session.askMoodle();
// part 2 runs the real background.js with a fake `chrome` (helpers/background_harness.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Session = require("../session.js");
const { MSG } = require("../messages.js");
const { loadBackground, fakeStorage, flush, TEST_JWT } = require("./helpers/background_harness.js");

const MOODLE = "https://moodle.jct.ac.il/";
const SSO_PAGE = "https://login.microsoftonline.com/common/oauth2/authorize?redirect_uri=https%3A%2F%2Fmoodle.jct.ac.il%2F";
const page = (bodyClass) => async () => ({
  ok: true, status: 200, type: "basic", text: async () => `<html><body id="x" class="${bodyClass}">hi</body></html>`,
});
const signedIn = page("pagelayout-mydashboard");
const toSignIn = async () => ({ ok: false, status: 0, type: "opaqueredirect", text: async () => "" });
const offline = async () => {
  throw new TypeError("Failed to fetch");
};
const cookie = (value) => ({ name: "MoodleSessiondev", domain: "moodle.jct.ac.il", value });
const cookieSet = (value) => ({ cookie: cookie(value), removed: false, cause: "explicit" });
const active = { state: "ACTIVE", active: true, expiresAt: null };

const connected = () => fakeStorage({ jwtToken: TEST_JWT, syncStatus: "CONNECTED", moodleSession: active, lastMoodleFetch: Date.now() });

async function start(t, options) {
  const bg = await loadBackground({ storage: connected(), cookies: [cookie("first")], ...options });
  t.after(bg.restore);
  return bg;
}

function assertExpired(bg) {
  assert.equal(bg.storage.data.syncStatus, "SESSION_EXPIRED");
  assert.equal(bg.storage.data.moodleSession.active, false);
  assert.equal(bg.badge.text, "!");
  assert.match(bg.badge.title, /Session Expired/);
}

// --- Part 1: askMoodle ---

test("askMoodle asks for the dashboard with the student's cookies, and does not follow redirects", async () => {
  const calls = [];
  const answer = await Session.askMoodle({
    url: MOODLE,
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return signedIn();
    },
  });
  assert.deepEqual(answer, { signedIn: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://moodle.jct.ac.il/my/");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.redirect, "manual");
});

test("askMoodle: a real HTTP redirect to login.microsoftonline.com means not signed in, and is not followed", async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(303, { Location: SSO_PAGE });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const answer = await Session.askMoodle({ url: `http://127.0.0.1:${server.address().port}/`, fetchFn: fetch });
  assert.deepEqual(answer, { signedIn: false, reason: "REDIRECT_TO_LOGIN" });
});

test("askMoodle: Chrome's opaque redirect, a 401 and a visitor's page mean not signed in", async () => {
  const ask = (fetchFn) => Session.askMoodle({ url: MOODLE, fetchFn });
  assert.deepEqual(await ask(toSignIn), { signedIn: false, reason: "REDIRECT_TO_LOGIN" });
  assert.deepEqual(await ask(async () => ({ ok: false, status: 401 })), { signedIn: false, reason: "HTTP_401" });
  assert.deepEqual(await ask(page("a notloggedin b")), { signedIn: false, reason: "NOT_LOGGED_IN_PAGE" });
});

test("askMoodle: offline, a server error, a page that isn't Moodle's and a timeout are unknown", async () => {
  const ask = (fetchFn, timeoutMs) => Session.askMoodle({ url: MOODLE, fetchFn, timeoutMs });
  assert.equal((await ask(offline)).signedIn, null);
  assert.deepEqual(await ask(async () => ({ ok: false, status: 503 })), { signedIn: null, reason: "HTTP_503" });
  assert.equal((await ask(async () => ({ ok: true, status: 200, text: async () => "maintenance" }))).signedIn, null);
  const hang = (url, { signal }) =>
    new Promise((resolve, reject) => {
      const keepAlive = setTimeout(resolve, 5000);
      signal.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        reject(signal.reason);
      });
    });
  assert.deepEqual(await ask(hang, 20), { signedIn: null, reason: "TimeoutError" });
});

// --- Part 2: background.js ---

test("Moodle sends the tab to Microsoft's sign-in: Session Expired, with the badge", async (t) => {
  const bg = await start(t, { moodleImpl: toSignIn });
  bg.listeners.navigation({ frameId: 0, url: SSO_PAGE });
  await flush();
  await flush();
  assertExpired(bg);
  assert.equal(bg.storage.data.lastMoodleFetch, 0, "the first page after logging in syncs right away");
  assert.ok(bg.broadcasts.some((m) => m.type === MSG.AUTH_STATE_CHANGED && m.state.state === "SESSION_EXPIRED"));
  assert.equal(bg.fetches.length, 0, "nothing goes to the backend");
});

test("Microsoft's sign-in for another site: Moodle says signed in, so nothing changes", async (t) => {
  const bg = await start(t, { moodleImpl: signedIn });
  bg.listeners.navigation({ frameId: 0, url: SSO_PAGE });
  await flush();
  assert.equal(bg.moodleFetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("signing out: the visitor's cookie Moodle sets is not a login", async (t) => {
  const bg = await start(t, { moodleImpl: toSignIn });
  bg.cookieList.splice(0);
  await bg.listeners.cookie({ ...cookieSet("first"), removed: true });
  assert.equal(bg.storage.data.syncStatus, "LOGGED_OUT");
  bg.cookieList.push(cookie("visitor"));
  await bg.listeners.cookie(cookieSet("visitor"));
  assertExpired(bg);
});

test("a visitor's cookie on a fresh install, at start-up and in CHECK_SESSION is not a login", async (t) => {
  for (const event of ["installed", "startup"]) {
    const bg = await start(t, { moodleImpl: toSignIn, storage: fakeStorage({}) });
    await bg.listeners[event]({ reason: "install" });
    assertExpired(bg);
    bg.restore();
  }
  const bg = await start(t, { moodleImpl: toSignIn });
  assert.deepEqual(await bg.send({ type: MSG.CHECK_SESSION, domain: MOODLE }), { isValid: false });
  assertExpired(bg);
});

test("a real login after that clears the warning", async (t) => {
  let answer = toSignIn;
  const bg = await start(t, { moodleImpl: () => answer() });
  await bg.send({ type: MSG.CHECK_SESSION, domain: MOODLE });
  assertExpired(bg);
  answer = signedIn;
  bg.cookieList.splice(0, 1, cookie("second"));
  await bg.listeners.cookie(cookieSet("second"));
  assert.equal(bg.storage.data.syncStatus, "NOT_SYNCED");
  assert.equal(bg.storage.data.moodleSession.state, "ACTIVE");
  assert.equal(bg.badge.text, "");
});

test("a login that completes while Moodle is being asked is not reported as expired", async (t) => {
  let calls = 0;
  const bg = await start(t, {
    moodleImpl: async () => {
      if (++calls > 1) return signedIn();
      bg.cookieList.splice(0, 1, cookie("second"));
      return toSignIn();
    },
  });
  await bg.send({ type: MSG.CHECK_SESSION, domain: MOODLE });
  assert.equal(calls, 2);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("offline: a working login stays, and a new cookie alone does not clear a warning", async (t) => {
  const working = await start(t, { moodleImpl: offline });
  assert.deepEqual(await working.send({ type: MSG.CHECK_SESSION, domain: MOODLE }), { isValid: true });
  assert.equal(working.storage.data.syncStatus, "CONNECTED");
  working.restore();

  const storage = fakeStorage({ syncStatus: "LOGGED_OUT", moodleSession: { state: "MISSING", active: false, expiresAt: null } });
  const paused = await start(t, { moodleImpl: offline, storage });
  await paused.listeners.cookie(cookieSet("first"));
  assert.equal(storage.data.syncStatus, "LOGGED_OUT");
});

test("our own request setting a cookie each time does not start a loop", async (t) => {
  let calls = 0;
  const events = [];
  const bg = await start(t, {
    moodleImpl: async () => {
      calls++;
      bg.cookieList.splice(0, 1, cookie(`visitor${calls}`));
      events.push(flush().then(() => bg.listeners.cookie(bg.cookieList.map((c) => cookieSet(c.value))[0])));
      return toSignIn();
    },
  });
  await bg.listeners.cookie(cookieSet("first"));
  for (let i = 0; i < 5; i++) await flush();
  await Promise.all(events);
  assert.equal(calls, 2, "one check, asked again once because the cookie changed");
  assertExpired(bg);
});

test("Moodle pages don't cost an extra request while the login works, and repeats are limited", async (t) => {
  const bg = await start(t, { moodleImpl: signedIn });
  bg.listeners.navigation({ frameId: 0, url: MOODLE });
  await flush();
  assert.equal(bg.moodleFetches.length, 0);
  await Promise.all([1, 2].map(() => bg.send({ type: MSG.CHECK_SESSION, domain: MOODLE })));
  await bg.send({ type: MSG.CHECK_SESSION, domain: MOODLE });
  assert.equal(bg.moodleFetches.length, 1);
});

test("Sync Now on Microsoft's sign-in page says Session Expired, not 'go to Moodle'", async (t) => {
  const bg = await start(t, { moodleImpl: toSignIn, activeUrl: SSO_PAGE });
  const answer = await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(answer.success, true);
  assert.deepEqual(answer.data.sessionProblem, { state: "SESSION_EXPIRED", reason: "REDIRECT_TO_LOGIN" });
  assertExpired(bg);
});

test("Sync Now on another site, signed in to Moodle, still asks to open Moodle", async (t) => {
  const bg = await start(t, { moodleImpl: signedIn, activeUrl: "https://example.com/moodle" });
  const answer = await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(answer.success, false);
  assert.match(answer.error, /navigate to a Moodle page/);
});
