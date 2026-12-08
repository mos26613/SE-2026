// Popup UI Controller for Smart Student Task Hub Extension (Feature 2.1)
const DASHBOARD_URL = "http://localhost:5173";
// Moodle's login page (US 2.4.2). Same site as MOODLE_URL in background.js and host_permissions.
const MOODLE_LOGIN_URL = "https://moodle.jct.ac.il/login/index.php";
const { MSG, describeSendError } = globalThis.TaskHubMessages; // from messages.js (US 2.1.4)
const { looksLikeJwt } = globalThis.TaskHubApi; // from api.js (US 2.4.4)
const { Log } = globalThis.TaskHubRedact; // from redact.js: log lines without secrets (US 2.4.3)
// The login token is saved encrypted (US 2.4.3, secure_storage.js) and never shown again.
const Secrets = globalThis.TaskHubSecureStorage.createSecureStorage({ storage: chrome.storage.local });
const TOKEN = "jwtToken";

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

// Why a due date needs checking (US 2.3.3): the reasons date_parser.js gives.
const DATE_REASON_TEXT = {
  MISSING_YEAR: "השנה לא הופיעה בתאריך",
  MISSING_TIME: "השעה לא הופיעה (נקבע 23:59)",
  MONTH_DAY_ORDER: "לא ברור מה היום ומה החודש",
  DST_GAP: "השעה נופלת במעבר לשעון קיץ",
  DST_OVERLAP: "השעה נופלת במעבר לשעון חורף",
};
// The token field (US 2.4.3): it shows only whether a token is saved, never the token.
const EMPTY_TOKEN_PLACEHOLDER = "הדבק טוקן אימות...";
const SAVED_TOKEN_PLACEHOLDER = "טוקן שמור (מוצפן). הדבק/י טוקן חדש כדי להחליף.";
const UNREADABLE_TEXT = "לא הצלחנו לקרוא את התאריך, והמטלה לא סונכרנה";
const MAX_REVIEW_SHOWN = 5;

// "מועד הגשה אחד דורש בדיקה ב-Moodle" / "3 מועדי הגשה דורשים בדיקה ב-Moodle"
function dateReviewHeading(count) {
  return count === 1 ? "מועד הגשה אחד דורש בדיקה ב-Moodle" : `${count} מועדי הגשה דורשים בדיקה ב-Moodle`;
}

function dateReviewWhy(item) {
  if (item.status === "UNPARSEABLE") return UNREADABLE_TEXT;
  return (item.reasons || []).map((r) => DATE_REASON_TEXT[r]).filter(Boolean).join("; ") || "התאריך נקרא בניחוש";
}

// Only Moodle pages open from the list: http(s) links, nothing else.
function isWebLink(url) {
  try {
    return ["https:", "http:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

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
  const dateReview = document.getElementById("dateReview");
  const dateReviewText = document.getElementById("dateReviewText");
  const dateReviewList = document.getElementById("dateReviewList");

  // The due dates to check (US 2.3.3, saved by background.js as dateReview). Page text, so it is
  // only ever set as textContent.
  function showDateReview(review) {
    const items = review && Array.isArray(review.items) ? review.items : [];
    dateReviewList.replaceChildren();
    if (items.length === 0) {
      dateReview.style.display = "none";
      return;
    }
    dateReviewText.textContent = dateReviewHeading(items.length);
    for (const item of items.slice(0, MAX_REVIEW_SHOWN)) {
      const li = document.createElement("li");
      const name = item.title || item.raw || "מטלה";
      if (isWebLink(item.url)) {
        const link = document.createElement("a");
        link.href = item.url;
        link.textContent = name;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          chrome.tabs.create({ url: item.url });
        });
        li.append(link);
      } else {
        li.append(document.createTextNode(name));
      }
      const why = document.createElement("span");
      why.className = "why";
      why.textContent = dateReviewWhy(item);
      li.append(why);
      dateReviewList.append(li);
    }
    if (items.length > MAX_REVIEW_SHOWN) {
      const more = document.createElement("li");
      more.textContent = `ועוד ${items.length - MAX_REVIEW_SHOWN}`;
      dateReviewList.append(more);
    }
    dateReview.style.display = "block";
  }

  // Load persisted sync state from chrome.storage.local
  async function refreshUI() {
    const data = await chrome.storage.local.get(["syncStatus", "lastSyncTime", "dateReview"]);
    updateBadgeUI(data.syncStatus || "NOT_SYNCED");
    showDateReview(data.dateReview);

    if (data.lastSyncTime) {
      const date = new Date(data.lastSyncTime);
      lastSyncText.textContent = `סנכרון אחרון: ${date.toLocaleDateString("he-IL")} בשעה ${date.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}`;
    }

    await showSavedToken();
  }

  // The saved token is never put back in the field (US 2.4.3): the popup only says whether there is one.
  async function showSavedToken() {
    let saved = null;
    try {
      saved = await Secrets.getSecret(TOKEN); // only to say whether it looks right; never displayed
    } catch (error) {
      Log.error("[TaskHub] Could not read the saved login token:", error);
    }
    jwtInput.value = "";
    jwtInput.placeholder = saved ? SAVED_TOKEN_PLACEHOLDER : EMPTY_TOKEN_PLACEHOLDER;
    showTokenHint(saved);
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
        Log.error("[TaskHub] Sync Now message failed:", sendError.message);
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

  // Saved encrypted (US 2.4.3). An empty field leaves the saved token as it is; the field is
  // cleared after saving, so the token is not left on screen.
  jwtInput.addEventListener("change", async (e) => {
    const token = e.target.value.trim();
    if (!token) return;
    try {
      await Secrets.setSecret(TOKEN, token);
    } catch (error) {
      Log.error("[TaskHub] Could not save the login token:", error);
      tokenHint.textContent = "לא הצלחנו לשמור את הטוקן. נסה/י שוב.";
      return;
    }
    jwtInput.value = "";
    jwtInput.placeholder = SAVED_TOKEN_PLACEHOLDER;
    showTokenHint(token);
  });

  await refreshUI();

  // Ask Moodle whether the login still works (bug AB#595): the saved status may be old. If it changed,
  // the background fires AUTH_STATE_CHANGED and the badge above is refreshed.
  chrome.runtime.sendMessage({ type: MSG.CHECK_SESSION, domain: MOODLE_LOGIN_URL }, () => void chrome.runtime.lastError);
});
