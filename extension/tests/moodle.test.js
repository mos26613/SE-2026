// Tests for extension/moodle.js (User Story 2.3.1, AB#478; session problems: US 2.4.2, AB#483).
// Run from the repo root:  node --test extension/tests/
// Uses only Node's built-in test runner: no npm install, nothing extra inside extension/.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../moodle.js");

// Shaped like a real core_calendar_get_action_events_by_timesort answer from moodle.jct.ac.il
// (Nov 2026), with made-up ids.
const EVENTS = [
  {
    id: 900001, name: "שיעור יום ב 10:30", modulename: "zoom", timesort: 1795509000,
    url: "https://moodle.example.ac.il/mod/zoom/view.php?id=111", course: { id: 75107, fullname: "151103.3.5786 - מעבדה במבנה המחשב" },
  },
  {
    id: 900002, name: "יש להגיש את 'הגשת תרגיל עיוני 4  Submission box for theoretical assignment 4'",
    activityname: "", modulename: "assign", timesort: 1795730340,
    url: "https://moodle.example.ac.il/mod/assign/view.php?id=971083",
    course: { id: 78317, fullname: "151131.2.5787 - ‏קומפיילרים ומתרגמים" },
    description: "<p>Submit a <b>PDF</b>&nbsp;file.</p>",
  },
  {
    id: 900003, name: "Quiz 2 closes", activityname: "Quiz 2", modulename: "quiz", timesort: 1796000000,
    url: "https://moodle.example.ac.il/mod/quiz/view.php?id=555#section", course: { id: 78222, fullname: "Databases" },
  },
];

function fakeFetch(pages) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), redirect: options.redirect, signal: options.signal });
    const page = pages.shift();
    if (page instanceof Error) throw page;
    return {
      ok: page.status ? page.status < 400 : true,
      status: page.status || 200,
      redirected: Boolean(page.redirected), // fetch() followed a redirect (US 2.4.2)
      url: page.url || url,
      type: page.type || "basic",
      json: async () => page.body,
    };
  };
  fn.calls = calls;
  return fn;
}

const ok = (events) => ({ body: [{ error: false, data: { events } }] });
const NOW = Date.UTC(2026, 10, 23, 12, 0, 0);

test("the calendar request does not follow redirects, so one to Microsoft's sign-in is seen (AB#595)", async () => {
  const fetchFn = fakeFetch([ok([])]);
  await M.fetchEventsFromMoodle({ baseUrl: "https://moodle.jct.ac.il", sesskey: "abc123XYZ", fetchFn, now: NOW });
  assert.equal(fetchFn.calls[0].redirect, "manual");
});

test("cleanText removes extra whitespace and invisible RTL characters", () => {
  assert.equal(M.cleanText("  ‏הגשת‫   תרגיל\n1‎ "), "הגשת תרגיל 1");
  assert.equal(M.cleanText(null), "");
});

test("stripHtml removes tags and entities", () => {
  assert.equal(M.stripHtml("<p>Submit a <b>PDF</b>&nbsp;file.</p><script>x()</script>"), "Submit a PDF file.");
});

test("cleanEventTitle removes Moodle's 'is due' wrappers", () => {
  assert.equal(M.cleanEventTitle("יש להגיש את 'הגשת תרגיל 1'"), "הגשת תרגיל 1");
  assert.equal(M.cleanEventTitle("Assignment 1 is due"), "Assignment 1");
  assert.equal(M.cleanEventTitle("Quiz 2 closes"), "Quiz 2");
  assert.equal(M.cleanEventTitle("Plain title"), "Plain title");
});

test("findSesskey reads the key from the page HTML", () => {
  assert.equal(M.findSesskey('<a href="/login/logout.php?sesskey=AbC123xyZ9">'), "AbC123xyZ9");
  assert.equal(M.findSesskey('M.cfg = {"sesskey":"Q1w2E3r4T5"}'), "Q1w2E3r4T5");
  assert.equal(M.findSesskey("<html></html>"), null);
});

