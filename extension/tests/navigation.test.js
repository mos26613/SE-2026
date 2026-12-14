// Noticing that a Moodle page was opened and running the content scripts there (User Story 2.2.2, AB#475).
// Part 1: which addresses are Moodle. Part 2: the injector, with the real content scripts in jsdom pages.
// Part 3: the real background.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const Sites = require("../moodle_sites.js");
const { loadBackground, flush, EXTENSION_DIR } = require("./helpers/background_harness.js");

const MOODLE = "https://moodle.jct.ac.il/my/";
const MICROSOFT = [
  "https://login.microsoftonline.com/common/oauth2/authorize?redirect_uri=https%3A%2F%2Fmoodle.jct.ac.il%2F",
  "https://login.microsoftonline.com/common/login?url=https://moodle.jct.ac.il/my/",
  "https://login.live.com/",
];
const MISLEADING = [
  "https://moodle.jct.ac.il.evil.com/my/",
  "https://evil.com/moodle.jct.ac.il/",
  "https://evil.com/?next=https://moodle.jct.ac.il/my/",
  "https://evil.com/#https://moodle.jct.ac.il/",
  "https://moodle.jct.ac.il@evil.com/",
  "https://moodle.jct.ac.il:pass@evil.com/",
  "https://evil-moodle.jct.ac.il/",
  "https://moodlexjct.ac.il/",
  "https://sub.moodle.jct.ac.il/",
];
const OTHER = [
  "https://www.google.com/", "https://jct.ac.il/", "https://moodle.org/", "http://localhost:5173/",
  "chrome://extensions", "about:blank", "file:///C:/moodle.jct.ac.il/x.html", "ftp://moodle.jct.ac.il/",
  "javascript:alert(1)", "data:text/html,moodle.jct.ac.il", "", "moodle.jct.ac.il", undefined, null,
];

// A fake browser tab with one real (jsdom) page, and the part of chrome.scripting that we use.
// Like Chrome, a function arrives as text, and each page has its own documentId.
function browser(t, url = MOODLE) {
  const b = { runs: [], files: 0, started: 0, listeners: 0, failFiles: false, beforeFiles: null };
  let number = 0;
  b.open = (next) => {
    if (b.dom) b.dom.window.close();
    b.url = next;
    b.documentId = `doc-${++number}`;
    b.dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: next, runScripts: "outside-only" });
    const { window } = b.dom;
    window.setTimeout = () => { b.started++; }; // content.js starts its page-load sync with a timer
    window.fetch = async () => ({ ok: true, json: async () => ({}) });
    window.chrome = {
      runtime: { onMessage: { addListener: () => { b.listeners++; } }, sendMessage: async () => ({ granted: false }) },
    };
  };
  b.open(url);
  t.after(() => b.dom.window.close());
  b.executeScript = async ({ target, func, args = [], files }) => {
    await new Promise(setImmediate);
    if (files && b.beforeFiles) b.beforeFiles();
    if (target.documentIds && target.documentIds[0] !== b.documentId) throw new Error("No document with this id");
    b.runs.push({ url: b.url, target, files });
    if (func) return [{ documentId: b.documentId, result: b.dom.window.eval(`(${func})(...${JSON.stringify(args)})`) }];
    if (b.failFiles) throw new Error("Cannot access contents of the page");
    b.files++;
    for (const file of files) b.dom.window.eval(fs.readFileSync(path.join(EXTENSION_DIR, file), "utf8"));
    return [{ documentId: b.documentId, result: null }];
  };
  b.inject = Sites.createInjector({ scripting: b });
  // content.js really runs once: one message listener and one page-load sync.
  b.assertRunsOnce = () => assert.deepEqual([b.files, b.listeners, b.started], [1, 1, 1]);
  b.assertUntouched = () => assert.deepEqual([b.runs.length, b.listeners, b.started], [0, 0, 0]);
  return b;
}

// --- Part 1: which addresses are Moodle ---

test("Moodle pages are recognised, with or without https, a port, a path or capital letters", () => {
  for (const url of [MOODLE, "http://moodle.jct.ac.il/", "https://MOODLE.jct.ac.il/mod/assign/view.php?id=5#x", "https://moodle.jct.ac.il:443/"]) {
    assert.equal(Sites.isMoodleUrl(url), true, url);
  }
});

