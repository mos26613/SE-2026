// Tests for extension/assignment_checks.js: the assignment pages read in the last 24 hours (bug AB#598).
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../assignment_checks.js");

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: async (keys) => Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])),
    set: async (items) => Object.assign(data, items),
  };
}

const HOUR = 60 * 60 * 1000;

test("a page read is remembered for 24 hours, then read again", async () => {
  let now = Date.UTC(2026, 11, 17, 8, 0);
  const storage = memoryStorage();
  const checks = C.createChecks({ storage, now: () => now });

  assert.deepEqual(await checks.recentIds(), []);
  await checks.record(["990001", "990002"]);
  assert.deepEqual((await checks.recentIds()).sort(), ["990001", "990002"]);

  now += 23 * HOUR;
  await checks.record(["990003"]);
  assert.deepEqual((await checks.recentIds()).sort(), ["990001", "990002", "990003"]);

  now += 2 * HOUR; // the first two are 25 hours old
  assert.deepEqual(await checks.recentIds(), ["990003"]);
  await checks.record(["990004"]);
  assert.deepEqual(Object.keys(storage.data[C.KEY]).sort(), ["990003", "990004"], "old entries are dropped on the next write");
});

test("junk in storage or in the ids is ignored", async () => {
  const now = Date.UTC(2026, 11, 17, 8, 0);
  const storage = memoryStorage({ [C.KEY]: { "990001": now - HOUR, "abc": now, "990002": "yesterday", "990003": now + HOUR } });
  const checks = C.createChecks({ storage, now: () => now });
  assert.deepEqual(await checks.recentIds(), ["990001"]);

  await checks.record(["<script>", 5, "990004"]);
  assert.deepEqual((await checks.recentIds()).sort(), ["990001", "990004"]);
  await checks.record("990005"); // not a list: nothing to record
  assert.equal((await checks.recentIds()).length, 2);
});

test("at most MAX_ENTRIES are kept, the newest", () => {
  const now = 10_000_000;
  const many = Object.fromEntries(Array.from({ length: C.MAX_ENTRIES + 5 }, (_, i) => [String(1000 + i), now - i]));
  const kept = C.prune(many, now);
  assert.equal(Object.keys(kept).length, C.MAX_ENTRIES);
  assert.ok("1000" in kept && !(String(1000 + C.MAX_ENTRIES + 4) in kept));
});

// --- In the background worker -------------------------------------------------------------------
const { loadBackground } = require("./helpers/background_harness.js");
const { MSG } = require("../messages.js");

test("background: a Moodle tab saves and reads the assignment pages it read; other pages can't", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);

  assert.deepEqual(await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET }), { success: true, data: { ids: [] } });
  assert.deepEqual(await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["990001", "990002"] }), { success: true, data: {} });
  const answer = await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET });
  assert.deepEqual(answer.data.ids.sort(), ["990001", "990002"]);

  for (const message of [{ type: MSG.CHECKED_ASSIGNMENTS_GET }, { type: MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["990003"] }]) {
    assert.deepEqual(await bg.send(message, "https://example.com/"), { success: false, error: "Not allowed" });
  }
  assert.equal((await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET })).data.ids.length, 2);
});
