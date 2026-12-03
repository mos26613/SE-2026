// Tests for the popup (User Story 2.1.2, AB#471, task 2.1.2.4): how it looks for each sync status
// and for the last sync time.
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
// The real popup.html and popup.js are loaded into jsdom, with a fake `chrome` object, so nothing
// here needs Chrome.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const HTML = fs.readFileSync(path.join(__dirname, "..", "popup.html"), "utf8");
const SCRIPT = fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8");
const MESSAGES = fs.readFileSync(path.join(__dirname, "..", "messages.js"), "utf8");

// Opens the popup with `stored` as the contents of chrome.storage.local.
// `syncResponse` is what the background worker answers to Sync Now. `lastError`, when set,
// plays a message that never reached the background worker (Chrome sets runtime.lastError).
async function openPopup(stored = {}, syncResponse = { success: true }, { lastError = null } = {}) {
  // popup.html loads messages.js and popup.js with <script> tags; we run them ourselves below instead.
  const dom = new JSDOM(HTML.replace(/<script[^>]*src="(messages|popup)\.js"[^>]*><\/script>/g, ""), {
    runScripts: "outside-only",
  });
  const { window } = dom;
  const storage = { ...stored };
  const listeners = [];
  const opened = [];
  const sent = [];
  window.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in storage).map((k) => [k, storage[k]])),
        set: async (values) => Object.assign(storage, values),
      },
    },
    runtime: {
      lastError: null,
      sendMessage: (message, callback) =>
        setTimeout(() => {
          sent.push(message);
          window.chrome.runtime.lastError = lastError;
          callback(lastError ? undefined : syncResponse);
          window.chrome.runtime.lastError = null;
        }, 0),
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    tabs: { create: ({ url }) => opened.push(url) },
  };
  window.eval(MESSAGES);
  window.eval(SCRIPT);
  // jsdom fires DOMContentLoaded itself, just after this point, like Chrome does when the popup opens.
  // Fire it ourselves only if that already happened, so popup.js starts exactly once.
  if (window.document.readyState !== "loading") window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await settle();
  return { window, doc: window.document, storage, listeners, opened, sent };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function badge(doc) {
  const el = doc.getElementById("statusBadge");
  return {
    classes: [...el.classList].filter((c) => c !== "badge"),
    text: doc.getElementById("statusText").textContent,
    sessionAlertShown: doc.getElementById("sessionAlert").style.display === "block",
  };
}

// Every status the background worker can save, and how the popup must show it.
const STATUSES = [
  ["CONNECTED", "connected", "Moodle: מסונכרן", false],
  ["NO_TASKS", "connected", "אין מטלות קרובות", false],
  ["SYNCING", "syncing", "מסנכרן...", false],
  ["SESSION_EXPIRED", "expired", "סשן פג תוקף", true],
  ["AUTH_EXPIRED", "expired", "התחברות פגה", false],
  ["ERROR", "expired", "שגיאת סנכרון", false],
];

for (const [status, cssClass, text, sessionAlert] of STATUSES) {
  test(`status ${status} shows the "${cssClass}" badge and its text`, async () => {
    const { doc } = await openPopup({ syncStatus: status });
    assert.deepEqual(badge(doc), { classes: [cssClass], text, sessionAlertShown: sessionAlert });
  });
}

test("nothing saved yet: Not Synced badge and no sync time", async () => {
  const { doc } = await openPopup({});
  assert.deepEqual(badge(doc), { classes: ["neutral"], text: "לא מסונכרן", sessionAlertShown: false });
  assert.equal(doc.getElementById("lastSyncText").textContent, "טרם בוצע סנכרון");
});

test("an unknown status falls back to Not Synced", async () => {
  const { doc } = await openPopup({ syncStatus: "SOMETHING_NEW" });
  assert.deepEqual(badge(doc).classes, ["neutral"]);
  assert.equal(badge(doc).text, "לא מסונכרן");
});

