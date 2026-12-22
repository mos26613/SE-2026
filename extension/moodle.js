// Moodle data extraction helpers (User Story 2.3.1, AB#478).
//
// Loaded as a content script before content.js (see moodle_sites.js), and by the tests
// in extension/tests/ through Node's require(). No DOM or chrome.* APIs in here, so it
// can be tested without a browser.
//
// Main source: Moodle's own calendar web service, core_calendar_get_action_events_by_timesort.
// It is the same read-only request Moodle's Timeline block makes, sent from the Moodle tab
// with the student's existing session, so it works on any Moodle page and theme and gives
// the exact due time, course and link. The DOM scraper in content.js is only a fallback.
(function (root) {
  // Activity types that have real deadlines. Zoom lessons, attendance etc. are left out.
  const DEADLINE_MODULES = new Set(["assign", "quiz", "workshop", "lesson", "forum", "h5pactivity", "scorm", "data", "choice", "feedback"]);
  const LOOKBACK_DAYS = 30; // also sync recently overdue tasks
  const PAGE_SIZE = 50;
  const MAX_PAGES = 4;
  // A request to Moodle (sending it and reading the answer) that takes longer is stopped (bug AB#596),
  // like the backend calls in api.js. Otherwise a slow or stuck network keeps the sync, and the sync
  // lock, waiting for minutes. content.js then reads the page instead.
  const REQUEST_TIMEOUT_MS = 15000;

  // Zero-width characters and bidi controls Hebrew Moodle pages are full of.
  const INVISIBLE_CHARS = /[​-‏‪-‮⁠-⁩﻿]/g;

  function cleanText(str) {
    if (!str) return "";
    return String(str).replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ").trim();
  }

  function stripHtml(html) {
    if (!html) return "";
    const text = String(html)
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'");
    return cleanText(text);
  }

  // "יש להגיש את 'הגשת תרגיל 1'" -> "הגשת תרגיל 1"; "Assignment 1 is due" -> "Assignment 1"
  function cleanEventTitle(name) {
    let title = cleanText(name);
    const hebrew = title.match(/^(?:יש להגיש את|יש להשלים את|נסגר|נפתח)\s*['"׳״](.+)['"׳״]$/);
    if (hebrew) return cleanText(hebrew[1]);
    const english = title.match(/^(.+?)\s+(?:is due|closes|should be completed)$/i);
    if (english) return cleanText(english[1]);
    return title;
  }

  // Moodle activity (course module) id from mod/<type>/view.php?id=XXXX
  function extractActivityId(url) {
    if (!url || !String(url).includes("/mod/")) return null;
    const match = String(url).match(/[?&]id=(\d+)/);
    return match ? match[1] : null;
  }

  function findSesskey(html) {
    const match = String(html || "").match(/sesskey=([A-Za-z0-9]{6,})|"sesskey"\s*:\s*"([A-Za-z0-9]{6,})"/);
    return match ? match[1] || match[2] : null;
  }

  // One calendar event -> one task in the backend's format (backend/app/models.py TaskIn), or null.
  function eventToTask(event) {
    if (!event || !DEADLINE_MODULES.has(event.modulename)) return null;
    if (!event.timesort) return null;

    const url = event.url ? String(event.url).split("#")[0] : null;
    const activityId = extractActivityId(url);
    const title = cleanText(event.activityname) || cleanEventTitle(event.name);
    if (!title) return null;

    return {
      moodle_id: activityId || `event-${event.id}`,
      title: title.slice(0, 500),
      course_name: cleanText(event.course?.fullname) || null,
      moodle_course_id: Number.isInteger(event.course?.id) ? event.course.id : null,
      description: stripHtml(event.description).slice(0, 1500),
      due_date: new Date(event.timesort * 1000).toISOString(),
      moodle_url: url,
    };
  }

  // --- Session problems (User Story 2.4.2, AB#483) ---------------------------------------------
  //
  // Moodle keeps the MoodleSession cookie after the login timed out on the server, and sets one
  // for visitors who never logged in, so the cookie alone (session.js) can't tell. These checks
  // read what the page and Moodle's own answers say. A session problem is { state, reason }:
  //   LOGGED_OUT       the page is for a visitor who is not logged in (or is the login page)
  //   SESSION_EXPIRED  the page looked logged in, but Moodle refused the request
  const SESSION_STATES = Object.freeze({ LOGGED_OUT: "LOGGED_OUT", SESSION_EXPIRED: "SESSION_EXPIRED" });

  // Error codes Moodle's web services answer with when the login is gone. invalidsesskey: the page
  // still has the old session's key, which a new or expired session no longer accepts.
  const LOGIN_ERROR_CODES = new Set(["requireloginerror", "servicerequireslogin", "invalidsesskey"]);

  function isLoginUrl(url) {
    try {
      return /\/login\/(index\.php)?$/.test(new URL(url).pathname);
    } catch {
      return false;
    }
  }

  // The page itself: Moodle puts "notloggedin" on <body> for visitors, and the login page is
  // /login/index.php. Returns a session problem, or null for a logged-in page.
  function sessionProblemFromPage({ url, bodyClasses }) {
    const classes = String(bodyClasses || "").split(/\s+/);
    if (classes.includes("notloggedin")) return { state: SESSION_STATES.LOGGED_OUT, reason: "NOT_LOGGED_IN_PAGE" };
    if (isLoginUrl(url)) return { state: SESSION_STATES.LOGGED_OUT, reason: "LOGIN_PAGE" };
    return null;
  }

  // Moodle's answer to a request: 401, or a redirect (302) that ended on the login page.
  // fetch() follows redirects, so a 302 shows up as `redirected` with the login page's URL.
  function sessionProblemFromResponse(response) {
    if (!response) return null;
    if (response.status === 401) return { state: SESSION_STATES.SESSION_EXPIRED, reason: "HTTP_401" };
    if (response.type === "opaqueredirect" || (response.redirected && isLoginUrl(response.url))) {
      return { state: SESSION_STATES.SESSION_EXPIRED, reason: "REDIRECT_TO_LOGIN" };
    }
    return null;
  }

  // A web service error that means "log in again".
  function sessionProblemFromErrorCode(code) {
    return LOGIN_ERROR_CODES.has(code) ? { state: SESSION_STATES.SESSION_EXPIRED, reason: `MOODLE_${code}` } : null;
  }

  // The error fetchEventsFromMoodle throws for a session problem. content.js reports it instead of
  // falling back to reading the page, which on a login page would just find no tasks.
  function sessionError(problem) {
    const error = new Error(`Moodle session problem: ${problem.reason}`);
    error.code = "MOODLE_SESSION";
    error.sessionProblem = problem;
    return error;
  }

  const isSessionError = (error) => Boolean(error && error.code === "MOODLE_SESSION" && error.sessionProblem);

  // The error for a request to Moodle that took longer than timeoutMs.
  function timeoutError(timeoutMs) {
    const error = new Error(`Moodle did not answer within ${Math.round(timeoutMs / 1000)} seconds`);
    error.code = "TIMEOUT";
    return error;
  }

  // Runs request(signal) and reads its answer, within timeoutMs. The signal stops the fetch itself; the
  // race also ends the wait for a fetch that ignores it. The timer is always cleared.
  async function withTimeout(request, timeoutMs) {
    const controller = new AbortController();
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(timeoutError(timeoutMs));
      }, timeoutMs);
    });
    try {
      return await Promise.race([request(controller.signal), expired]);
    } catch (error) {
      if (controller.signal.aborted) throw timeoutError(timeoutMs);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // One request to one of Moodle's AJAX web services, sent from the Moodle tab with the student's
  // session. Returns the answer's data, or throws: a session error for a login that is gone,
  // a TIMEOUT error after timeoutMs, or a plain error for anything else.
  async function callMoodleService({ baseUrl, sesskey, fetchFn, timeoutMs, methodname, args }) {
    const endpoint = `${baseUrl}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${methodname}`;
    const { response, answer } = await withTimeout(async (signal) => {
      const response = await fetchFn(endpoint, {
        method: "POST",
        credentials: "same-origin",
        // A redirect to Microsoft's sign-in can't be followed from here: it would fail like a network
        // error and hide that the login is gone. Unfollowed, it is an "opaqueredirect" (AB#595).
        redirect: "manual",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([{ index: 0, methodname, args }]),
        signal,
      });
      // Only a usable answer is read; the checks below decide what the others mean.
      const usable = !sessionProblemFromResponse(response) && response.ok;
      return { response, answer: usable ? await response.json() : null };
    }, timeoutMs);
    const fromResponse = sessionProblemFromResponse(response);
    if (fromResponse) throw sessionError(fromResponse);
    if (!response.ok) throw new Error(`Moodle responded with status ${response.status}`);

    const [result] = answer;
    if (!result || result.error) {
      const code = result?.exception?.errorcode || "unknown";
      const fromCode = sessionProblemFromErrorCode(code);
      if (fromCode) throw sessionError(fromCode);
      throw new Error(`Moodle service error (${methodname}): ${code}`);
    }
    return result.data;
  }

  // Ask Moodle for the student's upcoming (and recently overdue) deadlines.
  // fetchFn, now and timeoutMs are parameters so the tests can replace them.
  async function fetchEventsFromMoodle({ baseUrl, sesskey, fetchFn, now = Date.now(), timeoutMs = REQUEST_TIMEOUT_MS }) {
    if (!sesskey) throw new Error("Moodle sesskey not found on the page");
    const events = [];
    let afterEventId = 0;

    for (let page = 0; page < MAX_PAGES; page++) {
      const args = {
        timesortfrom: Math.floor(now / 1000) - LOOKBACK_DAYS * 86400,
        limitnum: PAGE_SIZE,
        limittononsuspendedevents: true,
      };
      if (afterEventId) args.aftereventid = afterEventId;

      const data = await callMoodleService({
        baseUrl, sesskey, fetchFn, timeoutMs, methodname: "core_calendar_get_action_events_by_timesort", args,
      });
      const batch = data?.events || [];
      events.push(...batch);
      if (batch.length < PAGE_SIZE) break;
      afterEventId = batch[batch.length - 1].id;
    }

    const tasks = events.map(eventToTask).filter(Boolean);
    return Array.from(new Map(tasks.map((t) => [t.moodle_id, t])).values());
  }

  // --- Assignments without a due date -----------------------------------------------------------
  //
  // An assignment with no due date has no calendar event, so the calendar service above never lists
  // it. These are found from the student's current courses instead:
  //   1. core_course_get_enrolled_courses_by_timeline_classification: the courses in progress
  //   2. core_courseformat_get_state: each course's activities (no dates in it)
  //   3. each assignment the calendar did not list, and that was not read in the last 24 hours
  //      (checkedIds, kept by the background in assignment_checks.js), is opened (its view.php page)
  //      and read by readActivityPage(html, url), which content.js gives (the DOM scraper). Only those
  //      positively read as "no due date" are sent, with due_date null. The others are assignments the
  //      calendar left out for another reason (already submitted, or due over LOOKBACK_DAYS ago).
  //   Returns { tasks, checkedIds }: checkedIds are the pages read this time (with or without a date),
  //   for the background to remember. A page that could not be read is not in it, so it is tried again.
  // Both services are the ones Moodle's own pages call over AJAX (Moodle 4.0+). On older Moodle they
  // fail, and the calendar's tasks are synced alone.
  const MAX_UNDATED_CHECKS = 15; // assignment pages opened per sync, newest activities first. The ones
  // read in the last 24 hours are skipped, so the next sync goes on with the following ones.
  const MAX_COURSES = 30;
  // The whole search stops after this long, with what it found so far, well inside the sync lock (3 minutes).
  const UNDATED_TIME_BUDGET_MS = 45000;

  // The `assign` activities the student can open in one course's state (a JSON string, or an object).
  function assignmentsInCourseState(state, course) {
    let parsed = state;
    if (typeof state === "string") {
      try {
        parsed = JSON.parse(state);
      } catch {
        return [];
      }
    }
    const cms = Array.isArray(parsed?.cm) ? parsed.cm : [];
    return cms
      .filter((cm) => cm && cm.module === "assign" && cm.uservisible !== false && cm.url && cm.id)
      .map((cm) => ({
        moodle_id: String(cm.id),
        title: cleanText(cm.name).slice(0, 500),
        course_name: cleanText(course?.fullname) || null,
        moodle_course_id: Number.isInteger(course?.id) ? course.id : null,
        moodle_url: String(cm.url).split("#")[0],
      }))
      .filter((a) => a.title);
  }

  async function fetchUndatedAssignments({
    baseUrl, sesskey, fetchFn, readActivityPage, knownIds = new Set(), checkedIds = new Set(),
    timeoutMs = REQUEST_TIMEOUT_MS, maxChecks = MAX_UNDATED_CHECKS,
    clock = Date.now, budgetMs = UNDATED_TIME_BUDGET_MS,
  }) {
    if (!sesskey) throw new Error("Moodle sesskey not found on the page");
    const started = clock();
    const outOfTime = () => clock() - started > budgetMs;
    const service = (methodname, args) => callMoodleService({ baseUrl, sesskey, fetchFn, timeoutMs, methodname, args });

    const data = await service("core_course_get_enrolled_courses_by_timeline_classification", {
      classification: "inprogress", limit: 0, offset: 0, sort: "fullname",
    });
    const courses = (data?.courses || []).filter((c) => Number.isInteger(c?.id)).slice(0, MAX_COURSES);

    const candidates = [];
    for (const course of courses) {
      if (outOfTime()) break;
      let state;
      try {
        state = await service("core_courseformat_get_state", { courseid: course.id });
      } catch (error) {
        if (isSessionError(error)) throw error;
        continue; // one course we can't read doesn't stop the others
      }
      for (const a of assignmentsInCourseState(state, course)) {
        if (!knownIds.has(a.moodle_id) && !checkedIds.has(a.moodle_id)) candidates.push(a);
      }
    }

    // Newest activities first: an assignment without a due date is most likely a recent one.
    candidates.sort((a, b) => Number(b.moodle_id) - Number(a.moodle_id));
    const unique = Array.from(new Map(candidates.map((a) => [a.moodle_id, a])).values());

    const tasks = [];
    const read = [];
    for (const assignment of unique.slice(0, maxChecks)) {
      if (outOfTime()) break;
      let page;
      try {
        page = await withTimeout(async (signal) => {
          const response = await fetchFn(assignment.moodle_url, { credentials: "same-origin", redirect: "manual", signal });
          const problem = sessionProblemFromResponse(response);
          if (problem) throw sessionError(problem);
          if (!response.ok) return null;
          return readActivityPage(await response.text(), assignment.moodle_url);
        }, timeoutMs);
      } catch (error) {
        if (isSessionError(error)) throw error;
        continue;
      }
      // null: the page could not be read (tried again next time). A due date: the calendar left it out
      // for another reason. Either way a page that was read is not opened again for 24 hours.
      if (!page) continue;
      read.push(assignment.moodle_id);
      if (page.due_date !== null) continue;
      tasks.push({
        ...assignment,
        title: page.title || assignment.title,
        course_name: assignment.course_name || page.course_name || null,
        moodle_course_id: assignment.moodle_course_id ?? page.moodle_course_id ?? null,
        description: String(page.description || "").slice(0, 1500),
        due_date: null,
        // The calendar does not list it and its page shows no due date, so a deadline saved earlier was
        // removed on Moodle (bug AB#638). The page fallback (dom_scraper.js) never says this.
        no_due_date: true,
      });
    }
    return { tasks, checkedIds: read };
  }

  const api = {
    cleanText, stripHtml, cleanEventTitle, extractActivityId, findSesskey, eventToTask, fetchEventsFromMoodle,
    assignmentsInCourseState, fetchUndatedAssignments, MAX_UNDATED_CHECKS,
    REQUEST_TIMEOUT_MS,
    DEADLINE_MODULES,
    SESSION_STATES, LOGIN_ERROR_CODES, isLoginUrl, sessionProblemFromPage, sessionProblemFromResponse,
    sessionProblemFromErrorCode, isSessionError,
  };
  root.TaskHubMoodle = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
