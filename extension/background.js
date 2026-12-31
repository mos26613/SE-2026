import "./config.js"; // which server: the API and the dashboard's address (AB#666); sets globalThis.TaskHubConfig
import "./session.js"; // Moodle session cookie detection (US 2.4.1); sets globalThis.TaskHubSession
import "./sync_scheduler.js"; // throttle + in-progress lock (US 2.2.3); sets globalThis.TaskHubScheduler
import "./messages.js"; // message types and their validation (US 2.1.4); sets globalThis.TaskHubMessages
import "./api.js"; // HTTPS, the login token and timeouts for backend calls (US 2.4.4); sets globalThis.TaskHubApi
import "./redact.js"; // log lines without tokens or cookies (US 2.4.3); sets globalThis.TaskHubRedact
import "./secure_storage.js"; // the login token encrypted at rest (US 2.4.3); sets globalThis.TaskHubSecureStorage
import "./auth.js"; // signing in to Task Hub and refreshing the login (US 2.4.5); sets globalThis.TaskHubAuth
import "./moodle_sites.js"; // which pages are Moodle, running content.js on them (US 2.2.2); sets globalThis.TaskHubSites
import "./sync_queue.js"; // scraped tasks saved until the backend has them (US 2.2.4); sets globalThis.TaskHubQueue
import "./assignment_checks.js"; // assignment pages read in the last 24 hours (AB#598); sets globalThis.TaskHubAssignmentChecks
import "./consent.js"; // the student's consent to what is collected (AB#666); sets globalThis.TaskHubConsent

// Service worker lifecycle (US 2.2.1, AB#474). Chrome stops this worker when it is idle and
// starts it again for the next event, so:
//   - every listener is registered here, at the top level, on every start (Task 518);
//   - nothing lives in module variables between events: the sync status, the token, the
//     Moodle login and the sync lock are all in chrome.storage.local (Task 519);
//   - every handler catches its own errors, so a failed event never kills the worker (Task 520).

// The backend's address is API_BASE_URL in api.js (update it for production deployment).
const Api = globalThis.TaskHubApi;
const { Log } = globalThis.TaskHubRedact;
// The Task Hub login token is a secret: kept encrypted (AES-GCM, key in the extension's IndexedDB),
// never as text in chrome.storage.local (US 2.4.3, AB#484). Only Auth (auth.js) reads and writes it.
const SecureStorage = globalThis.TaskHubSecureStorage;
const Secrets = SecureStorage.createSecureStorage({ storage: chrome.storage.local });
const TOKEN = "jwtToken"; // pasted by hand in a version before US 2.4.5
const Auth = globalThis.TaskHubAuth.createAuth({ secrets: Secrets, api: Api });
// The Moodle site whose login cookie we watch (same host as host_permissions in manifest.json).
const MOODLE_URL = "https://moodle.jct.ac.il/";
const MOODLE_HOST = new URL(MOODLE_URL).hostname;
// Where JCT's Moodle sends a student who is not signed in (AB#595). The extension has no access to
// this site and reads nothing there; it only notices that the page was opened.
const SSO_HOST = "login.microsoftonline.com";
const Session = globalThis.TaskHubSession;
// Runs the content scripts on a Moodle page, once per page, and on no other site (US 2.2.2, AB#475).
const Sites = globalThis.TaskHubSites;
const runOnMoodlePage = Sites.createInjector({
  scripting: chrome.scripting,
  log: (error) => Log.info("[TaskHub] Could not run on this Moodle page:", error),
});
// Nothing is read from Moodle, and nothing is sent, before the student agrees in the popup (AB#666).
const Consent = globalThis.TaskHubConsent.createConsent({ storage: chrome.storage.local });
const NO_CONSENT_MESSAGE = "יש לפתוח את התוסף ולאשר את איסוף הנתונים לפני הסנכרון.";
async function injectContentScripts(page) {
  return (await Consent.given()) ? runOnMoodlePage(page) : Sites.RESULT.NO_CONSENT;
}
const { MSG, validate, checkSessionProblem, checkScrapeDiagnostics } = globalThis.TaskHubMessages;
// The dashboard's own pages (US 2.2.5, AB#634), from config.js (AB#666): on a developer's computer
// `docker compose up` serves it on 3000 and `npm run dev` on 5173; in the downloaded extension, the site.
// Same hosts as host_permissions. Only these pages get dashboard_bridge.js and may ask for a sync.
const DASHBOARD_ORIGINS = globalThis.TaskHubConfig.dashboardOrigins;
const DASHBOARD_SCRIPTS = ["messages.js", "dashboard_bridge.js"];
// A Moodle tab that has just loaded may still be getting its content scripts from the navigation listener
// (claimPage answers PRESENT): ask it again every PAGE_READY_WAIT_MS, up to PAGE_READY_TRIES times. 5 s in
// all, the time claimPage keeps a claim. Before this, the dashboard's sync failed when Moodle was not open
// yet (AB#634, found in the review of PR 147).
const PAGE_READY_WAIT_MS = 250;
const PAGE_READY_TRIES = 20;
// How long a Moodle tab the extension opened for the dashboard may take to load.
const MOODLE_TAB_TIMEOUT_MS = 30 * 1000;
const LAST_FETCH_KEY = globalThis.TaskHubScheduler.KEYS.LAST_FETCH;
const LOCK_KEY = globalThis.TaskHubScheduler.KEYS.LOCK;

// The two sync statuses for "not logged in to Moodle" (US 2.4.2, AB#483). Syncing is paused in
// both, and the popup shows a link to Moodle's login page.
//   LOGGED_OUT       no MoodleSession cookie, or the page is for a visitor / the login page
//   SESSION_EXPIRED  the cookie's expiry date passed, or Moodle refused a request (401, a
//                    redirect to the login page, or a login error from its web service)
const LOGGED_OUT = "LOGGED_OUT";
const SESSION_EXPIRED = "SESSION_EXPIRED";
const SESSION_STATUSES = new Set([LOGGED_OUT, SESSION_EXPIRED]);
const SESSION_MESSAGES = {
  [LOGGED_OUT]: "You are not logged in to Moodle. Log in to Moodle, then sync again.",
  [SESSION_EXPIRED]: "Your Moodle session expired. Log in to Moodle again, then sync again.",
};

