// Data stays inside the extension, and no secret is left as text (User Story 2.4.3, AB#484,
// Tasks 496 and 497). Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// Part 1: static checks of the code and manifest.json.
// Part 2: the real background.js (helpers/background_harness.js): the token it sends, what it keeps
//         in storage, and what it logs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { MSG } = require("../messages.js");
const Api = require("../api.js");
const { storageKey, memoryKeyStore, createSecureStorage } = require("../secure_storage.js");
const { loadBackground, fakeStorage, flush, EXTENSION_DIR } = require("./helpers/background_harness.js");

const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, "manifest.json"), "utf8"));
const read = (file) => fs.readFileSync(path.join(EXTENSION_DIR, file), "utf8");
// The extension's own code: every .js file in extension/ (not tests, not node_modules).
const SOURCE_FILES = fs.readdirSync(EXTENSION_DIR).filter((f) => f.endsWith(".js"));
// Code without comments, so a comment that names an API does not count as using it.
const code = (file) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
const CONTENT_SCRIPTS = manifest.content_scripts.flatMap((c) => c.js);

// Shaped like a Supabase access token. Built from parts so the secret scanner (Gitleaks) does not take it for one.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzdHVkZW50LTEyMyJ9", "c2lnbmF0dXJlLWJ5dGVz"].join(".");
const TASKS = [{ moodle_id: "1", title: "Homework", due_date: "2026-12-20T21:59:00.000Z" }];

// --- Part 1: static checks ---

test("no web page or other extension can reach into the extension", () => {
  assert.equal(manifest.web_accessible_resources, undefined, "no extension file is exposed to web pages");
  assert.equal(manifest.externally_connectable, undefined, "no page or extension can message the worker");
});

test("content scripts never load the secret-handling files", () => {
  for (const file of ["secure_storage.js", "auth.js", "api.js", "background.js", "popup.js", "popup_signin.js"]) {
    assert.ok(!CONTENT_SCRIPTS.includes(file), `${file} runs on Moodle pages`);
  }
});

test("content scripts touch no storage at all: no chrome.storage, localStorage, cookies or IndexedDB", () => {
  for (const file of CONTENT_SCRIPTS) {
    const source = code(file);
    for (const api of ["chrome.storage", "localStorage", "sessionStorage", "document.cookie", "indexedDB", "jwtToken", "TaskHubSecureStorage"]) {
      assert.ok(!source.includes(api), `${file} uses ${api}`);
    }
  }
});

test("no extension code uses web storage or page cookies (only chrome.storage and the key's IndexedDB)", () => {
  for (const file of SOURCE_FILES) {
    const source = code(file);
    for (const api of ["localStorage", "sessionStorage", "document.cookie"]) {
      assert.ok(!source.includes(api), `${file} uses ${api}`);
    }
    if (file !== "secure_storage.js") assert.ok(!source.includes("indexedDB"), `${file} uses IndexedDB directly`);
  }
});

test("every log line goes through the redacting Log, never console.* directly", () => {
  for (const file of SOURCE_FILES.filter((f) => f !== "redact.js")) {
    assert.doesNotMatch(code(file), /\bconsole\.(log|info|warn|error|debug|trace)\s*\(/, file);
  }
});

test("redact.js loads before any content script that logs, and the popup handles no secrets", () => {
  assert.equal(CONTENT_SCRIPTS[0], "redact.js");
  const popup = read("popup.html");
  const order = ["redact.js", "popup_signin.js", "popup.js"].map((f) => popup.indexOf(`src="${f}"`));
  assert.ok(order.every((i) => i >= 0), "popup.html loads redact.js, popup_signin.js and popup.js");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in that order");
  // Only the background worker reads the tokens (US 2.4.5).
  for (const file of ["secure_storage.js", "auth.js"]) assert.ok(!popup.includes(file), `the popup loads ${file}`);
  for (const file of ["popup.js", "popup_signin.js"]) assert.ok(!code(file).includes("TaskHubSecureStorage"), file);
});

// --- Part 2: background.js ---

async function pageLoadSync(bg) {
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  return bg.send({ type: MSG.SCRAPED_DATA, payload: TASKS, isManual: false, token: slot.token });
}

// A token the popup saved: encrypted with the shared key store, as in Chrome.
async function storageWithSavedToken(token = JWT) {
  const storage = fakeStorage({});
  await createSecureStorage({ storage, keyStore: storage.keyStore }).setSecret("jwtToken", token);
  return storage;
}

test("chrome.storage.local is closed to content scripts when the worker starts", async (t) => {
  const storage = fakeStorage({});
  const levels = [];
  storage.setAccessLevel = async (options) => levels.push(options);
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  await bg.listeners.startup();
  await bg.listeners.installed({ reason: "update" });
  assert.deepEqual(levels, [{ accessLevel: "TRUSTED_CONTEXTS" }, { accessLevel: "TRUSTED_CONTEXTS" }]);
});

test("a Chrome without setAccessLevel still starts", async (t) => {
  const storage = fakeStorage({});
  storage.setAccessLevel = async () => {
    throw new Error("not supported");
  };
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  const original = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = original; });
  await assert.doesNotReject(bg.listeners.startup());
});

