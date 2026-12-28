// The student's consent to what the extension collects (Task AB#666).
//
// The Chrome Web Store requires a clear notice inside the extension, and the student's agreement, before
// any personal data is collected. The popup shows the notice (popup.html, #consentView). Until the student
// agrees, background.js does nothing: no script runs on Moodle, its login cookie is not read, and nothing
// is sent. Signing out takes the consent back, so the next student on a shared computer is asked too.
//
// Saved in chrome.storage.local as "dataConsent": { version, at }. If what we collect changes, change the
// notice and docs/privacy-policy.md and raise VERSION: every student is then asked again.
//
// No chrome.* calls here: the storage is passed in, so tests run it in Node.
(function (root) {
  const KEY = "dataConsent";
  const VERSION = 1;

  function isGiven(saved) {
    return Boolean(saved) && saved.version === VERSION;
  }

  //   storage   chrome.storage.local
  //   now       the clock, for tests
  function createConsent({ storage, now = () => new Date() }) {
    return {
      // If the storage can't be read, the answer is no.
      async given() {
        try {
          return isGiven((await storage.get([KEY]))[KEY]);
        } catch {
          return false;
        }
      },
      give: () => storage.set({ [KEY]: { version: VERSION, at: now().toISOString() } }),
      withdraw: () => storage.set({ [KEY]: null }),
    };
  }

  const api = { KEY, VERSION, isGiven, createConsent };
  root.TaskHubConsent = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