// The badge on the extension's toolbar icon for each sync status, and its tooltip. Statuses not
// listed here (NOT_SYNCED, NO_TASKS, SYNCING) clear it.
const DEFAULT_TITLE = "Smart Student Task Hub";
const NO_CONSENT = "NO_CONSENT";
const BADGES = {
  CONNECTED: { text: "✓", color: "#10B981", title: "Smart Student Task Hub: synced" },
  [LOGGED_OUT]: {
    text: "!", color: "#F59E0B",
    title: "Smart Student Task Hub: Logged Out of Moodle. Syncing is paused until you log in.",
  },
  [SESSION_EXPIRED]: {
    text: "!", color: "#F59E0B",
    title: "Smart Student Task Hub: Moodle Session Expired. Log in again to resume syncing.",
  },
  AUTH_EXPIRED: { text: "!", color: "#EF4444", title: "Smart Student Task Hub: your Task Hub login expired" },
  // No Task Hub login token yet (US 2.4.4): nothing is sent until the student signs in.
  NO_TOKEN: { text: "!", color: "#EF4444", title: "Smart Student Task Hub: not logged in to Task Hub" },
  ERROR: { text: "!", color: "#EF4444", title: "Smart Student Task Hub: the last sync failed" },
  // Only a badge, never a saved sync status: the student has not agreed to the notice yet (AB#666).
  [NO_CONSENT]: { text: "!", color: "#4F46E5", title: "Smart Student Task Hub: click to start" },
};

// The sync status for a cookie that is not usable (session.js: MISSING or EXPIRED).
function statusForCookie(state) {
  return state && state.state === Session.STATES.EXPIRED ? SESSION_EXPIRED : LOGGED_OUT;
}
// The only place that decides whether a sync may start: at most one passive sync per
// 15 minutes, and never two at once (US 2.2.3, see sync_scheduler.js).
const Scheduler = globalThis.TaskHubScheduler.createScheduler({ storage: chrome.storage.local });
// Which assignment pages content.js already read for a due date today (bug AB#598).
const AssignmentChecks = globalThis.TaskHubAssignmentChecks.createChecks({ storage: chrome.storage.local });

// The offline queue (US 2.2.4, AB#477): scraped tasks are saved before they are sent, and an alarm
// sends again what could not be sent, also after Chrome stopped this worker (see sync_queue.js).
const RETRY_ALARM = globalThis.TaskHubQueue.ALARM;
const Queue = globalThis.TaskHubQueue.createQueue({
  storage: chrome.storage.local,
  send: sendTasks,
  alarm: {
    // A failure to set the alarm must not stop the sync itself.
    set: async (minutes) => {
      try {
        await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: minutes });
      } catch (error) {
        Log.error("[TaskHub] Could not schedule the next try:", error);
      }
    },
    clear: async () => {
      try {
        await chrome.alarms.clear(RETRY_ALARM);
      } catch (error) {
        Log.error("[TaskHub] Could not cancel the next try:", error);
      }
    },
  },
});
// Whose tasks are in the queue, and whose assignment pages are remembered as read (the Task Hub
// email, kept as a secret).
const QUEUE_OWNER = "queueOwner";
let claims = Promise.resolve(); // claimQueue() calls run one after the other
// How many syncs this worker is running right now. Only about this moment, so losing it when the
// worker stops is right: then none is running.
let syncsRunning = 0;

// The state a fresh install starts with.
const DEFAULT_STATE = {
  syncStatus: "NOT_SYNCED",
  lastSyncTime: null,
  syncLock: null,
  statusBeforeSync: null,
};

// onInstalled also fires when the extension or Chrome is updated. Only a first install starts
// from the defaults; an update keeps the student's token and last sync, and only fills in
// keys that are missing (for example ones added by the new version). Either way a token saved as
// plain text by a version before US 2.4.3 is encrypted now (secureStorageArea).
chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    await initializeState(details && details.reason);
  } catch (error) {
    Log.error("[TaskHub] Could not initialize the extension state:", error);
  }
  await recoverStaleSyncing();
  await restoreBadge();
  await refreshSessionState();
  await retryQueue();
  await injectOpenTabs();
});

// Moodle tabs that were already open when the extension was installed or updated, or that Chrome brought
// back when it started (US 2.2.2): without this they would work only after a refresh. A discarded tab has
// no page; it loads when it is opened. Running it twice on a page is safe (claimPage, window.__taskHubBridge).
async function injectOpenTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: Sites.MATCH_PATTERNS });
    await Promise.all(tabs.filter((tab) => !tab.discarded).map((tab) => injectContentScripts({ tabId: tab.id, url: tab.url })));
    // The dashboard too, so "Sync from Moodle" works there without a refresh (US 2.2.5).
    const dashboards = await chrome.tabs.query({ url: DASHBOARD_ORIGINS.map((origin) => `${origin}/*`) });
    await Promise.all(dashboards.filter((tab) => !tab.discarded).map((tab) => injectDashboardBridge(tab.id)));
  } catch (error) {
    Log.error("[TaskHub] Could not list the open Moodle tabs:", error);
  }
}

// The dashboard's own page, by its origin (US 2.2.5): one of DASHBOARD_ORIGINS.
function isDashboardUrl(url) {
  try {
    return DASHBOARD_ORIGINS.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

// Runs dashboard_bridge.js on a dashboard page (US 2.2.5). It starts once per page. Never throws.
async function injectDashboardBridge(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: DASHBOARD_SCRIPTS });
  } catch (error) {
    Log.info("[TaskHub] Could not run on the dashboard page:", error && error.message);
  }
}

async function initializeState(reason) {
  if (reason === "install") {
    await chrome.storage.local.set(DEFAULT_STATE);
  } else {
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STATE));
    const missing = Object.fromEntries(Object.entries(DEFAULT_STATE).filter(([key]) => !(key in stored)));
    if (Object.keys(missing).length > 0) await chrome.storage.local.set(missing);
  }
  await secureStorageArea();
}

