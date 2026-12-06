// Secure transport to the backend, end to end in background.js (User Story 2.4.4, AB#485).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// The real background.js with a fake `chrome` (helpers/background_harness.js): what a sync sends,
// what happens without a login token, and how a timeout or a dropped connection ends the sync.
// api.js itself is tested in api.test.js, the backend side in backend/tests/test_transport.py.
const test = require("node:test");
const assert = require("node:assert/strict");
const { MSG } = require("../messages.js");
const Api = require("../api.js");
const { loadBackground, fakeStorage, flush, TEST_JWT } = require("./helpers/background_harness.js");

const TASKS = [{ moodle_id: "1", title: "Homework", due_date: "2026-12-20T21:59:00.000Z" }];

// A page load: ask for a slot, then send what was found, like content.js does.
async function pageLoadSync(bg) {
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  assert.equal(slot.granted, true, "the page load got a slot");
  return bg.send({ type: MSG.SCRAPED_DATA, payload: TASKS, isManual: false, token: slot.token });
}

// Sync Now, with the Moodle tab answering with TASKS.
const syncNow = (bg) => bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
const withTasks = { forceScrape: () => ({ tasks: TASKS }) };

test("a sync sends the token as a Bearer header, with a timeout signal and no cookies", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const answer = await pageLoadSync(bg);
  assert.equal(answer.success, true);
  const [sent] = bg.fetches;
  assert.equal(sent.url, `${Api.API_BASE_URL}/tasks/sync`);
  assert.equal(sent.headers.Authorization, `Bearer ${TEST_JWT}`);
  assert.equal(sent.init.credentials, "omit");
  assert.ok(sent.init.signal);
  assert.deepEqual(sent.body, { tasks: TASKS });
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("without a token nothing is sent: Not logged in to Task Hub, and the 15-minute window is given back", async (t) => {
  const bg = await loadBackground({ storage: fakeStorage({}) });
  t.after(bg.restore);
  const answer = await pageLoadSync(bg);
  await flush();

  assert.equal(answer.success, false);
  assert.equal(answer.error, Api.MESSAGES.NO_TOKEN);
  assert.equal(bg.fetches.length, 0, "nothing goes to the backend");
  assert.equal(bg.storage.data.syncStatus, "NO_TOKEN");
  assert.equal(bg.storage.data.syncLock, null, "the sync lock is freed");
  assert.equal(bg.storage.data.lastMoodleFetch, 0, "the next page load may sync at once");
  assert.equal(bg.badge.text, "!");
  assert.match(bg.badge.title, /not logged in to Task Hub/);
});

test("a token that is not a JWT is not sent either", async (t) => {
  const bg = await loadBackground({ storage: fakeStorage({ jwtToken: "paste here" }), tabs: withTasks });
  t.after(bg.restore);
  const answer = await syncNow(bg);
  assert.equal(answer.success, false);
  assert.equal(answer.error, Api.MESSAGES.BAD_TOKEN);
  assert.equal(bg.fetches.length, 0);
  assert.equal(bg.storage.data.syncStatus, "NO_TOKEN");
});

test("after pasting a token, the next page load syncs right away", async (t) => {
  const bg = await loadBackground({ storage: fakeStorage({}) });
  t.after(bg.restore);
  await pageLoadSync(bg);
  bg.storage.data.jwtToken = TEST_JWT; // the student pastes the token in the popup
  const answer = await pageLoadSync(bg); // asserts the slot is granted, not THROTTLED
  assert.equal(answer.success, true);
  assert.equal(bg.fetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("a server that does not answer is stopped after 15 seconds, and the lock is freed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let abortedEarly = null;
  const bg = await loadBackground({
    tabs: withTasks,
    fetchImpl: (url, init) => {
      // The request is out: move the clock to just before the limit, then past it.
      setImmediate(() => {
        t.mock.timers.tick(Api.REQUEST_TIMEOUT_MS - 1);
        abortedEarly = init.signal.aborted;
        t.mock.timers.tick(1);
      });
      return new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    },
  });
  t.after(bg.restore);
  bg.storage.data.lastSyncTime = "2026-12-01T10:00:00.000Z";

  const answer = await syncNow(bg);
  assert.equal(abortedEarly, false, "not stopped before 15 seconds");
  assert.equal(answer.success, false);
  assert.equal(answer.error, Api.MESSAGES.TIMEOUT);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
  assert.equal(bg.storage.data.syncLock, null);
  assert.equal(bg.storage.data.lastSyncTime, "2026-12-01T10:00:00.000Z", "a failed sync keeps the last good time");
});

test("the backend down: a clear message in Hebrew, not 'Failed to fetch'", async (t) => {
  const bg = await loadBackground({ tabs: withTasks, fetchImpl: () => { throw new TypeError("Failed to fetch"); } });
  t.after(bg.restore);
  const answer = await syncNow(bg);
  assert.equal(answer.error, Api.MESSAGES.NETWORK);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
  assert.equal(bg.storage.data.syncLock, null);
  assert.equal(bg.badge.color, "#EF4444");
});

test("a server error (500) gets its own message", async (t) => {
  const bg = await loadBackground({ tabs: withTasks, fetchImpl: () => ({ ok: false, status: 500 }) });
  t.after(bg.restore);
  const answer = await syncNow(bg);
  assert.equal(answer.error, Api.MESSAGES.SERVER);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
});

test("an expired Task Hub login still shows AUTH_EXPIRED, not a Moodle problem", async (t) => {
  const bg = await loadBackground({ tabs: withTasks, fetchImpl: () => ({ ok: false, status: 401, json: async () => ({}) }) });
  t.after(bg.restore);
  const answer = await syncNow(bg);
  assert.equal(answer.error, Api.MESSAGES.AUTH_EXPIRED);
  assert.equal(bg.storage.data.syncStatus, "AUTH_EXPIRED");
});

test("the token never reaches the console", async (t) => {
  const logged = [];
  const original = { error: console.error, log: console.log, info: console.info, warn: console.warn };
  for (const level of Object.keys(original)) console[level] = (...args) => logged.push(args.map(String).join(" "));
  t.after(() => Object.assign(console, original));
  const bg = await loadBackground({ tabs: withTasks, fetchImpl: () => ({ ok: false, status: 500 }) });
  t.after(bg.restore);
  await syncNow(bg);
  assert.ok(logged.length > 0, "the failure was logged");
  for (const line of logged) assert.ok(!line.includes(TEST_JWT), line);
});
