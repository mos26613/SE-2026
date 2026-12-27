// Moodle theme and version compatibility (User Story 2.3.4, AB#481, Task 550).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// The selector strategies of dom_scraper.js against pages shaped like different Moodle versions and
// themes (tests/fixtures/): the fallbacks run when the first strategy finds nothing, the diagnostics
// say which strategy matched, a page no strategy knows is reported once, and the scan stays bounded.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const S = require("./helpers/steady_scraper.js"); // dom_scraper.js, whatever the machine's speed
const { MSG, validate } = require("../messages.js");
const { loadBackground, flush } = require("./helpers/background_harness.js");

function page(name, url) {
  const html = fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
  return { doc: new JSDOM(html, { url }).window.document, url };
}
const html = (body, url = "https://moodle.example.ac.il/my/") => ({ doc: new JSDOM(body, { url }).window.document, url });
// Dates on Moodle pages are Israel time, whatever the machine's time zone (US 2.3.3). Israel wall
// clock -> UTC: `offset` is 2 in winter and 3 in summer (27 March - 25 October 2026).
const israel = (y, m, d, h, min, offset = 2) => new Date(Date.UTC(y, m - 1, d, h - offset, min)).toISOString();

// Collects console.warn calls for one test.
function captureWarnings(t) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  t.after(() => { console.warn = original; });
  return warnings;
}

// --- Task 546: the strategy lists ------------------------------------------------------------------

test("every key element has an ordered list of named strategies, Moodle 4.x first", () => {
  for (const target of ["eventItem", "eventTitle", "eventCourse", "eventDate", "activityTitle", "activityDueRows", "breadcrumbCourse"]) {
    const strategies = S.SELECTORS[target];
    assert.ok(Array.isArray(strategies) && strategies.length >= 2, `${target} has fallbacks`);
    for (const s of strategies) {
      assert.equal(typeof s.name, "string");
      assert.equal(typeof s.selector, "string");
      assert.doesNotThrow(() => new JSDOM("").window.document.querySelectorAll(s.selector), `${target}/${s.name} is valid CSS`);
    }
    assert.equal(new Set(strategies.map((s) => s.name)).size, strategies.length, `${target}: names are unique`);
  }
  assert.match(S.SELECTORS.eventItem[0].name, /^moodle4/);
  assert.match(S.SELECTORS.eventItem.at(-1).name, /^moodle3/);
});

// --- Task 547: queryFirst / queryAll ----------------------------------------------------------------

test("queryFirst takes the first strategy that matches, not the first element in the page", () => {
  const { doc } = html(`<div id="e"><span class="text-muted">Assignment is due</span>
    <div data-region="event-course-name">Compilers</div></div>`);
  const found = S.queryFirst(doc.getElementById("e"), "eventCourse");
  assert.equal(found.strategy, "moodle4-event-course-name");
  assert.equal(found.element.textContent, "Compilers");
});

test("queryFirst falls back automatically when the first strategies find nothing", () => {
  const { doc } = html(`<div id="e"><span class="eventname"><a href="/mod/assign/view.php?id=1">HW</a></span></div>`);
  const found = S.queryFirst(doc.getElementById("e"), "eventTitle", { accept: (el) => Boolean(el.href) });
  assert.equal(found.strategy, "classic-eventname-link");
});

test("queryFirst skips a match that accept() refuses, and moves on", () => {
  const { doc } = html(`<div id="e"><h6><a>no link</a></h6><a href="/mod/quiz/view.php?id=2">Quiz</a></div>`);
  const found = S.queryFirst(doc.getElementById("e"), "eventTitle", { accept: (el) => Boolean(el.href) });
  assert.equal(found.strategy, "any-activity-link");
  assert.equal(found.element.textContent, "Quiz");
});

test("a selector the browser can't parse is skipped, not thrown", () => {
  const { doc } = html(`<p class="x">ok</p>`);
  const strategies = [{ name: "broken", selector: "p[[[" }, { name: "works", selector: "p.x" }];
  assert.deepEqual(
    { ...S.queryFirst(doc, null, { strategies }), element: undefined },
    { element: undefined, strategy: "works" },
  );
  assert.deepEqual(S.queryAll(doc, null, { strategies }).strategies, ["works"]);
});

test("nothing found: { element: null, strategy: null } and an empty list", () => {
  const { doc } = html(`<p>nothing</p>`);
  assert.deepEqual(S.queryFirst(doc, "eventCourse"), { element: null, strategy: null });
  assert.deepEqual(S.queryAll(doc, "eventItem"), { elements: [], strategies: [] });
});

test("queryAll joins every strategy's matches, each element once, and names the strategies that matched", () => {
  const { doc } = html(`
    <div data-region="event-list-item" class="calendar_event_due" id="a"></div>
    <section class="block_calendar_upcoming"><div class="event" id="b"></div></section>`);
  const { elements, strategies } = S.queryAll(doc, "eventItem");
  assert.deepEqual(elements.map((e) => e.id), ["a", "b"]);
  assert.deepEqual(strategies, ["moodle4-event-list-item", "boost-upcoming-event"]);
});