// Data stays inside the extension (US 2.4.3, Task 496):
//   - chrome.storage.local is closed to content scripts: only the popup and this worker can read it.
//     The content scripts never need it (they get everything they need in messages);
//   - a plain-text token left by an older version is encrypted, and the plain one deleted.
// Neither may stop the worker from starting, so a failure is only logged.
async function secureStorageArea() {
  try {
    if (typeof chrome.storage.local.setAccessLevel === "function") {
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    }
  } catch (error) {
    Log.warn("[TaskHub] Could not restrict storage to the extension:", error);
  }
  try {
    await Secrets.migrate([TOKEN]);
  } catch (error) {
    Log.error("[TaskHub] Could not encrypt the saved login token:", error);
  }
}

// Read the Moodle login again when Chrome starts, in case the cookie changed while it was closed.
// Chrome does not keep the icon badge across restarts, so it is drawn again from the saved status.
// The tabs Chrome brought back (the dashboard, Moodle) may have loaded before this worker was listening
// for pages: they get their scripts first, before the steps that wait for the network, so "Sync from
// Moodle" on a dashboard brought back by a restart works at once (AB#634, found in the review of PR 147).
chrome.runtime.onStartup.addListener(async () => {
  await injectOpenTabs();
  await secureStorageArea();
  await recoverStaleSyncing();
  await restoreBadge();
  await refreshSessionState();
  await retryQueue();
});

// Time to try again to send what is in the offline queue (US 2.2.4).
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === RETRY_ALARM) await retryQueue();
});

// Fire an authentication state update whenever the MoodleSession cookie is added or removed (US 2.4.1).
// Registered at the top level, as Manifest V3 service workers require.
const onMoodleCookie = Session.createCookieListener(chrome, MOODLE_URL, (state, change) =>
  // A new cookie is not a login yet: Moodle gives visitors one too, also right after signing out (AB#595).
  state.active ? refreshSessionState("cookie") : applySessionState(state, change)
);
chrome.cookies.onChanged.addListener(async (change) => {
  if (await Consent.given()) await onMoodleCookie(change);
});

// A Moodle page finished loading in a tab (top frame only): run the content scripts there, which sync
// without the student doing anything (US 2.2.2; the scheduler still allows one per 15 minutes). Also read the login cookie again, so the
// popup shows the right state even if the worker was asleep when the cookie changed (Task 518).
// Microsoft's sign-in page opened: perhaps Moodle sent the student there, so ask Moodle (AB#595).
// The filter means Chrome wakes the worker only for these two sites, not for every page.
chrome.webNavigation.onCompleted.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    if (isDashboardUrl(details.url)) {
      injectDashboardBridge(details.tabId); // "Sync from Moodle" on the dashboard (US 2.2.5)
      return;
    }
    refreshSessionState(hostOf(details.url) === SSO_HOST ? "sso" : "page");
    injectContentScripts(details); // does nothing on Microsoft's page
  },
  { url: [{ hostEquals: MOODLE_HOST }, { hostEquals: SSO_HOST }, ...DASHBOARD_ORIGINS.map((origin) => ({ urlPrefix: `${origin}/` }))] }
);

// Last line of defence: a promise that nobody awaited is logged instead of failing silently.
globalThis.addEventListener?.("unhandledrejection", (event) => {
  Log.error("[TaskHub] Unhandled error in the background worker:", event.reason);
  event.preventDefault();
});

