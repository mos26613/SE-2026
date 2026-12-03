// Tests for message passing between the extension contexts (User Story 2.1.4, AB#473, Task 517).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// Part 1: messages.js on its own (the message types and validate()).
// Part 2: the background worker rejects malformed messages and answers every known one.
// Part 3: content.js answers FORCE_SCRAPE even when reading the page fails.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const M = require("../messages.js");
const { loadBackground, EXTENSION_DIR } = require("./helpers/background_harness.js");

// --- Part 1: messages.js ---

test("every message type is listed once and is its own name", () => {
  for (const [key, value] of Object.entries(M.MSG)) assert.equal(key, value);
  assert.ok(Object.isFrozen(M.MSG));
});

test("well-formed messages pass", () => {
  const ok = [
    { type: M.MSG.SYNC_SLOT_REQUEST },
    { type: M.MSG.MANUAL_SYNC_TRIGGER },
    { type: M.MSG.FORCE_SCRAPE },
    { type: M.MSG.SCRAPED_DATA, payload: [], token: "t" },
    { type: M.MSG.SCRAPED_DATA, payload: [{ moodle_id: "1" }], isManual: true, token: null },
    { type: M.MSG.CHECK_SESSION, domain: "https://moodle.jct.ac.il/" },
    { type: M.MSG.AUTH_STATE_CHANGED, state: { state: "ACTIVE", active: true } },
  ];
  for (const message of ok) assert.equal(M.validate(message), null, JSON.stringify(message));
});

test("malformed messages are rejected with a reason", () => {
  const bad = [
    [undefined, /object/],
    [null, /object/],
    ["SYNC_SLOT_REQUEST", /object/],
    [[], /object/],
    [{}, /type/],
    [{ type: 42 }, /type/],
    [{ type: "SYNC_NOW" }, /unknown message type: SYNC_NOW/],
    [{ type: M.MSG.SCRAPED_DATA }, /payload/],
    [{ type: M.MSG.SCRAPED_DATA, payload: "tasks" }, /payload/],
    [{ type: M.MSG.SCRAPED_DATA, payload: [null] }, /every task/],
    [{ type: M.MSG.SCRAPED_DATA, payload: [], isManual: "yes" }, /isManual/],
    [{ type: M.MSG.SCRAPED_DATA, payload: [], token: 5 }, /token/],
    [{ type: M.MSG.CHECK_SESSION }, /domain/],
    [{ type: M.MSG.CHECK_SESSION, domain: "" }, /domain/],
    [{ type: M.MSG.AUTH_STATE_CHANGED, state: "ACTIVE" }, /state/],
  ];
  for (const [message, reason] of bad) assert.match(M.validate(message), reason, JSON.stringify(message));
});

test("a type name inherited from Object is not a known type", () => {
  assert.equal(M.isKnownType("toString"), false);
  assert.match(M.validate({ type: "toString" }), /unknown/);
  assert.match(M.validate({ type: "__proto__" }), /unknown/);
});

test("describeSendError turns Chrome's messaging errors into something a student understands", () => {
  assert.match(M.describeSendError(new Error("Could not establish connection. Receiving end does not exist.")), /restarting/);
  assert.match(M.describeSendError({ message: "Extension context invalidated." }), /Refresh the page/);
  assert.equal(M.describeSendError(new Error("boom")), "boom");
  assert.equal(M.describeSendError(undefined), "Unknown messaging error");
});

// --- Part 2: background.js ---

test("background: a malformed message gets { success: false, error } instead of being half-handled", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const answer = await bg.send({ type: M.MSG.SCRAPED_DATA, payload: "not a list", token: "x" });
  assert.equal(answer.success, false);
  assert.match(answer.error, /Invalid message: payload/);
  assert.equal(bg.fetches.length, 0);

  const unknown = await bg.send({ type: "SYNC_NOW" });
  assert.equal(unknown.success, false);
  assert.match(unknown.error, /unknown message type/);
});