test("eventToTask returns the backend's task shape", () => {
  assert.deepEqual(M.eventToTask(EVENTS[1]), {
    moodle_id: "971083",
    title: "הגשת תרגיל עיוני 4 Submission box for theoretical assignment 4",
    course_name: "151131.2.5787 - קומפיילרים ומתרגמים",
    moodle_course_id: 78317,
    description: "Submit a PDF file.",
    due_date: "2026-11-26T21:59:00.000Z", // 23:59 Israel time
    moodle_url: "https://moodle.example.ac.il/mod/assign/view.php?id=971083",
  });
});

test("eventToTask prefers activityname and drops the #fragment", () => {
  const task = M.eventToTask(EVENTS[2]);
  assert.equal(task.title, "Quiz 2");
  assert.equal(task.moodle_url, "https://moodle.example.ac.il/mod/quiz/view.php?id=555");
});

test("eventToTask skips lessons (Zoom) and events without a date", () => {
  assert.equal(M.eventToTask(EVENTS[0]), null);
  assert.equal(M.eventToTask({ ...EVENTS[1], timesort: 0 }), null);
});

test("fetchEventsFromMoodle calls the calendar service and maps the answer", async () => {
  const fetchFn = fakeFetch([ok(EVENTS)]);
  const tasks = await M.fetchEventsFromMoodle({ baseUrl: "https://moodle.example.ac.il", sesskey: "KEY123abc", fetchFn, now: NOW });

  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].url, "https://moodle.example.ac.il/lib/ajax/service.php?sesskey=KEY123abc&info=core_calendar_get_action_events_by_timesort");
  const [call] = fetchFn.calls[0].body;
  assert.equal(call.methodname, "core_calendar_get_action_events_by_timesort");
  assert.equal(call.args.timesortfrom, Math.floor(NOW / 1000) - 30 * 86400);
  assert.deepEqual(tasks.map((t) => t.moodle_id), ["971083", "555"]); // the Zoom lesson is left out
});

test("fetchEventsFromMoodle follows pages until a short page", async () => {
  const page1 = Array.from({ length: 50 }, (_, i) => ({ ...EVENTS[1], id: i + 1, url: `https://m/mod/assign/view.php?id=${i + 1}` }));
  const fetchFn = fakeFetch([ok(page1), ok([EVENTS[2]])]);
  const tasks = await M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn, now: NOW });
  assert.equal(tasks.length, 51);
  assert.equal(fetchFn.calls[1].body[0].args.aftereventid, 50);
});

test("fetchEventsFromMoodle fails clearly so content.js can fall back to the DOM", async () => {
  const notSession = (pattern) => (error) => pattern.test(error.message) && !M.isSessionError(error);
  await assert.rejects(M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: null, fetchFn: fakeFetch([]) }), notSession(/sesskey/));
  await assert.rejects(
    M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn: fakeFetch([{ body: [{ error: true, exception: { errorcode: "servicenotavailable" } }] }]) }),
    notSession(/servicenotavailable/),
  );
  await assert.rejects(M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn: fakeFetch([{ status: 503, body: {} }]) }), notSession(/503/));
  await assert.rejects(M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn: fakeFetch([{ status: 403, body: {} }]) }), notSession(/403/));
});

// --- Session problems (User Story 2.4.2, AB#483, Task 490) ---

const fetchOnce = (page) => M.fetchEventsFromMoodle({ baseUrl: "https://moodle.jct.ac.il", sesskey: "KEY123abc", fetchFn: fakeFetch([page]), now: NOW });

async function sessionProblemOf(page) {
  try {
    await fetchOnce(page);
  } catch (error) {
    return M.isSessionError(error) ? error.sessionProblem : `not a session error: ${error.message}`;
  }
  return "no error";
}

test("Moodle answering 401 is an expired session", async () => {
  assert.deepEqual(await sessionProblemOf({ status: 401, body: {} }), { state: "SESSION_EXPIRED", reason: "HTTP_401" });
});