for (const [name, urls] of [["Microsoft's sign-in pages", MICROSOFT], ["misleading addresses", MISLEADING], ["other sites and broken addresses", OTHER]]) {
  test(`${name} are not Moodle`, () => {
    for (const url of urls) assert.equal(Sites.isMoodleUrl(url), false, String(url));
  });
}

// --- Part 2: the injector ---

test("the content scripts run on a Moodle page, in the page itself and not in its frames", async (t) => {
  const b = browser(t);
  assert.equal(await b.inject({ tabId: 1, url: MOODLE }), "INJECTED");
  b.assertRunsOnce();
  assert.deepEqual(b.runs[0].target, { tabId: 1, frameIds: [0] });
  assert.deepEqual(b.runs[1], { url: MOODLE, target: { tabId: 1, documentIds: ["doc-1"] }, files: Sites.CONTENT_SCRIPTS });
});

test("nothing at all runs on Microsoft's pages, misleading addresses or other sites", async (t) => {
  for (const url of [...MICROSOFT, ...MISLEADING, ...OTHER]) {
    const b = browser(t);
    assert.equal(await b.inject({ tabId: 1, url }), "NOT_MOODLE", String(url));
    b.assertUntouched();
  }
});

test("idempotent: a second call on the same page adds nothing", async (t) => {
  const b = browser(t);
  await b.inject({ tabId: 1, url: MOODLE });
  for (let i = 0; i < 3; i++) assert.equal(await b.inject({ tabId: 1, url: MOODLE }), "PRESENT");
  b.assertRunsOnce();
});

test("idempotent: calls at the same moment add the scripts once", async (t) => {
  const b = browser(t);
  const results = await Promise.all(Array.from({ length: 5 }, () => b.inject({ tabId: 1, url: MOODLE })));
  assert.deepEqual(results.sort(), ["INJECTED", "PRESENT", "PRESENT", "PRESENT", "PRESENT"]);
  b.assertRunsOnce();
});

test("idempotent: a new worker does not add them again to a page the stopped one did", async (t) => {
  const b = browser(t);
  await b.inject({ tabId: 1, url: MOODLE });
  const nextWorker = Sites.createInjector({ scripting: b });
  assert.equal(await nextWorker({ tabId: 1, url: MOODLE }), "PRESENT");
  b.assertRunsOnce();
});

test("idempotent: even if the files do run twice, content.js starts once", async (t) => {
  const b = browser(t);
  await b.executeScript({ target: { tabId: 1 }, files: Sites.CONTENT_SCRIPTS });
  await b.executeScript({ target: { tabId: 1 }, files: Sites.CONTENT_SCRIPTS });
  assert.deepEqual([b.files, b.listeners, b.started], [2, 1, 1]);
});

test("a new page in the same tab (a reload or a link) gets the scripts again", async (t) => {
  const b = browser(t);
  await b.inject({ tabId: 1, url: MOODLE });
  b.open("https://moodle.jct.ac.il/course/view.php?id=3");
  assert.equal(await b.inject({ tabId: 1, url: b.url }), "INJECTED");
  assert.deepEqual([b.files, b.listeners], [2, 2]);
});

test("Moodle sent the tab to Microsoft before we got there: nothing runs", async (t) => {
  const b = browser(t, MICROSOFT[0]); // the event still says Moodle
  assert.equal(await b.inject({ tabId: 1, url: MOODLE, documentId: "doc-of-moodle" }), "FAILED");
  b.assertUntouched();
  // Without a documentId, the page itself says it is not Moodle.
  assert.equal(await b.inject({ tabId: 1, url: MOODLE }), "NOT_MOODLE");
  assert.equal(b.files, 0);
});

test("the tab moved to Microsoft after the page was checked: the scripts don't run there", async (t) => {
  const b = browser(t);
  b.beforeFiles = () => b.open(MICROSOFT[0]);
  assert.equal(await b.inject({ tabId: 1, url: MOODLE }), "FAILED");
  assert.deepEqual([b.files, b.listeners], [0, 0]);
});

