// Shared test harness: a fake chrome.storage.local and a loader that runs the real
// background.js with a fake `chrome`, so the background tests need no browser.
// Used by sync_scheduler.test.js, messages.test.js, lifecycle.test.js and session_alerts.test.js.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const EXTENSION_DIR = path.join(__dirname, "..", "..");
// background.js and every file it imports.
const BACKGROUND_FILES = [
  "background.js", "config.js", "session.js", "sync_scheduler.js", "messages.js", "api.js", "redact.js", "secure_storage.js", "auth.js",
  "moodle_sites.js",
  "sync_queue.js", "assignment_checks.js", "consent.js",
];
const { memoryKeyStore, createSecureStorage } = require("../../secure_storage.js");
const { KEY, VERSION } = require("../../consent.js");
// A token shaped like a Supabase login token (a JWT): api.js refuses to send anything else (US 2.4.4).
// Built from parts so the secret scanner (Gitleaks) does not take it for a real token.
const TEST_JWT = ["header", "payload", "signature"].join(".");

// A fake chrome.storage.local. Every call yields to the event loop first, like the real one,
// so requests from two tabs really do interleave. `writes` records every set() call.
// `keyStore` stands in for the extension's IndexedDB, where the encryption key of the login token
// lives (US 2.4.3): it belongs to the profile, so a worker restart with the same storage keeps it.
function fakeStorage(initial = {}) {
  const data = { ...initial };
  const writes = [];
  const keyStore = memoryKeyStore();
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return {
    data,
    writes,
    keyStore,
    async get(keys) {
      await tick();
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(items) {
      await tick();
      writes.push(structuredClone(items));
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      await tick();
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    },
  };
}

// Loads a fresh copy of background.js. Each call is one service worker start: pass the same
// `storage` to two calls to play Chrome stopping the worker and starting it again.
//   fetchImpl  what the backend answers (default: 200 { synced: 1 }); gets (url, init)
//   tabs       { forceScrape } what the Moodle tab answers to FORCE_SCRAPE
//   moodleImpl what Moodle answers when the background asks whether the student is signed in
//              (AB#595; default: a signed-in dashboard). Those requests are in moodleFetches.
//   activeUrl  the address of the tab in front
//   cookies    what chrome.cookies.getAll returns (default: one valid MoodleSession cookie)
//   consent    whether the student already agreed to the notice (AB#666; default: yes). A storage that
//              already holds an answer keeps it
// Returns the captured listeners, so tests can fire Chrome events themselves.
async function loadBackground({ fetchImpl, tabs = {}, storage = fakeStorage({ jwtToken: TEST_JWT }), cookies, moodleImpl, activeUrl = "https://moodle.jct.ac.il/my/", consent = true } = {}) {
  if (consent && !(KEY in storage.data)) storage.data[KEY] = { version: VERSION, at: "2026-12-01T00:00:00.000Z" };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taskhub-bg-"));
  for (const f of BACKGROUND_FILES) {
    fs.copyFileSync(path.join(EXTENSION_DIR, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');

  const listeners = {};
  const fetches = [];
  const moodleFetches = [];
  const broadcasts = [];
  const alarms = {}; // the alarms that are set now: name -> minutes (US 2.2.4)
  const created = []; // tabs the background opened: { url, active }
  const removed = []; // ids of tabs the background closed
  const updatedListeners = new Set();
  const badge = { text: "", color: null, title: null };
  const future = Date.now() / 1000 + 3600;
  // An array, so a test can change the cookie jar after loading (cookieList.splice(...)).
  const cookieList = cookies || [
    { name: "MoodleSessionjct", domain: "moodle.jct.ac.il", value: "x", expirationDate: future },
  ];
  const chrome = {
    storage: { local: storage },
    runtime: {
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
      sendMessage: (message) => {
        broadcasts.push(message);
        return Promise.resolve();
      },
    },
    webNavigation: {
      onCompleted: {
        addListener: (fn, filter) => {
          listeners.navigation = fn;
          listeners.navigationFilter = filter;
        },
      },
    },
    cookies: {
      onChanged: { addListener: (fn) => { listeners.cookie = fn; } },
      getAll: async () => cookieList,
    },
    alarms: {
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
      create: async (name, { delayInMinutes }) => { alarms[name] = delayInMinutes; },
      clear: async (name) => delete alarms[name],
    },
    // The toolbar badge as it stands now (US 2.4.2): text, color and tooltip.
    action: {
      setBadgeText: ({ text }) => { badge.text = text; },
      setBadgeBackgroundColor: ({ color }) => { badge.color = color; },
      setTitle: ({ title }) => { badge.title = title; },
    },
    tabs: {
      // With url patterns: the open tabs (tabs.open) whose address matches one. Otherwise the active tab.
      query: async (query) => (query && query.url ? (tabs.open || []).filter((tab) => matchesAny(tab.url, query.url)) : [{ id: 7, url: activeUrl }]),
      // A new tab (the dashboard's "Sync from Moodle" opens Moodle in the background, US 2.2.5). It
      // "loads" right away, at tabs.createdUrl (Moodle) or tabs.redirectTo (e.g. Microsoft's sign-in).
      create: async ({ url, active }) => {
        const tab = { id: 9, url: tabs.redirectTo || url, active, status: "loading" };
        created.push({ url, active });
        if (!tabs.neverLoads) {
          setImmediate(() => updatedListeners.forEach((fn) => fn(tab.id, { status: "complete" }, { ...tab, status: "complete" })));
        }
        return tab;
      },
      get: async (id) => ({ id, status: "loading" }),
      remove: async (id) => { removed.push(id); },
      onUpdated: {
        addListener: (fn) => updatedListeners.add(fn),
        removeListener: (fn) => updatedListeners.delete(fn),
      },
      sendMessage: (id, msg, cb) => setImmediate(() => {
        if (tabs.noReceiver && tabs.noReceiver()) {
          chrome.runtime.lastError = { message: "Receiving end does not exist." };
          cb();
          chrome.runtime.lastError = undefined;
        } else cb(tabs.forceScrape ? tabs.forceScrape() : { tasks: [] });
      }),
    },
    // Running code in a page (US 2.2.2); see tests/navigation.test.js.
    scripting: {
      executeScript: async (injection) => {
        if (!tabs.executeScript) throw new Error("No tab with this id");
        return tabs.executeScript(injection);
      },
    },
  };
  const previous = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  globalThis.chrome = chrome;
  const keyStore = storage.keyStore || memoryKeyStore();
  globalThis.TaskHubKeyStore = keyStore; // Chrome uses the extension's IndexedDB instead
  // Reads the encrypted login token the way background.js does (US 2.4.3).
  const secrets = createSecureStorage({ storage, keyStore });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://moodle.jct.ac.il/")) {
      moodleFetches.push({ url, init });
      if (moodleImpl) return moodleImpl(url, init);
      return { ok: true, status: 200, type: "basic", text: async () => '<html><body id="page-my-index" class="pagelayout-mydashboard"></body></html>' };
    }
    fetches.push({ url, body: JSON.parse(init.body), headers: init.headers, init });
    return fetchImpl ? fetchImpl(url, init) : { ok: true, status: 200, json: async () => ({ synced: 1 }) };
  };
  delete globalThis.TaskHubScheduler; // load a fresh copy
  await import(pathToFileURL(path.join(dir, "background.js")).href + `?t=${Date.now()}${Math.random()}`);

  // Send a message the way Chrome would, and wait for the answer.
  const send = (message, url = "https://moodle.jct.ac.il/my/") =>
    new Promise((resolve) => {
      let answered = false;
      const keepOpen = listeners.message(message, { tab: { id: 7, url }, url }, (answer) => {
        answered = true;
        resolve(answer);
      });
      if (!keepOpen && !answered) resolve(undefined);
    });
  const restore = () => {
    globalThis.chrome = previous.chrome;
    globalThis.fetch = previous.fetch;
    delete globalThis.TaskHubKeyStore;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { send, storage, secrets, fetches, moodleFetches, broadcasts, listeners, chrome, alarms, badge, cookieList, created, removed, restore };
}

// Whether a URL matches one of Chrome's match patterns ("*://host/*", "http://localhost:3000/*").
function matchesAny(url, patterns) {
  const escape = (text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  return [].concat(patterns).some((pattern) => new RegExp(`^${escape(pattern).replace(/\*/g, ".*")}$`).test(String(url)));
}

// Waits until pending storage calls and listeners have run.
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

module.exports = { fakeStorage, loadBackground, flush, EXTENSION_DIR, TEST_JWT };
