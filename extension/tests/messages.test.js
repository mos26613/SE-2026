// Tests for message passing between the extension contexts (User Story 2.1.4, AB#473, Task 517).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// Part 1: messages.js on its own (the message types and validate()).
// Part 2: the background worker rejects malformed messages and answers every known one.
// Part 3: content.js answers FORCE_SCRAPE even when reading the page fails.
// Part 4: content.js and the Moodle login (US 2.4.2): it reports a logged-out or expired session.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const M = require("../messages.js");
const RealMoodle = require("../moodle.js");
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
    { type: M.MSG.SIGN_IN, email: "a@b.co", password: "x" },
    { type: M.MSG.SIGN_OUT },
    { type: M.MSG.GET_SIGN_IN_STATE },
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
    [{ type: M.MSG.SIGN_IN, password: "x" }, /email/],
    [{ type: M.MSG.SIGN_IN, email: "a@b.co", password: "" }, /password/],
  ];
  for (const [message, reason] of bad) assert.match(M.validate(message), reason, JSON.stringify(message));
});

test("SCRAPED_DATA may carry a session problem (US 2.4.2), and only a well-formed one", () => {
  const base = { type: M.MSG.SCRAPED_DATA, payload: [], token: "t" };
  assert.equal(M.validate({ ...base, sessionProblem: { state: "LOGGED_OUT", reason: "LOGIN_PAGE" } }), null);
  assert.equal(M.validate({ ...base, sessionProblem: { state: "SESSION_EXPIRED", reason: "HTTP_401" } }), null);
  const bad = [
    [null, /object/],
    ["SESSION_EXPIRED", /object/],
    [{ state: "EXPIRED", reason: "x" }, /LOGGED_OUT or SESSION_EXPIRED/],
    [{ state: "LOGGED_OUT" }, /reason/],
    [{ state: "LOGGED_OUT", reason: "" }, /reason/],
  ];
  for (const [sessionProblem, reason] of bad) {
    assert.match(M.validate({ ...base, sessionProblem }), reason, JSON.stringify(sessionProblem));
  }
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
// `moodle` replaces parts of the real moodle.js (usually the network call); the session checks
// of US 2.4.2 stay real. `url` and `bodyClass` describe the page. The page-load sync waits on a
// timer: `runPageLoadSync()` runs it now.
function loadContentScript({ moodle, domScraper, sendMessage, url = "https://moodle.jct.ac.il/my/", bodyClass = "" }) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body class="${bodyClass}"></body></html>`, {
    url,
    runScripts: "outside-only",
  });
  const { window } = dom;
  const listeners = [];
  const timers = [];
  window.setTimeout = (fn) => timers.push(fn);
  window.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: sendMessage || (async () => ({ granted: false })),
    },
  };
  window.fetch = async () => ({ ok: true, json: async () => ({}) }); // jsdom has no fetch
  window.TaskHubMoodle = { ...RealMoodle, ...moodle };
  // A stub with only scrapeDom gets scrapeDomWithDiagnostics too (US 2.3.4), like the real file.
  window.TaskHubDomScraper = domScraper && domScraper.scrapeDom && !domScraper.scrapeDomWithDiagnostics
    ? { ...domScraper, scrapeDomWithDiagnostics: (doc, url) => ({ tasks: domScraper.scrapeDom(doc, url), diagnostics: { status: "OK" } }) }
    : domScraper;
  // The content scripts in the order of moodle_sites.js (redact.js first: content.js logs through it).
  window.eval(fs.readFileSync(path.join(EXTENSION_DIR, "redact.js"), "utf8"));
  window.eval(fs.readFileSync(path.join(EXTENSION_DIR, "messages.js"), "utf8"));
  window.eval(fs.readFileSync(path.join(EXTENSION_DIR, "content.js"), "utf8"));
  const ask = (message) =>
    new Promise((resolve) => {
      // JSON round trip: the answer is built in jsdom's realm, like a real message is serialized.
      const keepOpen = listeners[0](message, {}, (answer) => resolve(JSON.parse(JSON.stringify(answer))));
      if (!keepOpen) resolve("no answer");
    });
  const runPageLoadSync = () => Promise.all(timers.splice(0).map((fn) => fn()));
  return { window, ask, runPageLoadSync, close: () => window.close() };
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

// --- content.js and the Moodle login (User Story 2.4.2, AB#483) ---

const sessionExpiredMoodle = {
  findSesskey: () => "key",
  fetchEventsFromMoodle: async () => {
    const error = new Error("Moodle session problem: MOODLE_servicerequireslogin");
    error.code = "MOODLE_SESSION";
    error.sessionProblem = { state: "SESSION_EXPIRED", reason: "MOODLE_servicerequireslogin" };
    throw error;
  },
};

const quiet = (page) => {
  page.window.console.info = () => {};
};

test("content.js: a visitor's page reports Logged Out and asks Moodle nothing", async (t) => {
  let asked = false;
  const page = loadContentScript({
    bodyClass: "notloggedin",
    url: "https://moodle.jct.ac.il/",
    moodle: { fetchEventsFromMoodle: async () => { asked = true; return []; } },
    domScraper: { scrapeDom: () => { throw new Error("should not read the page"); } },
  });
  t.after(page.close);
  assert.deepEqual(await page.ask({ type: M.MSG.FORCE_SCRAPE }), {
    tasks: [],
    source: "page",
    sessionProblem: { state: "LOGGED_OUT", reason: "NOT_LOGGED_IN_PAGE" },
  });
  assert.equal(asked, false);
});

test("content.js: the login page reports Logged Out", async (t) => {
  const page = loadContentScript({ url: "https://moodle.jct.ac.il/login/index.php", moodle: {}, domScraper: { scrapeDom: () => [] } });
  t.after(page.close);
  const answer = await page.ask({ type: M.MSG.FORCE_SCRAPE });
  assert.deepEqual(answer.sessionProblem, { state: "LOGGED_OUT", reason: "LOGIN_PAGE" });
});

test("content.js: when Moodle refuses the request it reports the session, without the page fallback", async (t) => {
  let fellBack = false;
  const page = loadContentScript({
    moodle: sessionExpiredMoodle,
    domScraper: { scrapeDom: () => { fellBack = true; return []; } },
  });
  t.after(page.close);
  quiet(page);
  assert.deepEqual(await page.ask({ type: M.MSG.FORCE_SCRAPE }), {
    tasks: [],
    source: "calendar-service",
    sessionProblem: { state: "SESSION_EXPIRED", reason: "MOODLE_servicerequireslogin" },
  });
  assert.equal(fellBack, false);
});

test("content.js: other Moodle errors still fall back to reading the page", async (t) => {
  const page = loadContentScript({ moodle: failingMoodle, domScraper: { scrapeDom: () => [{ moodle_id: "dom-1" }] } });
  t.after(page.close);
  quiet(page);
  // With what reading the page found (US 2.3.4).
  assert.deepEqual(await page.ask({ type: M.MSG.FORCE_SCRAPE }), {
    tasks: [{ moodle_id: "dom-1" }],
    source: "dom",
    scrapeDiagnostics: { status: "OK" },
  });
});

// --- Selector diagnostics (User Story 2.3.4, AB#481) ---

test("SCRAPED_DATA: scrapeDiagnostics is optional and checked when present", () => {
  const base = { type: M.MSG.SCRAPED_DATA, payload: [], token: "t" };
  assert.equal(M.validate(base), null);
  assert.equal(M.validate({ ...base, scrapeDiagnostics: { status: "NO_MATCH", matched: {}, missing: ["eventItem"], nodesScanned: 0 } }), null);
  for (const status of M.SCRAPE_STATUSES) assert.equal(M.validate({ ...base, scrapeDiagnostics: { status } }), null, status);
  assert.match(M.validate({ ...base, scrapeDiagnostics: "NO_MATCH" }), /must be an object/);
  assert.match(M.validate({ ...base, scrapeDiagnostics: { status: "BROKEN" } }), /status must be one of/);
  assert.match(M.validate({ ...base, scrapeDiagnostics: { status: "OK", missing: [1] } }), /missing must be a list/);
  assert.match(M.validate({ ...base, scrapeDiagnostics: { status: "OK", matched: [] } }), /matched must be an object/);
  assert.match(M.validate({ ...base, scrapeDiagnostics: { status: "OK", elapsedMs: -1 } }), /elapsedMs/);
  // A bad sessionProblem is still reported first.
  assert.match(M.validate({ ...base, sessionProblem: {}, scrapeDiagnostics: { status: "OK" } }), /sessionProblem/);
});

test("content.js: the page-load sync sends what reading the page found", async (t) => {
  const sent = [];
  const diagnostics = { status: "NO_MATCH", matched: {}, missing: ["eventItem"], nodesScanned: 0 };
  const page = loadContentScript({
    moodle: failingMoodle,
    domScraper: { scrapeDomWithDiagnostics: () => ({ tasks: [], diagnostics }) },
    sendMessage: async (message) => {
      sent.push(message);
      return message.type === M.MSG.SYNC_SLOT_REQUEST ? { granted: true, token: "slot-1" } : { success: true };
    },
  });
  t.after(page.close);
  quiet(page);
  await page.runPageLoadSync();
  const scraped = sent.find((m) => m.type === M.MSG.SCRAPED_DATA);
  assert.deepEqual(scraped.scrapeDiagnostics, diagnostics);
  assert.equal(scraped.token, "slot-1");
  assert.equal(M.validate(scraped), null);
});

test("content.js: the calendar service working sends no scrapeDiagnostics", async (t) => {
  const sent = [];
  const page = loadContentScript({
    moodle: { findSesskey: () => "key", fetchEventsFromMoodle: async () => [{ moodle_id: "1" }] },
    domScraper: { scrapeDomWithDiagnostics: () => { throw new Error("should not read the page"); } },
    sendMessage: async (message) => {
      sent.push(message);
      return message.type === M.MSG.SYNC_SLOT_REQUEST ? { granted: true, token: "slot-2" } : { success: true };
    },
  });
  t.after(page.close);
  quiet(page);
  await page.runPageLoadSync();
  const scraped = sent.find((m) => m.type === M.MSG.SCRAPED_DATA);
  assert.equal("scrapeDiagnostics" in scraped, false);
});

test("content.js: the page-load sync sends the session problem with its slot token", async (t) => {
  const sent = [];
  const page = loadContentScript({
    moodle: sessionExpiredMoodle,
    domScraper: { scrapeDom: () => [] },
    sendMessage: async (message) => {
      sent.push(JSON.parse(JSON.stringify(message)));
      return message.type === M.MSG.SYNC_SLOT_REQUEST ? { granted: true, token: "slot-1" } : { success: true };
    },
  });
  t.after(page.close);
  quiet(page);
  await page.runPageLoadSync();
  assert.deepEqual(sent, [
    { type: M.MSG.SYNC_SLOT_REQUEST },
    {
      type: M.MSG.SCRAPED_DATA,
      payload: [],
      isManual: false,
      token: "slot-1",
      sessionProblem: { state: "SESSION_EXPIRED", reason: "MOODLE_servicerequireslogin" },
    },
  ]);
  for (const message of sent) assert.equal(M.validate(message), null);
});

test("content.js: a logged-in page-load sync sends no session problem", async (t) => {
  const sent = [];
  const page = loadContentScript({
    moodle: { findSesskey: () => "key", fetchEventsFromMoodle: async () => [{ moodle_id: "1" }] },
    domScraper: { scrapeDom: () => [] },
    sendMessage: async (message) => {
      sent.push(JSON.parse(JSON.stringify(message)));
      return message.type === M.MSG.SYNC_SLOT_REQUEST ? { granted: true, token: "slot-2" } : { success: true };
    },
  });
  t.after(page.close);
  await page.runPageLoadSync();
  const scraped = sent.find((m) => m.type === M.MSG.SCRAPED_DATA);
  assert.deepEqual(scraped, { type: M.MSG.SCRAPED_DATA, payload: [{ moodle_id: "1" }], isManual: false, token: "slot-2" });
});

test("content.js: assignments without a due date are added, skipping the pages read in the last 24 hours (AB#598)", async (t) => {
  const sent = [];
  let given = null;
  const page = loadContentScript({
    moodle: {
      findSesskey: () => "key",
      fetchEventsFromMoodle: async () => [{ moodle_id: "1" }],
      fetchUndatedAssignments: async (options) => {
        given = options;
        return { tasks: [{ moodle_id: "990001", due_date: null }], checkedIds: ["990001", "990002"] };
      },
    },
    domScraper: { scrapeDom: () => [] },
    sendMessage: async (message) => {
      sent.push(JSON.parse(JSON.stringify(message)));
      if (message.type === M.MSG.SYNC_SLOT_REQUEST) return { granted: true, token: "slot-3" };
      if (message.type === M.MSG.CHECKED_ASSIGNMENTS_GET) return { success: true, data: { ids: ["984039"] } };
      return { success: true };
    },
  });
  t.after(page.close);
  await page.runPageLoadSync();
  assert.deepEqual([...given.knownIds], ["1"]);
  assert.deepEqual([...given.checkedIds], ["984039"]);
  assert.deepEqual(sent.find((m) => m.type === M.MSG.CHECKED_ASSIGNMENTS_SAVE), { type: M.MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["990001", "990002"] });
  const scraped = sent.find((m) => m.type === M.MSG.SCRAPED_DATA);
  assert.deepEqual(scraped.payload, [{ moodle_id: "1" }, { moodle_id: "990001", due_date: null }]);
  for (const message of sent) assert.equal(M.validate(message), null);
});

test("content.js: nobody signed in to Task Hub: no search for assignments without a due date (AB#658)", async (t) => {
  const sent = [];
  let searched = false;
  const page = loadContentScript({
    moodle: {
      findSesskey: () => "key",
      fetchEventsFromMoodle: async () => [{ moodle_id: "1" }],
      fetchUndatedAssignments: async () => {
        searched = true;
        return { tasks: [], checkedIds: ["990001"] };
      },
    },
    domScraper: { scrapeDom: () => [] },
    sendMessage: async (message) => {
      sent.push(JSON.parse(JSON.stringify(message)));
      if (message.type === M.MSG.SYNC_SLOT_REQUEST) return { granted: true, token: "slot-4" };
      if (message.type === M.MSG.CHECKED_ASSIGNMENTS_GET) return { success: true, data: { signedIn: false, ids: [] } };
      return { success: true };
    },
  });
  t.after(page.close);
  await page.runPageLoadSync();
  assert.equal(searched, false);
  assert.equal(sent.find((m) => m.type === M.MSG.CHECKED_ASSIGNMENTS_SAVE), undefined);
  assert.deepEqual(sent.find((m) => m.type === M.MSG.SCRAPED_DATA).payload, [{ moodle_id: "1" }]);
});

test("CHECKED_ASSIGNMENTS messages (bug AB#598)", () => {
  assert.equal(M.validate({ type: M.MSG.CHECKED_ASSIGNMENTS_GET }), null);
  assert.equal(M.validate({ type: M.MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["990001", "984039"] }), null);
  assert.match(M.validate({ type: M.MSG.CHECKED_ASSIGNMENTS_SAVE }), /ids/);
  assert.match(M.validate({ type: M.MSG.CHECKED_ASSIGNMENTS_SAVE, ids: ["abc"] }), /ids/);
  const tooMany = Array.from({ length: M.MAX_CHECKED_IDS + 1 }, (_, i) => String(i + 1));
  assert.match(M.validate({ type: M.MSG.CHECKED_ASSIGNMENTS_SAVE, ids: tooMany }), /at most/);
});