test("a 302 to the login page is an expired session (fetch follows it, so it arrives as `redirected`)", async () => {
  const page = { redirected: true, url: "https://moodle.jct.ac.il/login/index.php", body: "<html>login</html>" };
  assert.deepEqual(await sessionProblemOf(page), { state: "SESSION_EXPIRED", reason: "REDIRECT_TO_LOGIN" });
  // A redirect somewhere else is not about the login.
  assert.deepEqual(await sessionProblemOf({ redirected: true, url: "https://moodle.jct.ac.il/lib/ajax/service.php", ...ok([]) }), "no error");
  // With redirect: "manual", fetch shows a redirect as an opaque answer.
  assert.deepEqual(await sessionProblemOf({ status: 0, type: "opaqueredirect", body: null }), {
    state: "SESSION_EXPIRED",
    reason: "REDIRECT_TO_LOGIN",
  });
});

test("Moodle's login error codes are an expired session; other error codes are not", async () => {
  for (const code of ["requireloginerror", "servicerequireslogin", "invalidsesskey"]) {
    const page = { body: [{ error: true, exception: { errorcode: code } }] };
    assert.deepEqual(await sessionProblemOf(page), { state: "SESSION_EXPIRED", reason: `MOODLE_${code}` }, code);
  }
  const other = await sessionProblemOf({ body: [{ error: true, exception: { errorcode: "servicenotavailable" } }] });
  assert.match(other, /not a session error/);
});

test("sessionProblemFromPage: a visitor's page and the login page are Logged Out", () => {
  assert.deepEqual(
    M.sessionProblemFromPage({ url: "https://moodle.jct.ac.il/", bodyClasses: "format-site notloggedin lang-he" }),
    { state: "LOGGED_OUT", reason: "NOT_LOGGED_IN_PAGE" },
  );
  assert.deepEqual(
    M.sessionProblemFromPage({ url: "https://moodle.jct.ac.il/login/index.php", bodyClasses: "pagelayout-login" }),
    { state: "LOGGED_OUT", reason: "LOGIN_PAGE" },
  );
  assert.equal(M.sessionProblemFromPage({ url: "https://moodle.jct.ac.il/my/", bodyClasses: "page-my-index jsenabled" }), null);
  // Only the whole class name counts, and a course called "login" is not the login page.
  assert.equal(M.sessionProblemFromPage({ url: "https://moodle.jct.ac.il/my/", bodyClasses: "notloggedin-banner" }), null);
  assert.equal(M.sessionProblemFromPage({ url: "https://moodle.jct.ac.il/course/view.php?name=login", bodyClasses: "" }), null);
});

test("isLoginUrl recognises Moodle's login page only", () => {
  assert.equal(M.isLoginUrl("https://moodle.jct.ac.il/login/index.php"), true);
  assert.equal(M.isLoginUrl("https://moodle.jct.ac.il/login/"), true);
  assert.equal(M.isLoginUrl("https://moodle.jct.ac.il/login/logout.php"), false);
  assert.equal(M.isLoginUrl("https://moodle.jct.ac.il/my/"), false);
  assert.equal(M.isLoginUrl("not a url"), false);
});

// --- Bug AB#596: a request to Moodle never waits forever ---

// A fetch that never answers on its own; it fails when its signal is aborted, like the real one.
function hangingFetch({ honorSignal = true } = {}) {
  const fn = (url, init) => {
    fn.signals.push(init.signal);
    return new Promise((resolve, reject) => {
      if (honorSignal) init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  };
  fn.signals = [];
  return fn;
}

test("a Moodle request that never answers is stopped after the time limit (AB#596)", async () => {
  const fetchFn = hangingFetch();
  const started = Date.now();
  await assert.rejects(
    M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn, now: NOW, timeoutMs: 30 }),
    (error) => error.code === "TIMEOUT" && /did not answer within/.test(error.message) && !M.isSessionError(error),
  );
  assert.ok(Date.now() - started < 1000);
  assert.equal(fetchFn.signals[0].aborted, true); // the request itself was cancelled
});

