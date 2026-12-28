// The due dates the student should check on Moodle (US 2.3.3, AB#480, Task 544): what the page
// scan flags, how the message carries it, and how the background keeps it as dateReview.
// The popup side is in popup.test.js. Run from extension/:  npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const S = require("./helpers/steady_scraper.js"); // dom_scraper.js, whatever the machine's speed
const { MSG, validate, MAX_DATE_ISSUES } = require("../messages.js");
const { loadBackground, flush } = require("./helpers/background_harness.js");

const israel = (y, m, d, h, min, offset = 2) => new Date(Date.UTC(y, m - 1, d, h - offset, min)).toISOString();
// Sunday 6 December 2026, noon in Israel.
const TODAY = Date.UTC(2026, 11, 6, 10, 0);

function timeline(items, url = "https://moodle.example.ac.il/my/") {
  const body = items
    .map(([id, title, date]) => `<div data-region="event-list-item" data-course-id="7">
      <h6><a href="https://moodle.example.ac.il/mod/assign/view.php?id=${id}">${title}</a></h6>
      <small>Course</small><div data-region="event-time">${date}</div></div>`)
    .join("");
  return { doc: new JSDOM(`<div data-region="event-list-container">${body}</div>`, { url }).window.document, url };
}

function captureWarnings(t) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args);
  t.after(() => { console.warn = original; });
  return warnings;
}

// --- The page scan ---------------------------------------------------------------------------------

test("a date read with a guess is sent with its best guess, and kept in dateIssues", () => {
  const { doc, url } = timeline([
    ["1", "Exact", "30/11/2026 23:59"],
    ["2", "No year", "Sunday, 12 June, 11:59 PM"],
    ["3", "No time", "13 בדצמבר 2026"],
  ]);
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url, { today: TODAY });

  assert.deepEqual(tasks.map((t) => [t.moodle_id, t.due_date]), [
    ["1", israel(2026, 11, 30, 23, 59)],
    ["2", israel(2027, 6, 12, 23, 59, 3)], // not 2001
    ["3", israel(2026, 12, 13, 23, 59)],
  ]);
  assert.deepEqual(diagnostics.dateIssues, [
    {
      moodleId: "2", url: "https://moodle.example.ac.il/mod/assign/view.php?id=2", title: "No year",
      raw: "Sunday, 12 June, 11:59 PM", status: "AMBIGUOUS", reasons: ["MISSING_YEAR"], iso: israel(2027, 6, 12, 23, 59, 3),
    },
    {
      moodleId: "3", url: "https://moodle.example.ac.il/mod/assign/view.php?id=3", title: "No time",
      raw: "13 בדצמבר 2026", status: "AMBIGUOUS", reasons: ["MISSING_TIME"], iso: israel(2026, 12, 13, 23, 59),
    },
  ]);
  assert.equal(diagnostics.status, "OK");
});

test("a date we cannot read is not sent, but kept in dateIssues; an item with no date is not", () => {
  const { doc, url } = timeline([
    ["1", "Fine", "30/11/2026 23:59"],
    ["2", "Broken", "31/02/2026 10:00"],
    ["3", "Not set", "לא נקבע"],
    ["4", "Blank", ""],
  ]);
  const { tasks, diagnostics } = S.scrapeDomWithDiagnostics(doc, url, { today: TODAY });
  assert.deepEqual(tasks.map((t) => t.moodle_id), ["1"]);
  assert.deepEqual(diagnostics.dateIssues.map((i) => [i.moodleId, i.status, i.reasons, i.iso]), [
    ["2", "UNPARSEABLE", ["INVALID_DATE"], null],
    ["3", "UNPARSEABLE", ["NO_DATE"], null],
  ]);
});

test("a single assignment page flags its due date, and an unreadable one is not sent", () => {
  const url = "https://moodle.example.ac.il/mod/assign/view.php?id=42";
  const pageWith = (due) => new JSDOM(`<h1>Lab 4</h1><div data-region="activity-dates">
    <div><strong>Opened:</strong> Saturday, 24 October 2026, 12:00 AM</div>
    <div><strong>Due:</strong> ${due}</div></div>`, { url }).window.document;

  const guessed = S.scrapeDomWithDiagnostics(pageWith("Friday, 18 December, 11:59 PM"), url, { today: TODAY });
  assert.equal(guessed.tasks[0].due_date, israel(2026, 12, 18, 23, 59));
  assert.deepEqual(guessed.diagnostics.dateIssues.map((i) => [i.moodleId, i.title, i.reasons]), [["42", "Lab 4", ["MISSING_YEAR"]]]);

  const unreadable = S.scrapeDomWithDiagnostics(pageWith("soon"), url, { today: TODAY });
  assert.deepEqual(unreadable.tasks, []);
  assert.deepEqual(unreadable.diagnostics.dateIssues.map((i) => [i.moodleId, i.status]), [["42", "UNPARSEABLE"]]);

  const exact = S.scrapeDomWithDiagnostics(pageWith("Friday, 18 December 2026, 11:59 PM"), url, { today: TODAY });
  assert.deepEqual(exact.diagnostics.dateIssues, []);
});

test("one scan keeps at most MAX_DATE_ISSUES dates", () => {
  const items = Array.from({ length: S.MAX_DATE_ISSUES + 5 }, (_, i) => [String(i + 1), `T${i}`, "nope 1"]);
  const { doc, url } = timeline(items);
  const { diagnostics } = S.scrapeDomWithDiagnostics(doc, url, { today: TODAY });
  assert.equal(diagnostics.dateIssues.length, S.MAX_DATE_ISSUES);
  assert.equal(S.MAX_DATE_ISSUES, MAX_DATE_ISSUES, "the scraper and the message check agree");
});

