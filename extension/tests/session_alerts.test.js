// Session expiration and re-authentication alerts (User Story 2.4.2, AB#483, Task 493).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// The real background.js with a fake `chrome` (helpers/background_harness.js): what happens when
// the page or Moodle says the student is not logged in, the toolbar badge, and how the warning
// clears after logging in again. Detection itself is in moodle.test.js, content.js in
// messages.test.js and the popup in popup.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const { MSG } = require("../messages.js");
const { loadBackground, fakeStorage, flush, TEST_JWT } = require("./helpers/background_harness.js");

const EXPIRED = { state: "SESSION_EXPIRED", reason: "MOODLE_servicerequireslogin" };
const LOGGED_OUT = { state: "LOGGED_OUT", reason: "NOT_LOGGED_IN_PAGE" };
const TASK = { moodle_id: "1", title: "Homework", due_date: "2026-12-20T21:59:00.000Z" };

// Moodle's answer to a visitor: a redirect to sign in. fetch() with redirect: "manual" shows it so.
const redirectToLogin = async () => ({ ok: false, status: 0, type: "opaqueredirect", text: async () => "" });

// A page load: ask for a slot, then send what was found, like content.js does.
async function pageLoadSync(bg, { tasks = [], sessionProblem } = {}) {
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  assert.equal(slot.granted, true, "the page load got a slot");
  const message = { type: MSG.SCRAPED_DATA, payload: tasks, isManual: false, token: slot.token };
  if (sessionProblem) message.sessionProblem = sessionProblem;
  return bg.send(message);
}

// The cookie event Chrome fires when Moodle sets a new session cookie (logging in).
const newSessionCookie = {
  cookie: { name: "MoodleSessionjct", domain: "moodle.jct.ac.il" },
  removed: false,
  cause: "explicit",
};

test("Moodle refusing the request: Session Expired, nothing is sent, and the badge says so", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const answer = await pageLoadSync(bg, { tasks: [], sessionProblem: EXPIRED });
  await flush();

  assert.equal(answer.success, true);
  assert.deepEqual(answer.data, { syncedCount: 0, sessionProblem: EXPIRED });
  assert.equal(bg.fetches.length, 0, "nothing goes to the backend");
  assert.equal(bg.storage.data.syncStatus, "SESSION_EXPIRED");
  assert.equal(bg.storage.data.syncLock, null, "the sync lock is freed");
  assert.deepEqual(
    { state: bg.storage.data.moodleSession.state, source: bg.storage.data.moodleSession.source },
    { state: "SESSION_EXPIRED", source: "moodle" },
  );
  assert.equal(bg.badge.text, "!");
  assert.equal(bg.badge.color, "#F59E0B");
  assert.match(bg.badge.title, /Session Expired/);
  assert.ok(bg.broadcasts.some((m) => m.type === MSG.AUTH_STATE_CHANGED && m.state.state === "SESSION_EXPIRED"));
});

test("a visitor's page: Logged Out", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await pageLoadSync(bg, { sessionProblem: LOGGED_OUT });
  await flush();
  assert.equal(bg.storage.data.syncStatus, "LOGGED_OUT");
  assert.match(bg.badge.title, /Logged Out/);
});

test("a stopped sync gives the 15-minute window back, so the first page after logging in syncs", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await pageLoadSync(bg, { sessionProblem: EXPIRED });
  await flush();
  assert.equal(bg.storage.data.lastMoodleFetch, 0);
  const next = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  assert.equal(next.granted, true);
});

test("no MoodleSession cookie is Logged Out; an expired one is Session Expired", async (t) => {
  const missing = await loadBackground({ cookies: [] });
  t.after(missing.restore);
  missing.listeners.navigation({ frameId: 0 });
  await flush();
  assert.equal(missing.storage.data.syncStatus, "LOGGED_OUT");
  assert.equal(missing.badge.text, "!");
  assert.match(missing.badge.title, /Logged Out/);

  const past = Date.now() / 1000 - 60;
  const expired = await loadBackground({
    cookies: [{ name: "MoodleSessionjct", domain: "moodle.jct.ac.il", value: "x", expirationDate: past }],
  });
  t.after(expired.restore);
  expired.listeners.navigation({ frameId: 0 });
  await flush();
  assert.equal(expired.storage.data.syncStatus, "SESSION_EXPIRED");
  assert.match(expired.badge.title, /Session Expired/);
});

