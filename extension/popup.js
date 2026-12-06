// Popup UI Controller for Smart Student Task Hub Extension (Feature 2.1)
const DASHBOARD_URL = "http://localhost:5173";
// Moodle's login page (US 2.4.2). Same site as MOODLE_URL in background.js and host_permissions.
const MOODLE_LOGIN_URL = "https://moodle.jct.ac.il/login/index.php";
const { MSG, describeSendError } = globalThis.TaskHubMessages; // from messages.js (US 2.1.4)
const { looksLikeJwt } = globalThis.TaskHubApi; // from api.js (US 2.4.4)

// What the popup says when the student is not logged in to Moodle (US 2.4.2): the badge text,
// and the sentence above the login link that explains why syncing stopped.
const SESSION_TEXT = {
  LOGGED_OUT: {
    badge: "מנותק מ-Moodle (Logged Out)",
    alert: "אינך מחובר/ת ל-Moodle, ולכן הסנכרון מושהה.",
  },
  SESSION_EXPIRED: {
    badge: "פג תוקף ההתחברות (Session Expired)",
    alert: "תוקף ההתחברות ל-Moodle פג, ולכן הסנכרון מושהה.",
  },
};

document.addEventListener("DOMContentLoaded", async () => {
  const statusBadge = document.getElementById("statusBadge");
  const statusText = document.getElementById("statusText");
  const lastSyncText = document.getElementById("lastSyncText");
  const syncBtn = document.getElementById("syncBtn");
  const openDashboardBtn = document.getElementById("openDashboardBtn");
  const sessionAlert = document.getElementById("sessionAlert");
  const sessionAlertText = document.getElementById("sessionAlertText");
  const moodleLoginLink = document.getElementById("moodleLoginLink");
  const errorAlert = document.getElementById("errorAlert");
  const jwtInput = document.getElementById("jwtInput");
  const tokenHint = document.getElementById("tokenHint");

  // Load persisted sync state from chrome.storage.local
  async function refreshUI() {
    const data = await chrome.storage.local.get(["syncStatus", "lastSyncTime", "jwtToken"]);
    updateBadgeUI(data.syncStatus || "NOT_SYNCED");

    if (data.lastSyncTime) {
      const date = new Date(data.lastSyncTime);
      lastSyncText.textContent = `סנכרון אחרון: ${date.toLocaleDateString("he-IL")} בשעה ${date.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}`;
    }

    if (data.jwtToken) {
      jwtInput.value = data.jwtToken;
    }
    showTokenHint(data.jwtToken);
  }

  function updateBadgeUI(status) {
    statusBadge.className = "badge";
    sessionAlert.style.display = "none";

    switch (status) {
      case "CONNECTED":
        statusBadge.classList.add("connected");
        statusText.textContent = "Moodle: מסונכרן";
        break;
      case "NO_TASKS":
        statusBadge.classList.add("connected");
        statusText.textContent = "אין מטלות קרובות";
        break;
      case "SYNCING":
        statusBadge.classList.add("syncing");
        statusText.textContent = "מסנכרן...";
        break;
      case "LOGGED_OUT":
      case "SESSION_EXPIRED":
        statusBadge.classList.add("expired");
        statusText.textContent = SESSION_TEXT[status].badge;
        sessionAlertText.textContent = SESSION_TEXT[status].alert;
        sessionAlert.style.display = "block";
        break;
      case "AUTH_EXPIRED":
        statusBadge.classList.add("expired");
        statusText.textContent = "התחברות פגה";
        break;
      case "NO_TOKEN":
        // US 2.4.4: no Task Hub login token yet, so nothing was sent to the server.
        statusBadge.classList.add("expired");
        statusText.textContent = "לא מחובר/ת ל-Task Hub";
        break;
      case "ERROR":
        statusBadge.classList.add("expired");
        statusText.textContent = "שגיאת סנכרון";
        break;
      default:
        statusBadge.classList.add("neutral");
        statusText.textContent = "לא מסונכרן";
    }
  }

  // Trigger manual sync via background worker (US 2.1.3)
  syncBtn.addEventListener("click", () => {
    errorAlert.style.display = "none";
    syncBtn.disabled = true;
    syncBtn.textContent = "מסנכרן נתונים...";
    updateBadgeUI("SYNCING");

    chrome.runtime.sendMessage({ type: MSG.MANUAL_SYNC_TRIGGER }, async (response) => {
      syncBtn.disabled = false;
      syncBtn.textContent = "סנכרן מטלות עכשיו (Sync Now)";

      // The background worker could not be reached at all (e.g. it is restarting).
      const sendError = chrome.runtime.lastError;
      if (sendError) {
        console.error("[TaskHub] Sync Now message failed:", sendError.message);
      }

      if (!sendError && response && response.success) {
        await refreshUI();
      } else {
        errorAlert.textContent = sendError
          ? describeSendError(sendError)
          : response?.error || "אירעה שגיאה בסנכרון מול Moodle.";
        errorAlert.style.display = "block";
        await refreshUI();
      }
    });
  });

  // The background worker fires this when the Moodle login cookie is added or removed (US 2.4.1),
  // so the badge changes while the popup is open.
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === MSG.AUTH_STATE_CHANGED) refreshUI();
  });

  // Open Moodle's login page in a new tab (US 2.4.2). After the student logs in, Moodle sets a
  // new session cookie; background.js sees it and clears the warning.
  moodleLoginLink.href = MOODLE_LOGIN_URL;
  moodleLoginLink.addEventListener("click", (event) => {
    event.preventDefault();
    chrome.tabs.create({ url: MOODLE_LOGIN_URL });
  });

  openDashboardBtn.addEventListener("click", () => {
    chrome.tabs.create({ url: DASHBOARD_URL });
  });

  // Says at once when the pasted text is not a login token (US 2.4.4); it is saved either way, and the
  // background worker refuses to send a malformed one.
  function showTokenHint(token) {
    tokenHint.textContent = token && !looksLikeJwt(token) ? "זה לא נראה כמו טוקן התחברות (JWT). בדוק/בדקי שהעתקת את כולו." : "";
  }

  jwtInput.addEventListener("change", async (e) => {
    const token = e.target.value.trim();
    showTokenHint(token);
    await chrome.storage.local.set({ jwtToken: token });
  });

  await refreshUI();
});