test("the token the popup saved encrypted is decrypted for the request, and only there", async (t) => {
  const bg = await loadBackground({ storage: await storageWithSavedToken() });
  t.after(bg.restore);
  const answer = await pageLoadSync(bg);
  assert.equal(answer.success, true);
  assert.equal(bg.fetches[0].headers.Authorization, `Bearer ${JWT}`);
  await flush();
  const everything = JSON.stringify(bg.storage.data);
  for (const part of JWT.split(".")) assert.ok(!everything.includes(part), "no part of the token in storage after a sync");
  assert.ok(bg.storage.data[storageKey("jwtToken")]);
});

test("an update encrypts a plain-text token left by an older version", async (t) => {
  const storage = fakeStorage({ jwtToken: JWT, syncStatus: "CONNECTED" });
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  await bg.listeners.installed({ reason: "update" });
  assert.ok(!("jwtToken" in storage.data));
  assert.ok(!JSON.stringify(storage.data).includes(JWT));
  assert.equal(await bg.secrets.getSecret("jwtToken"), JWT);
});

test("a token that can no longer be decrypted counts as no token: nothing is sent", async (t) => {
  const storage = await storageWithSavedToken();
  storage.keyStore = memoryKeyStore(); // the browser data with the key was cleared
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  const original = console.error;
  console.error = () => {};
  t.after(() => { console.error = original; });
  const answer = await pageLoadSync(bg);
  await flush();
  assert.equal(answer.error, Api.MESSAGES.NO_TOKEN);
  assert.equal(bg.fetches.length, 0);
  assert.equal(bg.storage.data.syncStatus, "NO_TOKEN");
  assert.ok(!(storageKey("jwtToken") in bg.storage.data), "the unreadable value is removed");
});

test("a key store that fails for a moment ends the sync in ERROR, keeps the token, and the next sync works", async (t) => {
  const storage = await storageWithSavedToken();
  const get = storage.keyStore.get;
  storage.keyStore.get = async () => {
    throw new Error("IndexedDB is locked");
  };
  const bg = await loadBackground({ storage });
  t.after(bg.restore);
  const original = console.error;
  console.error = () => {};
  t.after(() => { console.error = original; });

  const failed = await pageLoadSync(bg);
  await flush();
  assert.match(failed.error, /IndexedDB is locked/);
  assert.equal(bg.fetches.length, 0);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
  assert.ok(storageKey("jwtToken") in bg.storage.data, "the encrypted token is kept");

  storage.keyStore.get = get;
  bg.storage.data.lastMoodleFetch = 0; // the 15 minutes between syncs have passed
  const answer = await pageLoadSync(bg);
  assert.equal(answer.success, true);
  assert.equal(bg.fetches[0].headers.Authorization, `Bearer ${JWT}`);
});

test("nothing logged during syncs, failures and rejected messages contains the token or a session secret", async (t) => {
  const logged = [];
  const original = { error: console.error, log: console.log, info: console.info, warn: console.warn };
  for (const level of Object.keys(original)) {
    console[level] = (...args) => logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  }
  t.after(() => Object.assign(console, original));

  const bg = await loadBackground({
    storage: await storageWithSavedToken(),
    fetchImpl: () => {
      throw new Error(`connection reset while sending Bearer ${JWT}`);
    },
  });
  t.after(bg.restore);
  await pageLoadSync(bg);
  // A malformed message carrying secrets is rejected and logged.
  await bg.send({ type: "NOT_A_TYPE", jwtToken: JWT, cookie: "MoodleSessionjct=abcdef123456" });
  bg.chrome.cookies.getAll = async () => {
    throw new Error("cookie MoodleSessionjct=abcdef123456 unreadable");
  };
  await bg.listeners.startup();
  await flush();

  assert.ok(logged.length >= 2, "the failures were logged");
  for (const line of logged) {
    for (const part of JWT.split(".")) assert.ok(!line.includes(part), line);
    assert.ok(!line.includes("abcdef123456"), line);
  }
});
