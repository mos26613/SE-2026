// Bug AB#596: the popup stayed on "מסנכרן..." after a sync was cut off.
//
// "SYNCING" is saved while the tasks are sent, and only the end of the sync replaces it. When the
// service worker stops in the middle (the extension is reloaded, Chrome stops the worker, a request
// hangs), the end never comes. background.js now puts back the status from before the sync once the
// sync is known to be gone: when a worker starts, on Chrome start and install/update, when the popup
// opens, and before the next sync. Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../sync_scheduler.js");
const { fakeStorage, loadBackground, flush, TEST_JWT } = require("./helpers/background_harness.js");

const TASKS = [{ moodle_id: "1", title: "Ex 1", course_name: "Algo", due_date: "2026-12-20T21:59:00.000Z", link: "https://moodle.jct.ac.il/mod/assign/view.php?id=1" }];
const MOODLE = "https://moodle.jct.ac.il/my/";

// The state a worker leaves behind when it stops in the middle of sending.
function cutOff({ before = "CONNECTED", lockAgeMs = 10 * 1000 } = {}) {
  return fakeStorage({
    jwtToken: TEST_JWT,
    syncStatus: "SYNCING",
    statusBeforeSync: before,
    lastSyncTime: "2026-12-10T08:00:00.000Z",
    syncLock: { token: "dead-worker", startedAt: Date.now() - lockAgeMs, manual: false },
    lastMoodleFetch: Date.now() - lockAgeMs,
  });
}

test("a new worker puts back the status from before a sync that was cut off", async (t) => {
  const storage = cutOff({ before: "CONNECTED" });
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  await flush();
  assert.equal(storage.data.syncStatus, "CONNECTED");
  assert.equal(storage.data.statusBeforeSync, null);
  assert.equal(storage.data.lastSyncTime, "2026-12-10T08:00:00.000Z"); // the last real sync stays
});

test("with no status from before, a sync that was cut off shows ERROR", async (t) => {
  for (const before of [null, undefined, "SYNCING"]) {
    const storage = cutOff({ before });
    if (before === undefined) delete storage.data.statusBeforeSync; // saved by a version before the fix
    const bg = await loadBackground({ storage });
    await flush();
    assert.equal(storage.data.syncStatus, "ERROR", `before: ${before}`);
    bg.restore();
  }
});

test("onStartup and onInstalled (update) also put the status back", async (t) => {
  for (const fire of [(l) => l.startup(), (l) => l.installed({ reason: "update" })]) {
    const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: "CONNECTED" });
    const bg = await loadBackground({ storage });
    await flush();
    // The worker stays up, and a sync from before it (its lock has expired) left SYNCING behind.
    Object.assign(storage.data, { syncStatus: "SYNCING", statusBeforeSync: "NO_TASKS", syncLock: { token: "old", startedAt: Date.now() - S.LOCK_TTL_MS - 1000 } });
    await fire(bg.listeners);
    await flush();
    assert.equal(storage.data.syncStatus, "NO_TASKS");
    bg.restore();
  }
});

test("opening the popup (CHECK_SESSION) puts the status back, and the badge shows it", async (t) => {
  const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: "CONNECTED" });
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  await flush();
  Object.assign(storage.data, { syncStatus: "SYNCING", statusBeforeSync: "ERROR", syncLock: null });
  await bg.send({ type: "CHECK_SESSION", domain: "https://moodle.jct.ac.il/login/index.php" });
  assert.equal(storage.data.syncStatus, "ERROR");
  assert.notEqual(bg.badge.text, ""); // the badge shows the error again, not nothing
});

test("a sync that is still sending in this worker is left alone", async (t) => {
  let answer;
  const backend = new Promise((resolve) => { answer = resolve; });
  const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: "CONNECTED" });
  const bg = await loadBackground({ storage, fetchImpl: () => backend });
  t.after(bg.restore);
  await flush();

  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  const sync = bg.send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false, token: slot.token }, MOODLE);
  while (storage.data.syncStatus !== "SYNCING") await flush();
  assert.equal(storage.data.statusBeforeSync, "CONNECTED");

  // The popup opens while the backend has not answered yet: "מסנכרן..." is the truth.
  await bg.send({ type: "CHECK_SESSION", domain: "https://moodle.jct.ac.il/login/index.php" });
  assert.equal(storage.data.syncStatus, "SYNCING");

  answer({ ok: true, status: 200, json: async () => ({ synced: 1 }) });
  assert.equal((await sync).success, true);
  assert.equal(storage.data.syncStatus, "CONNECTED");
  assert.equal(storage.data.statusBeforeSync, null);
  assert.equal(storage.data.syncLock, null);
});

test("once its lock has expired, a sync in this worker no longer holds the popup on SYNCING", async (t) => {
  let answer;
  const backend = new Promise((resolve) => { answer = resolve; });
  const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: "NO_TASKS" });
  const bg = await loadBackground({ storage, fetchImpl: () => backend });
  t.after(bg.restore);
  await flush();

  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  const sync = bg.send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false, token: slot.token }, MOODLE);
  while (storage.data.syncStatus !== "SYNCING") await flush();
  storage.data.syncLock.startedAt = Date.now() - S.LOCK_TTL_MS - 1000; // 3 minutes went by

  await bg.send({ type: "CHECK_SESSION", domain: "https://moodle.jct.ac.il/login/index.php" });
  assert.equal(storage.data.syncStatus, "NO_TASKS");

  // If the request does answer after all, its result is still saved (the sync did happen).
  answer({ ok: true, status: 200, json: async () => ({ synced: 1 }) });
  await sync;
  assert.equal(storage.data.syncStatus, "CONNECTED");
});

test("the next sync starts from the real status, not from a leftover SYNCING", async (t) => {
  const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: "CONNECTED" });
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  await flush();
  // Left by a worker that died, after this one started (so the start-up check didn't see it).
  Object.assign(storage.data, { syncStatus: "SYNCING", statusBeforeSync: "CONNECTED", syncLock: { token: "old", startedAt: Date.now() - S.LOCK_TTL_MS - 1000 }, lastMoodleFetch: 0 });
  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  assert.equal(slot.granted, true);
  const writesBefore = storage.writes.length;
  await bg.send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false, token: slot.token }, MOODLE);
  // While sending, the status to go back to was CONNECTED, never SYNCING.
  const marked = storage.writes.slice(writesBefore).find((w) => w.syncStatus === "SYNCING");
  assert.equal(marked.statusBeforeSync, "CONNECTED");
  assert.equal(storage.data.syncStatus, "CONNECTED");
});

test("a status that is not SYNCING is never touched", async (t) => {
  for (const status of ["CONNECTED", "ERROR", "NOT_SYNCED", "NO_TASKS"]) {
    const storage = fakeStorage({ jwtToken: TEST_JWT, syncStatus: status, statusBeforeSync: "CONNECTED" });
    const bg = await loadBackground({ storage });
    await flush();
    await bg.listeners.startup();
    assert.equal(storage.data.syncStatus, status);
    bg.restore();
  }
});