// --- Task 550: fixtures from other Moodle versions and themes ---------------------------------------

test("Moodle 3.x Classic: the old fallback strategies find the tasks", () => {
  const { doc, url } = page("moodle3_classic.html", "https://moodle.example.ac.il/calendar/view.php?view=upcoming");
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);

  assert.deepEqual(tasks.map((t) => t.moodle_id), ["3101", "3102"]); // the course event has no activity link
  assert.deepEqual(tasks[0], {
    moodle_id: "3101",
    title: "Lab report 4", // "is due" is removed, as from every Moodle event name
    course_name: "Operating Systems",
    moodle_course_id: 3001,
    description: "",
    due_date: israel(2026, 12, 14, 23, 59),
    moodle_url: "https://moodle.example.ac.il/mod/assign/view.php?id=3101",
  });
  assert.equal(tasks[1].due_date, israel(2026, 12, 16, 9, 0));
  assert.equal(diagnostics.status, "OK");
  assert.equal(diagnostics.theme, "classic");
  assert.equal(diagnostics.layout, "moodle3-or-classic");
  assert.deepEqual(diagnostics.matched, {
    eventItem: "moodle3-calendar-event",
    eventTitle: "classic-eventname-link",
    eventCourse: "classic-course-link",
    eventDate: "classic-date",
  });
});

test("Moodle 4.x with a university's own theme: title from a fallback, course from the first strategy", () => {
  const { doc, url } = page("moodle4_custom_theme.html", "https://moodle.example.ac.il/my/");
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);

  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].title, "פרויקט סיום - שלב א");
  assert.equal(tasks[0].course_name, "הנדסת תוכנה", "not the 'text-muted' line that comes first in the page");
  assert.equal(tasks[0].moodle_course_id, 4001);
  assert.equal(tasks[0].due_date, israel(2026, 12, 20, 23, 59));
  assert.equal(tasks[1].course_name, "מבני נתונים");
  assert.equal(diagnostics.theme, "jctcustom");
  assert.equal(diagnostics.layout, "moodle4");
  assert.equal(diagnostics.matched.eventItem, "moodle4-event-list-item");
  assert.equal(diagnostics.matched.eventTitle, "classic-eventname-link");
  assert.equal(diagnostics.matched.eventCourse, "moodle4-event-course-name");
  assert.equal(diagnostics.matched.eventDate, "html-time");
});

test("Moodle 3.x assignment page: title from h2, due date from the general table", () => {
  const { doc, url } = html(`<body class="theme-clean"><div id="region-main">
      <h2>Assignment 7</h2>
      <table class="generaltable"><tr><td>Due date</td><td>Friday, 18 December 2026, 11:00 PM</td></tr></table>
    </div></body>`, "https://moodle.example.ac.il/mod/assign/view.php?id=777");
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "Assignment 7");
  assert.equal(tasks[0].due_date, israel(2026, 12, 18, 23, 0));
  assert.equal(diagnostics.matched.activityTitle, "moodle3-h2");
  assert.equal(diagnostics.matched.activityDueRows, "generaltable-row");
  assert.equal(diagnostics.status, "OK");
});

test("a page no strategy knows: no tasks, status NO_MATCH, and one structured warning", (t) => {
  const warnings = captureWarnings(t);
  const { doc, url } = page("no_known_selectors.html", "https://moodle.example.ac.il/my/?secret=1");
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);

  assert.deepEqual(tasks, []);
  assert.equal(diagnostics.status, "NO_MATCH");
  assert.deepEqual(diagnostics.missing, ["eventItem"]);
  assert.equal(diagnostics.theme, "unknownfuture");
  assert.equal(warnings.length, 1);
  const [label, details] = warnings[0];
  assert.equal(label, "[TaskHub] scrape-selectors");
  assert.equal(details.status, "NO_MATCH");
  assert.equal(details.url, "https://moodle.example.ac.il/my/", "the path only, never the query string");
  assert.doesNotMatch(JSON.stringify(details), /Homework 9/, "never the page content");
  // What the background gets is a valid message field.
  assert.equal(validate({ type: MSG.SCRAPED_DATA, payload: [], token: "t", scrapeDiagnostics: diagnostics }), null);
});

test("the Timeline block with no deadlines is EMPTY, not a failure: no warning", (t) => {
  const warnings = captureWarnings(t);
  const { doc, url } = html(`<section class="block_timeline" data-region="timeline"><p>No upcoming activities due</p></section>`);
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);
  assert.deepEqual(tasks, []);
  assert.equal(diagnostics.status, "EMPTY");
  assert.equal(diagnostics.matched.eventContainer, "moodle4-timeline");
  assert.equal(warnings.length, 0);
});

