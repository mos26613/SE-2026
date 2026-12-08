// Tests for the popup (User Story 2.1.2, AB#471, task 2.1.2.4): how it looks for each sync status
// and for the last sync time. Logged Out / Session Expired and the login link: US 2.4.2, AB#483.
// Not logged in to Task Hub and the token check: US 2.4.4, AB#485.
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
const API = fs.readFileSync(path.join(__dirname, "..", "api.js"), "utf8");
const REDACT = fs.readFileSync(path.join(__dirname, "..", "redact.js"), "utf8");
const SECURE_STORAGE = fs.readFileSync(path.join(__dirname, "..", "secure_storage.js"), "utf8");
const { webcrypto } = require("node:crypto");
const { memoryKeyStore, createSecureStorage, storageKey } = require("../secure_storage.js");

// Opens the popup with `stored` as the contents of chrome.storage.local.
// `syncResponse` is what the background worker answers to Sync Now. `lastError`, when set,
// plays a message that never reached the background worker (Chrome sets runtime.lastError).
// `keyStore` stands in for the extension's IndexedDB, where the token's encryption key lives (US 2.4.3).
async function openPopup(stored = {}, syncResponse = { success: true }, { lastError = null, keyStore = memoryKeyStore() } = {}) {
  // popup.html loads messages.js, api.js and popup.js with <script> tags; we run them ourselves below instead.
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
        remove: async (keys) => {
          for (const k of [].concat(keys)) delete storage[k];
        },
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
  // jsdom has no crypto.subtle or TextEncoder: Chrome does. Node's are used instead.
  Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });
  Object.assign(window, { TextEncoder, TextDecoder });
  window.TaskHubKeyStore = keyStore;
  window.eval(REDACT);
  window.eval(MESSAGES);
  window.eval(API);
  window.eval(SECURE_STORAGE);
  window.eval(SCRIPT);
  // jsdom fires DOMContentLoaded itself, just after this point, like Chrome does when the popup opens.
  // Fire it ourselves only if that already happened, so popup.js starts exactly once.
  if (window.document.readyState !== "loading") window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await settle();
  return { window, doc: window.document, storage, listeners, opened, sent, keyStore };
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
  ["LOGGED_OUT", "expired", "מנותק מ-Moodle (Logged Out)", true],
  ["SESSION_EXPIRED", "expired", "פג תוקף ההתחברות (Session Expired)", true],
  ["AUTH_EXPIRED", "expired", "התחברות פגה", false],
  ["NO_TOKEN", "expired", "לא מחובר/ת ל-Task Hub", false], // US 2.4.4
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

// US 2.4.2 (AB#483, Task 492): why syncing stopped, and a direct link to Moodle's login page.
const LOGIN_URL = "https://moodle.jct.ac.il/login/index.php";

for (const [status, sentence] of [
  ["LOGGED_OUT", "אינך מחובר/ת ל-Moodle, ולכן הסנכרון מושהה."],
  ["SESSION_EXPIRED", "תוקף ההתחברות ל-Moodle פג, ולכן הסנכרון מושהה."],
]) {
  test(`${status}: the alert says why syncing stopped and links to Moodle's login page`, async () => {
    const { doc } = await openPopup({ syncStatus: status });
    assert.equal(doc.getElementById("sessionAlertText").textContent, sentence);
    const link = doc.querySelector("#sessionAlert a");
    assert.equal(link.getAttribute("href"), LOGIN_URL);
    assert.equal(link.textContent, "התחבר ל-Moodle");
  });
}

test("the login link opens Moodle's login page in a new tab", async () => {
  const { window, doc, opened } = await openPopup({ syncStatus: "SESSION_EXPIRED" });
  const click = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  doc.getElementById("moodleLoginLink").dispatchEvent(click);
  assert.deepEqual(opened, [LOGIN_URL]);
  assert.equal(click.defaultPrevented, true, "the popup itself does not navigate away");
});

test("the alert goes away when the student logs in again while the popup is open", async () => {
  const p = await openPopup({ syncStatus: "LOGGED_OUT" });
  assert.equal(badge(p.doc).sessionAlertShown, true);
  p.storage.syncStatus = "NOT_SYNCED";
  p.listeners[0]({ type: "AUTH_STATE_CHANGED", state: { state: "ACTIVE", active: true } });
  await settle();
  assert.equal(badge(p.doc).sessionAlertShown, false);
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
  const sent = JSON.parse(JSON.stringify(p.sent)).filter((m) => m.type !== "CHECK_SESSION");
  assert.deepEqual(sent, [{ type: "MANUAL_SYNC_TRIGGER" }]);
});

