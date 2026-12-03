import "./session.js"; // Moodle session cookie detection (US 2.4.1); sets globalThis.TaskHubSession
import "./sync_scheduler.js"; // throttle + in-progress lock (US 2.2.3); sets globalThis.TaskHubScheduler
import "./messages.js"; // message types and their validation (US 2.1.4); sets globalThis.TaskHubMessages

// Service worker lifecycle (US 2.2.1, AB#474). Chrome stops this worker when it is idle and
// starts it again for the next event, so:
//   - every listener is registered here, at the top level, on every start (Task 518);
//   - nothing lives in module variables between events: the sync status, the token, the
//     Moodle login and the sync lock are all in chrome.storage.local (Task 519);
//   - every handler catches its own errors, so a failed event never kills the worker (Task 520).

// Configuration constants - update API_BASE_URL for production deployment
const API_BASE_URL = "http://localhost:8000/api";
// The Moodle site whose login cookie we watch (same host as host_permissions in manifest.json).
const MOODLE_URL = "https://moodle.jct.ac.il/";
const MOODLE_HOST = new URL(MOODLE_URL).hostname;
const Session = globalThis.TaskHubSession;
const { MSG, validate } = globalThis.TaskHubMessages;
// The only place that decides whether a sync may start: at most one passive sync per
// 15 minutes, and never two at once (US 2.2.3, see sync_scheduler.js).
const Scheduler = globalThis.TaskHubScheduler.createScheduler({ storage: chrome.storage.local });

// The state a fresh install starts with.
const DEFAULT_STATE = {
  syncStatus: "NOT_SYNCED",
  lastSyncTime: null,
  syncLock: null,
  jwtToken: null,
};

// onInstalled also fires when the extension or Chrome is updated. Only a first install starts
// from the defaults; an update keeps the student's token and last sync, and only fills in
// keys that are missing (for example ones added by the new version).
chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    await initializeState(details && details.reason);
  } catch (error) {
    console.error("[TaskHub] Could not initialize the extension state:", error);
  }
  await refreshSessionState();
});

async function initializeState(reason) {
  if (reason === "install") {
    await chrome.storage.local.set(DEFAULT_STATE);
    return;
  }
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STATE));
  const missing = Object.fromEntries(Object.entries(DEFAULT_STATE).filter(([key]) => !(key in stored)));
  if (Object.keys(missing).length > 0) await chrome.storage.local.set(missing);
}

// Read the Moodle login again when Chrome starts, in case the cookie changed while it was closed.
chrome.runtime.onStartup.addListener(refreshSessionState);

// Fire an authentication state update whenever the MoodleSession cookie is added or removed (US 2.4.1).
// Registered at the top level, as Manifest V3 service workers require.
chrome.cookies.onChanged.addListener(Session.createCookieListener(chrome, MOODLE_URL, applySessionState));

// A Moodle page finished loading in a tab (top frame only): read the login cookie again, so the
// popup shows the right state even if the worker was asleep when the cookie changed (Task 518).
// The filter means Chrome wakes the worker only for Moodle pages, not for every page.
chrome.webNavigation.onCompleted.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    refreshSessionState();
  },
  { url: [{ hostEquals: MOODLE_HOST }] }
);

// Last line of defence: a promise that nobody awaited is logged instead of failing silently.
globalThis.addEventListener?.("unhandledrejection", (event) => {
  console.error("[TaskHub] Unhandled error in the background worker:", event.reason);
  event.preventDefault();
});

