// Tests for the popup (User Story 2.1.2, AB#471, task 2.1.2.4): how it looks for each sync status
// and for the last sync time. Logged Out / Session Expired and the login link: US 2.4.2, AB#483.
// Signing in to Task Hub, and out: US 2.4.5, AB#590.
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
const SIGN_IN = fs.readFileSync(path.join(__dirname, "..", "popup_signin.js"), "utf8");
const CONSENT = fs.readFileSync(path.join(__dirname, "..", "consent.js"), "utf8");
const AGREED = { dataConsent: { version: 1, at: "2026-12-01T00:00:00.000Z" } }; // the notice (AB#666)
const REDACT = fs.readFileSync(path.join(__dirname, "..", "redact.js"), "utf8");
const CONFIG = fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8");

// Opens the popup with `stored` as the contents of chrome.storage.local.
// `syncResponse` is what the background worker answers to Sync Now. `lastError`, when set,
// plays a message that never reached the background worker (Chrome sets runtime.lastError).
// `auth` plays the background worker's Task Hub login (US 2.4.5): { state, signIn }. Those messages are
// in authSent, the others in sent. `running` are the dashboard addresses that answer (bug AB#641).
// `config` replaces config.js's text (AB#666), to play the extension downloaded from the site.
async function openPopup(stored = {}, syncResponse = { success: true }, { lastError = null, auth = {}, running = [], config = CONFIG } = {}) {
  // popup.html loads messages.js, popup_signin.js and popup.js with <script> tags; we run them ourselves below instead.
  const dom = new JSDOM(HTML.replace(/<script[^>]*src="(messages|popup)\.js"[^>]*><\/script>/g, ""), {
    runScripts: "outside-only",
  });
  const { window } = dom;
  const storage = { ...AGREED, ...stored };
  const listeners = [];
  const storageListeners = [];
  const reads = { count: 0 }; // calls to chrome.storage.local.get
  const opened = [];
  const sent = [];
  const authSent = [];
  let signedInAs = auth.state || { signedIn: true, email: "student@example.com" };
  function answerAuth(message) {
    authSent.push(message);
    if (message.type === "SIGN_IN" && auth.signIn && !auth.signIn.success) return auth.signIn;
    if (message.type === "SIGN_IN") signedInAs = { signedIn: true, email: message.email };
    if (message.type === "SIGN_OUT") signedInAs = { signedIn: false, email: null };
    return { success: true, data: signedInAs };
  }
  window.chrome = {
    storage: {
      local: {
        get: async (keys) => (reads.count++, Object.fromEntries(keys.filter((k) => k in storage).map((k) => [k, storage[k]]))),
        set: async (values) => Object.assign(storage, values),
        remove: async (keys) => {
          for (const k of [].concat(keys)) delete storage[k];
        },
      },
      onChanged: { addListener: (fn) => storageListeners.push(fn) },
    },
    runtime: {
      lastError: null,
      sendMessage: (message, callback) =>
        setTimeout(() => {
          const isAuth = ["SIGN_IN", "SIGN_OUT", "GET_SIGN_IN_STATE"].includes(message.type);
          if (!isAuth) sent.push(message);
          const answer = isAuth ? answerAuth(message) : syncResponse;
          window.chrome.runtime.lastError = lastError;
          callback(lastError ? undefined : answer);
          window.chrome.runtime.lastError = null;
        }, 0),
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
    tabs: { create: ({ url }) => opened.push(url) },
  };
  window.AbortSignal.timeout ??= () => undefined; // not in every jsdom
  window.fetch = async (url) => {
    if (!running.includes(url)) throw new TypeError("Failed to fetch");
    return {};
  };
  window.eval(config);
  window.eval(REDACT);
  window.eval(MESSAGES);
  window.eval(CONSENT);
  window.eval(SIGN_IN);
  window.eval(SCRIPT);
  // jsdom fires DOMContentLoaded itself, just after this point, like Chrome does when the popup opens.
  // Fire it ourselves only if that already happened, so popup.js starts exactly once.
  if (window.document.readyState !== "loading") window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await settle();
  // The background worker saves `values` in chrome.storage.local, and Chrome tells every open page.
  function backgroundSaves(values, areaName = "local") {
    const changes = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { oldValue: storage[k], newValue: v }]));
    Object.assign(storage, values);
    storageListeners.forEach((fn) => fn(changes, areaName));
  }
  return { window, doc: window.document, storage, listeners, opened, sent, authSent, backgroundSaves, reads };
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

// Bug AB#615: a sync started by a Moodle page ends while the popup is open. The background worker only
// saves the new status and time; the popup must show them without being closed and opened again.
test("a sync the popup didn't start: the open popup shows its end, without reopening (AB#615)", async () => {
  const p = await openPopup({ syncStatus: "SYNCING", lastSyncTime: "2026-12-15T07:30:00.000Z" });
  assert.equal(badge(p.doc).text, "מסנכרן...");
  p.backgroundSaves({ syncStatus: "CONNECTED", lastSyncTime: "2026-12-17T16:50:00.000Z" });
  await settle();
  assert.equal(badge(p.doc).text, "Moodle: מסונכרן");
  assert.match(p.doc.getElementById("lastSyncText").textContent, /17\.12\.2026/);
});