// Listen for messages from content scripts and popup UI (US 2.1.4). Every message is checked
// against messages.js first; a malformed one gets { success: false, error } back.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const problem = validate(message);
  if (problem) {
    Log.error("[TaskHub] Rejected message:", problem);
    // A broken SCRAPED_DATA still carries the slot's token: free the lock now rather than
    // blocking every sync until it expires.
    if (message && message.type === MSG.SCRAPED_DATA && typeof message.token === "string") {
      Scheduler.finish(message.token).catch(() => {});
    }
    sendResponse({ success: false, granted: false, error: `Invalid message: ${problem}` });
    return false;
  }

  // content.js asks before every passive sync, so page loads don't each ask Moodle (US 2.2.3).
  if (message.type === MSG.SYNC_SLOT_REQUEST) {
    recoverStaleSyncing()
      .then(Consent.given)
      .then((agreed) => (agreed ? Scheduler.requestSlot({ manual: false }) : { granted: false, reason: "NO_CONSENT" }))
      .then(sendResponse)
      .catch((err) => sendResponse({ granted: false, reason: "ERROR", error: err.message }));
    return true;
  }

  if (message.type === MSG.SCRAPED_DATA) {
    recordScrapeDiagnostics(message.scrapeDiagnostics, sender.tab?.url, message.payload);
    handleScrapedData(message.payload, sender.tab?.url, message.isManual, message.token, message.sessionProblem)
      .then((res) => sendResponse({ success: true, data: res }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // content.js, around its search for assignments without a due date (bug AB#598). Only from a Moodle tab.
  if (message.type === MSG.CHECKED_ASSIGNMENTS_GET || message.type === MSG.CHECKED_ASSIGNMENTS_SAVE) {
    if (!sender.tab || !Sites.isMoodleUrl(sender.tab.url)) {
      sendResponse({ success: false, error: "Not allowed" });
      return false;
    }
    const work = message.type === MSG.CHECKED_ASSIGNMENTS_GET ? checkedAssignments() : saveCheckedAssignments(message.ids);
    work
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // "Sync from Moodle" on the dashboard (US 2.2.5), through dashboard_bridge.js. Only from the
  // dashboard's own pages: no other site may start syncs.
  if (message.type === MSG.DASHBOARD_SYNC) {
    if (!sender.tab || !isDashboardUrl(sender.url || sender.tab.url)) {
      sendResponse({ success: false, error: "Not allowed" });
      return false;
    }
    syncFromDashboard()
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === MSG.MANUAL_SYNC_TRIGGER) {
    triggerManualSync()
      .then((res) => sendResponse({ success: true, data: res }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  const signInAction = SIGN_IN_ACTIONS[message.type];
  if (signInAction) {
    // Only from the popup: a Moodle page's content script has no business with the Task Hub login.
    if (sender.tab && !String(sender.url || "").startsWith("chrome-extension://")) {
      sendResponse({ success: false, error: "Not allowed" });
      return false;
    }
    signInAction(message)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => {
        Log.warn("[TaskHub] Task Hub sign-in:", message.type, err.code || err.name); // never the email or password
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  if (message.type === MSG.CHECK_SESSION) {
    // The popup was opened: it must not show "מסנכרן..." for a sync that is gone (bug AB#596).
    recoverStaleSyncing()
      .then(() => isSignedIn(message.domain))
      .then((isValid) => sendResponse({ isValid }))
      .catch(() => sendResponse({ isValid: false }));
    return true;
  }
});

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

// Read the Moodle login and store the result (US 2.4.1). No usable cookie: not logged in. With a
// cookie, Moodle itself is asked whether it is a signed-in one (AB#595). `trigger` is why:
//   "start"   the extension or Chrome started
//   "cookie"  the session cookie was set
//   "page"    a Moodle page loaded. Asks only when the login is not known to work: otherwise
//             content.js's own sync on that page finds out.
//   "sso"     Microsoft's sign-in page opened
//   "popup"   the popup opened, or Sync Now away from Moodle
//
// Only one check runs at a time, and the same cookie is asked about at most once in 30 seconds.
// Logging in always changes the cookie's value, so no login is missed. This memory is lost when
// Chrome stops the worker, which costs one more request. The value is never saved or logged.
const RECHECK_MS = 30 * 1000;
let sessionCheck = null; // the check running now
let lastAsked = { value: null, at: 0 };

function refreshSessionState(trigger = "start") {
  if (!sessionCheck) {
    sessionCheck = checkSession(trigger)
      .catch((error) => Log.error("[TaskHub] Could not read the Moodle session cookie:", error))
      .finally(() => {
        sessionCheck = null;
      });
  }
  return sessionCheck;
}

async function readCookie() {
  return Session.findSessionCookie(await chrome.cookies.getAll({ url: MOODLE_URL }));
}

async function checkSession(trigger) {
  if (!(await Consent.given())) return;
  let cookie = await readCookie();
  let state = Session.describeSession(cookie);
  if (!state.active) {
    await applySessionState(state);
    return;
  }

  const { moodleSession } = await chrome.storage.local.get(["moodleSession"]);
  const known = Boolean(moodleSession && moodleSession.active);
  const sameCookie = cookie.value === lastAsked.value;
  const recent = sameCookie && Date.now() - lastAsked.at < RECHECK_MS;
  // The same cookie set again (also by our own request) says nothing new.
  if (recent || (trigger === "cookie" && sameCookie) || (trigger === "page" && known)) {
    if (known) await applySessionState(state); // perhaps a new expiry date
    return;
  }

  // If the cookie changed while we asked (a login, or Moodle's answer set one), ask once more.
  let answer;
  for (let attempt = 0; attempt < 2; attempt++) {
    const asked = cookie.value;
    answer = await Session.askMoodle({ url: MOODLE_URL, fetchFn: (url, init) => fetch(url, init) });
    cookie = await readCookie();
    state = Session.describeSession(cookie);
    if (!state.active) {
      await applySessionState(state);
      return;
    }
    if (cookie.value === asked) break;
  }

  if (answer.signedIn === null) {
    Log.info("[TaskHub] Could not ask Moodle about the login:", answer.reason);
    return; // unknown: keep what we knew
  }
  lastAsked = { value: cookie.value, at: Date.now() };
  if (answer.signedIn) await applySessionState(state, { kind: "asked" });
  else await pauseForSession({ state: SESSION_EXPIRED, reason: answer.reason });
}

// Moodle says the student is not signed in: show it now, without waiting for a sync (AB#595).
// The 15-minute window is given back, as after a sync that found it (US 2.4.2).
async function pauseForSession(problem) {
  const { moodleSession, syncStatus } = await chrome.storage.local.get(["moodleSession", "syncStatus"]);
  // A problem Moodle's page already reported stays as it is, so the text doesn't flip.
  if (moodleSession && moodleSession.source === "moodle" && SESSION_STATUSES.has(syncStatus)) return;
  await chrome.storage.local.set({ syncStatus: problem.state, [LAST_FETCH_KEY]: 0 });
  await recordSessionProblem(problem); // last: it tells the popup to read the status
  await showBadge(problem.state);
}

// The answer to CHECK_SESSION.
async function isSignedIn(url) {
  if (hostOf(url) !== MOODLE_HOST) return false;
  await refreshSessionState("popup");
  const { moodleSession } = await chrome.storage.local.get(["moodleSession"]);
  return Boolean(moodleSession && moodleSession.active);
}

// Save the authentication state (`moodleSession`: ACTIVE / MISSING / EXPIRED and the expiry date)
// and tell the rest of the extension. Does nothing when nothing changed, so a cookie that is
// renewed with the same expiry does not cause noise.
//
// `proof` says the state comes from a real change: a removed cookie, Moodle's own answer
// (checkSession), or a sync that worked. A problem that Moodle itself reported (US 2.4.2, source "moodle")
// is cleared only by such proof: the cookie was there all along, so reading the same cookie
// again says nothing about whether the student logged in again.
async function applySessionState(state, proof = null) {
  const stored = await chrome.storage.local.get(["moodleSession", "syncStatus"]);
  const previous = stored.moodleSession;
  if (previous && previous.source === "moodle" && state.active && !proof) return false;
  if (Session.sameSession(previous, state)) return false;

  const update = { moodleSession: state };
  if (!state.active) {
    update.syncStatus = statusForCookie(state); // the popup then asks the student to log in to Moodle
  } else if (SESSION_STATUSES.has(stored.syncStatus)) {
    update.syncStatus = "NOT_SYNCED"; // logged in again: clear the warning, the next sync works
  }
  await chrome.storage.local.set(update);
  if (update.syncStatus) await showBadge(update.syncStatus);
  broadcastAuthState(state);
  return true;
}

// The page or Moodle said the student is not logged in, although the cookie looked fine
// (US 2.4.2). Saved as the Moodle login state, with where it came from. Returns the sync status.
async function recordSessionProblem(problem) {
  const state = {
    state: problem.state,
    active: false,
    expiresAt: null,
    checkedAt: new Date().toISOString(),
    source: "moodle",
    reason: problem.reason,
  };
  await chrome.storage.local.set({ moodleSession: state });
  broadcastAuthState(state);
  return problem.state; // LOGGED_OUT or SESSION_EXPIRED, the same names as the sync statuses
}

// The popup listens for this. With no popup open there is no receiver, which is fine.
function broadcastAuthState(state) {
  try {
    const sent = chrome.runtime.sendMessage({ type: MSG.AUTH_STATE_CHANGED, state });
    if (sent && sent.catch) sent.catch(() => {});
  } catch (error) {
    // no receiver
  }
}

// Draw the toolbar badge and tooltip for a sync status (US 2.4.2). A failure here must never
// stop a sync, so it is only logged.
async function showBadge(status) {
  const badge = BADGES[status];
  try {
    await chrome.action.setBadgeText({ text: badge ? badge.text : "" });
    if (badge) await chrome.action.setBadgeBackgroundColor({ color: badge.color });
    await chrome.action.setTitle({ title: badge ? badge.title : DEFAULT_TITLE });
  } catch (error) {
    Log.error("[TaskHub] Could not update the toolbar badge:", error);
  }
}

async function restoreBadge() {
  try {
    const { syncStatus } = await chrome.storage.local.get(["syncStatus"]);
    await showBadge((await Consent.given()) ? syncStatus : NO_CONSENT);
  } catch (error) {
    Log.error("[TaskHub] Could not restore the toolbar badge:", error);
  }
}

// Validate active MoodleSession cookie before syncing (US 2.4.1 & 2.4.2)
async function checkMoodleSession(url) {
  try {
    if (!url) return false;
    const state = await Session.readSessionState(chrome, url);
    await applySessionState(state);
    if (!state.active) {
      const status = statusForCookie(state);
      await updateStatus(status);
      await showBadge(status);
      return false;
    }
    return true;
  } catch (error) {
    Log.error("[TaskHub] Cookie check error:", error);
    return false;
  }
}

// The Task Hub login (US 2.4.5, auth.js), and what it changes in the sync status.
const SIGN_IN_ACTIONS = {
  [MSG.GET_SIGN_IN_STATE]: () => Auth.state(),

  // The student agreed in the popup (AB#666): start, also on the Moodle tabs that are already open.
  [MSG.GIVE_CONSENT]: async () => {
    await Consent.give();
    await restoreBadge();
    refreshSessionState().then(retryQueue).then(injectOpenTabs); // the popup doesn't wait for it
    return {};
  },

  [MSG.SIGN_IN]: async ({ email, password }) => {
    if (!(await Consent.given())) throw new Error(NO_CONSENT_MESSAGE);
    const state = await Auth.signIn(email, password);
    const { syncStatus } = await chrome.storage.local.get(["syncStatus"]);
    const update = { [LAST_FETCH_KEY]: 0 }; // the next Moodle page syncs right away
    if (syncStatus === Api.STATUS.NO_TOKEN || syncStatus === Api.STATUS.AUTH_EXPIRED) update.syncStatus = "NOT_SYNCED";
    await chrome.storage.local.set(update);
    if (update.syncStatus) await showBadge(update.syncStatus);
    retryQueue(); // what waited for the login (US 2.2.4). The popup doesn't wait for it
    return state;
  },

  // Also forgets what belongs to this student, for the next one on a shared computer.
  [MSG.SIGN_OUT]: async () => {
    const state = await Auth.signOut();
    await forgetQueue();
    await chrome.storage.local.set({
      syncStatus: Api.STATUS.NO_TOKEN, lastSyncTime: null, dateReview: null, lastScrapeDiagnostics: null,
    });
    await Consent.withdraw(); // the next student is asked again, and until then nothing is read
    await showBadge(NO_CONSENT);
    return state;
  },
};

// Process scraped tasks and send authenticated payload to FastAPI backend (US 2.4.4).
// `token` is the slot the scheduler granted for this sync (US 2.2.3). Whatever happens, the
// sync ends with Scheduler.finish(), which saves the final status and lastSyncTime and frees
// the lock in a single storage write (Task 528).
//
// `sessionProblem` (US 2.4.2): the page or Moodle said the student is not logged in. Then
// nothing is sent, the status becomes LOGGED_OUT or SESSION_EXPIRED, and the 15-minute window
// is given back, so the first page load after logging in again syncs right away.
async function handleScrapedData(...args) {
  syncsRunning++;
  try {
    return await runSync(...args);
  } finally {
    syncsRunning--;
  }
}

async function runSync(tasks, tabUrl, isManual = false, token = null, sessionProblem = null) {
  if (!(await Scheduler.holds(token))) {
    // No slot, or one that expired and was given to another sync: don't send a duplicate.
    Log.log("[TaskHub] Sync without a valid slot. Skipping.");
    return { skipped: true, reason: "NO_SLOT" };
  }

  let finalState = {};
  let markedSyncing = false;
  try {
    const isSessionActive = await checkMoodleSession(tabUrl); // sets LOGGED_OUT / SESSION_EXPIRED itself
    if (!isSessionActive) {
      const { syncStatus } = await chrome.storage.local.get(["syncStatus"]);
      const status = SESSION_STATUSES.has(syncStatus) ? syncStatus : SESSION_EXPIRED;
      finalState = { syncStatus: status, [LAST_FETCH_KEY]: 0 };
      throw new Error(SESSION_MESSAGES[status]);
    }

    if (sessionProblem) {
      const status = await recordSessionProblem(sessionProblem);
      Log.info("[TaskHub] Moodle session problem, syncing paused:", sessionProblem.reason);
      finalState = { syncStatus: status, [LAST_FETCH_KEY]: 0 };
      await showBadge(status);
      // Not an error for Sync Now either: the popup shows the status and the login link.
      return { syncedCount: 0, sessionProblem };
    }

    if (!tasks || tasks.length === 0) {
      if (isManual) {
        // No upcoming assignments is a normal answer (Scenario 1), not an error: say so
        // instead of silently staying on "not synced".
        finalState = { syncStatus: "NO_TASKS", lastSyncTime: new Date().toISOString() };
        await sessionConfirmed(tabUrl);
        await showBadge("NO_TASKS");
      }
      return { syncedCount: 0 };
    }

    await markSyncing();
    markedSyncing = true;

    try {
      const result = await queueAndSend(tasks);
      // Saved by Scheduler.finish() below, together with freeing the lock.
      finalState = { syncStatus: "CONNECTED", lastSyncTime: new Date().toISOString() };
      await sessionConfirmed(tabUrl);
      await showBadge("CONNECTED");

      return result;
    } catch (error) {
      // Only the code and message: never the request itself, which holds the token.
      Log.error("[TaskHub] Sync failed:", error.code || error.name, error.message);
      finalState = { syncStatus: error.status || "ERROR" };
      if (finalState.syncStatus === Api.STATUS.NO_TOKEN) {
        // Nothing was sent (Task 499). Give the 15-minute window back, so the first page after the
        // student signs in syncs right away, as after logging in to Moodle again (US 2.4.2).
        finalState[LAST_FETCH_KEY] = 0;
      }
      await showBadge(finalState.syncStatus);
      throw error;
    }
  } finally {
    if (markedSyncing) finalState.statusBeforeSync = null;
    await Scheduler.finish(token, finalState);
  }
}

// "SYNCING" is saved in chrome.storage.local while the tasks are sent, and only the end of the sync
// (Scheduler.finish) replaces it. If the worker stops in the middle (the extension is reloaded, Chrome
// stops the worker, a request hangs), that never happens, and the popup would show "מסנכרן..." until
// the next sync finished (bug AB#596). So the status from before is kept next to it, and
// recoverStaleSyncing() puts it back once the sync is known to be gone.
async function markSyncing() {
  const { syncStatus } = await chrome.storage.local.get(["syncStatus"]);
  const before = syncStatus && syncStatus !== "SYNCING" ? syncStatus : null;
  await chrome.storage.local.set({ syncStatus: "SYNCING", statusBeforeSync: before });
}

// A saved "SYNCING" with no sync behind it: none is running in this worker (a new worker runs none,
// since the old one's state died with it), or the sync's lock has expired (Scheduler.LOCK_TTL_MS).
// Then the status from before the sync comes back, or ERROR when there is none. Run when the worker
// starts, when Chrome starts or the extension is installed or updated, when the popup opens and
// before every sync. The tasks that were being sent are still in the offline queue (US 2.2.4), which
// sends them again. Never throws. Returns the status it put back, or null.
async function recoverStaleSyncing() {
  try {
    const stored = await chrome.storage.local.get(["syncStatus", "statusBeforeSync", LOCK_KEY]);
    if (stored.syncStatus !== "SYNCING") return null;
    const lockActive = globalThis.TaskHubScheduler.isLockActive(stored[LOCK_KEY], Date.now());
    if (syncsRunning > 0 && lockActive) return null; // a sync in this worker is still sending
    const before = stored.statusBeforeSync;
    const status = before && before !== "SYNCING" ? before : "ERROR";
    await chrome.storage.local.set({ syncStatus: status, statusBeforeSync: null });
    await showBadge(status);
    Log.info("[TaskHub] A sync was cut off; the status is back to", status);
    return status;
  } catch (error) {
    Log.error("[TaskHub] Could not check for a sync that was cut off:", error && error.message);
    return null;
  }
}

// One request with tasks to the backend.
async function sendTasks(tasks) {
  // The token is decrypted just before the request, and never kept or logged (US 2.4.3). One that
  // expired is refreshed, and the request sent again once (US 2.4.5, auth.js).
  // HTTPS, the Authorization header, a timeout and the error messages (US 2.4.4, api.js).
  return Auth.authorizedFetch("/tasks/sync", { body: { tasks }, timeoutMs: Api.SYNC_TIMEOUT_MS });
}

// The queue belongs to one student, and so does the memory of the assignment pages read (bug AB#658).
// Signing out empties both; and as a login can also end by itself (it expired) before someone else
// signs in, they are emptied whenever the student is not the same one.
// Returns false when nobody is signed in to Task Hub.
function claimQueue() {
  const claim = claims.then(async () => {
    const { signedIn, email } = await Auth.state();
    const pasted = !signedIn && (await Secrets.getSecret(TOKEN)) !== null; // from before US 2.4.5
    if (!signedIn && !pasted) return false;
    const owner = signedIn ? String(email).toLowerCase() : "pasted token";
    if ((await Secrets.getSecret(QUEUE_OWNER)) !== owner) {
      await Queue.clear();
      await AssignmentChecks.clear();
      await Secrets.setSecret(QUEUE_OWNER, owner);
    }
    return true;
  });
  claims = claim.catch(() => {});
  return claim;
}

// The assignment pages this student's syncs read in the last 24 hours. signedIn: false tells content.js
// not to look for assignments without a due date: nothing it finds could be saved.
async function checkedAssignments() {
  const signedIn = await claimQueue();
  return { signedIn, ids: signedIn ? await AssignmentChecks.recentIds() : [] };
}

// Not while nobody is signed in: what was found on those pages is not saved, so they must be read again.
async function saveCheckedAssignments(ids) {
  if (await claimQueue()) await AssignmentChecks.record(ids);
  return {};
}

// Never stops a sign-out: if it fails, claimQueue() empties both for the next student.
async function forgetQueue() {
  try {
    await Queue.clear();
    await AssignmentChecks.clear();
    await Secrets.setSecret(QUEUE_OWNER, null);
  } catch (error) {
    Log.error("[TaskHub] Could not empty the offline queue:", error);
  }
}

// Saves the tasks in the offline queue, then sends everything in it (US 2.2.4).
async function queueAndSend(tasks) {
  let queued = false;
  try {
    // Nobody is signed in: we can't know whose tasks these are, so they are not saved (and sending
    // reports NO_TOKEN). The first sync after signing in reads them from Moodle again.
    if (await claimQueue()) {
      await Queue.enqueue(tasks);
      queued = true;
    }
  } catch (error) {
    // For example the storage is full: sync as if there were no queue.
    Log.error("[TaskHub] Could not save the tasks in the offline queue:", error);
  }
  if (!queued) return sendTasks(tasks);
  const result = await Queue.flush();
  if (result) return result;
  // Nothing was left to send. Either a retry that was already running has just sent these tasks, or
  // the backend refused every one of them before and none has changed since.
  const { SYNCED } = globalThis.TaskHubQueue.STATUS;
  const items = await Queue.items();
  if (items.some((i) => i.rejected) && !items.some((i) => i.status === SYNCED)) throw new Api.ApiError(Api.CODES.HTTP);
  return { syncedCount: 0 };
}

// Sends what is left in the offline queue, without a Moodle page (the alarm, signing in, or Chrome starting), and
// saves how it went. Never throws.
async function retryQueue() {
  try {
    if (!(await Consent.given())) return;
    if (!(await claimQueue())) return;
    let update = null;
    try {
      if (await Queue.flush()) update = { syncStatus: "CONNECTED", lastSyncTime: new Date().toISOString() };
    } catch (error) {
      Log.warn("[TaskHub] Could not send the offline queue:", error.code || error.name, error.message);
      update = { syncStatus: error.status || "ERROR" };
    }
    if (!update || syncsRunning > 0) return; // a running sync saves its own status
    const { syncStatus } = await chrome.storage.local.get(["syncStatus"]);
    if (SESSION_STATUSES.has(syncStatus)) {
      // The student still has to log in to Moodle: keep saying so.
      if (!update.lastSyncTime) return;
      delete update.syncStatus;
    }
    await chrome.storage.local.set(update);
    if (update.syncStatus) await showBadge(update.syncStatus);
  } catch (error) {
    Log.error("[TaskHub] Could not retry the offline queue:", error);
  }
}

// Moodle answered for this student, so a problem it reported earlier is over (US 2.4.2).
async function sessionConfirmed(tabUrl) {
  try {
    await applySessionState(await Session.readSessionState(chrome, tabUrl || MOODLE_URL), { kind: "sync" });
  } catch (error) {
    Log.error("[TaskHub] Could not read the Moodle session cookie:", error);
  }
}

// Trigger immediate DOM scrape on active Moodle tab (US 2.1.3)
async function triggerManualSync() {
  if (!(await Consent.given())) throw new Error(NO_CONSENT_MESSAGE);
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // The host, not the whole address: Microsoft's sign-in page has Moodle's address inside its own.
  if (!activeTab || !Sites.isMoodleUrl(activeTab.url)) {
    // Perhaps because Moodle sent the student to sign in (AB#595): then say that instead. The popup
    // shows the status and the login link.
    await refreshSessionState("popup");
    const { syncStatus, moodleSession } = await chrome.storage.local.get(["syncStatus", "moodleSession"]);
    if (SESSION_STATUSES.has(syncStatus)) {
      return { syncedCount: 0, sessionProblem: { state: syncStatus, reason: (moodleSession && moodleSession.reason) || "NO_COOKIE" } };
    }
    throw new Error("Please navigate to a Moodle page first.");
  }

  return syncTab(activeTab);
}

// Reads the tasks on a Moodle tab and sends them (Sync Now in the popup, and the dashboard's
// "Sync from Moodle", US 2.2.5). A sync that is already running is an error with code "BUSY".
async function syncTab(activeTab) {
  // Sync Now skips the 15-minute wait, but never runs next to another sync (US 2.2.3).
  await recoverStaleSyncing();
  const slot = await Scheduler.requestSlot({ manual: true });
  if (!slot.granted) {
    throw Object.assign(new Error("A sync is already running. Try again in a moment."), { code: "BUSY" });
  }

  return new Promise((resolve, reject) => {
    const askLater = (triesLeft) => setTimeout(() => askPage(false, triesLeft), PAGE_READY_WAIT_MS);
    const askPage = (canInject, triesLeft = 0) => chrome.tabs.sendMessage(
      activeTab.id,
      { type: MSG.FORCE_SCRAPE },
      async (response) => {
        if (chrome.runtime.lastError) {
          // Perhaps content.js is not on this page yet (US 2.2.2): add it and ask once more.
          if (canInject) {
            const result = await injectContentScripts({ tabId: activeTab.id, url: activeTab.url });
            if (result === Sites.RESULT.INJECTED) return askPage(false);
            // Another call is adding it right now (the page has just loaded): wait for it to be ready.
            if (result === Sites.RESULT.PRESENT) return askLater(PAGE_READY_TRIES);
          } else if (triesLeft > 1) {
            return askLater(triesLeft - 1);
          }
          await Scheduler.finish(slot.token);
          return reject(new Error("Could not connect to Moodle page. Refresh the page and try again."));
        }
        if (response && typeof response.error === "string") {
          // content.js caught an error while reading the page: show it instead of "no tasks".
          await Scheduler.finish(slot.token);
          return reject(new Error(`Could not read the Moodle page: ${response.error}`));
        }
        if (response && Array.isArray(response.tasks)) {
          // The page or Moodle said the student is not logged in (US 2.4.2). Checked like a message.
          const problem = response.sessionProblem !== undefined && !checkSessionProblem(response.sessionProblem)
            ? response.sessionProblem
            : null;
          if (response.scrapeDiagnostics !== undefined && !checkScrapeDiagnostics(response.scrapeDiagnostics)) {
            recordScrapeDiagnostics(response.scrapeDiagnostics, activeTab.url, response.tasks);
          }
          try {
            const syncRes = await handleScrapedData(response.tasks, activeTab.url, true, slot.token, problem);
            resolve(syncRes);
          } catch (err) {
            reject(err);
          }
        } else {
          await Scheduler.finish(slot.token);
          reject(new Error("No tasks found on current Moodle view."));
        }
      }
    );
    askPage(true);
  });
}

// "Sync from Moodle" on the dashboard (User Story 2.2.5, AB#634). The dashboard is not a Moodle
// page, so the tasks are read from an open Moodle tab; with none open, Moodle is opened in a tab in
// the background, read and closed again. Answers one of (messages.js, DashboardSyncResult):
//   SYNCED         with syncedCount (tasks read), created (new ones) and updated (changed on Moodle)
//   NOT_SIGNED_IN  the extension is not signed in to Task Hub (US 2.4.5): nothing is read
//   MOODLE_LOGIN   the student is not logged in to Moodle (US 2.4.2)
//   BUSY           another sync is running (US 2.2.3)
// Other problems are thrown, with the same messages as Sync Now.
async function syncFromDashboard() {
  // Not agreed yet (AB#666): the dashboard sends the student to the extension, as when not signed in.
  if (!(await Consent.given())) return { status: "NOT_SIGNED_IN" };
  // Checked first, so Moodle is not opened for nothing. A token pasted before US 2.4.5 still counts.
  const { signedIn } = await Auth.state();
  if (!signedIn && (await Secrets.getSecret(TOKEN)) === null) return { status: "NOT_SIGNED_IN" };

  const open = await chrome.tabs.query({ url: Sites.MATCH_PATTERNS });
  let tab = open.find((t) => !t.discarded && Sites.isMoodleUrl(t.url));
  let opened = null;
  if (!tab) {
    opened = await openMoodleInBackground();
    tab = opened;
  }
  try {
    // Moodle sent the new tab to sign in (Microsoft's page, AB#595): not logged in.
    if (!Sites.isMoodleUrl(tab.url)) {
      await refreshSessionState("sso");
      return { status: "MOODLE_LOGIN" };
    }
    const result = await syncTab(tab);
    if (result && result.sessionProblem) return { status: "MOODLE_LOGIN" };
    if (result && result.skipped) return { status: "BUSY" };
    // From the backend's answer (SyncResponse): how many tasks it received, and of them how many were new
    // and how many had changed on Moodle, so the dashboard can say what changed. No tasks: all 0.
    const count = (key) => Number(result && result[key]) || 0;
    return { status: "SYNCED", syncedCount: count("received"), created: count("created"), updated: count("updated") };
  } catch (error) {
    if (error && error.code === "BUSY") return { status: "BUSY" };
    const { syncStatus } = await chrome.storage.local.get(["syncStatus"]);
    if (SESSION_STATUSES.has(syncStatus)) return { status: "MOODLE_LOGIN" };
    throw error;
  } finally {
    if (opened) chrome.tabs.remove(opened.id).catch(() => {});
  }
}

// Opens Moodle's dashboard in a tab in the background (not the active one) and waits until it has
// loaded. Returns the tab, with the address it ended at (perhaps Microsoft's sign-in page).
async function openMoodleInBackground() {
  const created = await chrome.tabs.create({ url: `${MOODLE_URL}my/`, active: false });
  try {
    return await waitForTabLoad(created.id, MOODLE_TAB_TIMEOUT_MS);
  } catch (error) {
    chrome.tabs.remove(created.id).catch(() => {});
    throw error;
  }
}

function waitForTabLoad(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      fn(value);
    };
    const onUpdated = (id, info, tab) => {
      if (id === tabId && info.status === "complete") done(resolve, tab);
    };
    const timer = setTimeout(() => done(reject, new Error("Moodle took too long to open. Try again in a moment.")), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    // It may have finished loading before the listener was added.
    chrome.tabs.get(tabId).then((tab) => {
      if (tab && tab.status === "complete") done(resolve, tab);
    }, () => {});
  });
}

// What reading the page found (US 2.3.4, AB#481): kept as lastScrapeDiagnostics, for debugging
// a Moodle theme or version whose markup we don't know yet. When every selector strategy failed,
// the page was cut short or the scan failed, it is also logged as a warning. Never throws.
// The due dates to check (dateIssues, US 2.3.3) go to dateReview instead: only their number is
// kept here, so their titles are never logged.
const SCRAPE_PROBLEMS = new Set(["NO_MATCH", "TRUNCATED", "ERROR"]);

function recordScrapeDiagnostics(diagnostics, tabUrl, tasks = []) {
  if (!diagnostics) {
    // Tasks from Moodle's calendar service: their dates are exact, so they need no check any more.
    if (Array.isArray(tasks) && tasks.length > 0) {
      updateDateReview([], tasks).catch((error) => Log.error("[TaskHub] Could not save the dates to check:", error && error.message));
    }
    return;
  }
  try {
    let page = null;
    try {
      page = tabUrl ? new URL(tabUrl).pathname : null; // the path only: the query string can hold ids
    } catch {
      page = null;
    }
    const { dateIssues, ...rest } = diagnostics;
    const entry = { ...rest, dateIssues: Array.isArray(dateIssues) ? dateIssues.length : 0, page, at: new Date().toISOString() };
    if (Array.isArray(dateIssues)) {
      updateDateReview(dateIssues, tasks).catch((error) => Log.error("[TaskHub] Could not save the dates to check:", error && error.message));
    }
    if (SCRAPE_PROBLEMS.has(diagnostics.status)) {
      Log.warn("[TaskHub] Could not read the Moodle page with any known selector:", entry);
    }
    const saved = chrome.storage.local.set({ lastScrapeDiagnostics: entry });
    if (saved && saved.catch) saved.catch(() => {});
  } catch (error) {
    Log.error("[TaskHub] Could not record the scrape diagnostics:", error);
  }
}

// The due dates the student should check on Moodle (US 2.3.3, AB#480), for the popup: dates read
// with a guess (AMBIGUOUS: a missing year or time, month/day order, a clock change) and dates we
// could not read at all (UNPARSEABLE: that task was not synced). Kept only in chrome.storage.local.
//
// One scan sees only its own page (the dashboard, or one assignment), so the list is merged: a
// task this scan read again, cleanly or not, replaces its old entry, and the others are kept.
const DATE_REVIEW_MAX = 50;

async function updateDateReview(issues, tasks) {
  const { dateReview } = await chrome.storage.local.get(["dateReview"]);
  const at = new Date().toISOString();
  const seenNow = new Set(
    [...(Array.isArray(tasks) ? tasks : []).map((t) => t && t.moodle_id), ...issues.map((i) => i.moodleId)].filter(Boolean),
  );
  const earlier = (dateReview && Array.isArray(dateReview.items) ? dateReview.items : [])
    .filter((item) => item.moodleId && !seenNow.has(item.moodleId));
  const items = [...issues.map((issue) => ({ ...issue, at })), ...earlier].slice(0, DATE_REVIEW_MAX);
  const before = dateReview && Array.isArray(dateReview.items) ? dateReview.items.length : 0;
  if (items.length === 0 && before === 0) return; // nothing to check, before or now: no write
  await chrome.storage.local.set({ dateReview: { items, updatedAt: at } });
}

async function updateStatus(status) {
  await chrome.storage.local.set({ syncStatus: status });
}

// Every start of this worker (bug AB#596): a sync the previous worker was sending died with it.
recoverStaleSyncing();