test("Sync Now without a Moodle cookie says to log in, and pauses syncing", async (t) => {
  const bg = await loadBackground({ cookies: [], tabs: { forceScrape: () => ({ tasks: [TASK] }) } });
  t.after(bg.restore);
  const answer = await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(answer.success, false);
  assert.match(answer.error, /not logged in to Moodle/);
  assert.equal(bg.storage.data.syncStatus, "LOGGED_OUT");
  assert.equal(bg.storage.data.syncLock, null);
  assert.equal(bg.fetches.length, 0);
});

test("reloading a Moodle page with the same cookie does not hide a problem Moodle reported", async (t) => {
  const bg = await loadBackground({ moodleImpl: redirectToLogin });
  t.after(bg.restore);
  await pageLoadSync(bg, { sessionProblem: EXPIRED });
  bg.listeners.navigation({ frameId: 0 }); // the cookie is still there and still looks valid
  await flush();
  assert.equal(bg.storage.data.syncStatus, "SESSION_EXPIRED");
  assert.equal(bg.badge.text, "!");
});

test("logging in again (a new session cookie) clears the warning and the badge", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await pageLoadSync(bg, { sessionProblem: EXPIRED });
  await bg.listeners.cookie(newSessionCookie);
  await flush();
  assert.equal(bg.storage.data.syncStatus, "NOT_SYNCED");
  assert.equal(bg.storage.data.moodleSession.state, "ACTIVE");
  assert.equal(bg.badge.text, "");
  assert.equal(bg.badge.title, "Smart Student Task Hub");
});

test("a sync that works also clears it", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await pageLoadSync(bg, { sessionProblem: EXPIRED });
  await flush();
  const answer = await pageLoadSync(bg, { tasks: [TASK] });
  await flush();
  assert.equal(answer.success, true);
  assert.equal(bg.fetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
  assert.equal(bg.storage.data.moodleSession.state, "ACTIVE");
  assert.equal(bg.badge.text, "✓");
});

test("Sync Now on a page whose login expired shows the status, not an error", async (t) => {
  const bg = await loadBackground({ tabs: { forceScrape: () => ({ tasks: [], source: "calendar-service", sessionProblem: EXPIRED }) } });
  t.after(bg.restore);
  const answer = await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(answer.success, true);
  assert.deepEqual(answer.data.sessionProblem, EXPIRED);
  assert.equal(bg.storage.data.syncStatus, "SESSION_EXPIRED");
  assert.equal(bg.storage.data.syncLock, null);
  assert.equal(bg.fetches.length, 0);
});

test("Sync Now ignores a malformed session problem from the page and syncs as usual", async (t) => {
  const bg = await loadBackground({ tabs: { forceScrape: () => ({ tasks: [TASK], sessionProblem: { state: "WHATEVER" } }) } });
  t.after(bg.restore);
  const answer = await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(answer.success, true);
  assert.equal(bg.fetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("a malformed session problem in SCRAPED_DATA is rejected and frees the lock", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  const answer = await bg.send({
    type: MSG.SCRAPED_DATA, payload: [], token: slot.token, sessionProblem: { state: "LOGGED_OUT" },
  });
  await flush();
  assert.equal(answer.success, false);
  assert.match(answer.error, /sessionProblem\.reason/);
  assert.equal(bg.storage.data.syncLock, null);
});

test("after Chrome restarts, the badge is drawn again from the saved status", async (t) => {
  const storage = fakeStorage({ jwtToken: TEST_JWT });
  const first = await loadBackground({ storage });
  await pageLoadSync(first, { sessionProblem: LOGGED_OUT });
  await flush();
  first.restore();

  const restarted = await loadBackground({ storage, moodleImpl: redirectToLogin }); // the badge starts empty, like in Chrome
  t.after(restarted.restore);
  assert.equal(restarted.badge.text, "");
  await restarted.listeners.startup();
  assert.equal(restarted.badge.text, "!");
  assert.match(restarted.badge.title, /Logged Out/);
});

test("a failing badge call never breaks the sync", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  bg.chrome.action.setTitle = () => {
    throw new Error("no action API");
  };
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  t.after(() => {
    console.error = original;
  });
  const answer = await pageLoadSync(bg, { sessionProblem: EXPIRED });
  assert.equal(answer.success, true);
  assert.equal(bg.storage.data.syncStatus, "SESSION_EXPIRED");
  assert.ok(errors.some((e) => /toolbar badge/.test(e)));
});