test("the scan's warning counts the dates to check, and never logs their titles", (t) => {
  const warnings = captureWarnings(t);
  // Two items, room for one: the first is read (and flagged), then the scan is cut short and warns.
  const { doc, url } = timeline([["1", "Secret title", "31/02/2026 10:00"], ["2", "Other", "30/11/2026 23:59"]]);
  const { diagnostics } = S.scrapeDomWithDiagnostics(doc, url, { maxNodes: 1, today: TODAY });
  assert.equal(diagnostics.status, "TRUNCATED");
  assert.equal(diagnostics.dateIssues.length, 1);
  assert.equal(warnings.length, 1);
  for (const [, logged] of warnings) {
    assert.equal(logged.dateIssues, 1);
    assert.doesNotMatch(JSON.stringify(logged), /Secret title/);
  }
});

// --- The message -----------------------------------------------------------------------------------

const issue = (over = {}) => ({ moodleId: "2", url: "https://m/x", title: "T", raw: "r", status: "AMBIGUOUS", reasons: ["MISSING_YEAR"], iso: null, ...over });
const scraped = (dateIssues) => ({ type: MSG.SCRAPED_DATA, payload: [], token: "t", scrapeDiagnostics: { status: "OK", dateIssues } });

test("SCRAPED_DATA accepts well-formed dateIssues and refuses malformed ones", () => {
  assert.equal(validate(scraped([])), null);
  assert.equal(validate(scraped([issue(), issue({ status: "UNPARSEABLE", moodleId: null, url: null })])), null);
  assert.match(validate(scraped("x")), /dateIssues must be a list/);
  assert.match(validate(scraped([issue({ status: "OK" })])), /status must be one of AMBIGUOUS, UNPARSEABLE/);
  assert.match(validate(scraped([issue({ reasons: "MISSING_YEAR" })])), /reasons must be a list of strings/);
  assert.match(validate(scraped([issue({ url: 5 })])), /url must be a string/);
  assert.match(validate(scraped([null])), /must be an object/);
  assert.match(validate(scraped(Array.from({ length: MAX_DATE_ISSUES + 1 }, () => issue()))), /at most 50/);
});

// --- The background keeps dateReview ---------------------------------------------------------------

async function sync(bg, payload, scrapeDiagnostics) {
  const slot = await bg.send({ type: MSG.SYNC_SLOT_REQUEST });
  const message = { type: MSG.SCRAPED_DATA, payload, token: slot.token };
  if (scrapeDiagnostics) message.scrapeDiagnostics = scrapeDiagnostics;
  await bg.send(message, "https://moodle.jct.ac.il/my/");
  await flush();
}

test("background: keeps the dates to check as dateReview, and only their number in lastScrapeDiagnostics", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await sync(bg, [{ moodle_id: "2" }], { status: "OK", dateIssues: [issue(), issue({ moodleId: "9", status: "UNPARSEABLE" })] });

  const review = bg.storage.data.dateReview;
  assert.deepEqual(review.items.map((i) => [i.moodleId, i.status]), [["2", "AMBIGUOUS"], ["9", "UNPARSEABLE"]]);
  assert.ok(review.updatedAt && review.items[0].at);
  assert.equal(bg.storage.data.lastScrapeDiagnostics.dateIssues, 2);
  assert.doesNotMatch(JSON.stringify(bg.storage.data.lastScrapeDiagnostics), /"title"/);
});

test("background: a later scan replaces the tasks it read again and keeps the others", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await sync(bg, [], { status: "OK", dateIssues: [issue({ moodleId: "1" }), issue({ moodleId: "2" }), issue({ moodleId: "3" })] });
  // A single assignment page: task 1 now reads cleanly, task 2 still needs a check.
  await sync(bg, [{ moodle_id: "1" }, { moodle_id: "2" }], { status: "OK", dateIssues: [issue({ moodleId: "2", reasons: ["MISSING_TIME"] })] });

  const items = bg.storage.data.dateReview.items;
  assert.deepEqual(items.map((i) => [i.moodleId, i.reasons]), [["2", ["MISSING_TIME"]], ["3", ["MISSING_YEAR"]]]);
});

test("background: tasks from Moodle's calendar service (exact dates) clear their entries", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await sync(bg, [], { status: "OK", dateIssues: [issue({ moodleId: "1" }), issue({ moodleId: "2" })] });
  await sync(bg, [{ moodle_id: "1" }]); // no scrapeDiagnostics: the calendar service
  assert.deepEqual(bg.storage.data.dateReview.items.map((i) => i.moodleId), ["2"]);
});

test("background: nothing to check before or now writes nothing", async (t) => {
  const bg = await loadBackground();
  t.after(bg.restore);
  await sync(bg, [{ moodle_id: "1" }], { status: "OK", dateIssues: [] });
  await sync(bg, [{ moodle_id: "1" }]);
  assert.equal("dateReview" in bg.storage.data, false);
});

test("background: Sync Now keeps the dates to check from the page's answer", async (t) => {
  const bg = await loadBackground({
    tabs: { forceScrape: () => ({ tasks: [], source: "dom", scrapeDiagnostics: { status: "OK", dateIssues: [issue({ moodleId: "5" })] } }) },
  });
  t.after(bg.restore);
  await bg.send({ type: MSG.MANUAL_SYNC_TRIGGER });
  await flush();
  assert.deepEqual(bg.storage.data.dateReview.items.map((i) => i.moodleId), ["5"]);
});
