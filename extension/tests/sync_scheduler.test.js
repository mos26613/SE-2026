// Tests for the debounced & throttled sync scheduler (User Story 2.2.3, AB#476, Task 529).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// Part 1 tests sync_scheduler.js on its own with a fake clock and a fake chrome.storage.local.
// Part 2 loads the real background.js with a fake `chrome` and plays rapid reloads, two tabs
// at once, Sync Now during a sync and failures through it. Nothing here needs Chrome.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../sync_scheduler.js");
const { fakeStorage, loadBackground } = require("./helpers/background_harness.js");

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 8, 0, 0); // 1 Dec 2026, 10:00 Israel time

function setup({ storage = fakeStorage(), start = T0 } = {}) {
  const clock = { t: start };
  let n = 0;
  const scheduler = S.createScheduler({ storage, now: () => clock.t, makeToken: () => `tok-${++n}` });
  return { scheduler, storage, clock };
}

// --- Part 1: sync_scheduler.js ---

// Task 526: minimum interval
test("the minimum interval is 15 minutes and the lock lives 3 minutes", () => {
  assert.equal(S.MIN_INTERVAL_MS, 15 * MIN);
  assert.equal(S.LOCK_TTL_MS, 3 * MIN);
});

test("msUntilPassiveDue: never synced, inside the window, the boundary, clock moved back", () => {
  assert.equal(S.msUntilPassiveDue(undefined, T0), 0);
  assert.equal(S.msUntilPassiveDue(0, T0), 0);
  assert.equal(S.msUntilPassiveDue(T0 - 1 * MIN, T0), 14 * MIN);
  assert.equal(S.msUntilPassiveDue(T0 - 15 * MIN + 1, T0), 1);
  assert.equal(S.msUntilPassiveDue(T0 - 15 * MIN, T0), 0);
  assert.equal(S.msUntilPassiveDue(T0 + 60 * MIN, T0), 0);
});

test("a passive request at 14:59 after the last sync is refused, at 15:00 it is granted", async () => {
  const { scheduler, clock } = setup();
  const first = await scheduler.requestSlot();
  assert.equal(first.granted, true);
  await scheduler.finish(first.token, { syncStatus: "CONNECTED" });

  clock.t = T0 + 15 * MIN - 1000;
  const early = await scheduler.requestSlot();
  assert.deepEqual(early, { granted: false, reason: "THROTTLED", retryInMs: 1000 });

  clock.t = T0 + 15 * MIN;
  assert.equal((await scheduler.requestSlot()).granted, true);
});

test("the window counts from when the sync started, whether it succeeded or failed", async () => {
  const { scheduler, storage, clock } = setup();
  const slot = await scheduler.requestSlot();
  assert.equal(storage.data.lastMoodleFetch, T0);
  clock.t = T0 + 1 * MIN;
  await scheduler.finish(slot.token, { syncStatus: "ERROR" }); // backend down

  clock.t = T0 + 5 * MIN; // student reloads: Moodle is not asked again
  assert.equal((await scheduler.requestSlot()).reason, "THROTTLED");
});

// Task 527: debounce rapid reloads and tab switches
test("10 page loads at the same moment get exactly one slot", async () => {
  const { scheduler } = setup();
  const answers = await Promise.all(Array.from({ length: 10 }, () => scheduler.requestSlot()));
  assert.equal(answers.filter((a) => a.granted).length, 1);
  assert.equal(answers.filter((a) => a.reason === "IN_PROGRESS").length, 9);
});

test("reloads during a sync are refused as IN_PROGRESS, and THROTTLED after it ends", async () => {
  const { scheduler, clock } = setup();
  const slot = await scheduler.requestSlot();
  clock.t = T0 + 20 * 1000;
  const during = await scheduler.requestSlot();
  assert.equal(during.reason, "IN_PROGRESS");
  assert.equal(during.retryInMs, 3 * MIN - 20 * 1000);

  await scheduler.finish(slot.token, {});
  assert.equal((await scheduler.requestSlot()).reason, "THROTTLED");
});

test("Sync Now skips the 15-minute wait but never runs next to another sync", async () => {
  const { scheduler, clock } = setup();
  const passive = await scheduler.requestSlot();
  clock.t = T0 + 10 * 1000;
  assert.equal((await scheduler.requestSlot({ manual: true })).reason, "IN_PROGRESS");

  await scheduler.finish(passive.token, {});
  clock.t = T0 + 1 * MIN; // inside the window: fine for a manual sync
  const manual = await scheduler.requestSlot({ manual: true });
  assert.equal(manual.granted, true);
  await scheduler.finish(manual.token, {});

  clock.t = T0 + 2 * MIN; // and Sync Now restarted the window for page loads
  const after = await scheduler.requestSlot();
  assert.equal(after.reason, "THROTTLED");
  assert.equal(after.retryInMs, 14 * MIN);
});

test("a lock left by a stopped service worker expires after 3 minutes", async () => {
  const storage = fakeStorage({
    syncLock: { token: "dead", startedAt: T0 - 3 * MIN + 1000, manual: false },
    lastMoodleFetch: T0 - 3 * MIN + 1000,
  });
  const { scheduler, clock } = setup({ storage });
  assert.equal((await scheduler.requestSlot({ manual: true })).reason, "IN_PROGRESS");

  clock.t = T0 + 1000; // 3 minutes after it was taken
  const slot = await scheduler.requestSlot({ manual: true });
  assert.equal(slot.granted, true);
  assert.equal(storage.data.syncLock.token, slot.token);
});

