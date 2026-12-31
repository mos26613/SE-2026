// Tests for the background service worker lifecycle (User Story 2.2.1, AB#474, Task 521).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// Chrome stops an idle Manifest V3 service worker and starts it again for the next event.
// Each loadBackground() call here is one worker start; passing the same storage to two calls
// plays a stop and a restart. Nothing here needs Chrome.
const test = require("node:test");
const assert = require("node:assert/strict");
const { storageKey } = require("../secure_storage.js");
const { fakeStorage, loadBackground, flush, TEST_JWT } = require("./helpers/background_harness.js");

const TASKS = [{ moodle_id: "1", title: "HW 1", course_name: "Algorithms", moodle_course_id: "10" }];
const past = Date.now() / 1000 - 60;

// Task 518: listeners
test("every listener is registered at the top level when the worker starts", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  for (const name of ["installed", "startup", "message", "cookie", "navigation", "alarm"]) {
    assert.equal(typeof bg.listeners[name], "function", `missing listener: ${name}`);
  }
});

test("webNavigation wakes the worker only for Moodle pages and the dashboard (US 2.2.5)", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  assert.deepEqual(bg.listeners.navigationFilter, {
    url: [{ hostEquals: "moodle.jct.ac.il" }, { hostEquals: "login.microsoftonline.com" }, { urlPrefix: "http://localhost:3000/" }, { urlPrefix: "http://localhost:5173/" }],
  });
});

test("a Moodle page load re-reads the login: an expired cookie shows Session Expired", async (t) => {
  const storage = fakeStorage({ syncStatus: "CONNECTED" });
  const bg = await loadBackground({
    storage,
    cookies: [{ name: "MoodleSessionjct", domain: "moodle.jct.ac.il", value: "x", expirationDate: past }],
  });
  t.after(bg.restore);
  bg.listeners.navigation({ frameId: 0, url: "https://moodle.jct.ac.il/my/" });
  await flush();
  assert.equal(storage.data.moodleSession.state, "EXPIRED");
  assert.equal(storage.data.syncStatus, "SESSION_EXPIRED");
  assert.equal(bg.broadcasts.at(-1).type, "AUTH_STATE_CHANGED");
});

test("navigation inside a frame (not the page itself) is ignored", async (t) => {
  const storage = fakeStorage({});
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  bg.listeners.navigation({ frameId: 3, url: "https://moodle.jct.ac.il/embedded" });
  await flush();
  assert.equal(storage.data.moodleSession, undefined);
});

// onInstalled: install vs update
test("first install starts from the default state", async (t) => {
  const storage = fakeStorage({});
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  await bg.listeners.installed({ reason: "install" });
  assert.equal(storage.data.syncStatus, "NOT_SYNCED");
  assert.equal(storage.data.lastSyncTime, null);
  assert.equal(storage.data.syncLock, null);
  assert.ok(!("jwtToken" in storage.data), "no token, and no plain-text token key (US 2.4.3)");
  assert.equal(storage.data.moodleSession.state, "ACTIVE");
});

test("an extension or Chrome update keeps the token and the last sync", async (t) => {
  for (const reason of ["update", "chrome_update"]) {
    const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: "CONNECTED", lastSyncTime: "2026-12-01T08:00:00Z" });
    const bg = await loadBackground({ storage });
    await bg.listeners.installed({ reason });
    bg.restore();
    // Kept, but encrypted: an update from a version before US 2.4.3 encrypts the plain-text token.
    assert.ok(!("jwtToken" in storage.data), `${reason}: no plain-text token left`);
    assert.ok(storage.data[storageKey("jwtToken")], `${reason}: the encrypted token is saved`);
    assert.equal(await bg.secrets.getSecret("jwtToken"), TEST_JWT, reason);
    assert.equal(storage.data.syncStatus, "CONNECTED", reason);
    assert.equal(storage.data.lastSyncTime, "2026-12-01T08:00:00Z", reason);
    assert.equal(storage.data.syncLock, null, `${reason}: missing keys are filled in`);
  }
});

test("onInstalled survives a storage failure instead of crashing the worker", async (t) => {
  const storage = fakeStorage({});
  storage.set = async () => {
    throw new Error("QUOTA_BYTES quota exceeded");
  };
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try {
    await assert.doesNotReject(bg.listeners.installed({ reason: "install" }));
  } finally {
    console.error = original;
  }
  assert.ok(errors.some((e) => e.includes("Could not initialize")));
});

test("a failing cookie read on startup is logged, not thrown", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  bg.chrome.cookies.getAll = async () => {
    throw new Error("cookies API unavailable");
  };
  const original = console.error;
  console.error = () => {};
  try {
    await assert.doesNotReject(bg.listeners.startup());
  } finally {
    console.error = original;
  }
});

// Task 519/521: state lives in storage, so a stop and restart lose nothing
test("a restart keeps the sync status, last sync time, token and 15-minute window", async (t) => {
  const storage = fakeStorage({ jwtToken: TEST_JWT });
  const first = await loadBackground({ storage });
  const slot = await first.send({ type: "SYNC_SLOT_REQUEST" });
  await first.send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false, token: slot.token });
  first.restore(); // Chrome stops the idle worker

  const second = await loadBackground({ storage }); // the next event starts it again
  t.after(second.restore);
  assert.equal(storage.data.syncStatus, "CONNECTED");
  assert.ok(storage.data.lastSyncTime);
  assert.equal(await second.secrets.getSecret("jwtToken"), TEST_JWT, "the token survives, encrypted");
  // The 15-minute window from before the restart still holds.
  assert.equal((await second.send({ type: "SYNC_SLOT_REQUEST" })).reason, "THROTTLED");
});

test("a worker stopped mid-sync doesn't block syncing after the restart", async (t) => {
  const storage = fakeStorage({
    jwtToken: TEST_JWT,
    // The lock of a sync whose worker was stopped 4 minutes ago (the lock lives 3 minutes).
    syncLock: { token: "dead-worker", startedAt: Date.now() - 4 * 60 * 1000 },
  });
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  assert.equal(slot.granted, true);
  // The old worker's data, arriving late, is not sent.
  const late = await bg.send({ type: "SCRAPED_DATA", payload: TASKS, token: "dead-worker" });
  assert.deepEqual(late.data, { skipped: true, reason: "NO_SLOT" });
  assert.equal(bg.fetches.length, 0);
});

test("a sync still running in a live worker is respected after another worker start", async (t) => {
  const storage = fakeStorage({ jwtToken: TEST_JWT });
  const first = await loadBackground({ storage });
  const slot = await first.send({ type: "SYNC_SLOT_REQUEST" });
  first.restore();
  const second = await loadBackground({ storage });
  t.after(second.restore);
  assert.equal((await second.send({ type: "MANUAL_SYNC_TRIGGER" })).success, false);
  assert.equal(storage.data.syncLock.token, slot.token);
});
