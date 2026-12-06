// Moodle date strings -> exact UTC instants, in Israel time (User Story 2.3.3, AB#480).
//
// The DOM fallback (dom_scraper.js) reads due dates as text: "30/11/2026 23:59",
// "יום ראשון, 13 בדצמבר 2026, 18:00", "Wednesday, 18 November 2026, 11:59 PM", "Tomorrow, 9:00 AM".
// Moodle writes them in the time zone of the student's Moodle profile, which for our college is
// Israel. So a date without an offset is read as Israel wall-clock time (Asia/Jerusalem), never in
// the browser's own time zone: a student abroad, or a laptop set to UTC, gets the same instant.
//
// Nothing here calls `new Date(text)`: it guesses (missing years became 2001) and depends on the
// browser. Each format is read with its own pattern, and the result says how sure it is:
//   OK           read exactly
//   AMBIGUOUS    read with a best guess (reasons): MISSING_YEAR, MISSING_TIME, MONTH_DAY_ORDER,
//                DST_GAP, DST_OVERLAP. The guess is used, and the student is asked to check it.
//   UNPARSEABLE  text with no date we can read, or an impossible one (31/02). Never sent.
//   EMPTY        no text at all
//
// Loaded as a content script before dom_scraper.js (manifest.json), and by the tests with require().
(function (root) {
  const ISRAEL = "Asia/Jerusalem";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const HOUR_MS = 60 * 60 * 1000;

  // A date without a year: the year that puts it in this window around now (see pickYear).
  const YEAR_WINDOW_BACK_DAYS = 60;
  const YEAR_WINDOW_AHEAD_DAYS = 305;
  // A date without a time: Moodle's own default for a due date.
  const DEFAULT_TIME = [23, 59];

  const STATUS = { OK: "OK", AMBIGUOUS: "AMBIGUOUS", UNPARSEABLE: "UNPARSEABLE", EMPTY: "EMPTY" };

  const HEBREW_MONTHS = {
    "ינואר": 1, "פברואר": 2, "מרץ": 3, "מרס": 3, "אפריל": 4, "מאי": 5, "יוני": 6,
    "יולי": 7, "אוגוסט": 8, "ספטמבר": 9, "אוקטובר": 10, "נובמבר": 11, "דצמבר": 12,
  };
  // By their first three letters: "Jan", "January", "Sept" and "September" all work.
  const ENGLISH_MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  const ENGLISH_MONTH = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

  const ISO = /(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?/i;
  const NUMERIC = /(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/;
  const HEBREW = /(?<!\d)(\d{1,2})\s+(?:ב[-־]?)?([א-ת]+)(?:\s*,?\s*(\d{4}))?/g;
  const ENGLISH_DAY_MONTH = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${ENGLISH_MONTH}\\b\\.?(?:,?\\s+(\\d{4}))?`, "i");
  const ENGLISH_MONTH_DAY = new RegExp(`\\b${ENGLISH_MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "i");
  const RELATIVE = /\b(today|tomorrow|yesterday)\b|(?:^|[\s,(])(היום|מחר|אתמול)(?=$|[\s,).:])/i;
  const RELATIVE_DAYS = { today: 0, tomorrow: 1, yesterday: -1, "היום": 0, "מחר": 1, "אתמול": -1 };

  // "18:00", "9:30 AM", "11:59 PM", "11:59 אחה"צ" (also with ״ or spelled out).
  const TIME = /(?<!\d)(\d{1,2}):(\d{2})(?!\d)(?:\s*(AM|PM|a\.m\.|p\.m\.|לפנה["״]צ|לפני הצהריים|אחה["״]צ|אחר הצהריים))?/i;
  const PM_WORDS = /^(pm|p\.m\.|אחה["״]צ|אחר הצהריים)$/i;
  const AM_WORDS = /^(am|a\.m\.|לפנה["״]צ|לפני הצהריים)$/i;

  // --- Time zone arithmetic ------------------------------------------------------------------

  const formatters = new Map();
  function formatter(timeZone) {
    if (!formatters.has(timeZone)) {
      formatters.set(timeZone, new Intl.DateTimeFormat("en-US", {
        timeZone, hourCycle: "h23",
        year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
      }));
    }
    return formatters.get(timeZone);
  }

  // The wall clock in `timeZone` at the instant `ms`: { year, month, day, hour, minute }.
  function wallClock(ms, timeZone = ISRAEL) {
    const parts = {};
    for (const { type, value } of formatter(timeZone).formatToParts(new Date(ms))) parts[type] = Number(value);
    return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute, second: parts.second };
  }

  // How far `timeZone` is ahead of UTC at the instant `ms`, in ms (Israel: 2 or 3 hours).
  function offsetAt(ms, timeZone = ISRAEL) {
    const w = wallClock(ms, timeZone);
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
    return asUtc - Math.floor(ms / 1000) * 1000;
  }

  // A wall-clock time in `timeZone` -> the UTC instant, with what happened at a clock change:
  //   gap      the time does not exist (spring forward, 02:00-03:00 in Israel): moved forward
  //            by the gap, as the clock on the wall would show it.
  //   overlap  the time happens twice (fall back, 01:00-02:00 in Israel): the first one.
  function zonedTimeToUtc({ year, month, day, hour, minute }, timeZone = ISRAEL) {
    const wallMs = Date.UTC(year, month - 1, day, hour, minute);
    // Clock changes are at least a day apart, so the offsets 12 hours either side cover both sides.
    const before = offsetAt(wallMs - 12 * HOUR_MS, timeZone);
    const after = offsetAt(wallMs + 12 * HOUR_MS, timeZone);
    const matches = [...new Set([before, after])]
      .map((offset) => wallMs - offset)
      .filter((ms) => wallMs - offsetAt(ms, timeZone) === ms)
      .sort((a, b) => a - b);
    if (matches.length === 0) return { ms: wallMs - before, gap: true, overlap: false };
    return { ms: matches[0], gap: false, overlap: matches.length > 1 };
  }

  // --- Reading the parts ---------------------------------------------------------------------

  // "11:59 PM" -> [23, 59]; "12:00 AM" -> [0, 0]; "18:00" -> [18, 0]. null if there is no time,
  // or if it is not a real time ("25:00", "13:00 PM").
  function readTime(text) {
    const match = String(text).match(TIME);
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const half = match[3] || "";
    if (minute > 59) return { invalid: true };
    if (half) {
      if (hour < 1 || hour > 12) return { invalid: true };
      if (PM_WORDS.test(half)) hour = hour === 12 ? 12 : hour + 12;
      else if (AM_WORDS.test(half)) hour = hour === 12 ? 0 : hour;
    } else if (hour > 23) {
      return { invalid: true };
    }
    return { hour, minute, match: match[0] };
  }

  function isRealDate(year, month, day) {
    if (!(year >= 2000 && year <= 2100) || !(month >= 1 && month <= 12) || !(day >= 1)) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    return d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
  }

  // The calendar date part of the text: { year|null, month, day, reasons, match } or null.
  // Tried from the most exact format to the loosest.
  function readDate(text, nowMs, timeZone) {
    const relative = text.match(RELATIVE);
    if (relative) {
      const word = (relative[1] || relative[2]).toLowerCase();
      // Noon today in Israel, plus whole days: lands on the right calendar day whatever the clock change.
      const today = wallClock(nowMs, timeZone);
      const noon = zonedTimeToUtc({ ...today, hour: 12, minute: 0 }, timeZone).ms;
      const day = wallClock(noon + RELATIVE_DAYS[word] * DAY_MS, timeZone);
      return { year: day.year, month: day.month, day: day.day, reasons: [], match: relative[0] };
    }

    const numeric = text.match(NUMERIC);
    if (numeric) {
      let first = Number(numeric[1]);
      let second = Number(numeric[2]);
      const year = numeric[3].length === 2 ? 2000 + Number(numeric[3]) : Number(numeric[3]);
      const reasons = [];
      // Moodle in Israel writes day/month. "12/30/2026" can only be month/day: read it so, and ask.
      if (second > 12 && first <= 12) {
        [first, second] = [second, first];
        reasons.push("MONTH_DAY_ORDER");
      }
      return { year, month: second, day: first, reasons, match: numeric[0] };
    }

    // The first "<number> <word>" whose word is a month ("3 ימים, 13 בדצמבר" -> 13 בדצמבר).
    const hebrew = [...text.matchAll(HEBREW)].find((m) => HEBREW_MONTHS[m[2]]);
    if (hebrew) {
      return { year: hebrew[3] ? Number(hebrew[3]) : null, month: HEBREW_MONTHS[hebrew[2]], day: Number(hebrew[1]), reasons: [], match: hebrew[0] };
    }

    const dayMonth = text.match(ENGLISH_DAY_MONTH);
    if (dayMonth) {
      return {
        year: dayMonth[3] ? Number(dayMonth[3]) : null,
        month: ENGLISH_MONTHS[dayMonth[2].slice(0, 3).toLowerCase()],
        day: Number(dayMonth[1]),
        reasons: [],
        match: dayMonth[0],
      };
    }

    const monthDay = text.match(ENGLISH_MONTH_DAY);
    if (monthDay) {
      return {
        year: monthDay[3] ? Number(monthDay[3]) : null,
        month: ENGLISH_MONTHS[monthDay[1].slice(0, 3).toLowerCase()],
        day: Number(monthDay[2]),
        reasons: [],
        match: monthDay[0],
      };
    }
    return null;
  }

  // A date shown without a year is the next time it comes round, unless it was a little while
  // ago: the year that puts it between 60 days ago and about 10 months ahead. Moodle drops the
  // year for dates close to now, so this is right across December -> January.
  function pickYear({ month, day, hour, minute }, nowMs, timeZone) {
    const thisYear = wallClock(nowMs, timeZone).year;
    let best = null;
    for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
      if (!isRealDate(year, month, day)) continue; // 29 February
      const { ms } = zonedTimeToUtc({ year, month, day, hour, minute }, timeZone);
      const inWindow = ms >= nowMs - YEAR_WINDOW_BACK_DAYS * DAY_MS && ms <= nowMs + YEAR_WINDOW_AHEAD_DAYS * DAY_MS;
      const distance = Math.abs(ms - nowMs);
      if (!best || (inWindow && !best.inWindow) || (inWindow === best.inWindow && distance < best.distance)) {
        best = { year, inWindow, distance };
      }
    }
    return best ? best.year : null;
  }

  function result(status, iso = null, reasons = []) {
    return { status, iso, reasons, reason: reasons[0] || null };
  }

  // --- The parser ----------------------------------------------------------------------------

  // `raw` is the text from the page, labels and all ("מסתיים: יום רביעי, 18 נובמבר 2026, 11:59 PM").
  // Options: now (ms, for tests; the date "today" and missing years are relative to it), timeZone.
  // Returns { status, iso, reasons, reason }: iso is an ISO 8601 UTC string, or null.
  function parseMoodleDate(raw, { now = Date.now(), timeZone = ISRAEL } = {}) {
    const text = String(raw == null ? "" : raw).replace(/[‎‏‪-‮ ]/g, " ").replace(/\s+/g, " ").trim();
    if (!text) return result(STATUS.EMPTY);
    const nowMs = now instanceof Date ? now.getTime() : Number(now);

    // ISO 8601. With an offset it is exact, whatever the time zone.
    const iso = text.match(ISO);
    if (iso) {
      const [, y, mo, d, h, mi, s, offset] = iso.map((v, i) => (i === 7 || v === undefined ? v : Number(v)));
      if (!isRealDate(y, mo, d) || (h !== undefined && (h > 23 || mi > 59 || (s || 0) > 59))) return result(STATUS.UNPARSEABLE, null, ["INVALID_DATE"]);
      if (h === undefined) {
        const { ms, gap, overlap } = zonedTimeToUtc({ year: y, month: mo, day: d, hour: DEFAULT_TIME[0], minute: DEFAULT_TIME[1] }, timeZone);
        return finish(ms, ["MISSING_TIME"], gap, overlap);
      }
      if (offset) {
        const sign = offset[0] === "-" ? -1 : 1;
        const digits = offset.replace(/[^\d]/g, "");
        const offsetMs = offset.toUpperCase() === "Z" ? 0 : sign * (Number(digits.slice(0, 2)) * HOUR_MS + Number(digits.slice(2)) * 60000);
        return result(STATUS.OK, new Date(Date.UTC(y, mo - 1, d, h, mi, s || 0) - offsetMs).toISOString());
      }
      const { ms, gap, overlap } = zonedTimeToUtc({ year: y, month: mo, day: d, hour: h, minute: mi }, timeZone);
      return finish(ms + (s || 0) * 1000, [], gap, overlap);
    }

    const date = readDate(text, nowMs, timeZone);
    if (!date) return result(STATUS.UNPARSEABLE, null, ["NO_DATE"]);
    const reasons = [...date.reasons];

    const time = readTime(text.replace(date.match, " "));
    if (time && time.invalid) return result(STATUS.UNPARSEABLE, null, ["INVALID_TIME"]);
    const [hour, minute] = time ? [time.hour, time.minute] : DEFAULT_TIME;
    if (!time) reasons.push("MISSING_TIME");

    let year = date.year;
    if (year === null) {
      year = pickYear({ month: date.month, day: date.day, hour, minute }, nowMs, timeZone);
      reasons.unshift("MISSING_YEAR");
    }
    if (!isRealDate(year, date.month, date.day)) return result(STATUS.UNPARSEABLE, null, ["INVALID_DATE"]);

    const { ms, gap, overlap } = zonedTimeToUtc({ year, month: date.month, day: date.day, hour, minute }, timeZone);
    return finish(ms, reasons, gap, overlap);
  }

  function finish(ms, reasons, gap, overlap) {
    if (gap) reasons.push("DST_GAP");
    if (overlap) reasons.push("DST_OVERLAP");
    return result(reasons.length ? STATUS.AMBIGUOUS : STATUS.OK, new Date(ms).toISOString(), reasons);
  }

  const api = {
    STATUS, ISRAEL, DEFAULT_TIME, YEAR_WINDOW_BACK_DAYS, YEAR_WINDOW_AHEAD_DAYS,
    parseMoodleDate, zonedTimeToUtc, offsetAt, wallClock, readTime,
  };
  root.TaskHubDateParser = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