test("a failure never throws and is logged; it can be tried again after 5 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const b = browser(t);
  // Date in jsdom is its own: use the mocked one.
  b.dom.window.Date = Date;
  const errors = [];
  const inject = Sites.createInjector({ scripting: b, log: (e) => errors.push(e.message) });
  b.failFiles = true;
  assert.equal(await inject({ tabId: 1, url: MOODLE }), "FAILED");
  assert.deepEqual(errors, ["Cannot access contents of the page"]);
  b.failFiles = false;
  assert.equal(await inject({ tabId: 1, url: MOODLE }), "PRESENT");
  t.mock.timers.tick(5000);
  assert.equal(await inject({ tabId: 1, url: MOODLE }), "INJECTED");
  b.assertRunsOnce();
});

// --- Part 3: the real background.js ---

async function start(t, b, options = {}) {
  const tabs = { executeScript: b.executeScript, ...options.tabs };
  const bg = await loadBackground({ ...options, tabs });
  t.after(bg.restore);
  return bg;
}
const opened = (b, extra = {}) => ({ tabId: 7, frameId: 0, url: b.url, documentId: b.documentId, ...extra });

test("background: opening a Moodle page runs the content scripts, once", async (t) => {
  const b = browser(t);
  const bg = await start(t, b);
  bg.listeners.navigation(opened(b));
  bg.listeners.navigation(opened(b));
  await flush();
  b.assertRunsOnce();
});

test("background: frames inside a Moodle page are ignored", async (t) => {
  const b = browser(t);
  const bg = await start(t, b);
  bg.listeners.navigation(opened(b, { frameId: 3 }));
  await flush();
  b.assertUntouched();
});

test("background: Microsoft's sign-in page wakes the worker (AB#595), but nothing runs there", async (t) => {
  for (const url of [...MICROSOFT, ...MISLEADING]) {
    const b = browser(t, url);
    const bg = await start(t, b);
    bg.listeners.navigation(opened(b));
    await flush();
    b.assertUntouched();
  }
});

test("background: after an install or update, the open Moodle tabs get the scripts; discarded ones don't", async (t) => {
  for (const reason of ["install", "update"]) {
    const b = browser(t);
    const open = [{ id: 7, url: MOODLE }, { id: 8, url: MOODLE, discarded: true }];
    const bg = await start(t, b, { tabs: { open } });
    await bg.listeners.installed({ reason });
    b.assertRunsOnce();
    assert.ok(b.runs.every((r) => r.target.tabId === 7));
  }
});

test("background: failing to list the tabs does not break the install", async (t) => {
  const b = browser(t);
  const bg = await start(t, b);
  bg.chrome.tabs.query = async () => { throw new Error("no tabs"); };
  await bg.listeners.installed({ reason: "install" });
  assert.equal(bg.storage.data.syncStatus, "NOT_SYNCED");
});

test("background: Sync Now on a page without the scripts adds them and syncs", async (t) => {
  const b = browser(t);
  const tasks = [{ moodle_id: "1", title: "HW 1", course_name: "Algorithms", moodle_course_id: "10" }];
  const bg = await start(t, b, { tabs: { noReceiver: () => b.files === 0, forceScrape: () => ({ tasks }) } });
  assert.equal((await bg.send({ type: "MANUAL_SYNC_TRIGGER" })).success, true);
  b.assertRunsOnce();
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("background: Sync Now gives up after one more try, and frees the lock", async (t) => {
  for (const failFiles of [false, true]) {
    const b = browser(t);
    b.failFiles = failFiles;
    let asked = 0;
    const bg = await start(t, b, { tabs: { noReceiver: () => { asked++; return true; } } });
    const answer = await bg.send({ type: "MANUAL_SYNC_TRIGGER" });
    assert.equal(answer.success, false);
    assert.match(answer.error, /Refresh the page/);
    assert.equal(asked, failFiles ? 1 : 2);
    assert.equal(bg.storage.data.syncLock, null);
  }
});

test("background: Sync Now on Microsoft's page or a misleading address runs nothing there", async (t) => {
  for (const url of [...MICROSOFT, ...MISLEADING]) {
    const b = browser(t, url);
    const bg = await start(t, b, { tabs: { noReceiver: () => true }, activeUrl: url });
    await bg.send({ type: "MANUAL_SYNC_TRIGGER" });
    b.assertUntouched();
  }
});