test("background: a malformed SCRAPED_DATA still frees the sync lock it was holding", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const slot = await bg.send({ type: M.MSG.SYNC_SLOT_REQUEST });
  assert.equal(slot.granted, true);
  await bg.send({ type: M.MSG.SCRAPED_DATA, payload: { oops: true }, token: slot.token });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(bg.storage.data.syncLock, null);
  // The broken message didn't count as a finished sync, but the next Sync Now can run right away.
  const manual = await bg.send({ type: M.MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(manual.success, true);
});

test("background: async answers arrive for every request type (the channel stays open)", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const slot = await bg.send({ type: M.MSG.SYNC_SLOT_REQUEST });
  assert.equal(typeof slot.granted, "boolean");
  const scraped = await bg.send({ type: M.MSG.SCRAPED_DATA, payload: [], token: slot.token });
  assert.equal(scraped.success, true);
  const session = await bg.send({ type: M.MSG.CHECK_SESSION, domain: "https://moodle.jct.ac.il/" });
  assert.deepEqual(session, { isValid: true });
});

test("background: when content.js reports an error, Sync Now shows it and frees the lock", async (t) => {
  const bg = await loadBackground({ tabs: { forceScrape: () => ({ error: "page layout not recognized" }) } });
  t.after(bg.restore);
  const answer = await bg.send({ type: M.MSG.MANUAL_SYNC_TRIGGER });
  assert.equal(answer.success, false);
  assert.match(answer.error, /Could not read the Moodle page: page layout not recognized/);
  assert.equal(bg.storage.data.syncLock, null);
});

// --- Part 3: content.js ---

// Runs content.js in a jsdom Moodle page with fake helpers. Returns its onMessage listener.
function loadContentScript({ moodle, domScraper, sendMessage }) {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
    url: "https://moodle.jct.ac.il/my/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  const listeners = [];
  window.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: sendMessage || (async () => ({ granted: false })),
    },
  };
  window.fetch = async () => ({ ok: true, json: async () => ({}) }); // jsdom has no fetch
  window.TaskHubMoodle = moodle;
  window.TaskHubDomScraper = domScraper;
  window.eval(fs.readFileSync(path.join(EXTENSION_DIR, "messages.js"), "utf8"));
  window.eval(fs.readFileSync(path.join(EXTENSION_DIR, "content.js"), "utf8"));
  const ask = (message) =>
    new Promise((resolve) => {
      // JSON round trip: the answer is built in jsdom's realm, like a real message is serialized.
      const keepOpen = listeners[0](message, {}, (answer) => resolve(JSON.parse(JSON.stringify(answer))));
      if (!keepOpen) resolve("no answer");
    });
  return { window, ask, close: () => window.close() };
}

const failingMoodle = {
  findSesskey: () => "key",
  fetchEventsFromMoodle: async () => {
    throw new Error("service unavailable");
  },
};

test("content.js: FORCE_SCRAPE answers with the tasks from the calendar service", async (t) => {
  const page = loadContentScript({
    moodle: { findSesskey: () => "key", fetchEventsFromMoodle: async () => [{ moodle_id: "1" }] },
    domScraper: { scrapeDom: () => [] },
  });
  t.after(page.close);
  assert.deepEqual(await page.ask({ type: M.MSG.FORCE_SCRAPE }), {
    tasks: [{ moodle_id: "1" }],
    source: "calendar-service",
  });
});

test("content.js: FORCE_SCRAPE answers with an error when even the page fallback fails", async (t) => {
  const page = loadContentScript({
    moodle: failingMoodle,
    domScraper: {
      scrapeDom: () => {
        throw new Error("page layout not recognized");
      },
    },
  });
  t.after(page.close);
  const errors = [];
  page.window.console.error = (...args) => errors.push(args.join(" "));
  page.window.console.info = () => {};
  assert.deepEqual(await page.ask({ type: M.MSG.FORCE_SCRAPE }), { error: "page layout not recognized" });
  assert.equal(errors.length, 1);
});

test("content.js: ignores messages that are not for it", async (t) => {
  const page = loadContentScript({ moodle: failingMoodle, domScraper: { scrapeDom: () => [] } });
  t.after(page.close);
  assert.equal(await page.ask({ type: M.MSG.AUTH_STATE_CHANGED, state: {} }), "no answer");
  assert.equal(await page.ask(undefined), "no answer");
});
