// Tests for the Moodle date parser, extension/date_parser.js (US 2.3.3, AB#480, Task 545).
// Every expected value is a UTC instant written out by hand, so the tests do not depend on the
// time zone of the machine that runs them. The last tests run the parser in three time zones.
// Run from extension/:  npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const P = require("../date_parser.js");

// A fixed "now": Sunday 6 December 2026, 12:00 in Israel (10:00 UTC, winter time, GMT+2).
const NOW = Date.UTC(2026, 11, 6, 10, 0);
const parse = (text, now = NOW) => P.parseMoodleDate(text, { now });

// Israel wall-clock time -> UTC ISO string. `offset` is Israel's offset that day: 2 in winter,
// 3 in summer (27 March - 25 October 2026). Written by hand on purpose: not the code under test.
const israel = (y, m, d, h, min, offset = 2) => new Date(Date.UTC(y, m - 1, d, h - offset, min)).toISOString();

function assertParsed(text, iso, status = "OK", reasons = []) {
  const r = parse(text);
  assert.equal(r.iso, iso, `${text}: iso`);
  assert.equal(r.status, status, `${text}: status`);
  assert.deepEqual(r.reasons, reasons, `${text}: reasons`);
}

test("numeric dates: DD/MM/YYYY and DD.MM.YY, 24-hour and 12-hour times", () => {
  assertParsed("30/11/2026 23:59", israel(2026, 11, 30, 23, 59));
  assertParsed("6.12.26, 09:30", israel(2026, 12, 6, 9, 30));
  assertParsed("06.12.2026 09:30", israel(2026, 12, 6, 9, 30));
  assertParsed("18/11/2026, 11:59 PM", israel(2026, 11, 18, 23, 59));
  assertParsed("1-2-2027 8:05", israel(2027, 2, 1, 8, 5));
});

test("Hebrew dates: month names with and without ב, day names, labels", () => {
  assertParsed("מועד הגשה: יום ראשון, 13 בדצמבר 2026, 18:00", israel(2026, 12, 13, 18, 0));
  assertParsed("מסתיים: יום רביעי, 18 נובמבר 2026, 11:59 PM", israel(2026, 11, 18, 23, 59));
  assertParsed("יום שני, 7 בדצמבר 2026, 23:59", israel(2026, 12, 7, 23, 59));
  assertParsed("15 במרץ 2027, 10:00", israel(2027, 3, 15, 10, 0));
  assertParsed("15 במרס 2027, 10:00", israel(2027, 3, 15, 10, 0));
  assertParsed("נסגר ב: 3 בינואר 2027, 08:00", israel(2027, 1, 3, 8, 0));
  // The first "<number> <word>" that is a date, not just any number before a word.
  assertParsed("3 ימים, 13 בדצמבר 2026, 18:00", israel(2026, 12, 13, 18, 0));
});

test("Hebrew halves of the day: אחה\"צ and לפנה\"צ, with \" or ״, and spelled out", () => {
  assertParsed('13 בדצמבר 2026, 11:30 אחה"צ', israel(2026, 12, 13, 23, 30));
  assertParsed("13 בדצמבר 2026, 11:30 אחה״צ", israel(2026, 12, 13, 23, 30));
  assertParsed('13 בדצמבר 2026, 12:15 לפנה"צ', israel(2026, 12, 13, 0, 15));
  assertParsed("13 בדצמבר 2026, 9:00 לפני הצהריים", israel(2026, 12, 13, 9, 0));
});

test("12-hour times: PM adds 12 hours, 12 AM is midnight, 12 PM is noon", () => {
  assertParsed("18 בנובמבר 2026, 12:30 PM", israel(2026, 11, 18, 12, 30));
  assertParsed("נפתח: יום שבת, 24 אוקטובר 2026, 12:00 AM", israel(2026, 10, 24, 0, 0, 3));
  assertParsed("Wednesday, 16 December 2026, 9:00 a.m.", israel(2026, 12, 16, 9, 0));
});

test("English dates: day-month and month-day, full and short month names", () => {
  assertParsed("Due: Wednesday, 18 November 2026, 11:59 PM", israel(2026, 11, 18, 23, 59));
  assertParsed("Monday, 14 December 2026, 11:59 PM", israel(2026, 12, 14, 23, 59));
  assertParsed("Dec 14, 2026, 11:59 PM", israel(2026, 12, 14, 23, 59));
  assertParsed("December 14th, 2026 at 18:00", israel(2026, 12, 14, 18, 0));
  assertParsed("14 Sept 2027 10:00", israel(2027, 9, 14, 10, 0, 3));
  assertParsed("Closes: Fri, 1st Jan 2027, 8:00 AM", israel(2027, 1, 1, 8, 0));
});