test("opening the popup asks the background to check the Moodle login (AB#595)", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED" });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent)), [
    { type: "CHECK_SESSION", domain: "https://moodle.jct.ac.il/login/index.php" },
  ]);
});

test("the badge updates while the popup is open when the Moodle login changes", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED" });
  p.storage.syncStatus = "SESSION_EXPIRED";
  p.listeners.forEach((fn) => fn({ type: "AUTH_STATE_CHANGED" }));
  await settle();
  assert.equal(badge(p.doc).text, "פג תוקף ההתחברות (Session Expired)");
  assert.equal(badge(p.doc).sessionAlertShown, true);
});

test("Open Dashboard opens the dashboard in a new tab", async () => {
  const p = await openPopup({});
  p.doc.getElementById("openDashboardBtn").click();
  assert.deepEqual(p.opened, ["http://localhost:5173"]);
});

// --- Due dates to check on Moodle (US 2.3.3, AB#480) -------------------------------------------

const reviewItem = (over = {}) => ({
  moodleId: "1", url: "https://moodle.jct.ac.il/mod/assign/view.php?id=1", title: "תרגיל 1",
  raw: "12 June, 11:59 PM", status: "AMBIGUOUS", reasons: ["MISSING_YEAR"], iso: "2027-06-12T20:59:00.000Z", ...over,
});

function reviewBox(doc) {
  const box = doc.getElementById("dateReview");
  return {
    shown: box.style.display === "block",
    heading: doc.getElementById("dateReviewText").textContent,
    rows: [...doc.querySelectorAll("#dateReviewList li")].map((li) => ({
      link: li.querySelector("a")?.textContent ?? null,
      text: li.textContent,
      why: li.querySelector(".why")?.textContent ?? null,
    })),
  };
}

test("no dates to check: no notice", async () => {
  for (const stored of [{}, { dateReview: { items: [] } }]) {
    const p = await openPopup(stored);
    assert.equal(reviewBox(p.doc).shown, false);
  }
});

test("dates to check: the count, a link to each on Moodle, and why", async () => {
  const p = await openPopup({
    dateReview: {
      items: [
        reviewItem(),
        reviewItem({ moodleId: "2", title: "דוח 2", reasons: ["MISSING_TIME"] }),
        reviewItem({ moodleId: "3", title: "בוחן", status: "UNPARSEABLE", reasons: ["NO_DATE"], iso: null }),
      ],
    },
  });
  const box = reviewBox(p.doc);
  assert.equal(box.shown, true);
  assert.equal(box.heading, "3 מועדי הגשה דורשים בדיקה ב-Moodle");
  assert.deepEqual(box.rows.map((r) => [r.link, r.why]), [
    ["תרגיל 1", "השנה לא הופיעה בתאריך"],
    ["דוח 2", "השעה לא הופיעה (נקבע 23:59)"],
    ["בוחן", "לא הצלחנו לקרוא את התאריך, והמטלה לא סונכרנה"],
  ]);

  p.doc.querySelector("#dateReviewList a").click();
  assert.deepEqual(p.opened, ["https://moodle.jct.ac.il/mod/assign/view.php?id=1"]);
});

test("one date to check, and at most five rows", async () => {
  const one = await openPopup({ dateReview: { items: [reviewItem()] } });
  assert.equal(reviewBox(one.doc).heading, "מועד הגשה אחד דורש בדיקה ב-Moodle");

  const many = await openPopup({ dateReview: { items: Array.from({ length: 8 }, (_, i) => reviewItem({ moodleId: String(i) })) } });
  const box = reviewBox(many.doc);
  assert.equal(box.heading, "8 מועדי הגשה דורשים בדיקה ב-Moodle");
  assert.equal(box.rows.length, 6);
  assert.equal(box.rows[5].text, "ועוד 3");
});

