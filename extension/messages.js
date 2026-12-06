// Message passing between the popup, the background service worker and the content script
// (User Story 2.1.4, AB#473).
//
// Every message is a plain object with a `type` from MSG below. This file is the single
// list of those types and of what each one carries (Task 514), and validate() checks a
// message against it before a handler uses it, so a typo or a malformed payload fails
// loudly instead of being half-handled.
//
// Who sends what:
//   content.js -> background   SYNC_SLOT_REQUEST, SCRAPED_DATA
//   popup.js   -> background   MANUAL_SYNC_TRIGGER
//   (any)      -> background   CHECK_SESSION
//   background -> content.js   FORCE_SCRAPE
//   background -> popup.js     AUTH_STATE_CHANGED
//
// Loaded by background.js (import), by the content script (manifest.json, before content.js)
// and by popup.html (before popup.js). No chrome.* calls here, so tests run it directly.
(function (root) {
  const MSG = Object.freeze({
    SYNC_SLOT_REQUEST: "SYNC_SLOT_REQUEST",
    SCRAPED_DATA: "SCRAPED_DATA",
    MANUAL_SYNC_TRIGGER: "MANUAL_SYNC_TRIGGER",
    CHECK_SESSION: "CHECK_SESSION",
    FORCE_SCRAPE: "FORCE_SCRAPE",
    AUTH_STATE_CHANGED: "AUTH_STATE_CHANGED",
  });

  /**
   * @typedef {{ type: "SYNC_SLOT_REQUEST" }} SyncSlotRequest
   *   Answer: {@link SyncSlot}.
   * @typedef {{ granted: boolean, token?: string, reason?: string, error?: string }} SyncSlot
   *
   * @typedef {{ type: "SCRAPED_DATA", payload: object[], isManual?: boolean, token: string|null,
   *   sessionProblem?: SessionProblem, scrapeDiagnostics?: ScrapeDiagnostics }} ScrapedData
   *   payload: the tasks in the backend's format. token: the slot granted for this sync.
   *   sessionProblem: the page or Moodle said the student is not logged in (US 2.4.2).
   *   Answer: {@link Result}.
   *
   * @typedef {{ status: "OK"|"EMPTY"|"NO_MATCH"|"TRUNCATED"|"ERROR", matched?: object, missing?: string[],
   *   nodesScanned?: number, nodeErrors?: number, elapsedMs?: number, theme?: string|null,
   *   layout?: string }} ScrapeDiagnostics
   *   What reading the page found (US 2.3.4): which selector strategy matched each element, and
   *   which key elements no strategy found. Sent only when the tasks come from the page itself.
   * @typedef {{ state: "LOGGED_OUT"|"SESSION_EXPIRED", reason: string }} SessionProblem
   *   Built by moodle.js (sessionProblemFromPage / sessionProblemFromResponse / ...FromErrorCode).
   *
   * @typedef {{ type: "MANUAL_SYNC_TRIGGER" }} ManualSyncTrigger
   *   Answer: {@link Result}.
   *
   * @typedef {{ type: "CHECK_SESSION", domain: string }} CheckSession
   *   domain: the Moodle URL to check. Answer: { isValid: boolean }.
   *
   * @typedef {{ type: "FORCE_SCRAPE" }} ForceScrape
   *   Answer: { tasks: object[], source: string, sessionProblem?: SessionProblem,
   *   scrapeDiagnostics?: ScrapeDiagnostics } or { error: string }.
   *
   * @typedef {{ type: "AUTH_STATE_CHANGED", state: { state: string, active: boolean } }} AuthStateChanged
   *   No answer.
   *
   * @typedef {{ success: boolean, data?: any, error?: string }} Result
   */

  const isString = (v) => typeof v === "string";
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  const SESSION_PROBLEM_STATES = ["LOGGED_OUT", "SESSION_EXPIRED"];

  // What dom_scraper.js found when it read the page (US 2.3.4). See scrapeDomWithDiagnostics there.
  const SCRAPE_STATUSES = ["OK", "EMPTY", "NO_MATCH", "TRUNCATED", "ERROR"];

  function checkScrapeDiagnostics(d) {
    if (!isObject(d)) return "scrapeDiagnostics must be an object";
    if (!SCRAPE_STATUSES.includes(d.status)) return `scrapeDiagnostics.status must be one of ${SCRAPE_STATUSES.join(", ")}`;
    if (d.matched !== undefined && !isObject(d.matched)) return "scrapeDiagnostics.matched must be an object";
    if (d.missing !== undefined && (!Array.isArray(d.missing) || !d.missing.every(isString))) {
      return "scrapeDiagnostics.missing must be a list of strings";
    }
    for (const key of ["nodesScanned", "nodeErrors", "elapsedMs"]) {
      if (d[key] !== undefined && !(Number.isFinite(d[key]) && d[key] >= 0)) return `scrapeDiagnostics.${key} must be a number >= 0`;
    }
    return null;
  }

  function checkSessionProblem(p) {
    if (!isObject(p)) return "sessionProblem must be an object";
    if (!SESSION_PROBLEM_STATES.includes(p.state)) return "sessionProblem.state must be LOGGED_OUT or SESSION_EXPIRED";
    if (!isString(p.reason) || !p.reason) return "sessionProblem.reason must be a non-empty string";
    return null;
  }

  // For each type: a check of its fields that returns an error text, or null when it's fine.
  const CHECKS = {
    [MSG.SYNC_SLOT_REQUEST]: () => null,
    [MSG.MANUAL_SYNC_TRIGGER]: () => null,
    [MSG.FORCE_SCRAPE]: () => null,
    [MSG.SCRAPED_DATA]: (m) => {
      if (!Array.isArray(m.payload)) return "payload must be an array of tasks";
      if (m.payload.some((t) => !isObject(t))) return "every task in payload must be an object";
      if (m.isManual !== undefined && typeof m.isManual !== "boolean") return "isManual must be a boolean";
      if (m.token !== null && m.token !== undefined && !isString(m.token)) return "token must be a string";
      if (m.sessionProblem !== undefined) {
        const problem = checkSessionProblem(m.sessionProblem);
        if (problem) return problem;
      }
      if (m.scrapeDiagnostics !== undefined) return checkScrapeDiagnostics(m.scrapeDiagnostics);
      return null;
    },
    [MSG.CHECK_SESSION]: (m) => (isString(m.domain) && m.domain ? null : "domain must be a non-empty string"),
    [MSG.AUTH_STATE_CHANGED]: (m) => (isObject(m.state) ? null : "state must be an object"),
  };

  const isKnownType = (type) => Object.prototype.hasOwnProperty.call(CHECKS, type);

  // null when the message is well formed, otherwise a short explanation.
  function validate(message) {
    if (!isObject(message)) return "message must be an object";
    if (!isString(message.type)) return "message.type must be a string";
    // hasOwnProperty, so a type such as "toString" is not mistaken for a known one.
    if (!isKnownType(message.type)) return `unknown message type: ${message.type}`;
    return CHECKS[message.type](message);
  }

  // The text to show for a failed chrome.runtime / chrome.tabs sendMessage call. Chrome reports
  // a missing receiver (worker restarting, page not refreshed after an update) this way.
  function describeSendError(error) {
    const text = (error && error.message) || String(error || "");
    if (/Receiving end does not exist|Could not establish connection/i.test(text)) {
      return "The extension is restarting. Try again in a moment.";
    }
    if (/Extension context invalidated/i.test(text)) {
      return "The extension was updated. Refresh the page and try again.";
    }
    return text || "Unknown messaging error";
  }

  const api = { MSG, SCRAPE_STATUSES, validate, isKnownType, describeSendError, checkSessionProblem, checkScrapeDiagnostics };
  root.TaskHubMessages = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
