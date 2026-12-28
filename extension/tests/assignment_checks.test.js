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
const { loadBackground, fakeStorage } = require("./helpers/background_harness.js");
const { MSG } = require("../messages.js");

test("background: a Moodle tab saves and reads the assignment pages it read; other pages can't", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);

  assert.deepEqual(await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET }), { success: true, data: { signedIn: true, ids: [] } });
  assert.deepEqual(await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["990001", "990002"] }), { success: true, data: {} });
  const answer = await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET });
  assert.deepEqual(answer.data.ids.sort(), ["990001", "990002"]);

  for (const message of [{ type: MSG.CHECKED_ASSIGNMENTS_GET }, { type: MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["990003"] }]) {
    assert.deepEqual(await bg.send(message, "https://example.com/"), { success: false, error: "Not allowed" });
  }
  assert.equal((await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET })).data.ids.length, 2);
});

// --- One memory per student (bug AB#658) --------------------------------------------------------
const ANNA = "anna@example.com";
const BEN = "ben@example.com";
const PAGES = ["983233", "984039", "984041"];

// The background worker with a backend that signs anyone in. Nobody is signed in at the start.
async function students(t, storage = fakeStorage()) {
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  const bg = await loadBackground({
    storage,
    fetchImpl: (url, init) => {
      if (!url.endsWith("/auth/login")) return json({ synced: 1 });
      const { email } = JSON.parse(init.body);
      const token = ["accessheader", `${email.split("@")[0]}payload`, "accesssignature"].join(".");
      return json({ access_token: token, refresh_token: "r", email });
    },
  });
  t.after(bg.restore);
  const popup = async (message) => {
    const answer = await new Promise((resolve) => bg.listeners.message(message, { url: "chrome-extension://id/popup.html" }, resolve));
    assert.equal(answer.success, true);
  };
  return {
    storage,
    signIn: (email) => popup({ type: MSG.SIGN_IN, email, password: "x" }),
    // The next student agrees to the notice again before signing in (AB#666).
    signOut: async () => {
      await popup({ type: MSG.SIGN_OUT });
      await popup({ type: MSG.GIVE_CONSENT });
    },
    save: (ids) => bg.send({ type: MSG.CHECKED_ASSIGNMENTS_SAVE, ids }),
    checked: async () => {
      const { data } = await bg.send({ type: MSG.CHECKED_ASSIGNMENTS_GET });
      return { ...data, ids: data.ids.sort() };
    },
  };
}

test("background: after a sign-out, the next student's sync reads every page again", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  await w.save(PAGES);
  assert.deepEqual(await w.checked(), { signedIn: true, ids: PAGES });
  await w.signOut();
  assert.deepEqual(w.storage.data[C.KEY], {}, "nothing about the student is left on a shared computer");
  await w.signIn(BEN);
  assert.deepEqual(await w.checked(), { signedIn: true, ids: [] });
});

test("background: another student who signs in without a sign-out first also starts empty", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  await w.save(PAGES);
  await w.signIn(BEN);
  assert.deepEqual(await w.checked(), { signedIn: true, ids: [] });
});

test("background: the same student who signs in again keeps the memory", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  await w.save(PAGES);
  await w.signIn(ANNA);
  assert.deepEqual(await w.checked(), { signedIn: true, ids: PAGES });
});

test("background: pages read while nobody is signed in are not remembered", async (t) => {
  const w = await students(t);
  assert.deepEqual(await w.checked(), { signedIn: false, ids: [] });
  await w.save(PAGES);
  await w.signIn(ANNA);
  assert.deepEqual(await w.checked(), { signedIn: true, ids: [] });
});