test("a lock dated in the future (clock moved back) does not block syncing", () => {
  assert.equal(S.isLockActive({ token: "x", startedAt: T0 + MIN }, T0), false);
  assert.equal(S.isLockActive({ token: "x", startedAt: T0 }, T0), true);
  assert.equal(S.isLockActive(null, T0), false);
});

// Task 528: atomic completion
test("finish saves the status, lastSyncTime and the freed lock in one storage write", async () => {
  const { scheduler, storage } = setup();
  const slot = await scheduler.requestSlot();
  storage.writes.length = 0;

  const done = { syncStatus: "CONNECTED", lastSyncTime: "2026-12-01T08:00:30.000Z" };
  assert.deepEqual(await scheduler.finish(slot.token, done), { released: true });
  assert.deepEqual(storage.writes, [{ ...done, syncLock: null }]);
});

test("a sync whose lock expired and was taken over doesn't free the new owner's lock", async () => {
  const { scheduler, storage, clock } = setup();
  const old = await scheduler.requestSlot({ manual: true });
  clock.t = T0 + 4 * MIN;
  const current = await scheduler.requestSlot({ manual: true });

  const result = await scheduler.finish(old.token, { syncStatus: "CONNECTED" });
  assert.deepEqual(result, { released: false });
  assert.equal(storage.data.syncLock.token, current.token);
  assert.equal(await scheduler.holds(old.token), false);
  assert.equal(await scheduler.holds(current.token), true);
});

test("holds() is false for a missing token, so a message without one can't start a sync", async () => {
  const { scheduler } = setup();
  await scheduler.requestSlot();
  assert.equal(await scheduler.holds(undefined), false);
  assert.equal(await scheduler.holds("made-up"), false);
});

// --- Part 2: the real background.js ---

// background.js is loaded with a fake `chrome` by tests/helpers/background_harness.js.

const TASKS = [{ moodle_id: "1", title: "HW 1", course_name: "Algorithms", moodle_course_id: "10" }];

// What content.js does on a page load: ask for a slot, then send what it found with the token.
async function pageLoad(send) {
  const slot = await send({ type: "SYNC_SLOT_REQUEST" });
  if (!slot.granted) return { slot };
  const sync = await send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false, token: slot.token });
  return { slot, sync };
}

test("background: 5 tabs loading at once send the tasks to the backend once", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const results = await Promise.all(Array.from({ length: 5 }, () => pageLoad(bg.send)));
  assert.equal(results.filter((r) => r.slot.granted).length, 1);
  assert.equal(bg.fetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
  assert.equal(bg.storage.data.syncLock, null);

  // More reloads right after: no new requests to Moodle or the backend.
  for (let i = 0; i < 5; i++) assert.equal((await pageLoad(bg.send)).slot.reason, "THROTTLED");
  assert.equal(bg.fetches.length, 1);
});

test("background: the end of a sync is one write with status, lastSyncTime and the freed lock", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await pageLoad(bg.send);
  const last = bg.storage.writes.at(-1);
  // statusBeforeSync is cleared with them: the sync ended, so there is nothing to go back to (AB#596).
  assert.deepEqual(Object.keys(last).sort(), ["lastSyncTime", "statusBeforeSync", "syncLock", "syncStatus"]);
  assert.equal(last.statusBeforeSync, null);
  assert.equal(last.syncStatus, "CONNECTED");
  assert.equal(last.syncLock, null);
  assert.ok(!Number.isNaN(Date.parse(last.lastSyncTime)));
});

test("background: a failed sync frees the lock and keeps the previous lastSyncTime", async (t) => {
  const bg = await loadBackground({ fetchImpl: () => ({ ok: false, status: 500 }) });
  t.after(bg.restore);
  bg.storage.data.lastSyncTime = "2026-11-30T10:00:00.000Z";
  const { sync } = await pageLoad(bg.send);
  assert.equal(sync.success, false);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
  assert.equal(bg.storage.data.syncLock, null);
  assert.equal(bg.storage.data.lastSyncTime, "2026-11-30T10:00:00.000Z");
});

test("background: Sync Now while a page-load sync is running is refused, then works", async (t) => {
  const bg = await loadBackground({ tabs: { forceScrape: () => ({ tasks: TASKS }) } });
  t.after(bg.restore);
  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  const busy = await bg.send({ type: "MANUAL_SYNC_TRIGGER" });
  assert.equal(busy.success, false);
  assert.match(busy.error, /already running/);

  await bg.send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false, token: slot.token });
  const manual = await bg.send({ type: "MANUAL_SYNC_TRIGGER" });
  assert.equal(manual.success, true);
  assert.equal(bg.fetches.length, 2);
  assert.equal(bg.storage.data.syncLock, null);
});

test("background: Sync Now frees the lock when the Moodle page doesn't answer", async (t) => {
  const bg = await loadBackground({ tabs: { forceScrape: () => undefined } });
  t.after(bg.restore);
  const res = await bg.send({ type: "MANUAL_SYNC_TRIGGER" });
  assert.equal(res.success, false);
  assert.equal(bg.storage.data.syncLock, null);
});

test("background: scraped data without a granted slot is not sent to the backend", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const res = await bg.send({ type: "SCRAPED_DATA", payload: TASKS, isManual: false });
  assert.deepEqual(res.data, { skipped: true, reason: "NO_SLOT" });
  assert.equal(bg.fetches.length, 0);
});

test("background: a page load that found no tasks still frees the lock", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  await bg.send({ type: "SCRAPED_DATA", payload: [], isManual: false, token: slot.token });
  assert.equal(bg.storage.data.syncLock, null);
  assert.equal(bg.fetches.length, 0);
});
