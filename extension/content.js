// Read-only Moodle task extraction (Feature 2.3, US 2.3.1 AB#478)
//
// 1. Main source: Moodle's own calendar service (moodle.js). Exact due times, course
//    names and links, on any Moodle page or theme. See docs/adr/0004.
// 2. Fallback: reading the page itself (dom_scraper.js), if the service isn't available.
(function () {
  if (window.__taskHubScraperInjected) return;
  window.__taskHubScraperInjected = true;

  const Moodle = globalThis.TaskHubMoodle; // from moodle.js, loaded first (manifest.json)
  const DomScraper = globalThis.TaskHubDomScraper; // from dom_scraper.js
  const { MSG, describeSendError } = globalThis.TaskHubMessages; // from messages.js (US 2.1.4)

  // Manual "Sync Now" from the popup (through background.js): always asks Moodle. The
  // background scheduler already started the 15-minute window and holds the sync lock, so the
  // page loads right after it don't ask again for the same data (US 2.2.3).
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.type === MSG.FORCE_SCRAPE) {
      extractAllMoodleTasks()
        .then(sendResponse)
        .catch((e) => {
          // Even the page fallback failed: answer with the error, so the popup can show it.
          console.error("[TaskHub] Could not read tasks for Sync Now:", e);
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
      console.info("[TaskHub] Background not reachable, skipping this sync:", describeSendError(e));
      return;
    }
    if (!slot || !slot.granted) return;

    let tasks = [];
    try {
      ({ tasks } = await extractAllMoodleTasks());
    } catch (e) {
      console.info("[TaskHub] Could not read tasks from this page:", e.message);
    }
    // Always answer, even with no tasks, so the background frees the sync lock right away.
    try {
      await chrome.runtime.sendMessage({
        type: MSG.SCRAPED_DATA,
        payload: tasks,
        isManual: false,
        token: slot.token,
      });
    } catch (e) {
      // The worker went away mid-sync; its lock expires on its own (sync_scheduler.js).
      console.info("[TaskHub] Could not hand the tasks to the background:", describeSendError(e));
    }
  }, 2000);

  // Returns { tasks, source }. Tries Moodle's calendar service first.
  async function extractAllMoodleTasks() {
    try {
      const tasks = await Moodle.fetchEventsFromMoodle({
        baseUrl: window.location.origin,
        sesskey: Moodle.findSesskey(document.documentElement.innerHTML),
        fetchFn: window.fetch.bind(window),
      });
      return { tasks, source: "calendar-service" };
    } catch (e) {
      // Expected on old Moodle versions or when the service is blocked: info, not a warning,
      // so it doesn't show up on chrome://extensions as an extension error.
      console.info("[TaskHub] Moodle calendar service unavailable, falling back to the page:", e.message);
      return { tasks: DomScraper.scrapeDom(document, window.location.href), source: "dom" };
    }
  }
})();
