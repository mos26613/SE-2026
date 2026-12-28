// Message passing between the popup, the background service worker and the content script
// (User Story 2.1.4, AB#473).
//
// Every message is a plain object with a `type` from MSG below. This file is the single
// list of those types and of what each one carries (Task 514), and validate() checks a
// message against it before a handler uses it, so a typo or a malformed payload fails
// loudly instead of being half-handled.
//
// Who sends what:
//   content.js -> background   SYNC_SLOT_REQUEST, SCRAPED_DATA, CHECKED_ASSIGNMENTS_GET, CHECKED_ASSIGNMENTS_SAVE
//   popup.js   -> background   MANUAL_SYNC_TRIGGER, CHECK_SESSION, GIVE_CONSENT
//   popup_signin.js -> background   SIGN_IN, SIGN_OUT, GET_SIGN_IN_STATE
//   background -> content.js   FORCE_SCRAPE
//   background -> popup.js     AUTH_STATE_CHANGED
//   dashboard_bridge.js -> background   DASHBOARD_SYNC (only from the dashboard's own pages, US 2.2.5)
//
// Loaded by background.js (import), by the content script (moodle_sites.js, before content.js)
// and by popup.html (before popup.js). No chrome.* calls here, so tests run it directly.
(function (root) {
  const MSG = Object.freeze({
    SYNC_SLOT_REQUEST: "SYNC_SLOT_REQUEST",
    SCRAPED_DATA: "SCRAPED_DATA",
    MANUAL_SYNC_TRIGGER: "MANUAL_SYNC_TRIGGER",
    CHECK_SESSION: "CHECK_SESSION",
    FORCE_SCRAPE: "FORCE_SCRAPE",
    SIGN_IN: "SIGN_IN",
    SIGN_OUT: "SIGN_OUT",
    GET_SIGN_IN_STATE: "GET_SIGN_IN_STATE",
    AUTH_STATE_CHANGED: "AUTH_STATE_CHANGED",
    CHECKED_ASSIGNMENTS_GET: "CHECKED_ASSIGNMENTS_GET",
    CHECKED_ASSIGNMENTS_SAVE: "CHECKED_ASSIGNMENTS_SAVE",
    DASHBOARD_SYNC: "DASHBOARD_SYNC",
    GIVE_CONSENT: "GIVE_CONSENT",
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
   *   layout?: string, dateIssues?: DateIssue[] }} ScrapeDiagnostics
   *   What reading the page found (US 2.3.4): which selector strategy matched each element, and
   *   which key elements no strategy found. Sent only when the tasks come from the page itself.
   * @typedef {{ status: "AMBIGUOUS"|"UNPARSEABLE", reasons: string[], moodleId?: string|null,
   *   url?: string|null, title?: string, raw?: string, iso?: string|null }} DateIssue
   *   A due date read with a guess (sent with it) or not read at all (not sent) (US 2.3.3).
   *   Stays in the extension: the background keeps it as dateReview for the popup.
   * @typedef {{ state: "LOGGED_OUT"|"SESSION_EXPIRED", reason: string }} SessionProblem
   *   Built by moodle.js (sessionProblemFromPage / sessionProblemFromResponse / ...FromErrorCode).
   *
   * @typedef {{ type: "MANUAL_SYNC_TRIGGER" }} ManualSyncTrigger
   *   Answer: {@link Result}.
   *
   * @typedef {{ type: "CHECK_SESSION", domain: string }} CheckSession
   *   domain: the Moodle URL to check. Moodle itself is asked (AB#595). Answer: { isValid: boolean }.
   *
   * @typedef {{ type: "SIGN_IN", email: string, password: string }} SignIn
   * @typedef {{ type: "SIGN_OUT" }} SignOut
   * @typedef {{ type: "GET_SIGN_IN_STATE" }} GetSignInState
   *   The Task Hub login (US 2.4.5). Only from the popup, never from a page.
   *   Answer: {@link Result} with data { signedIn: boolean, email: string|null }.
   *
   * @typedef {{ type: "GIVE_CONSENT" }} GiveConsent
   *   The student agreed to the notice in the popup (AB#666, consent.js). Only from the popup.
   *   Answer: {@link Result}.
   *
   * @typedef {{ type: "FORCE_SCRAPE" }} ForceScrape
   *   Answer: { tasks: object[], source: string, sessionProblem?: SessionProblem,
   *   scrapeDiagnostics?: ScrapeDiagnostics } or { error: string }.
   *
   * @typedef {{ type: "AUTH_STATE_CHANGED", state: { state: string, active: boolean } }} AuthStateChanged
   *   No answer.
   *
   * @typedef {{ type: "CHECKED_ASSIGNMENTS_GET" }} CheckedAssignmentsGet
   *   The assignment pages read in the last 24 hours (bug AB#598, assignment_checks.js).
   *   Answer: {@link Result} with data { ids: string[] }.
   * @typedef {{ type: "CHECKED_ASSIGNMENTS_SAVE", ids: string[] }} CheckedAssignmentsSave
   *   Remember these moodle_ids as read now. At most MAX_CHECKED_IDS. Answer: {@link Result}.
   *
   * @typedef {{ type: "DASHBOARD_SYNC" }} DashboardSync
   *   "Sync from Moodle" on the dashboard (US 2.2.5, AB#634), through dashboard_bridge.js. Accepted
   *   only from the dashboard's own pages. Answer: {@link Result} with data {@link DashboardSyncResult}.
   * @typedef {{ status: "SYNCED"|"NOT_SIGNED_IN"|"MOODLE_LOGIN"|"BUSY", syncedCount?: number, created?: number,
   *   updated?: number }} DashboardSyncResult
   *   SYNCED: syncedCount tasks were read from Moodle; created of them are new, updated changed on Moodle.
   *
   * @typedef {{ success: boolean, data?: any, error?: string }} Result
   */

  const isString = (v) => typeof v === "string";
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  const SESSION_PROBLEM_STATES = ["LOGGED_OUT", "SESSION_EXPIRED"];

  // What dom_scraper.js found when it read the page (US 2.3.4). See scrapeDomWithDiagnostics there.
  const SCRAPE_STATUSES = ["OK", "EMPTY", "NO_MATCH", "TRUNCATED", "ERROR"];
  // A due date that needs the student's eye (US 2.3.3, date_parser.js), and how many one scan keeps.
  const DATE_ISSUE_STATUSES = ["AMBIGUOUS", "UNPARSEABLE"];
  const MAX_DATE_ISSUES = 50;
  const isOptionalString = (v) => v === undefined || v === null || isString(v);
  const MAX_CHECKED_IDS = 100;

  function checkDateIssue(issue) {
    if (!isObject(issue)) return "must be an object";
    if (!DATE_ISSUE_STATUSES.includes(issue.status)) return `status must be one of ${DATE_ISSUE_STATUSES.join(", ")}`;
    if (!Array.isArray(issue.reasons) || !issue.reasons.every(isString)) return "reasons must be a list of strings";
    for (const key of ["moodleId", "url", "title", "raw", "iso"]) {
      if (!isOptionalString(issue[key])) return `${key} must be a string`;
    }
    return null;
  }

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
    if (d.dateIssues !== undefined) {
      if (!Array.isArray(d.dateIssues)) return "scrapeDiagnostics.dateIssues must be a list";
      if (d.dateIssues.length > MAX_DATE_ISSUES) return `scrapeDiagnostics.dateIssues can hold at most ${MAX_DATE_ISSUES} dates`;
      for (const issue of d.dateIssues) {
        const problem = checkDateIssue(issue);
        if (problem) return `every scrapeDiagnostics.dateIssues item: ${problem}`;
      }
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
    [MSG.SIGN_OUT]: () => null,
    [MSG.GET_SIGN_IN_STATE]: () => null,
    [MSG.GIVE_CONSENT]: () => null,
    [MSG.SIGN_IN]: (m) => {
      if (!isString(m.email) || !m.email) return "email must be a non-empty string";
      return isString(m.password) && m.password ? null : "password must be a non-empty string";
    },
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
    [MSG.CHECKED_ASSIGNMENTS_GET]: () => null,
    [MSG.DASHBOARD_SYNC]: () => null,
    [MSG.CHECKED_ASSIGNMENTS_SAVE]: (m) => {
      if (!Array.isArray(m.ids) || !m.ids.every((id) => isString(id) && /^\d{1,12}$/.test(id))) {
        return "ids must be a list of Moodle ids";
      }
      return m.ids.length <= MAX_CHECKED_IDS ? null : `ids can hold at most ${MAX_CHECKED_IDS} ids`;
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

  const api = { MSG, MAX_CHECKED_IDS, SCRAPE_STATUSES, DATE_ISSUE_STATUSES, MAX_DATE_ISSUES, validate, isKnownType, describeSendError, checkSessionProblem, checkScrapeDiagnostics };
  root.TaskHubMessages = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