test("changes to other storage keys or areas don't make the popup read the status again", async () => {
  const p = await openPopup({ syncStatus: "SYNCING" });
  const before = p.reads.count;
  p.backgroundSaves({ lastMoodleFetch: 5 });
  p.backgroundSaves({ syncStatus: "CONNECTED" }, "session");
  assert.equal(p.reads.count, before); // refreshUI() reads storage first thing, so a redraw would count here
  p.backgroundSaves({ dateReview: null });
  assert.equal(p.reads.count, before + 1);
});

// Bug AB#641: Docker serves the dashboard on 3000, `npm run dev` on 5173.
const DOCKER = "http://localhost:3000";
const DEV = "http://localhost:5173";
for (const [name, running, expected] of [
  ["Docker", [DOCKER], DOCKER],
  ["npm run dev", [DEV], DEV],
  ["both", [DOCKER, DEV], DOCKER],
  ["neither", [], DOCKER],
]) {
  test(`Open Dashboard opens the dashboard that is running: ${name}`, async () => {
    const p = await openPopup({}, undefined, { running });
    p.doc.getElementById("openDashboardBtn").click();
    await settle();
    assert.deepEqual(p.opened, [expected]);
  });
}

// The extension downloaded from the site (AB#666): config.js has only the site, so the popup opens it
// at once, without asking localhost.
const SITE_CONFIG = CONFIG
  .replace(/apiUrl: "[^"]*"/, 'apiUrl: "https://hub.example.com/api"')
  .replace(/dashboardUrl: "[^"]*"/, 'dashboardUrl: "https://hub.example.com"')
  .replace(/devDashboardUrl: "[^"]*"/, 'devDashboardUrl: ""');

test("the downloaded extension opens the site's dashboard and forgot-password page (AB#666)", async () => {
  const p = await openPopup({}, undefined, { ...SIGNED_OUT, running: [DOCKER, DEV], config: SITE_CONFIG });
  el(p, "forgotPasswordLink").click();
  await settle();
  assert.equal(el(p, "forgotPasswordLink").href, "https://hub.example.com/forgot-password");
  assert.deepEqual(p.opened, ["https://hub.example.com/forgot-password"]);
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

// --- Signing in to Task Hub (US 2.4.5, AB#590) --------------------------------------------------

const SIGNED_OUT = { auth: { state: { signedIn: false, email: null } } };
const el = (p, id) => p.doc.getElementById(id);
const shown = (p) => ({ form: !el(p, "signInForm").hidden, account: !el(p, "account").hidden });
// What happened so far, without the question "who is signed in?" the popup asks each time it redraws.
const authActions = (p) => JSON.parse(JSON.stringify(p.authSent)).filter((m) => m.type !== "GET_SIGN_IN_STATE");

async function until(check, ms = 2000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await settle();
  assert.ok(check(), "timed out waiting");
}

function submitSignIn(p, email, password) {
  el(p, "emailInput").value = email;
  el(p, "passwordInput").value = password;
  el(p, "signInBtn").click();
}

test("signed out: the sign-in form is shown, and no field to paste a token", async () => {
  const p = await openPopup({ syncStatus: "NO_TOKEN" }, undefined, SIGNED_OUT);
  await until(() => shown(p).form);
  assert.deepEqual(shown(p), { form: true, account: false });
  assert.equal(el(p, "passwordInput").type, "password");
  assert.equal(p.doc.getElementById("jwtInput"), null);
});

test("signed in: who it is and a sign-out button, and no form", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED" });
  await until(() => shown(p).account);
  assert.deepEqual(shown(p), { form: false, account: true });
  assert.equal(el(p, "accountEmail").textContent, "student@example.com");
});

test("signing in sends the email and password once, clears the password, and shows who is signed in", async () => {
  const p = await openPopup({ syncStatus: "NO_TOKEN" }, undefined, SIGNED_OUT);
  await until(() => shown(p).form);
  submitSignIn(p, "  me@example.com ", "my password ");
  assert.equal(el(p, "passwordInput").value, "", "cleared as soon as it is sent");
  assert.equal(el(p, "signInBtn").disabled, true);
  el(p, "signInForm").dispatchEvent(new p.window.Event("submit", { cancelable: true })); // Enter, meanwhile

  await until(() => shown(p).account);
  assert.deepEqual(authActions(p), [{ type: "SIGN_IN", email: "me@example.com", password: "my password " }]);
  assert.equal(el(p, "accountEmail").textContent, "me@example.com");
  assert.equal(el(p, "signInBtn").disabled, false);
  assert.ok(!JSON.stringify(p.storage).includes("my password"));
});

test("a wrong password shows the message and keeps the email", async () => {
  const p = await openPopup({}, undefined, { auth: { ...SIGNED_OUT.auth, signIn: { success: false, error: "האימייל או הסיסמה שגויים." } } });
  await until(() => shown(p).form);
  submitSignIn(p, "me@example.com", "wrong");
  await until(() => el(p, "signInError").textContent !== "");
  assert.equal(el(p, "signInError").textContent, "האימייל או הסיסמה שגויים.");
  assert.equal(el(p, "emailInput").value, "me@example.com");
  assert.equal(el(p, "passwordInput").value, "");
  assert.equal(el(p, "signInBtn").disabled, false);
  assert.deepEqual(shown(p), { form: true, account: false });
});

test("an empty field is not sent", async () => {
  const p = await openPopup({}, undefined, SIGNED_OUT);
  submitSignIn(p, "me@example.com", "");
  submitSignIn(p, " ", "x");
  await settle();
  assert.deepEqual(authActions(p), []);
  assert.match(el(p, "signInError").textContent, /יש למלא/);
});

test("a background worker that can't be reached: the form is shown, and signing in says why", async () => {
  const p = await openPopup({}, undefined, { lastError: { message: "Could not establish connection. Receiving end does not exist." } });
  await until(() => shown(p).form);
  submitSignIn(p, "me@example.com", "x");
  await until(() => /restarting/.test(el(p, "signInError").textContent));
});

test("a login that expired for good (AUTH_EXPIRED) shows the form again", async () => {
  const p = await openPopup({ syncStatus: "AUTH_EXPIRED" });
  await until(() => shown(p).form);
  assert.deepEqual(shown(p), { form: true, account: false });
  assert.equal(badge(p.doc).text, "התחברות פגה");
});

test("a Sync Now that finds the login expired shows the message and the form", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED" }, { success: false, error: "ההתחברות ל-Task Hub פגה. התחבר/י שוב למטה." });
  await until(() => shown(p).account);
  p.storage.syncStatus = "AUTH_EXPIRED";
  p.doc.getElementById("syncBtn").click();
  await until(() => shown(p).form);
  assert.match(el(p, "errorAlert").textContent, /התחבר\/י שוב/);
});