test("the 5 earlier fixtures still give the same tasks, all with status OK", (t) => {
  captureWarnings(t);
  const cases = [
    ["dashboard_timeline.html", "https://moodle.example.ac.il/my/", 2, "moodle4-event-list-item"],
    ["upcoming_block.html", "https://moodle.example.ac.il/course/view.php?id=75107", 1, "boost-upcoming-event"],
    ["month_calendar.html", "https://moodle.example.ac.il/my/", null, null],
    ["assign_view.html", "https://moodle.example.ac.il/mod/assign/view.php?id=42", 1, null],
    ["assign_view_jct.html", "https://moodle.jct.ac.il/mod/assign/view.php?id=971083", 1, null],
  ];
  for (const [name, url, count, eventStrategy] of cases) {
    const { doc } = page(name, url);
    const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);
    assert.deepEqual(tasks, S.scrapeDom(page(name, url).doc, url), `${name}: scrapeDom gives the same tasks`);
    if (count !== null) assert.equal(tasks.length, count, name);
    if (count) assert.equal(diagnostics.status, "OK", name);
    if (eventStrategy) assert.equal(diagnostics.matched.eventItem, eventStrategy, name);
  }
});

// --- Task 549: never freeze the tab -----------------------------------------------------------------

function manyEvents(n) {
  const items = Array.from({ length: n }, (_, i) =>
    `<div data-region="event-list-item"><h6><a href="https://moodle.example.ac.il/mod/assign/view.php?id=${i + 1}">HW ${i + 1}</a></h6>` +
    `<div class="date">20/12/2026 23:59</div></div>`).join("");
  return html(`<section data-region="timeline">${items}</section>`);
}

test("a page with too many events is cut at the node limit and reported as TRUNCATED", (t) => {
  const warnings = captureWarnings(t);
  const { doc, url } = manyEvents(30);
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url, { maxNodes: 10 });
  assert.equal(tasks.length, 10);
  assert.equal(diagnostics.nodesScanned, 10);
  assert.equal(diagnostics.truncated, true);
  assert.equal(diagnostics.status, "TRUNCATED");
  assert.equal(warnings.length, 1);
});

test("a slow scan stops at the time budget", (t) => {
  captureWarnings(t);
  const { doc, url } = manyEvents(20);
  let clock = 0;
  const now = () => (clock += 30); // every check costs 30 ms
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url, { timeBudgetMs: 100, now });
  assert.ok(tasks.length > 0 && tasks.length < 20, `stopped early, after ${tasks.length}`);
  assert.equal(diagnostics.status, "TRUNCATED");
});

test("the default limits are reasonable", () => {
  assert.equal(S.MAX_EVENT_NODES, 500);
  assert.equal(S.TIME_BUDGET_MS, 250);
});

test("a node that throws is skipped and counted; the other nodes are still read", (t) => {
  captureWarnings(t);
  const { doc, url } = manyEvents(3);
  const broken = doc.querySelectorAll('[data-region="event-list-item"]')[1];
  broken.querySelectorAll = () => { throw new TypeError("broken node"); };
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);
  assert.deepEqual(tasks.map((x) => x.moodle_id), ["1", "3"]);
  assert.equal(diagnostics.nodeErrors, 1);
  assert.equal(diagnostics.status, "OK");
});

test("a scan that fails as a whole returns ERROR with no tasks, and never throws", (t) => {
  const warnings = captureWarnings(t);
  const { doc, url } = html(`<p></p>`);
  doc.querySelectorAll = () => { throw new TypeError("document is gone"); };
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url);
  assert.deepEqual(tasks, []);
  assert.equal(diagnostics.status, "ERROR");
  assert.match(diagnostics.error, /document is gone/);
  assert.equal(warnings.length, 1);
});

// --- The background keeps the diagnostics -----------------------------------------------------------

test("background: keeps the last diagnostics and warns when no selector matched", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const warnings = captureWarnings(t);
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  const diagnostics = { status: "NO_MATCH", matched: {}, missing: ["eventItem"], nodesScanned: 0, theme: "x" };
  await bg.send(
    { type: MSG.SCRAPED_DATA, payload: [], token: slot.token, scrapeDiagnostics: diagnostics },
    "https://moodle.jct.ac.il/my/?id=5",
  );
  await flush();
  const saved = bg.storage.data.lastScrapeDiagnostics;
  assert.equal(saved.status, "NO_MATCH");
  assert.equal(saved.page, "/my/", "the path only");
  assert.ok(saved.at);
  assert.ok(warnings.some(([label]) => /any known selector/.test(label)));
  assert.equal(bg.storage.data.syncLock, null, "the sync still ends normally");
});

test("background: a page that read fine is kept without a warning", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  const warnings = captureWarnings(t);
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  await bg.send({ type: MSG.SCRAPED_DATA, payload: [], token: slot.token, scrapeDiagnostics: { status: "OK" } });
  await flush();
  assert.equal(bg.storage.data.lastScrapeDiagnostics.status, "OK");
  assert.equal(warnings.length, 0);
});

test("background: Sync Now keeps the diagnostics from the page's answer", async (t) => {
  const bg = await loadBackground({
    tabs: { forceScrape: () => ({ tasks: [], source: "dom", scrapeDiagnostics: { status: "EMPTY" } }) },
  });
  t.after(bg.restore);
  await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  await flush();
  assert.equal(bg.storage.data.lastScrapeDiagnostics.status, "EMPTY");
});
