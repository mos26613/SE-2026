// Fallback: read tasks from the Moodle page itself (User Story 2.3.1, AB#478; US 2.3.2-2.3.4).
//
// Used only when Moodle's calendar service (moodle.js) isn't available. Loaded as a content
// script before content.js (see moodle_sites.js), and by the tests in extension/tests/ with a
// saved Moodle page. Every function takes the document and URL as parameters, so it can be
// tested without a browser.
//
// Theme and version compatibility (US 2.3.4, AB#481). Moodle's markup differs between versions
// (3.x, 4.x) and themes (Boost, Classic, a university's own theme). Every element we look for has
// an ordered list of strategies in SELECTORS: Moodle 4.x first, then Boost / Classic, then Moodle
// 3.x. queryFirst() / queryAll() try them in that order, so when the first one finds nothing the
// next ones run by themselves. Which strategy matched is recorded, and when every strategy for
// the page's key elements fails, one structured warning is logged and reported to the
// background (scrapeDiagnostics). The scan is bounded (MAX_EVENT_NODES, TIME_BUDGET_MS) and each
// node is read inside its own try, so a huge or broken page never freezes the student's tab.
(function (root) {
  // Labels Moodle puts before an activity's due date. Moodle 4.x shows "מסתיים:" / "Due:" in
  // the activity-dates block (next to "נפתח:" / "Opened:", the opening date, which is ignored);
  // older pages and quizzes use the others.
  const DUE_LABELS = ["מסתיים", "מועד הגשה", "נסגר ב", "Due:", "Due date", "Closes", "Closed:"];

  const Moodle = root.TaskHubMoodle || (typeof require !== "undefined" ? require("./moodle.js") : null);
  // Reads the date text in Israel time, and says how sure it is (US 2.3.3, date_parser.js).
  const DateParser = root.TaskHubDateParser || (typeof require !== "undefined" ? require("./date_parser.js") : null);
  // Log lines without secrets (US 2.4.3): Moodle URLs can carry a sesskey.
  const { Log } = root.TaskHubRedact || require("./redact.js");
  const cleanText = Moodle.cleanText;
  const extractActivityId = Moodle.extractActivityId;

  // Limits of one scan (Task 549): at most this many event nodes, and this much time. A page that
  // goes past either is cut short and reported as truncated, rather than keeping the tab busy.
  const MAX_EVENT_NODES = 500;
  const TIME_BUDGET_MS = 250;
  // At most this many dates to check are kept from one scan (US 2.3.3).
  const MAX_DATE_ISSUES = 50;

  // The ordered strategies for every key element (Task 546). The first that matches wins.
  // Names say where each one comes from, and show up in the diagnostics.
  const COURSE_LINK = 'a[href*="course/view.php"]';
  const SELECTORS = {
    // One deadline in the Timeline block, the Upcoming events block or the calendar.
    eventItem: [
      { name: "moodle4-event-list-item", selector: '[data-region="event-list-item"]' },
      { name: "boost-upcoming-event", selector: ".block_calendar_upcoming .event" },
      { name: "classic-calendar-due", selector: ".calendar_event_due" },
      { name: "moodle3-eventlist-card", selector: ".eventlist .card" },
      { name: "moodle3-calendar-event", selector: ".eventlist .event, .calendar-upcoming .event, .block_upcoming .event" },
    ],
    // Inside one event: its title link, course and date.
    eventTitle: [
      { name: "moodle4-view-event", selector: "a[data-action='view-event']" },
      { name: "boost-h6-link", selector: "h6 a" },
      { name: "classic-eventname-link", selector: ".eventname a, .referer a" },
      { name: "any-activity-link", selector: "a[href*='/mod/']" },
    ],
    eventCourse: [
      { name: "moodle4-event-course-name", selector: "[data-region='event-course-name']" },
      { name: "classic-course-link", selector: ".course a" },
      { name: "boost-text-muted", selector: ".text-muted" },
    ],
    eventDate: [
      { name: "moodle4-event-time", selector: "[data-region='event-time']" },
      { name: "html-time", selector: "time" },
      { name: "classic-date", selector: ".date" },
      { name: "boost-col-11", selector: ".col-11" },
    ],
    // A single activity page (assignment, quiz).
    activityTitle: [
      { name: "boost-page-header", selector: ".page-header-headings h1" },
      { name: "moodle4-page-title", selector: "#page-header h1, .page-context-header h1" },
      { name: "any-h1", selector: "h1" },
      { name: "moodle3-h2", selector: "h2" },
    ],
    activityDueRows: [
      { name: "moodle4-activity-dates", selector: "[data-region='activity-dates'] div, .activity-dates div" },
      { name: "submission-status-table", selector: ".submissionstatustable tr" },
      { name: "generaltable-row", selector: "table.generaltable tr" },
      { name: "quiz-info", selector: ".quizinfo p" },
    ],
    activityDescription: [
      { name: "moodle4-activity-description", selector: ".activity-description" },
      { name: "intro", selector: "#intro" },
    ],
    breadcrumbCourse: [
      { name: "boost-breadcrumb", selector: `.breadcrumb ${COURSE_LINK}` },
      { name: "moodle4-navbar", selector: `nav[aria-label="Navigation bar"] ${COURSE_LINK}` },
      { name: "any-nav", selector: `nav ${COURSE_LINK}` },
    ],
    // Blocks that hold the event list. Found but empty = the student has no upcoming deadlines.
    eventContainer: [
      { name: "moodle4-timeline", selector: "[data-region='timeline'], .block_timeline" },
      { name: "upcoming-block", selector: ".block_calendar_upcoming, .block_upcoming" },
      { name: "eventlist", selector: ".eventlist, .calendar-upcoming" },
    ],
  };

  // Tries each strategy for `target` in order (Task 547). Returns { element, strategy } for the
  // first one that matches, or { element: null, strategy: null }. A selector the browser can't
  // parse (an old engine, a typo) is skipped, never thrown. `accept(el)` can reject a match, so
  // the next strategy gets its turn (a title link without an href, for example).
  function queryFirst(scope, target, { accept = () => true, strategies = SELECTORS[target] } = {}) {
    for (const { name, selector } of strategies || []) {
      let found = null;
      try {
        found = Array.from(scope.querySelectorAll(selector)).find(accept) || null;
      } catch (e) {
        if (isSelectorError(e)) continue;
        throw e;
      }
      if (found) return { element: found, strategy: name };
    }
    return { element: null, strategy: null };
  }

  // Every element matched by any strategy for `target`, in strategy order, each element once.
  // Returns { elements, strategies } with the names of the strategies that found something.
  // Lists use all strategies, not only the first: a dashboard can show the Timeline and the
  // Upcoming events block at once, and both count.
  function queryAll(scope, target, { strategies = SELECTORS[target] } = {}) {
    const seen = new Set();
    const elements = [];
    const matched = [];
    for (const { name, selector } of strategies || []) {
      let nodes;
      try {
        nodes = scope.querySelectorAll(selector);
      } catch (e) {
        if (isSelectorError(e)) continue;
        throw e;
      }
      let added = 0;
      for (const node of nodes) {
        if (seen.has(node)) continue;
        seen.add(node);
        elements.push(node);
        added++;
      }
      if (added) matched.push(name);
    }
    return { elements, strategies: matched };
  }

  // jsdom and Chrome throw a DOMException named SyntaxError for a selector they can't parse.
  function isSelectorError(e) {
    return Boolean(e) && (e.name === "SyntaxError" || e.code === 12);
  }

  // The diagnostics of one scan (Task 549), sent to the background with the tasks.
  //   status     OK (tasks found), EMPTY (the blocks are there but list nothing), NO_MATCH (no
  //              strategy matched any key element: probably a theme or version we don't know),
  //              TRUNCATED (hit a limit) or ERROR (the scan itself failed)
  //   matched    for each element found, the strategy that found it
  //   missing    the key elements no strategy found
  //   dateIssues the due dates read with a guess (AMBIGUOUS, sent) or not read at all (UNPARSEABLE,
  //              not sent), for the popup's "check these on Moodle" list (US 2.3.3). They stay in
  //              the extension: never logged, never sent to the server.
  function newDiagnostics(doc, now) {
    const bodyClass = String(doc.body?.className || "");
    return {
      status: "OK",
      matched: {},
      missing: [],
      nodesScanned: 0,
      nodeErrors: 0,
      truncated: false,
      elapsedMs: 0,
      theme: (bodyClass.match(/\btheme-([\w-]+)/) || [])[1] || null,
      layout: doc.querySelector("[data-region]") ? "moodle4" : "moodle3-or-classic",
      dateIssues: [],
      startedAt: now(),
    };
  }

  // Keeps a date that needs the student's eye. OK and EMPTY (no date shown at all) are not kept.
  function noteDate(diag, parsed, { moodleId, url, title, raw }) {
    if (parsed.status !== DateParser.STATUS.AMBIGUOUS && parsed.status !== DateParser.STATUS.UNPARSEABLE) return;
    if (!diag.dateIssues) diag.dateIssues = [];
    if (diag.dateIssues.length >= MAX_DATE_ISSUES) return;
    diag.dateIssues.push({
      moodleId: moodleId || null,
      url: url || null,
      title: String(title || "").slice(0, 120),
      raw: String(raw || "").slice(0, 80),
      status: parsed.status,
      reasons: parsed.reasons,
      iso: parsed.iso,
    });
  }

  function record(diag, target, strategy) {
    if (strategy && !diag.matched[target]) diag.matched[target] = strategy;
  }

  // The tasks on the page and what the scan found (US 2.3.4). Never throws for a broken page or
  // node: a failure is in diagnostics.status. `options` is for tests: now(), maxNodes, timeBudgetMs,
  // and today (ms): the wall-clock time that "Tomorrow" and dates without a year are read against.
  function scrapeDomWithDiagnostics(doc, pageUrl, options = {}) {
    const now = options.now || defaultNow;
    const dates = dateOptions(options);
    const limits = {
      maxNodes: options.maxNodes ?? MAX_EVENT_NODES,
      timeBudgetMs: options.timeBudgetMs ?? TIME_BUDGET_MS,
    };
    const diag = newDiagnostics(doc, now);
    const extracted = [];
    const isActivityPage = String(pageUrl || "").includes("/mod/");

    try {
      extracted.push(...scrapeTimelineAndUpcoming(doc, { diag, now, limits, dates }));
      if (isActivityPage) {
        const singleTask = scrapeSingleActivityPage(doc, pageUrl, { diag, dates });
        // An undated reading never replaces a date the Timeline block on the same page gave.
        const datedElsewhere = (t) => t.moodle_id === singleTask.moodle_id && t.due_date;
        if (singleTask && (singleTask.due_date || !extracted.some(datedElsewhere))) extracted.push(singleTask);
      }
    } catch (e) {
      diag.status = "ERROR";
      diag.error = String(e && e.message ? e.message : e).slice(0, 200);
    }

    const tasks = Array.from(new Map(extracted.map((item) => [item.moodle_id, item])).values());
    finishDiagnostics(diag, { tasks, isActivityPage, doc, now });
    if (["NO_MATCH", "TRUNCATED", "ERROR"].includes(diag.status)) {
      // The "error event" of Task 549: one line, structured, never the page content.
      Log.warn("[TaskHub] scrape-selectors", { status: diag.status, url: safeUrl(pageUrl), ...summary(diag) });
    }
    return { tasks, diagnostics: diag };
  }

  function finishDiagnostics(diag, { tasks, isActivityPage, doc, now }) {
    diag.elapsedMs = Math.max(0, Math.round(now() - diag.startedAt));
    delete diag.startedAt;
    const keyTargets = isActivityPage ? ["eventItem", "activityTitle", "activityDueRows"] : ["eventItem"];
    diag.missing = keyTargets.filter((t) => !diag.matched[t]);
    if (diag.status === "ERROR") return;
    if (diag.truncated) diag.status = "TRUNCATED";
    else if (tasks.length > 0) diag.status = "OK";
    else if (diag.missing.length < keyTargets.length) diag.status = "OK"; // found the page's parts, but nothing due
    else {
      const container = queryFirst(doc, "eventContainer");
      record(diag, "eventContainer", container.strategy);
      diag.status = container.element ? "EMPTY" : "NO_MATCH";
    }
  }

  function summary(diag) {
    const { matched, missing, nodesScanned, nodeErrors, elapsedMs, theme, layout } = diag;
    return { matched, missing, nodesScanned, nodeErrors, elapsedMs, theme, layout, dateIssues: (diag.dateIssues || []).length };
  }

  // Only the path: the query string can hold ids.
  function safeUrl(pageUrl) {
    try {
      const u = new URL(pageUrl);
      return u.origin + u.pathname;
    } catch {
      return null;
    }
  }

  function dateOptions(options = {}) {
    return options.today === undefined ? {} : { now: options.today };
  }

  function defaultNow() {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  }

  // Tasks from the Timeline / Upcoming events blocks, plus the activity itself on a
  // single activity page. Deduplicated by moodle_id.
  function scrapeDom(doc, pageUrl, options) {
    return scrapeDomWithDiagnostics(doc, pageUrl, options).tasks;
  }

  // Dashboard Timeline and Upcoming Events blocks (US 2.3.2)
  function scrapeTimelineAndUpcoming(doc, { diag = newDiagnostics(doc, defaultNow), now = defaultNow, limits, dates = {} } = {}) {
    const results = [];
    const { maxNodes = MAX_EVENT_NODES, timeBudgetMs = TIME_BUDGET_MS } = limits || {};
    const started = now();
    const { elements, strategies } = queryAll(doc, "eventItem");
    record(diag, "eventItem", strategies[0]);
    if (strategies.length > 1) diag.matched.eventItemAlso = strategies.slice(1);

    for (const node of elements) {
      if (diag.nodesScanned >= maxNodes || now() - started > timeBudgetMs) {
        diag.truncated = true;
        break;
      }
      diag.nodesScanned++;
      try {
        const title = queryFirst(node, "eventTitle", { accept: (el) => Boolean(el.href) });
        if (!title.element) continue;
        record(diag, "eventTitle", title.strategy);
        const course = queryFirst(node, "eventCourse");
        record(diag, "eventCourse", course.strategy);
        const date = queryFirst(node, "eventDate");
        record(diag, "eventDate", date.strategy);

        const moodleUrl = title.element.href.split("#")[0];
        const moodleId = extractActivityId(moodleUrl);
        if (!moodleId) continue;

        const rawTitle = Moodle.cleanEventTitle(title.element.textContent);
        if (!rawTitle) continue; // Moodle renders empty placeholder items before the real list
        const courseName = course.element ? cleanText(course.element.textContent) : extractCourseFromBreadcrumbs(doc, diag);
        const rawDate = date.element ? cleanText(date.element.textContent) : "";
        const parsed = DateParser.parseMoodleDate(rawDate, dates);
        noteDate(diag, parsed, { moodleId, url: moodleUrl, title: rawTitle, raw: rawDate });
        const dueDate = parsed.iso;
        if (!dueDate) continue; // no date, or one we can't read: not sent (kept in dateIssues)

        results.push({
          moodle_id: moodleId,
          title: rawTitle,
          course_name: courseName || null,
          moodle_course_id: extractCourseId(node, doc),
          description: "",
          due_date: dueDate,
          moodle_url: moodleUrl,
        });
      } catch (e) {
        diag.nodeErrors++;
        Log.warn("[TaskHub] Failed parsing event node:", e && e.message);
      }
    }

    return results;
  }

  // A single assignment or quiz page (US 2.3.1)
  function scrapeSingleActivityPage(doc, pageUrl, { diag = newDiagnostics(doc, defaultNow), dates = {} } = {}) {
    try {
      const moodleUrl = String(pageUrl).split("#")[0];
      const moodleId = extractActivityId(moodleUrl);
      if (!moodleId) return null;

      const title = queryFirst(doc, "activityTitle", { accept: (el) => Boolean(cleanText(el.textContent)) });
      record(diag, "activityTitle", title.strategy);
      if (!title.element) return null;

      let due = null; // { parsed, raw } of the due row that was read
      let unreadable = null; // the first due row we could not read
      const rows = queryAll(doc, "activityDueRows");
      for (const row of rows.elements) {
        try {
          const text = cleanText(row.textContent);
          if (DUE_LABELS.some((label) => text.includes(label))) {
            const parsed = DateParser.parseMoodleDate(text, dates);
            if (parsed.iso) {
              due = { parsed, raw: text };
              record(diag, "activityDueRows", rows.strategies.find((name) => matchesStrategy(row, "activityDueRows", name)) || rows.strategies[0]);
            } else if (!unreadable && parsed.status === DateParser.STATUS.UNPARSEABLE) {
              unreadable = { parsed, raw: text };
            }
          }
        } catch (e) {
          diag.nodeErrors++;
        }
      }
      const seen = due || unreadable;
      if (seen) noteDate(diag, seen.parsed, { moodleId, url: moodleUrl, title: cleanText(title.element.textContent), raw: seen.raw });
      // An assignment without a due date is still a task: it goes with due_date null. Only when the
      // page clearly is an assignment page (its submission status table or activity dates are there)
      // and shows no due row at all, so a theme we can't read never wipes a real deadline.
      if (!due && (unreadable || !isAssignmentPage(doc, moodleUrl) || hasOtherDate(doc, dates))) return null;
      const dueDate = due ? due.parsed.iso : null;

      const description = queryFirst(doc, "activityDescription");
      record(diag, "activityDescription", description.strategy);

      return {
        moodle_id: moodleId,
        title: cleanText(title.element.textContent),
        course_name: extractCourseFromBreadcrumbs(doc, diag) || null,
        moodle_course_id: extractCourseId(doc, doc),
        description: cleanText(description.element?.textContent || "").slice(0, 300),
        due_date: dueDate,
        moodle_url: moodleUrl,
      };
    } catch (e) {
      diag.nodeErrors++;
      Log.warn("[TaskHub] Failed parsing single activity:", e && e.message);
      return null;
    }
  }

  // Selectors that show we are on a real assignment page as a student, whatever its dates.
  const ASSIGNMENT_PAGE_MARKERS = ".submissionstatustable, [data-region='activity-dates'], .activity-dates";

  // An assignment page (mod/assign) whose submission status or dates block was found. Used to
  // tell "this assignment has no due date" from "we could not read this page".
  function isAssignmentPage(doc, url) {
    if (!/\/mod\/assign\/view\.php/.test(String(url))) return false;
    try {
      return Boolean(doc.querySelector(ASSIGNMENT_PAGE_MARKERS));
    } catch {
      return false;
    }
  }

  // Labels of the activity dates that are not a deadline: when submissions open.
  const OPEN_LABELS = ["נפתח", "Opened", "Opens", "Allow submissions from"];

  // Does the activity dates block show a date other than the opening one? Then the assignment has a
  // deadline under a label we don't know (for example the wording Moodle uses once it has passed), and
  // "no due date" would be wrong.
  function hasOtherDate(doc, dates) {
    let rows = [];
    try {
      rows = Array.from(doc.querySelectorAll("[data-region='activity-dates'] div, .activity-dates div"));
    } catch {
      return true;
    }
    return rows.some((row) => {
      const text = cleanText(row.textContent);
      if (!text || OPEN_LABELS.some((label) => text.includes(label))) return false;
      return Boolean(DateParser.parseMoodleDate(text, dates).iso);
    });
  }

  // Does `el` match the strategy called `name` of `target`?
  function matchesStrategy(el, target, name) {
    const strategy = SELECTORS[target].find((s) => s.name === name);
    try {
      return Boolean(strategy && el.matches(strategy.selector));
    } catch {
      return false;
    }
  }

  // A Moodle date string -> ISO 8601 UTC, or null (US 2.3.3). Read in Israel time by date_parser.js,
  // whatever the browser's time zone. A date read with a guess still gives its best guess here;
  // use DateParser.parseMoodleDate for the status.
  function parseMoodleDateToISO(rawStr, options) {
    return DateParser.parseMoodleDate(rawStr, options).iso;
  }

  function extractCourseFromBreadcrumbs(doc, diag) {
    const crumb = queryFirst(doc, "breadcrumbCourse");
    if (diag) record(diag, "breadcrumbCourse", crumb.strategy);
    return crumb.element ? cleanText(crumb.element.textContent) : "";
  }

  // Numeric course id from a course/view.php?id=... link, a data-course-id attribute,
  // the breadcrumbs or the body class; null if none.
  function extractCourseId(rootEl, doc) {
    const courseLink = rootEl?.querySelector?.('a[href*="course/view.php"]');
    if (courseLink?.href) {
      const match = courseLink.href.match(/[?&]id=(\d+)/);
      if (match) return Number(match[1]);
    }

    const dataCourse = rootEl?.getAttribute?.("data-course-id") || rootEl?.closest?.("[data-course-id]")?.getAttribute("data-course-id");
    if (dataCourse && /^\d+$/.test(dataCourse)) return Number(dataCourse);

    const crumbLink = queryFirst(doc, "breadcrumbCourse").element;
    if (crumbLink?.href) {
      const match = crumbLink.href.match(/[?&]id=(\d+)/);
      if (match) return Number(match[1]);
    }

    const bodyCourseMatch = doc.body?.className?.match(/\bcourse-(\d+)\b/);
    if (bodyCourseMatch && Number(bodyCourseMatch[1]) > 1) return Number(bodyCourseMatch[1]);

    return null;
  }

  const api = {
    SELECTORS, MAX_EVENT_NODES, TIME_BUDGET_MS, MAX_DATE_ISSUES,
    scrapeDom, scrapeDomWithDiagnostics, scrapeTimelineAndUpcoming, scrapeSingleActivityPage,
    isAssignmentPage,
    parseMoodleDateToISO, queryFirst, queryAll,
  };
  root.TaskHubDomScraper = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