test("signing out returns to the sign-in form and the student's data leaves the popup", async () => {
  const p = await openPopup({ syncStatus: "CONNECTED", lastSyncTime: "2026-12-01T08:00:00Z" });
  await until(() => shown(p).account);
  Object.assign(p.storage, { syncStatus: "NO_TOKEN", lastSyncTime: null }); // what the background saves
  el(p, "signOutBtn").click();
  await until(() => shown(p).form);
  assert.deepEqual(authActions(p), [{ type: "SIGN_OUT" }]);
  assert.equal(badge(p.doc).text, "לא מחובר/ת ל-Task Hub");
  assert.equal(el(p, "accountEmail").textContent, "");
  assert.equal(el(p, "lastSyncText").textContent, "טרם בוצע סנכרון");
});

test("forgot password opens the dashboard's page", async () => {
  const p = await openPopup({}, undefined, SIGNED_OUT);
  el(p, "forgotPasswordLink").click();
  await settle();
  assert.deepEqual(p.opened, ["http://localhost:3000/forgot-password"]);
});

test("forgot password opens the npm run dev dashboard when that is the one running (bug AB#641)", async () => {
  const p = await openPopup({}, undefined, { ...SIGNED_OUT, running: ["http://localhost:5173"] });
  el(p, "forgotPasswordLink").click();
  await settle();
  assert.deepEqual(p.opened, ["http://localhost:5173/forgot-password"]);
});

test("the popup header shows the app's name", async () => {
  const p = await openPopup({});
  assert.equal(p.doc.querySelector(".header h1").textContent, "Smart Student Task Hub");
});

// Task AB#666: the notice about what is collected, before anything else.
const views = (doc) => ({ notice: !doc.getElementById("consentView").hidden, main: !doc.getElementById("mainView").hidden });

test("before the student agrees, the popup shows only the notice, with the privacy policy", async () => {
  const p = await openPopup({ dataConsent: null });
  assert.deepEqual(views(p.doc), { notice: true, main: false });
  assert.match(p.doc.getElementById("privacyLink").href, /^https:\/\/.*privacy-policy\.md$/);
});

test("agreeing tells the background, then shows the rest of the popup", async () => {
  const p = await openPopup({ dataConsent: null });
  p.doc.getElementById("agreeBtn").click();
  Object.assign(p.storage, AGREED); // the background worker saves it before it answers
  await settle();
  assert.ok(p.sent.some((m) => m.type === "GIVE_CONSENT"));
  assert.deepEqual(views(p.doc), { notice: false, main: true });
});

test("an answer that could not be saved keeps the notice, and says so", async () => {
  const p = await openPopup({ dataConsent: null }, { success: false });
  p.doc.getElementById("agreeBtn").click();
  await settle();
  assert.deepEqual(views(p.doc), { notice: true, main: false });
  assert.notEqual(p.doc.getElementById("consentError").textContent, "");
});

test("\"Not now\" closes the popup and agrees to nothing", async () => {
  const p = await openPopup({ dataConsent: null });
  let closed = false;
  p.window.close = () => { closed = true; };
  p.doc.getElementById("declineBtn").click();
  await settle();
  assert.equal(closed, true);
  assert.ok(!p.sent.some((m) => m.type === "GIVE_CONSENT"));
});
