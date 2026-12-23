// Read-only Moodle task extraction (Feature 2.3, US 2.3.1 AB#478)
//
// 1. Main source: Moodle's own calendar service (moodle.js). Exact due times, course
//    names and links, on any Moodle page or theme. See docs/adr/0004.
// 2. Fallback: reading the page itself (dom_scraper.js), if the service isn't available.
(function () {
  if (window.__taskHubScraperInjected) return;
  window.__taskHubScraperInjected = true;

  const Moodle = globalThis.TaskHubMoodle; // from moodle.js, loaded first (moodle_sites.js)
  const DomScraper = globalThis.TaskHubDomScraper; // from dom_scraper.js
  const { MSG, describeSendError } = globalThis.TaskHubMessages; // from messages.js (US 2.1.4)
  const { Log } = globalThis.TaskHubRedact; // from redact.js: log lines without secrets (US 2.4.3)

  // Manual "Sync Now" from the popup (through background.js): always asks Moodle. The
  // background scheduler already started the 15-minute window and holds the sync lock, so the
  // page loads right after it don't ask again for the same data (US 2.2.3).
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.type === MSG.FORCE_SCRAPE) {
      extractAllMoodleTasks()
        .then(sendResponse)
        .catch((e) => {
          // Even the page fallback failed: answer with the error, so the popup can show it.
          Log.error("[TaskHub] Could not read tasks for Sync Now:", e);
          sendResponse({ error: e.message || String(e) });
        });
      return true; // keep the channel open for the async answer
    }
    return false;
  });

  // Passive sync on page load (US 2.2.2), after dynamic widgets settle. Before asking Moodle
  // anything, ask the background scheduler for a slot (US 2.2.3, NFR-9): it allows one sync
  // per 15 minutes and never two at once, however many tabs load or reload.
  setTimeout(async () => {
    let slot;
    try {
      slot = await chrome.runtime.sendMessage({ type: MSG.SYNC_SLOT_REQUEST });
    } catch (e) {
      // Extension reloaded or worker unavailable: try again on the next page load.
      Log.info("[TaskHub] Background not reachable, skipping this sync:", describeSendError(e));
      return;
    }
    if (!slot || !slot.granted) return;

    let tasks = [];
    let sessionProblem = null;
    let scrapeDiagnostics = null;
    try {
      ({ tasks, sessionProblem = null, scrapeDiagnostics = null } = await extractAllMoodleTasks());
    } catch (e) {
      Log.info("[TaskHub] Could not read tasks from this page:", e.message);
    }
    // Always answer, even with no tasks, so the background frees the sync lock right away.
    // A logged-out or expired Moodle session goes with it (US 2.4.2).
    try {
      const message = { type: MSG.SCRAPED_DATA, payload: tasks, isManual: false, token: slot.token };
      if (sessionProblem) message.sessionProblem = sessionProblem;
      // What reading the page found, when the tasks came from the page (US 2.3.4).
      if (scrapeDiagnostics) message.scrapeDiagnostics = scrapeDiagnostics;
      await chrome.runtime.sendMessage(message);
    } catch (e) {
      // The worker went away mid-sync; its lock expires on its own (sync_scheduler.js).
      Log.info("[TaskHub] Could not hand the tasks to the background:", describeSendError(e));
    }
  }, 2000);

  // The fallback: read the page (US 2.3.1). Which selector strategies matched, and whether every
  // one of them failed, comes back as scrapeDiagnostics (US 2.3.4). scrapeDomWithDiagnostics
  // catches a broken node or page itself (status ERROR) and stops at its node and time limits, so
  // the tab is never frozen. Anything it still throws goes to the caller: Sync Now shows it.
  function readThePage() {
    const { tasks, diagnostics } = DomScraper.scrapeDomWithDiagnostics(document, window.location.href);
    return { tasks, source: "dom", scrapeDiagnostics: diagnostics };
  }

  // Assignments without a due date, which the calendar service never lists (moodle.js, bug AB#598).
  // The pages read in the last 24 hours are skipped; the background remembers them. Nobody signed in to
  // Task Hub: no search, as nothing it finds could be saved (bug AB#658). A failure here only means they
  // are left out of this sync: the calendar's tasks still go.
  async function findUndatedAssignments(service, calendarTasks) {
    try {
      const { signedIn, ids } = await recentlyChecked();
      if (!signedIn) return [];
      const { tasks, checkedIds } = await Moodle.fetchUndatedAssignments({
        ...service,
        knownIds: new Set(calendarTasks.map((t) => t.moodle_id)),
        checkedIds: new Set(ids),
        readActivityPage,
      });
      if (checkedIds.length > 0) {
        chrome.runtime.sendMessage({ type: MSG.CHECKED_ASSIGNMENTS_SAVE, ids: checkedIds })
          .catch((e) => Log.info("[TaskHub] Could not remember the assignment pages read:", describeSendError(e)));
      }
      return tasks;
    } catch (e) {
      Log.info("[TaskHub] Could not look for assignments without a due date:", e.message);
      return [];
    }
  }

  // Is someone signed in to Task Hub, and which assignment pages were read in the last 24 hours.
  // If the background can't say: search, and skip no page.
  async function recentlyChecked() {
    try {
      const answer = await chrome.runtime.sendMessage({ type: MSG.CHECKED_ASSIGNMENTS_GET });
      const data = (answer && answer.success && answer.data) || {};
      return { signedIn: data.signedIn !== false, ids: Array.isArray(data.ids) ? data.ids : [] };
    } catch {
      return { signedIn: true, ids: [] };
    }
  }

  // One assignment page fetched by moodle.js -> the DOM scraper's reading of it, or null.
  function readActivityPage(html, url) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return DomScraper.scrapeSingleActivityPage(doc, url);
  }

  // Returns { tasks, source } or, when the student is not logged in to Moodle (US 2.4.2),
  // { tasks: [], source, sessionProblem }. Tries Moodle's calendar service first.
  async function extractAllMoodleTasks() {
    // A visitor's page or the login page: nothing to ask Moodle, and nothing to read.
    const fromPage = Moodle.sessionProblemFromPage({
      url: window.location.href,
      bodyClasses: document.body && document.body.className,
    });
    if (fromPage) return { tasks: [], source: "page", sessionProblem: fromPage };

    try {
      const service = {
        baseUrl: window.location.origin,
        sesskey: Moodle.findSesskey(document.documentElement.innerHTML),
        fetchFn: window.fetch.bind(window),
      };
      const tasks = await Moodle.fetchEventsFromMoodle(service);
      return { tasks: tasks.concat(await findUndatedAssignments(service, tasks)), source: "calendar-service" };
    } catch (e) {
      // Moodle refused the request because the login is gone: say so. Reading the page instead
      // would only find no tasks, and the student would never know why syncing stopped.
      if (Moodle.isSessionError(e)) {
        Log.info("[TaskHub] Moodle session problem:", e.sessionProblem.reason);
        return { tasks: [], source: "calendar-service", sessionProblem: e.sessionProblem };
      }
      // Expected on old Moodle versions or when the service is blocked: info, not a warning,
      // so it doesn't show up on chrome://extensions as an extension error.
      Log.info("[TaskHub] Moodle calendar service unavailable, falling back to the page:", e.message);
      return readThePage();
    }
  }
})();