test("ISO 8601: an explicit offset wins over Israel time; without one it is Israel time", () => {
  assertParsed("Due date: 2026-12-01T23:59:00+02:00", "2026-12-01T21:59:00.000Z");
  assertParsed("2026-12-01T23:59:00Z", "2026-12-01T23:59:00.000Z");
  assertParsed("2026-12-01T23:59:00-05:00", "2026-12-02T04:59:00.000Z");
  assertParsed("2026-12-01T23:59:00+0530", "2026-12-01T18:29:00.000Z");
  assertParsed("2026-12-20T21:59", israel(2026, 12, 20, 21, 59));
  assertParsed("2026-07-20 21:59", israel(2026, 7, 20, 21, 59, 3));
  assertParsed("2026-12-20", israel(2026, 12, 20, 23, 59), "AMBIGUOUS", ["MISSING_TIME"]);
});

test("Today / Tomorrow / Yesterday and היום / מחר / אתמול are the student's day in Israel", () => {
  assertParsed("Today, 11:59 PM", israel(2026, 12, 6, 23, 59));
  assertParsed("Tomorrow, 9:00 AM", israel(2026, 12, 7, 9, 0));
  assertParsed("Yesterday, 18:00", israel(2026, 12, 5, 18, 0));
  assertParsed("היום, 23:59", israel(2026, 12, 6, 23, 59));
  assertParsed("מסתיים: מחר, 08:00", israel(2026, 12, 7, 8, 0));
  assertParsed("אתמול 10:00", israel(2026, 12, 5, 10, 0));
  // 23:30 UTC on 6 December is already 7 December in Israel: "today" is the 7th.
  const lateNight = Date.UTC(2026, 11, 6, 23, 30);
  assert.equal(parse("Today, 10:00", lateNight).iso, israel(2026, 12, 7, 10, 0));
  // Across the spring clock change: "tomorrow" on 26 March 2026 is the 27th.
  assert.equal(parse("Tomorrow, 18:00", Date.UTC(2026, 2, 26, 12)).iso, israel(2026, 3, 27, 18, 0, 3));
});

test("a missing year is the nearest year around now, also across December -> January", () => {
  // The bug of the old parser: new Date("Sunday, 12 June, 11:59 PM") was 12 June 2001.
  assertParsed("Sunday, 12 June, 11:59 PM", israel(2027, 6, 12, 23, 59, 3), "AMBIGUOUS", ["MISSING_YEAR"]);
  // In December, January is next year, and a date a few weeks ago is this year.
  assertParsed("5 January, 10:00", israel(2027, 1, 5, 10, 0), "AMBIGUOUS", ["MISSING_YEAR"]);
  assertParsed("7 בינואר, 11:59 אחה\"צ", israel(2027, 1, 7, 23, 59), "AMBIGUOUS", ["MISSING_YEAR"]);
  assertParsed("20 November, 10:00", israel(2026, 11, 20, 10, 0), "AMBIGUOUS", ["MISSING_YEAR"]);
  // In January, a date in late December is the year that just ended.
  const january = Date.UTC(2027, 0, 10, 10);
  assert.equal(parse("28 December, 23:59", january).iso, israel(2026, 12, 28, 23, 59));
  assert.equal(parse("15 February, 23:59", january).iso, israel(2027, 2, 15, 23, 59));
  // 29 February only exists in a leap year: the nearest one.
  assert.equal(parse("29 February, 10:00", Date.UTC(2027, 11, 1)).iso, israel(2028, 2, 29, 10, 0));
});

test("a missing time is 23:59, and the date is flagged", () => {
  assertParsed("13 בדצמבר 2026", israel(2026, 12, 13, 23, 59), "AMBIGUOUS", ["MISSING_TIME"]);
  assertParsed("30/11/2026", israel(2026, 11, 30, 23, 59), "AMBIGUOUS", ["MISSING_TIME"]);
  assertParsed("14 December", israel(2026, 12, 14, 23, 59), "AMBIGUOUS", ["MISSING_YEAR", "MISSING_TIME"]);
});

test("a date that can only be month/day is read so, and flagged", () => {
  assertParsed("12/30/2026 10:00", israel(2026, 12, 30, 10, 0), "AMBIGUOUS", ["MONTH_DAY_ORDER"]);
  // Both numbers 12 or less: Moodle in Israel writes day/month.
  assertParsed("05/06/2027 10:00", israel(2027, 6, 5, 10, 0, 3));
});

test("spring forward 2026 (27 March, 02:00 -> 03:00): a time in the gap moves forward and is flagged", () => {
  // 02:30 does not exist that night; the clock on the wall says 03:30, i.e. 00:30 UTC.
  assertParsed("27/03/2026 02:30", "2026-03-27T00:30:00.000Z", "AMBIGUOUS", ["DST_GAP"]);
  assertParsed("27/03/2026 01:59", israel(2026, 3, 27, 1, 59, 2));
  assertParsed("27/03/2026 03:00", israel(2026, 3, 27, 3, 0, 3));
  assertParsed("27/03/2026 23:59", israel(2026, 3, 27, 23, 59, 3));
});