// Listen for messages from content scripts and popup UI (US 2.1.4). Every message is checked
// against messages.js first; a malformed one gets { success: false, error } back.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const problem = validate(message);
  if (problem) {
    console.error("[TaskHub] Rejected message:", problem);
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
    Scheduler.requestSlot({ manual: false })
      .then(sendResponse)
      .catch((err) => sendResponse({ granted: false, reason: "ERROR", error: err.message }));
    return true;
  }

  if (message.type === MSG.SCRAPED_DATA) {
    handleScrapedData(message.payload, sender.tab?.url, message.isManual, message.token)
      .then((res) => sendResponse({ success: true, data: res }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === MSG.MANUAL_SYNC_TRIGGER) {
    triggerManualSync()
      .then((res) => sendResponse({ success: true, data: res }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === MSG.CHECK_SESSION) {
    checkMoodleSession(message.domain)
      .then((isValid) => sendResponse({ isValid }))
      .catch(() => sendResponse({ isValid: false }));
    return true;
  }
});

// Read the Moodle login cookie and store the result (US 2.4.1).
async function refreshSessionState() {
  try {
    await applySessionState(await Session.readSessionState(chrome, MOODLE_URL));
  } catch (error) {
    console.error("[TaskHub] Could not read the Moodle session cookie:", error);
  }
}

// Save the authentication state (`moodleSession`: ACTIVE / MISSING / EXPIRED and the expiry date)
// and tell the rest of the extension. Does nothing when nothing changed, so a cookie that is
// renewed with the same expiry does not cause noise.
async function applySessionState(state) {
  const stored = await chrome.storage.local.get(["moodleSession", "syncStatus"]);
  if (Session.sameSession(stored.moodleSession, state)) return false;

  const update = { moodleSession: state };
  if (!state.active) {
    update.syncStatus = "SESSION_EXPIRED"; // the popup then asks the student to log in to Moodle
  } else if (stored.syncStatus === "SESSION_EXPIRED") {
    update.syncStatus = "NOT_SYNCED"; // logged in again: clear the warning, the next sync works
  }
  await chrome.storage.local.set(update);

  // The popup listens for this. With no popup open there is no receiver, which is fine.
  try {
    const sent = chrome.runtime.sendMessage({ type: MSG.AUTH_STATE_CHANGED, state });
    if (sent && sent.catch) sent.catch(() => {});
  } catch (error) {
    // no receiver
  }
  return true;
}

// Validate active MoodleSession cookie before syncing (US 2.4.1 & 2.4.2)
async function checkMoodleSession(url) {
  try {
    if (!url) return false;
    const state = await Session.readSessionState(chrome, url);
    await applySessionState(state);
    if (!state.active) {
      await updateStatus("SESSION_EXPIRED");
      return false;
    }
    return true;
  } catch (error) {
    console.error("[TaskHub] Cookie check error:", error);
    return false;
  }
}

// Process scraped tasks and send authenticated payload to FastAPI backend (US 2.4.4).
// `token` is the slot the scheduler granted for this sync (US 2.2.3). Whatever happens, the
// sync ends with Scheduler.finish(), which saves the final status and lastSyncTime and frees
// the lock in a single storage write (Task 528).
async function handleScrapedData(tasks, tabUrl, isManual = false, token = null) {
  if (!(await Scheduler.holds(token))) {
    // No slot, or one that expired and was given to another sync: don't send a duplicate.
    console.log("[TaskHub] Sync without a valid slot. Skipping.");
    return { skipped: true, reason: "NO_SLOT" };
  }

  let finalState = {};
  try {
    const isSessionActive = await checkMoodleSession(tabUrl); // sets SESSION_EXPIRED itself
    if (!isSessionActive) {
      throw new Error("Moodle session expired. Please log in to Moodle.");
    }

    if (!tasks || tasks.length === 0) {
      if (isManual) {
        // No upcoming assignments is a normal answer (Scenario 1), not an error: say so
        // instead of silently staying on "not synced".
        finalState = { syncStatus: "NO_TASKS", lastSyncTime: new Date().toISOString() };
        chrome.action.setBadgeText({ text: "" });
      }
      return { syncedCount: 0 };
    }

    await updateStatus("SYNCING");
    const storage = await chrome.storage.local.get(["jwtToken"]);

    try {
      const headers = {
        "Content-Type": "application/json"
      };
      if (storage.jwtToken) {
        headers["Authorization"] = `Bearer ${storage.jwtToken}`;
      }

      const response = await fetch(`${API_BASE_URL}/tasks/sync`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          tasks: tasks
        })
      });

      if (response.status === 401 || response.status === 403) {
        // Our own login (the Task Hub token) expired, not the Moodle session: telling the
        // student to log in to Moodle again would not help.
        const authError = new Error("Your Task Hub login expired. Paste a new token below.");
        authError.status = "AUTH_EXPIRED";
        throw authError;
      }

      if (!response.ok) {
        throw new Error(`Server responded with status ${response.status}`);
      }

      const result = await response.json();
      // Saved by Scheduler.finish() below, together with freeing the lock.
      finalState = { syncStatus: "CONNECTED", lastSyncTime: new Date().toISOString() };

      chrome.action.setBadgeText({ text: "✓" });
      chrome.action.setBadgeBackgroundColor({ color: "#10B981" });

      return result;
    } catch (error) {
      console.error("[TaskHub] Sync failed:", error);
      finalState = { syncStatus: error.status || "ERROR" };
      chrome.action.setBadgeText({ text: "!" });
      chrome.action.setBadgeBackgroundColor({ color: "#EF4444" });
      throw error;
    }
  } finally {
    await Scheduler.finish(token, finalState);
  }
}

// Trigger immediate DOM scrape on active Moodle tab (US 2.1.3)
async function triggerManualSync() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!activeTab || !activeTab.url || !activeTab.url.includes("moodle")) {
    throw new Error("Please navigate to a Moodle page first.");
  }

  // Sync Now skips the 15-minute wait, but never runs next to another sync (US 2.2.3).
  const slot = await Scheduler.requestSlot({ manual: true });
  if (!slot.granted) {
    throw new Error("A sync is already running. Try again in a moment.");
  }

  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(
      activeTab.id,
      { type: MSG.FORCE_SCRAPE },
      async (response) => {
        if (chrome.runtime.lastError) {
          await Scheduler.finish(slot.token);
          return reject(new Error("Could not connect to Moodle page. Refresh the page and try again."));
        }
        if (response && typeof response.error === "string") {
          // content.js caught an error while reading the page: show it instead of "no tasks".
          await Scheduler.finish(slot.token);
          return reject(new Error(`Could not read the Moodle page: ${response.error}`));
        }
        if (response && Array.isArray(response.tasks)) {
          try {
            const syncRes = await handleScrapedData(response.tasks, activeTab.url, true, slot.token);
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
  });
}

async function updateStatus(status) {
  await chrome.storage.local.set({ syncStatus: status });
}
