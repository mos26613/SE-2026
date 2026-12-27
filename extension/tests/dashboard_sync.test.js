// "Sync from Moodle" on the dashboard (User Story 2.2.5, AB#634).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// The background's side with the real background.js and a fake `chrome` (helpers/background_harness.js),
// and dashboard_bridge.js in a jsdom page.
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const Messages = require("../messages.js");
const { createBridge, PAGE, EXTENSION } = require("../dashboard_bridge.js");
const { loadBackground, fakeStorage, flush } = require("./helpers/background_harness.js");

const { MSG } = Messages;
const DASHBOARD = "http://localhost:3000/";
const MOODLE = "https://moodle.jct.ac.il/my/";
const TASKS = [
  { moodle_id: "1", title: "HW 1", course_name: "Algorithms", moodle_course_id: "10" },
  { moodle_id: "2", title: "HW 2", course_name: "Algorithms", moodle_course_id: "10" },
];

async function start(t, options = {}) {
  const bg = await loadBackground({ ...options, tabs: { forceScrape: () => ({ tasks: TASKS }), ...options.tabs } });
  t.after(bg.restore);
  // A message from dashboard_bridge.js on a page at `url`.
  bg.fromPage = (url = DASHBOARD) => bg.send({ type: MSG.DASHBOARD_SYNC }, url);
  return bg;
}

// --- The background (background.js) ---

test("only the dashboard's own pages may ask for a sync", async (t) => {
  const bg = await start(t);
  for (const url of [MOODLE, "https://evil.example/", "http://localhost:8000/", "http://localhost:3001/"]) {
    assert.deepEqual(await bg.fromPage(url), { success: false, error: "Not allowed" }, url);
  }
  // A message with no tab at all (the popup) is not the dashboard either.
  const fromPopup = await new Promise((resolve) => bg.listeners.message({ type: MSG.DASHBOARD_SYNC }, { url: "chrome-extension://id/popup.html" }, resolve));
  assert.equal(fromPopup.success, false);
  assert.equal(bg.fetches.length, 0);
  assert.equal(bg.created.length, 0);
});

test("with a Moodle tab open: it is read, the tasks are sent, and the answer says how many", async (t) => {
  const bg = await start(t, { tabs: { open: [{ id: 7, url: MOODLE }] }, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ message: "Synced 2 tasks", received: 2, created: 1, updated: 0, unchanged: 1, filtered_out: 0 }) }) });
  for (const url of [DASHBOARD, "http://localhost:5173/calendar"]) {
    const answer = await bg.fromPage(url);
    assert.deepEqual(answer, { success: true, data: { status: "SYNCED", syncedCount: 2, created: 1, updated: 0 } }, url);
  }
  assert.deepEqual(bg.fetches.at(-1).body.tasks.map((task) => task.moodle_id), ["1", "2"]);
  assert.equal(bg.created.length, 0, "no new tab when Moodle is already open");
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("with no Moodle tab: Moodle opens in a background tab, is read, and the tab is closed", async (t) => {
  const bg = await start(t);
  const answer = await bg.fromPage();
  assert.equal(answer.success, true);
  assert.equal(answer.data.status, "SYNCED");
  assert.deepEqual(bg.created, [{ url: "https://moodle.jct.ac.il/my/", active: false }]);
  await flush();
  assert.deepEqual(bg.removed, [9]);
  assert.equal(bg.fetches.length, 1);
});

// The race found in the review of PR 147: Moodle has just loaded in the new tab, and the navigation listener
// is adding the content scripts at that moment. The tab does not answer yet, and adding them again says
// PRESENT. The background waits and asks again, instead of failing.
test("a Moodle tab whose scripts are still being added: asked again until it answers", async (t) => {
  let asked = 0;
  const injections = [];
  const bg = await start(t, {
    tabs: {
      noReceiver: () => ++asked <= 3, // the first three asks find no listener yet
      executeScript: async (injection) => {
        injections.push(injection);
        return [{ result: "PRESENT" }]; // the other call is adding them
      },
    },
  });
  const answer = await bg.fromPage();
  assert.equal(answer.success, true, JSON.stringify(answer));
  assert.equal(answer.data.status, "SYNCED");
  assert.deepEqual(bg.fetches.at(-1).body.tasks.map((task) => task.moodle_id), ["1", "2"]);
  assert.equal(asked, 4, "asked until the page answered");
  assert.equal(injections.length, 1, "the scripts are not added a second time");
});