test("fall back 2026 (25 October, 02:00 -> 01:00): a time that happens twice is the first one, flagged", () => {
  // 01:30 happens at GMT+3 (22:30 UTC) and again at GMT+2 (23:30 UTC): the first one.
  assertParsed("25/10/2026 01:30", "2026-10-24T22:30:00.000Z", "AMBIGUOUS", ["DST_OVERLAP"]);
  assertParsed("25/10/2026 00:59", israel(2026, 10, 25, 0, 59, 3));
  assertParsed("25/10/2026 02:00", israel(2026, 10, 25, 2, 0, 2));
  assertParsed("24/10/2026 23:59", israel(2026, 10, 24, 23, 59, 3));
});

test("text without a readable date is UNPARSEABLE; no text is EMPTY", () => {
  for (const text of ["לא נקבע", "No due date", "11:59 PM", "Due:", "יום ראשון"]) {
    const r = parse(text);
    assert.equal(r.status, "UNPARSEABLE", text);
    assert.equal(r.iso, null, text);
  }
  for (const text of ["", "   ", null, undefined, "‏"]) {
    assert.deepEqual(parse(text), { status: "EMPTY", iso: null, reasons: [], reason: null });
  }
});

test("impossible dates and times are UNPARSEABLE, never rolled over to another day", () => {
  assert.deepEqual(parse("31/02/2026 10:00").reasons, ["INVALID_DATE"]);
  assert.equal(parse("31 בנובמבר 2026, 10:00").status, "UNPARSEABLE");
  assert.equal(parse("30/13/2026 10:00").status, "UNPARSEABLE");
  assert.equal(parse("2026-02-30T10:00").status, "UNPARSEABLE");
  assert.equal(parse("30/11/2026 25:00").reason, "INVALID_TIME");
  assert.equal(parse("30/11/2026 13:00 PM").reason, "INVALID_TIME");
  assert.equal(parse("30/11/2026 10:75").reason, "INVALID_TIME");
  assert.equal(parse("30/11/1999 10:00").status, "UNPARSEABLE");
});

test("zonedTimeToUtc: Israel's offset is 2 hours in winter and 3 in summer", () => {
  assert.deepEqual(P.zonedTimeToUtc({ year: 2026, month: 1, day: 15, hour: 12, minute: 0 }), {
    ms: Date.UTC(2026, 0, 15, 10, 0), gap: false, overlap: false,
  });
  assert.deepEqual(P.zonedTimeToUtc({ year: 2026, month: 7, day: 15, hour: 12, minute: 0 }), {
    ms: Date.UTC(2026, 6, 15, 9, 0), gap: false, overlap: false,
  });
  assert.equal(P.offsetAt(Date.UTC(2026, 6, 15)), 3 * 3600 * 1000);
  assert.equal(P.offsetAt(Date.UTC(2026, 0, 15)), 2 * 3600 * 1000);
});

// --- The same answers in every time zone ------------------------------------------------------------

const SAMPLES = [
  "30/11/2026 23:59",
  "מועד הגשה: יום ראשון, 13 בדצמבר 2026, 18:00",
  "Due: Wednesday, 18 November 2026, 11:59 PM",
  "Sunday, 12 June, 11:59 PM",
  "Tomorrow, 9:00 AM",
  "מחר, 23:59",
  "27/03/2026 02:30",
  "25/10/2026 01:30",
  "2026-12-01T23:59:00+02:00",
  "12/30/2026 10:00",
  "לא נקבע",
];

// Runs the parser (and the scraper's wrapper) in a fresh Node with the TZ given, like a browser
// set to that time zone.
function parseIn(timeZone) {
  const script = `
    const P = require(${JSON.stringify(path.join(__dirname, "..", "date_parser.js"))});
    const S = require(${JSON.stringify(path.join(__dirname, "..", "dom_scraper.js"))});
    const samples = ${JSON.stringify(SAMPLES)};
    process.stdout.write(JSON.stringify({
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      results: samples.map((s) => P.parseMoodleDate(s, { now: ${NOW} })),
      wrapper: samples.map((s) => S.parseMoodleDateToISO(s, { now: ${NOW} })),
    }));`;
  const out = execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ: timeZone }, encoding: "utf8" });
  return JSON.parse(out);
}

test("the same instants whether the browser is set to UTC, Israel or Los Angeles", () => {
  const expected = SAMPLES.map((s) => parse(s));
  for (const zone of ["UTC", "Asia/Jerusalem", "America/Los_Angeles"]) {
    const run = parseIn(zone);
    assert.equal(run.zone, zone, "the child process really runs in that time zone");
    assert.deepEqual(run.results, expected, zone);
    assert.deepEqual(run.wrapper, expected.map((r) => r.iso), `${zone}: parseMoodleDateToISO`);
  }
});
