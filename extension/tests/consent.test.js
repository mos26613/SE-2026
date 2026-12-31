// Nothing is collected before the student agrees to the notice in the popup (Task AB#666).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
const test = require("node:test");
const assert = require("node:assert/strict");
const Consent = require("../consent.js");
const { fakeStorage, loadBackground, flush, TEST_JWT } = require("./helpers/background_harness.js");

const MOODLE = "https://moodle.jct.ac.il/my/";

// A worker with a signed-in student who has not agreed. `ran` collects the scripts run on pages.
async function withoutConsent(t, stored = {}) {
  const ran = [];
  const storage = fakeStorage({ jwtToken: TEST_JWT, ...stored });
  const bg = await loadBackground({
    storage,
    consent: false,
    tabs: {
      open: [{ id: 7, url: MOODLE }],
      executeScript: async (injection) => {
        ran.push(injection);
        return [{ result: "CLAIMED", documentId: "d" }];
      },
    },
  });
  t.after(bg.restore);
  return { ...bg, ran };
}

test("only an answer to the current notice counts", async () => {
  const storage = fakeStorage();
  const consent = Consent.createConsent({ storage, now: () => new Date("2027-01-01T00:00:00Z") });
  assert.equal(await consent.given(), false);
  await consent.give();
  assert.deepEqual(storage.data.dataConsent, { version: Consent.VERSION, at: "2027-01-01T00:00:00.000Z" });
  assert.equal(await consent.given(), true);
  storage.data.dataConsent.version = Consent.VERSION - 1; // agreed to an older notice
  assert.equal(await consent.given(), false);
  await consent.give();
  await consent.withdraw();
  assert.equal(await consent.given(), false);
});

test("a storage that can't be read counts as no", async () => {
  const consent = Consent.createConsent({ storage: { get: async () => { throw new Error("broken"); } } });
  assert.equal(await consent.given(), false);
});

test("before agreeing: nothing runs on Moodle, its login is not read, and nothing is sent", async (t) => {
  const bg = await withoutConsent(t);
  let cookieReads = 0;
  bg.chrome.cookies.getAll = async () => (cookieReads++, bg.cookieList);
  await bg.listeners.installed({ reason: "install" });
  await bg.listeners.startup();
  bg.listeners.navigation({ frameId: 0, tabId: 7, url: MOODLE });
  bg.listeners.cookie({ removed: false, cookie: { ...bg.cookieList[0], value: "new" } });
  await bg.listeners.alarm({ name: "taskhub-sync-retry" });
  await flush();
  assert.deepEqual(bg.ran, []);
  assert.equal(cookieReads, 0);
  assert.deepEqual([bg.moodleFetches, bg.fetches], [[], []]);
  assert.equal(bg.storage.data.moodleSession, undefined);
  assert.equal(bg.badge.text, "!");
});

test("before agreeing: every way to sync or sign in is refused", async (t) => {
  const bg = await withoutConsent(t);
  assert.deepEqual(await bg.send({ type: "SYNC_SLOT_REQUEST" }), { granted: false, reason: "NO_CONSENT" });
  assert.equal((await bg.send({ type: "MANUAL_SYNC_TRIGGER" })).success, false);
  assert.deepEqual(await bg.send({ type: "DASHBOARD_SYNC" }, "http://localhost:3000/"), {
    success: true, data: { status: "NOT_SIGNED_IN" },
  });
  const signIn = await bg.send({ type: "SIGN_IN", email: "a@b.c", password: "x" }, "chrome-extension://id/popup.html");
  assert.equal(signIn.success, false);
  assert.deepEqual([bg.ran, bg.moodleFetches, bg.fetches], [[], [], []]);
});

test("agreeing starts it at once, on the Moodle tab that is already open", async (t) => {
  const bg = await withoutConsent(t);
  assert.deepEqual(await bg.send({ type: "GIVE_CONSENT" }, "chrome-extension://id/popup.html"), { success: true, data: {} });
  await flush();
  await flush();
  assert.equal(bg.storage.data.dataConsent.version, Consent.VERSION);
  assert.equal(bg.storage.data.moodleSession.active, true);
  assert.ok(bg.ran.some((injection) => injection.files?.includes("content.js")));
  assert.equal((await bg.send({ type: "SYNC_SLOT_REQUEST" })).granted, true);
});

test("a page can't agree for the student", async (t) => {
  const bg = await withoutConsent(t);
  assert.deepEqual(await bg.send({ type: "GIVE_CONSENT" }), { success: false, error: "Not allowed" });
  assert.equal(bg.storage.data.dataConsent, undefined);
});

test("signing out takes the consent back", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await bg.send({ type: "SIGN_OUT" }, "chrome-extension://id/popup.html");
  assert.equal(bg.storage.data.dataConsent, null);
  assert.deepEqual(await bg.send({ type: "SYNC_SLOT_REQUEST" }), { granted: false, reason: "NO_CONSENT" });
});