test("a Moodle tab that never gets ready: a clear error after about 5 seconds, and the lock is freed", async (t) => {
  const bg = await start(t, {
    tabs: { noReceiver: () => true, executeScript: async () => [{ result: "PRESENT" }] },
  });
  const started = Date.now();
  const answer = await bg.fromPage();
  assert.equal(answer.success, false);
  assert.match(answer.error, /Could not connect to Moodle page/);
  assert.ok(Date.now() - started >= 4000, "it waited for the page first");
  await flush();
  const again = await bg.fromPage(); // the lock was freed: not BUSY
  assert.notEqual(again.data?.status, "BUSY");
});

test("a Moodle page with no tasks: SYNCED with 0", async (t) => {
  const bg = await start(t, { tabs: { open: [{ id: 7, url: MOODLE }], forceScrape: () => ({ tasks: [] }) } });
  assert.deepEqual(await bg.fromPage(), { success: true, data: { status: "SYNCED", syncedCount: 0, created: 0, updated: 0 } });
  assert.equal(bg.fetches.length, 0);
});

test("not signed in to Task Hub: says so, and opens nothing", async (t) => {
  const bg = await start(t, { storage: fakeStorage({}) });
  assert.deepEqual(await bg.fromPage(), { success: true, data: { status: "NOT_SIGNED_IN" } });
  assert.equal(bg.created.length, 0);
  assert.equal(bg.fetches.length, 0);
});

test("not logged in to Moodle: Moodle sent the new tab to Microsoft's sign-in", async (t) => {
  const bg = await start(t, { tabs: { redirectTo: "https://login.microsoftonline.com/common/oauth2/authorize" } });
  assert.deepEqual(await bg.fromPage(), { success: true, data: { status: "MOODLE_LOGIN" } });
  await flush();
  assert.deepEqual(bg.removed, [9], "the tab it opened is closed again");
  assert.equal(bg.fetches.length, 0);
});

test("not logged in to Moodle: the open Moodle page says the student is a visitor", async (t) => {
  const bg = await start(t, {
    tabs: { open: [{ id: 7, url: MOODLE }], forceScrape: () => ({ tasks: [], sessionProblem: { state: "LOGGED_OUT", reason: "LOGIN_PAGE" } }) },
  });
  assert.deepEqual(await bg.fromPage(), { success: true, data: { status: "MOODLE_LOGIN" } });
  assert.equal(bg.fetches.length, 0);
});

test("another sync is running: BUSY, and that sync's lock is kept", async (t) => {
  const bg = await start(t, { tabs: { open: [{ id: 7, url: MOODLE }] } });
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  assert.equal(slot.granted, true);
  assert.deepEqual(await bg.fromPage(), { success: true, data: { status: "BUSY" } });
  assert.equal(bg.storage.data.syncLock.token, slot.token);
});

test("Moodle never finishes loading: an error after the wait, and the tab is closed", async (t) => {
  const bg = await start(t, { tabs: { neverLoads: true } });
  const realSetTimeout = globalThis.setTimeout;
  // The 30-second wait, made instant.
  globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 30000 ? 0 : ms, ...args);
  t.after(() => { globalThis.setTimeout = realSetTimeout; });
  const answer = await bg.fromPage();
  assert.equal(answer.success, false);
  assert.match(answer.error, /Moodle took too long to open/);
  await flush();
  assert.deepEqual(bg.removed, [9]);
});

test("a dashboard page that loads gets the bridge, its frames don't", async (t) => {
  const runs = [];
  const bg = await start(t);
  bg.chrome.scripting.executeScript = async (injection) => { runs.push(injection); return [{ result: true }]; };
  bg.listeners.navigation({ frameId: 0, tabId: 3, url: "http://localhost:3000/calendar" });
  await flush();
  assert.deepEqual(runs, [{ target: { tabId: 3 }, files: ["messages.js", "dashboard_bridge.js"] }]);
  // A frame inside the dashboard gets nothing.
  bg.listeners.navigation({ frameId: 2, tabId: 3, url: "http://localhost:3000/" });
  await flush();
  assert.equal(runs.length, 1);
});

test("the dashboard tabs that were already open get the bridge after an install", async (t) => {
  const runs = [];
  const bg = await start(t, { tabs: { open: [{ id: 4, url: "http://localhost:3000/" }, { id: 5, url: "http://localhost:3000/", discarded: true }] } });
  bg.chrome.scripting.executeScript = async (injection) => { runs.push(injection); return [{ result: true }]; };
  await bg.listeners.installed({ reason: "update" });
  const bridges = runs.filter((r) => r.files && r.files.includes("dashboard_bridge.js"));
  assert.deepEqual(bridges.map((r) => r.target.tabId), [4]);
});