test("page text is shown as text, and only http(s) links open", async () => {
  const p = await openPopup({
    dateReview: { items: [reviewItem({ title: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)" })] },
  });
  const box = reviewBox(p.doc);
  assert.equal(box.rows[0].link, null, "not a link");
  assert.match(box.rows[0].text, /<img src=x/);
  assert.equal(p.doc.querySelector("#dateReviewList img"), null);
});

// US 2.4.4 (AB#485, Task 499): a pasted text that is not a login token is flagged at once.
const tokenHint = (doc) => doc.getElementById("tokenHint").textContent;

test("pasting something that is not a JWT shows a hint, and a real token clears it", async () => {
  const p = await openPopup({});
  const input = p.doc.getElementById("jwtInput");
  assert.equal(tokenHint(p.doc), "");

  input.value = "  not-a-token ";
  input.dispatchEvent(new p.window.Event("change"));
  await until(() => /JWT/.test(tokenHint(p.doc)));
  assert.match(tokenHint(p.doc), /JWT/);
  assert.equal(await secrets(p).getSecret("jwtToken"), "not-a-token", "saved anyway; the background worker will not send it");

  input.value = ["header", "payload", "signature"].join(".");
  input.dispatchEvent(new p.window.Event("change"));
  await until(() => tokenHint(p.doc) === "");
  assert.equal(tokenHint(p.doc), "");
  assert.equal(await secrets(p).getSecret("jwtToken"), "header.payload.signature");
});

// US 2.4.3 (AB#484, Tasks 494 and 497): the token is saved encrypted and never shown again.
// The popup's own storage, read the way background.js reads it.
const secrets = (p) => createSecureStorage({ storage: p.window.chrome.storage.local, keyStore: p.keyStore, webCrypto: webcrypto });
// Web Crypto runs off the main thread, so a fixed short wait is not enough: wait until it shows.
async function until(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
}
const placeholder = (p) => p.doc.getElementById("jwtInput").placeholder;
const TOKEN = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzdHVkZW50LTEyMyJ9", "c2lnbmF0dXJlLWJ5dGVz"].join(".");

test("a pasted token is saved encrypted: no plain text in chrome.storage.local", async () => {
  const p = await openPopup({});
  const input = p.doc.getElementById("jwtInput");
  input.value = TOKEN;
  input.dispatchEvent(new p.window.Event("change"));
  await until(() => p.storage[storageKey("jwtToken")] && input.value === "");

  assert.equal(p.storage.jwtToken, undefined, "no plain-text copy");
  const sealed = p.storage[storageKey("jwtToken")];
  assert.ok(sealed && sealed.iv && sealed.data, "an encrypted value is saved");
  const everything = JSON.stringify(p.storage);
  for (const part of TOKEN.split(".")) assert.ok(!everything.includes(part), "no part of the token is readable");
  assert.equal(await secrets(p).getSecret("jwtToken"), TOKEN, "the background worker can decrypt it");
  assert.equal(input.value, "", "the field is cleared after saving");
});

test("a saved token is never put back in the field; the popup only says one is saved", async () => {
  const first = await openPopup({});
  await secrets(first).setSecret("jwtToken", TOKEN);
  const p = await openPopup({ ...first.storage }, undefined, { keyStore: first.keyStore });
  await until(() => /שמור/.test(placeholder(p)));
  const input = p.doc.getElementById("jwtInput");
  assert.equal(input.value, "");
  assert.match(input.placeholder, /שמור/);
  assert.ok(!p.doc.body.innerHTML.includes(TOKEN));
});

test("an empty field keeps the saved token", async () => {
  const p = await openPopup({});
  await secrets(p).setSecret("jwtToken", TOKEN);
  const input = p.doc.getElementById("jwtInput");
  input.value = "   ";
  input.dispatchEvent(new p.window.Event("change"));
  await settle();
  assert.equal(await secrets(p).getSecret("jwtToken"), TOKEN);
});

test("a plain-text token from an older version is encrypted when the popup opens", async () => {
  const p = await openPopup({ jwtToken: TOKEN });
  await until(() => /שמור/.test(placeholder(p)) && p.storage.jwtToken === undefined);
  assert.equal(p.storage.jwtToken, undefined);
  assert.ok(p.storage[storageKey("jwtToken")]);
  assert.equal(p.doc.getElementById("jwtInput").value, "");
  assert.match(p.doc.getElementById("jwtInput").placeholder, /שמור/);
});

test("a malformed token saved earlier is flagged when the popup opens", async () => {
  const first = await openPopup({});
  await secrets(first).setSecret("jwtToken", "abc");
  const { doc } = await openPopup({ ...first.storage }, undefined, { keyStore: first.keyStore });
  await until(() => /JWT/.test(tokenHint(doc)));
  assert.match(tokenHint(doc), /JWT/);
});
