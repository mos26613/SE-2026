// Which pages are Moodle, and running the content scripts on them (User Story 2.2.2, AB#475).
//
// The manifest lists no content scripts: background.js notices that a Moodle page was opened and
// runs them there with chrome.scripting. Nothing runs on any other site.
//
// To add a Moodle site: add its host to MOODLE_HOSTS, and to host_permissions in manifest.json. Chrome
// has no pattern for "any Moodle" (*://*.moodle.*/* is not valid), and the login cookie
// (MOODLE_URL in background.js) is still of one site.
//
// No chrome.* calls here: chrome.scripting is passed in, so tests/navigation.test.js runs it in Node.
(function (root) {
  const MOODLE_HOSTS = ["moodle.jct.ac.il"];

  // In this order: content.js uses all the others.
  const CONTENT_SCRIPTS = ["redact.js", "messages.js", "moodle.js", "date_parser.js", "dom_scraper.js", "content.js"];

  // The same sites as match patterns, for chrome.tabs.query.
  const MATCH_PATTERNS = MOODLE_HOSTS.map((host) => `*://${host}/*`);

  const RESULT = Object.freeze({
    INJECTED: "INJECTED", // the scripts run on the page now
    PRESENT: "PRESENT", // they already did, or another call is adding them at this moment
    NOT_MOODLE: "NOT_MOODLE",
    FAILED: "FAILED", // for example the tab was closed
    NO_CONSENT: "NO_CONSENT", // the student has not agreed yet (background.js, AB#666)
  });

  // The whole host must match: Moodle's name elsewhere in the address, like in Microsoft's sign-in
  // page (?redirect_uri=https://moodle...) or moodle.jct.ac.il.example.com, does not count.
  function isMoodleUrl(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && MOODLE_HOSTS.includes(parsed.hostname);
  }

  // Runs inside the page, before the scripts: may they be added? Says yes once per page, so two calls at
  // the same moment don't both add them. If adding them fails, the claim runs out after 5 seconds.
  // Chrome sends this function to the page as text: it can't use anything from outside it.
  function claimPage(hosts) {
    if (!hosts.includes(location.hostname)) return "NOT_MOODLE"; // the tab moved on meanwhile
    if (window.__taskHubScraperInjected) return "PRESENT"; // set by content.js
    if (Date.now() - (window.__taskHubClaimedAt || 0) < 5000) return "PRESENT";
    window.__taskHubClaimedAt = Date.now();
    return "CLAIMED";
  }

  //   scripting   chrome.scripting
  //   log         where a failure is written
  function createInjector({ scripting, log = () => {} }) {
    // Runs the content scripts on a tab's page, unless they are already there. Never throws.
    //   documentId   the page itself, when known: if the tab moved on to another one, nothing runs
    return async function inject({ tabId, url, documentId }) {
      if (!isMoodleUrl(url)) return RESULT.NOT_MOODLE;
      try {
        const target = documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] };
        const [claim] = await scripting.executeScript({ target, func: claimPage, args: [MOODLE_HOSTS] });
        if (claim.result !== "CLAIMED") return claim.result === "PRESENT" ? RESULT.PRESENT : RESULT.NOT_MOODLE;
        // Exactly the page that said yes.
        const page = claim.documentId ? { tabId, documentIds: [claim.documentId] } : target;
        await scripting.executeScript({ target: page, files: CONTENT_SCRIPTS });
        return RESULT.INJECTED;
      } catch (error) {
        log(error);
        return RESULT.FAILED;
      }
    };
  }

  const api = { MOODLE_HOSTS, CONTENT_SCRIPTS, MATCH_PATTERNS, RESULT, isMoodleUrl, claimPage, createInjector };
  root.TaskHubSites = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