test("the time limit holds even for a fetch that ignores its signal, and for a body that never arrives", async () => {
  await assert.rejects(
    M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn: hangingFetch({ honorSignal: false }), now: NOW, timeoutMs: 30 }),
    { code: "TIMEOUT" },
  );
  const slowBody = async () => ({ ok: true, status: 200, type: "basic", redirected: false, url: "https://m/lib/ajax/service.php", json: () => new Promise(() => {}) });
  await assert.rejects(
    M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn: slowBody, now: NOW, timeoutMs: 30 }),
    { code: "TIMEOUT" },
  );
});

test("each page gets its own time limit of 15 seconds by default, and a quick answer is not affected", async () => {
  assert.equal(M.REQUEST_TIMEOUT_MS, 15000);
  const page1 = Array.from({ length: 50 }, (_, i) => ({ ...EVENTS[1], id: i + 1, url: `https://m/mod/assign/view.php?id=${i + 1}` }));
  const fetchFn = fakeFetch([ok(page1), ok([EVENTS[2]])]);
  const tasks = await M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn, now: NOW });
  assert.equal(tasks.length, 51);
  for (const call of fetchFn.calls) assert.ok(call.signal instanceof AbortSignal && !call.signal.aborted);
});

test("a network error is still a network error, not a timeout", async () => {
  const fetchFn = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(
    M.fetchEventsFromMoodle({ baseUrl: "https://m", sesskey: "KEY123abc", fetchFn, now: NOW, timeoutMs: 1000 }),
    (error) => error instanceof TypeError && error.code === undefined,
  );
});

// --- Assignments without a due date ------------------------------------------------------------

// Answers Moodle's AJAX services by method name, and assignment pages by URL.
function fakeMoodle({ courses, states = {}, pages = {}, failState = [] }) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push(url);
    if (url.includes("/lib/ajax/service.php")) {
      const [{ methodname, args }] = JSON.parse(options.body);
      let data;
      if (methodname === "core_course_get_enrolled_courses_by_timeline_classification") data = { courses };
      else if (methodname === "core_courseformat_get_state") {
        if (failState.includes(args.courseid)) return { ok: true, status: 200, json: async () => [{ error: true, exception: { errorcode: "nopermissions" } }] };
        data = JSON.stringify(states[args.courseid] || { cm: [] });
      }
      return { ok: true, status: 200, type: "basic", json: async () => [{ error: false, data }] };
    }
    const page = pages[url];
    if (page === undefined) return { ok: false, status: 404, type: "basic", text: async () => "" };
    return { ok: true, status: 200, type: "basic", text: async () => page };
  };
  fn.calls = calls;
  return fn;
}

const BASE = "https://moodle.example.ac.il";
const cm = (id, name, module = "assign", extra = {}) => ({ id, name, module, uservisible: true, url: `${BASE}/mod/${module}/view.php?id=${id}`, ...extra });
const COURSES = [{ id: 78317, fullname: "‏קומפיילרים ומתרגמים" }, { id: 78222, fullname: "Databases" }];

// Stands in for the DOM scraper: the page text says whether it has a due date.
function readPage(html, url) {
  if (html === "unreadable") return null;
  const id = url.match(/id=(\d+)/)[1];
  return { moodle_id: id, title: `Page ${id}`, description: "From the page", due_date: html === "dated" ? "2026-12-20T21:59:00.000Z" : null };
}

test("assignments with no due date are found from the courses and sent with due_date null", async () => {
  const fetchFn = fakeMoodle({
    courses: COURSES,
    states: {
      78317: { cm: [cm(971083, "הגשת תרגיל 1"), cm(990001, "Final project"), cm(990003, "Zoom", "zoom")] },
      78222: { cm: [cm(990002, "Submitted lab"), cm(990004, "Hidden", "assign", { uservisible: false })] },
    },
    pages: {
      [`${BASE}/mod/assign/view.php?id=990001`]: "undated",
      [`${BASE}/mod/assign/view.php?id=990002`]: "dated",
    },
  });
  const { tasks, checkedIds } = await M.fetchUndatedAssignments({
    baseUrl: BASE, sesskey: "abc123XYZ", fetchFn, readActivityPage: readPage, knownIds: new Set(["971083"]),
  });
  // Both pages were read, the dated one too: neither is opened again for 24 hours.
  assert.deepEqual(checkedIds.sort(), ["990001", "990002"]);

  assert.deepEqual(tasks, [{
    moodle_id: "990001",
    title: "Page 990001",
    course_name: "קומפיילרים ומתרגמים",
    moodle_course_id: 78317,
    moodle_url: `${BASE}/mod/assign/view.php?id=990001`,
    description: "From the page",
    due_date: null,
    no_due_date: true,
  }]);
  // The calendar's task, the zoom and the hidden assignment are never opened.
  const opened = fetchFn.calls.filter((u) => u.includes("/mod/"));
  assert.deepEqual(opened.sort(), [`${BASE}/mod/assign/view.php?id=990001`, `${BASE}/mod/assign/view.php?id=990002`]);
});

