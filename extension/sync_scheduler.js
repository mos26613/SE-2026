// Debounced & throttled sync scheduler (User Story 2.2.3, AB#476).
//
// Every Moodle page runs content.js, so reloads, new tabs and tab switches could each ask
// Moodle for the same data. This scheduler, owned by the background service worker, is the
// only place that decides whether a sync may start:
//   - a passive sync (page load) runs at most once per 15 minutes          (Task 526)
//   - only one sync runs at a time; requests during a sync are refused     (Task 527)
//   - the end of a sync is saved in one storage write, with the lock freed (Task 528)
//
// How it fits together: content.js asks for a slot ("SYNC_SLOT_REQUEST") before it asks
// Moodle anything. A granted slot comes with a token; the scraped tasks come back with that
// token, and background.js calls finish(token, update) when the sync is over.
//
// Two guards, because a Manifest V3 service worker can be stopped between events:
//   - inside one worker, requests are queued (one at a time), so two tabs loading at the
//     same moment can't both read "nothing is running" before either writes the lock;
//   - the lock itself is in chrome.storage.local with a start time, so a worker that was
//     stopped mid-sync doesn't block syncing forever: the lock expires after LOCK_TTL_MS.
//
// No chrome.* calls at load time: the storage area and the clock are passed in, so
// extension/tests/sync_scheduler.test.js runs it with fakes and no browser.
(function (root) {
  const MIN_INTERVAL_MS = 15 * 60 * 1000; // NFR-9: at most one passive sync per 15 minutes
  // Longer than the slowest real sync (Moodle fetch + backend, whose Gemini call can take up
  // to 60 s and is retried once), so a slow sync is never mistaken for a dead one.
  const LOCK_TTL_MS = 3 * 60 * 1000;

  const KEYS = { LOCK: "syncLock", LAST_FETCH: "lastMoodleFetch" };
  const REASONS = { THROTTLED: "THROTTLED", IN_PROGRESS: "IN_PROGRESS" };

  // Whether a lock record still holds. A lock from the future (clock moved back) or past its
  // time-to-live belongs to a sync that will never finish.
  function isLockActive(lock, now, ttlMs = LOCK_TTL_MS) {
    if (!lock || !Number.isFinite(lock.startedAt)) return false;
    if (lock.startedAt > now) return false;
    return now - lock.startedAt < ttlMs;
  }

  // Milliseconds until a passive sync may run again; 0 means now. lastFetch is when the last
  // sync (passive or Sync Now) started asking Moodle.
  function msUntilPassiveDue(lastFetch, now, intervalMs = MIN_INTERVAL_MS) {
    if (!Number.isFinite(lastFetch) || lastFetch <= 0) return 0;
    if (lastFetch > now) return 0; // clock moved back: don't stay blocked
    return Math.max(0, lastFetch + intervalMs - now);
  }

  function createScheduler({
    storage, // chrome.storage.local, or a fake with async get(keys) / set(items)
    now = () => Date.now(),
    intervalMs = MIN_INTERVAL_MS,
    lockTtlMs = LOCK_TTL_MS,
    makeToken = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  }) {
    // One request at a time inside this worker: each step waits for the one before it.
    let queue = Promise.resolve();
    function serialized(fn) {
      const result = queue.then(fn);
      queue = result.catch(() => {});
      return result;
    }

    // Ask to start a sync. Passive requests respect the 15-minute window; Sync Now (manual)
    // skips it but still waits its turn behind a running sync. A granted request starts the
    // window, so page loads right after it don't ask Moodle again for the same data.
    function requestSlot({ manual = false } = {}) {
      return serialized(async () => {
        const t = now();
        const stored = await storage.get([KEYS.LOCK, KEYS.LAST_FETCH]);
        const lock = stored[KEYS.LOCK];

        if (isLockActive(lock, t, lockTtlMs)) {
          return { granted: false, reason: REASONS.IN_PROGRESS, retryInMs: lock.startedAt + lockTtlMs - t };
        }
        if (!manual) {
          const wait = msUntilPassiveDue(stored[KEYS.LAST_FETCH], t, intervalMs);
          if (wait > 0) return { granted: false, reason: REASONS.THROTTLED, retryInMs: wait };
        }

        const token = makeToken();
        await storage.set({
          [KEYS.LOCK]: { token, startedAt: t, manual: Boolean(manual) },
          [KEYS.LAST_FETCH]: t,
        });
        return { granted: true, token };
      });
    }

    // End a sync: free the lock and save `update` (status, lastSyncTime...) in ONE write, so
    // the popup never sees a new time with an old status or the other way round. A token
    // that no longer owns the lock (it expired and someone else took over) frees nothing;
    // its update is still saved, because the sync itself did happen.
    function finish(token, update = {}) {
      return serialized(async () => {
        const stored = await storage.get([KEYS.LOCK]);
        const ownsLock = Boolean(token) && stored[KEYS.LOCK]?.token === token;
        const items = { ...update };
        if (ownsLock) items[KEYS.LOCK] = null;
        if (Object.keys(items).length > 0) await storage.set(items);
        return { released: ownsLock };
      });
    }

    // Whether this token is the sync currently allowed to run.
    function holds(token) {
      return serialized(async () => {
        const stored = await storage.get([KEYS.LOCK]);
        const lock = stored[KEYS.LOCK];
        return Boolean(token) && lock?.token === token && isLockActive(lock, now(), lockTtlMs);
      });
    }

    return { requestSlot, finish, holds };
  }

  const api = { createScheduler, isLockActive, msUntilPassiveDue, MIN_INTERVAL_MS, LOCK_TTL_MS, KEYS, REASONS };
  root.TaskHubScheduler = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
