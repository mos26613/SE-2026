// The extension's side of "Sync from Moodle" on the dashboard (User Story 2.2.5, AB#634).
//
// background.js runs this file (after messages.js) on the dashboard's own pages, as it runs
// content.js on Moodle's (US 2.2.2). The page and this script share the window but not their
// JavaScript, so they talk with window.postMessage, and only with messages of the same origin:
//
//   dashboard -> here   { source: "taskhub-dashboard", type: "SYNC_NOW", id }
//   here -> dashboard   { source: "taskhub-extension", type: "READY" }
//                       { source: "taskhub-extension", type: "SYNC_RESULT", id, result }
//
// `result` is the background's answer to DASHBOARD_SYNC ({ success, data, error }). The page finds
// out that the extension is here from `data-taskhub-extension="ready"` on <html> (set at once) or
// from READY (for a page that is already listening), so it needs no extension id.
(function (root) {
  const PAGE = "taskhub-dashboard";
  const EXTENSION = "taskhub-extension";

  function createBridge({ window, document, chrome, MSG, describeSendError }) {
    const origin = window.location.origin;
    const post = (message) => window.postMessage({ source: EXTENSION, ...message }, origin);

    function onMessage(event) {
      // Only the page itself, never a frame or another site.
      if (event.source !== window || event.origin !== origin) return;
      const data = event.data;
      if (!data || data.source !== PAGE || data.type !== "SYNC_NOW" || typeof data.id !== "string") return;
      const reply = (result) => post({ type: "SYNC_RESULT", id: data.id, result });
      try {
        chrome.runtime.sendMessage({ type: MSG.DASHBOARD_SYNC }, (response) => {
          const error = chrome.runtime.lastError;
          if (error) reply({ success: false, error: describeSendError(error) });
          else reply(response || { success: false, error: "No answer from the extension." });
        });
      } catch (error) {
        // "Extension context invalidated": the extension was reloaded after this page opened.
        reply({ success: false, error: describeSendError(error) });
      }
    }

    window.addEventListener("message", onMessage);
    document.documentElement.dataset.taskhubExtension = "ready";
    post({ type: "READY" });
    return { stop: () => window.removeEventListener("message", onMessage) };
  }

  const api = { createBridge, PAGE, EXTENSION };
  root.TaskHubDashboardBridge = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  // In Chrome: start once per page, even if the worker runs this file twice.
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id && typeof window !== "undefined" && !window.__taskHubBridge) {
    const { MSG, describeSendError } = root.TaskHubMessages;
    window.__taskHubBridge = createBridge({ window, document, chrome, MSG, describeSendError });
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