test("undated search: pages that can't be read, and courses that fail, are skipped", async () => {
  const fetchFn = fakeMoodle({
    courses: COURSES,
    states: { 78222: { cm: [cm(990010, "A"), cm(990011, "B"), cm(990012, "C")] } },
    failState: [78317],
    pages: { [`${BASE}/mod/assign/view.php?id=990010`]: "unreadable", [`${BASE}/mod/assign/view.php?id=990012`]: "undated" },
  });
  const { tasks, checkedIds } = await M.fetchUndatedAssignments({ baseUrl: BASE, sesskey: "abc123XYZ", fetchFn, readActivityPage: readPage });
  assert.deepEqual(tasks.map((t) => t.moodle_id), ["990012"]);
  // 990010 could not be read and 990011 is not there (404): both are tried again next time.
  assert.deepEqual(checkedIds, ["990012"]);
});

test("undated search opens at most maxChecks pages, newest activities first, and stops when out of time", async () => {
  const many = Array.from({ length: 10 }, (_, i) => cm(990100 + i, `A${i}`));
  const pages = Object.fromEntries(many.map((c) => [c.url, "undated"]));
  const fetchFn = fakeMoodle({ courses: [COURSES[0]], states: { 78317: { cm: many } }, pages });
  const first = await M.fetchUndatedAssignments({ baseUrl: BASE, sesskey: "abc123XYZ", fetchFn, readActivityPage: readPage, maxChecks: 3 });
  assert.deepEqual(first.tasks.map((t) => t.moodle_id), ["990109", "990108", "990107"]);

  // The next sync skips the pages read before and goes on with the older ones (AB#598 review).
  const next = await M.fetchUndatedAssignments({
    baseUrl: BASE, sesskey: "abc123XYZ", fetchFn, readActivityPage: readPage, maxChecks: 3, checkedIds: new Set(first.checkedIds),
  });
  assert.deepEqual(next.tasks.map((t) => t.moodle_id), ["990106", "990105", "990104"]);

  let t = 0;
  const slow = fakeMoodle({ courses: [COURSES[0]], states: { 78317: { cm: many } }, pages });
  const clock = () => (t += 20000);
  const { tasks: partial } = await M.fetchUndatedAssignments({ baseUrl: BASE, sesskey: "abc123XYZ", fetchFn: slow, readActivityPage: readPage, clock, budgetMs: 45000 });
  assert.ok(partial.length < 3, `stopped early, got ${partial.length}`);
});

test("undated search: a login that is gone is reported, not hidden", async () => {
  const fetchFn = async () => ({ ok: false, status: 401, type: "basic" });
  await assert.rejects(
    M.fetchUndatedAssignments({ baseUrl: BASE, sesskey: "abc123XYZ", fetchFn, readActivityPage: readPage }),
    (e) => M.isSessionError(e),
  );
});

test("assignmentsInCourseState reads Moodle's JSON string and ignores junk", () => {
  assert.deepEqual(M.assignmentsInCourseState("not json", COURSES[0]), []);
  assert.deepEqual(M.assignmentsInCourseState(JSON.stringify({ cm: [cm(5, "  X  ")] }), { id: 1, fullname: "C" }), [
    { moodle_id: "5", title: "X", course_name: "C", moodle_course_id: 1, moodle_url: `${BASE}/mod/assign/view.php?id=5` },
  ]);
});
