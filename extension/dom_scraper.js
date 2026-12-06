// Fallback: read tasks from the Moodle page itself (User Story 2.3.1, AB#478; US 2.3.2-2.3.4).
//
// Used only when Moodle's calendar service (moodle.js) isn't available. Loaded as a content
// script before content.js (see manifest.json), and by the tests in extension/tests/ with a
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
  const DUE_LABEL_PREFIX = /^(?:מסתיים|מועד הגשה|נסגר ב|Due date|Due|Closes|Closed)[:\s-]*/i;
  // 12-hour clock: Moodle in Hebrew still writes AM/PM after the time ("11:59 PM").
  const TIME = /(\d{1,2}):(\d{2})(?:\s*(AM|PM|לפנה"צ|אחה"צ))?/i;

  const Moodle = root.TaskHubMoodle || (typeof require !== "undefined" ? require("./moodle.js") : null);
  const cleanText = Moodle.cleanText;
  const extractActivityId = Moodle.extractActivityId;

  // Limits of one scan (Task 549): at most this many event nodes, and this much time. A page that
  // goes past either is cut short and reported as truncated, rather than keeping the tab busy.
  const MAX_EVENT_NODES = 500;
  const TIME_BUDGET_MS = 250;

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
      startedAt: now(),
    };
  }

  function record(diag, target, strategy) {
    if (strategy && !diag.matched[target]) diag.matched[target] = strategy;
  }

  // The tasks on the page and what the scan found (US 2.3.4). Never throws for a broken page or
  // node: a failure is in diagnostics.status. `options` is for tests: now(), maxNodes, timeBudgetMs.
  function scrapeDomWithDiagnostics(doc, pageUrl, options = {}) {
    const now = options.now || defaultNow;
    const limits = {
      maxNodes: options.maxNodes ?? MAX_EVENT_NODES,
      timeBudgetMs: options.timeBudgetMs ?? TIME_BUDGET_MS,
    };
    const diag = newDiagnostics(doc, now);
    const extracted = [];
    const isActivityPage = String(pageUrl || "").includes("/mod/");

    try {
      extracted.push(...scrapeTimelineAndUpcoming(doc, { diag, now, limits }));
      if (isActivityPage) {
        const singleTask = scrapeSingleActivityPage(doc, pageUrl, { diag });
        if (singleTask) extracted.push(singleTask);
      }
    } catch (e) {
      diag.status = "ERROR";
      diag.error = String(e && e.message ? e.message : e).slice(0, 200);
    }

    const tasks = Array.from(new Map(extracted.map((item) => [item.moodle_id, item])).values());
    finishDiagnostics(diag, { tasks, isActivityPage, doc, now });
    if (["NO_MATCH", "TRUNCATED", "ERROR"].includes(diag.status)) {
      // The "error event" of Task 549: one line, structured, never the page content.
      console.warn("[TaskHub] scrape-selectors", { status: diag.status, url: safeUrl(pageUrl), ...summary(diag) });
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
    return { matched, missing, nodesScanned, nodeErrors, elapsedMs, theme, layout };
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

  function defaultNow() {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  }

  // Tasks from the Timeline / Upcoming events blocks, plus the activity itself on a
  // single activity page. Deduplicated by moodle_id.
  function scrapeDom(doc, pageUrl, options) {
    return scrapeDomWithDiagnostics(doc, pageUrl, options).tasks;
  }

  // Dashboard Timeline and Upcoming Events blocks (US 2.3.2)
  function scrapeTimelineAndUpcoming(doc, { diag = newDiagnostics(doc, defaultNow), now = defaultNow, limits } = {}) {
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
        const dueDate = parseMoodleDateToISO(date.element ? cleanText(date.element.textContent) : "");
        if (!dueDate) continue;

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
        console.warn("[TaskHub] Failed parsing event node:", e && e.message);
      }
    }

    return results;
  }

  // A single assignment or quiz page (US 2.3.1)
  function scrapeSingleActivityPage(doc, pageUrl, { diag = newDiagnostics(doc, defaultNow) } = {}) {
    try {
      const moodleUrl = String(pageUrl).split("#")[0];
      const moodleId = extractActivityId(moodleUrl);
      if (!moodleId) return null;

      const title = queryFirst(doc, "activityTitle", { accept: (el) => Boolean(cleanText(el.textContent)) });
      record(diag, "activityTitle", title.strategy);
      if (!title.element) return null;

      let dueDate = null;
      const rows = queryAll(doc, "activityDueRows");
      for (const row of rows.elements) {
        try {
          const text = cleanText(row.textContent);
          if (DUE_LABELS.some((label) => text.includes(label))) {
            const parsed = parseMoodleDateToISO(text);
            if (parsed) {
              dueDate = parsed;
              record(diag, "activityDueRows", rows.strategies.find((name) => matchesStrategy(row, "activityDueRows", name)) || rows.strategies[0]);
            }
          }
        } catch (e) {
          diag.nodeErrors++;
        }
      }
      if (!dueDate) return null;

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
      console.warn("[TaskHub] Failed parsing single activity:", e && e.message);
      return null;
    }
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

  // "11:59 PM" -> [23, 59]; "12:00 AM" -> [0, 0]; "18:00" -> [18, 0]. null if no time.
  function readTime(str) {
    const match = String(str).match(TIME);
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const half = (match[3] || "").toUpperCase();
    if (half === "PM" || half === 'אחה"צ') hour = hour === 12 ? 12 : hour + 12;
    if (half === "AM" || half === 'לפנה"צ') hour = hour === 12 ? 0 : hour;
    return [hour, minute];
  }

  // Hebrew and English Moodle date strings -> ISO 8601 UTC (US 2.3.3).
  // Dates without a time zone are read in the browser's local time (Israel for our students).
  function parseMoodleDateToISO(rawStr) {
    if (!rawStr) return null;

    // DD/MM/YYYY or DD.MM.YYYY with HH:MM (optionally AM/PM)
    const numericMatch = rawStr.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})(.*)$/);
    const numericTime = numericMatch && readTime(numericMatch[4]);
    if (numericMatch && numericTime) {
      let [, day, month, year] = numericMatch;
      if (year.length === 2) year = "20" + year;
      const dateObj = new Date(Number(year), Number(month) - 1, Number(day), ...numericTime);
      if (!isNaN(dateObj.getTime())) return dateObj.toISOString();
    }

    // Hebrew month names
    const hebrewMonths = {
      "ינואר": 0, "פברואר": 1, "מרץ": 2, "מרס": 2, "אפריל": 3,
      "מאי": 4, "יוני": 5, "יולי": 6, "אוגוסט": 7,
      "ספטמבר": 8, "אוקטובר": 9, "נובמבר": 10, "דצמבר": 11,
    };
    const hebMatch = rawStr.match(/(\d{1,2})\s+ב?([א-ת]+)\s+(\d{4})(.*)$/);
    const hebTime = hebMatch && readTime(hebMatch[4]);
    if (hebMatch && hebTime) {
      const [, day, monthWord, year] = hebMatch;
      const monthIdx = hebrewMonths[monthWord];
      if (monthIdx !== undefined) {
        const dateObj = new Date(Number(year), monthIdx, Number(day), ...hebTime);
        if (!isNaN(dateObj.getTime())) return dateObj.toISOString();
      }
    }

    // English dates that Date() understands
    const cleanedEng = rawStr.replace(DUE_LABEL_PREFIX, "").trim();
    const fallbackDate = new Date(cleanedEng);
    if (!isNaN(fallbackDate.getTime())) return fallbackDate.toISOString();

    return null;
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
    SELECTORS, MAX_EVENT_NODES, TIME_BUDGET_MS,
    scrapeDom, scrapeDomWithDiagnostics, scrapeTimelineAndUpcoming, scrapeSingleActivityPage,
    parseMoodleDateToISO, queryFirst, queryAll,
  };
  root.TaskHubDomScraper = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
