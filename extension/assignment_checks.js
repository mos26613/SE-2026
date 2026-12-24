// Assignment pages already opened in the search for assignments without a due date (bug AB#598).
//
// moodle.js opens the page of each assignment that Moodle's calendar did not list, to see whether it
// has a due date. Without a memory, every sync opened the same pages again, and only the newest 15
// were ever looked at. Here the background remembers which ones were read in the last 24 hours, so
// each one is opened once a day, and every sync gets to the next ones.
//
// Saved in chrome.storage.local as "checkedAssignments": { "<moodle_id>": <time it was read, ms> }.
// A page that could not be read is not remembered: it is tried again on the next sync. An assignment
// that gets a due date later shows up in the calendar, which needs no page.
//
// The memory belongs to one student: background.js clears it on sign-out and when someone else signs
// in, and doesn't use it while nobody is signed in to Task Hub. Otherwise the next account on this
// browser would miss its assignments without a due date for a day (bug AB#658).
//
// No chrome.* calls here: storage is passed in, so tests/assignment_checks.test.js runs it in Node.
(function (root) {
  const KEY = "checkedAssignments";
  const TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_ENTRIES = 2000; // the oldest go first
  const ID = /^\d{1,12}$/; // a Moodle course module id

  // The entries younger than ttlMs, at most MAX_ENTRIES of the newest. Junk is dropped.
  function prune(checked, now, ttlMs = TTL_MS) {
    const fresh = Object.entries(checked && typeof checked === "object" ? checked : {})
      .filter(([id, at]) => ID.test(id) && Number.isFinite(at) && at <= now && now - at < ttlMs)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_ENTRIES);
    return Object.fromEntries(fresh);
  }

  function createChecks({ storage, now = () => Date.now(), ttlMs = TTL_MS }) {
    async function read() {
      const stored = await storage.get([KEY]);
      return prune(stored[KEY], now(), ttlMs);
    }
    return {
      // The moodle_ids read in the last 24 hours.
      async recentIds() {
        return Object.keys(await read());
      },
      // Remember these moodle_ids as read now.
      async record(ids) {
        const valid = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && ID.test(id));
        if (valid.length === 0) return;
        const checked = await read();
        const at = now();
        for (const id of valid) checked[id] = at;
        await storage.set({ [KEY]: prune(checked, at, ttlMs) });
      },
      // Forget every page: they are read again on the next sync.
      async clear() {
        await storage.set({ [KEY]: {} });
      },
    };
  }

  const api = { KEY, TTL_MS, MAX_ENTRIES, prune, createChecks };
  root.TaskHubAssignmentChecks = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