// Found in the review of PR 147: after a restart, Chrome brings the dashboard back before this worker
// listens for pages, so the page had no bridge and said the extension was not installed.
test("when Chrome starts, the tabs it brought back get the bridge, before Moodle is asked anything", async (t) => {
  const order = [];
  const bg = await start(t, { tabs: { open: [{ id: 4, url: "http://localhost:3000/" }, { id: 5, url: "http://localhost:5173/calendar", discarded: true }] } });
  bg.chrome.scripting.executeScript = async (injection) => {
    if (injection.files && injection.files.includes("dashboard_bridge.js")) order.push(`bridge ${injection.target.tabId}`);
    return [{ result: true }];
  };
  const fetchBefore = bg.chrome.cookies.getAll;
  bg.chrome.cookies.getAll = async (...args) => { order.push("session check"); return fetchBefore(...args); };
  await bg.listeners.startup();
  assert.deepEqual(order.filter((x) => x.startsWith("bridge")), ["bridge 4"], "the open dashboard, not the discarded one");
  assert.ok(order.indexOf("bridge 4") < order.indexOf("session check"), order.join(", "));
});

test("messages.js knows DASHBOARD_SYNC", () => {
  assert.equal(Messages.validate({ type: MSG.DASHBOARD_SYNC }), null);
});

// --- The bridge on the dashboard page (dashboard_bridge.js) ---

function page(t, { answer, lastError, throws } = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost:3000/" });
  const { window } = dom;
  const sent = [];
  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(message, callback) {
        if (throws) throw new Error("Extension context invalidated.");
        sent.push(message);
        setImmediate(() => {
          chrome.runtime.lastError = lastError;
          callback(answer);
          chrome.runtime.lastError = undefined;
        });
      },
    },
  };
  // What the page posts, as Chrome delivers it: from this window, at this origin.
  const post = (data, { origin = "http://localhost:3000", source = window } = {}) =>
    window.dispatchEvent(new window.MessageEvent("message", { data, origin, source }));
  const fromBridge = [];
  window.addEventListener("message", (event) => {
    if (event.data && event.data.source === EXTENSION) fromBridge.push(event.data);
  });
  const bridge = createBridge({ window, document: window.document, chrome, MSG, describeSendError: Messages.describeSendError });
  t.after(() => { bridge.stop(); window.close(); });
  // What the dashboard does: post SYNC_NOW, wait for the answer with the same id.
  const ask = (data, origin) => new Promise((resolve) => {
    const id = data.id;
    const onAnswer = (event) => {
      if (event.data && event.data.source === EXTENSION && event.data.type === "SYNC_RESULT" && event.data.id === id) {
        window.removeEventListener("message", onAnswer);
        resolve(event.data.result);
      }
    };
    window.addEventListener("message", onAnswer);
    post(data, origin ? { origin } : undefined);
  });
  return { window, sent, fromBridge, ask, post };
}

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test("the bridge marks the page and says READY", async (t) => {
  const p = page(t);
  assert.equal(p.window.document.documentElement.dataset.taskhubExtension, "ready");
  await wait();
  assert.deepEqual(p.fromBridge.filter((m) => m.type === "READY"), [{ source: EXTENSION, type: "READY" }]);
});

test("SYNC_NOW from the page goes to the background, and its answer comes back with the same id", async (t) => {
  const answer = { success: true, data: { status: "SYNCED", syncedCount: 3 } };
  const p = page(t, { answer });
  assert.deepEqual(await p.ask({ source: PAGE, type: "SYNC_NOW", id: "a1" }), answer);
  assert.deepEqual(p.sent, [{ type: MSG.DASHBOARD_SYNC }]);
});

test("the bridge ignores other messages", async (t) => {
  const p = page(t, { answer: { success: true } });
  for (const data of [
    { source: "someone-else", type: "SYNC_NOW", id: "x" },
    { source: PAGE, type: "SOMETHING_ELSE", id: "x" },
    { source: PAGE, type: "SYNC_NOW" }, // no id
    "SYNC_NOW",
  ]) p.post(data);
  // The right message, but from another site or from a frame.
  p.post({ source: PAGE, type: "SYNC_NOW", id: "y" }, { origin: "https://evil.example" });
  p.post({ source: PAGE, type: "SYNC_NOW", id: "z" }, { source: null });
  await wait();
  assert.deepEqual(p.sent, []);
});

test("an extension that cannot be reached gives an answer, not silence", async (t) => {
  const p = page(t, { lastError: { message: "Could not establish connection. Receiving end does not exist." } });
  const result = await p.ask({ source: PAGE, type: "SYNC_NOW", id: "b2" });
  assert.equal(result.success, false);
  assert.equal(result.error, "The extension is restarting. Try again in a moment.");

  const q = page(t, { throws: true });
  const reloaded = await q.ask({ source: PAGE, type: "SYNC_NOW", id: "c3" });
  assert.equal(reloaded.success, false);
  assert.match(reloaded.error, /Refresh the page/);
});