test("the session-expired alert links to Moodle's login", async () => {
  const { doc } = await openPopup({ syncStatus: "SESSION_EXPIRED" });
  const link = doc.querySelector("#sessionAlert a");
  assert.equal(link.getAttribute("href"), "https://moodle.jct.ac.il");
});

test("the last sync time is shown as a Hebrew date and time", async () => {
  const when = new Date(2026, 10, 28, 21, 5); // 28 Nov 2026, 21:05 local time
  const { doc } = await openPopup({ syncStatus: "CONNECTED", lastSyncTime: when.toISOString() });
  const shown = doc.getElementById("lastSyncText").textContent;
  const date = when.toLocaleDateString("he-IL");
  const time = when.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  assert.equal(shown, `סנכרון אחרון: ${date} בשעה ${time}`);
  assert.match(shown, /21:05/);
});

test("the last sync time also accepts a number (milliseconds)", async () => {
  const when = new Date(2026, 10, 28, 8, 30);
  const { doc } = await openPopup({ lastSyncTime: when.getTime() });
  assert.match(doc.getElementById("lastSyncText").textContent, /^סנכרון אחרון: .* בשעה 08:30$/);
});

test("Sync Now shows Syncing while it runs, then the new status and time", async () => {
  const p = await openPopup({ syncStatus: "NOT_SYNCED" });
  const btn = p.doc.getElementById("syncBtn");
  btn.click();
  assert.equal(badge(p.doc).text, "מסנכרן...");
  assert.equal(btn.disabled, true);

  // The background worker saves the result before it answers.
  p.storage.syncStatus = "CONNECTED";
  p.storage.lastSyncTime = new Date(2026, 10, 28, 22, 0).toISOString();
  await settle();

  assert.equal(btn.disabled, false);
  assert.equal(badge(p.doc).text, "Moodle: מסונכרן");
  assert.match(p.doc.getElementById("lastSyncText").textContent, /22:00/);
  assert.equal(p.doc.getElementById("errorAlert").style.display, "none"); // hidden again
});

test("a failed Sync Now shows the error message", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED" }, { success: false, error: "השרת לא זמין" });
  p.storage.syncStatus = "ERROR";
  p.doc.getElementById("syncBtn").click();
  await settle();
  const alert = p.doc.getElementById("errorAlert");
  assert.equal(alert.style.display, "block");
  assert.equal(alert.textContent, "השרת לא זמין");
  assert.equal(badge(p.doc).text, "שגיאת סנכרון");
});

// US 2.1.4 (AB#473): a message that never reached the background is surfaced, not swallowed.
test("Sync Now when the background worker can't be reached shows why and re-enables the button", async () => {
  const lastError = { message: "Could not establish connection. Receiving end does not exist." };
  const p = await openPopup({ syncStatus: "CONNECTED" }, undefined, { lastError });
  const errors = [];
  p.window.console.error = (...args) => errors.push(args.join(" "));
  const button = p.doc.getElementById("syncBtn");
  button.click();
  await settle();
  const alert = p.doc.getElementById("errorAlert");
  assert.equal(alert.style.display, "block");
  assert.match(alert.textContent, /restarting/);
  assert.equal(button.disabled, false);
  assert.equal(errors.length, 1);
});

test("Sync Now sends the typed MANUAL_SYNC_TRIGGER message", async () => {
  const p = await openPopup({});
  p.doc.getElementById("syncBtn").click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent)), [{ type: "MANUAL_SYNC_TRIGGER" }]);
});

test("the badge updates while the popup is open when the Moodle login changes", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED" });
  p.storage.syncStatus = "SESSION_EXPIRED";
  p.listeners.forEach((fn) => fn({ type: "AUTH_STATE_CHANGED" }));
  await settle();
  assert.equal(badge(p.doc).text, "סשן פג תוקף");
  assert.equal(badge(p.doc).sessionAlertShown, true);
});

test("Open Dashboard opens the dashboard in a new tab", async () => {
  const p = await openPopup({});
  p.doc.getElementById("openDashboardBtn").click();
  assert.deepEqual(p.opened, ["http://localhost:5173"]);
});
