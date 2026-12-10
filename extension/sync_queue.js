// The offline queue of scraped assignments (User Story 2.2.4, AB#477).
//
// Every assignment read from Moodle is saved in chrome.storage.local before it is sent to the backend,
// so a dropped connection, a server that is down or a worker that Chrome stops half way loses nothing.
//
// Saved as "syncQueue": { seq, retries, items: [ { id, rev, task, status, attempts, error, rejected, queuedAt } ] }
//   id        the assignment's moodle_id. One item per assignment: a newer copy replaces the older one
//   rev       grows with every copy, so an answer about an old copy never marks the new one as sent
//   status    PENDING  waiting to be sent
//             SYNCED   the backend has it. Removed the next time the queue changes
//             FAILED   the last try failed (`error` says why). Sent again, unless `rejected`:
//             rejected = the backend refused this assignment itself. Sent again only if it changes
//
// When sending fails for now (offline, timeout, 5xx, 429), an alarm tries again after 1, 2, 4, 8, 16 and
// then every 30 minutes. The alarm is set before sending, so it also covers a worker that is stopped
// while it sends. A missing or expired Task Hub login sets no alarm: the queue waits for the student.
//
// The backend recognises an assignment it already has, so sending one twice does no harm.
//
// No chrome.* calls here: storage, the request and the alarm are passed in, so
// tests/sync_queue.test.js runs it in Node.
(function (root) {
  const KEY = "syncQueue";
  const ALARM = "taskhub-sync-retry";
  const STATUS = Object.freeze({ PENDING: "PENDING", SYNCED: "SYNCED", FAILED: "FAILED" });
  const BATCH_SIZE = 200; // the backend's max_tasks_per_sync
  const MAX_ITEMS = 1000; // the oldest go first; chrome.storage.local is not endless
  // An old copy could bring back a deadline that changed since, and the next sync reads Moodle again anyway.
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const MAX_RETRY_MINUTES = 30;
  // Finding one bad assignment among 200 takes about 17 requests. Past this many refusals the rest waits
  // for the next try, so a backend that refuses everything never gets hundreds of requests at once.
  const MAX_REFUSALS = 40;

  // The backend refused what is in the request (and not who sends it, or how often).
  const REJECTED = new Set([400, 413, 422]);
  // The student has to sign in to Task Hub first: trying again by itself won't help.
  const NEEDS_LOGIN = new Set(["NO_TOKEN", "BAD_TOKEN", "AUTH_EXPIRED"]);

  const retryMinutes = (retries) => Math.min(2 ** retries, MAX_RETRY_MINUTES);
  const isSendable = (item) => item.status === STATUS.PENDING || (item.status === STATUS.FAILED && !item.rejected);
  const idOf = (task) => (task.moodle_id ? String(task.moodle_id) : JSON.stringify(task));
  const reasonOf = (error) => String((error && (error.code || error.name)) || "ERROR");

  // One answer for several requests: the last one, with the numbers added up.
  function addUp(answers) {
    const total = { ...answers.at(-1) };
    for (const answer of answers.slice(0, -1)) {
      for (const [key, value] of Object.entries(answer)) {
        if (typeof value === "number") total[key] = (typeof total[key] === "number" ? total[key] : 0) + value;
      }
    }
    return total;
  }

  //   storage   chrome.storage.local
  //   send      async (tasks) => the backend's answer. Throws an error with `code` and `httpStatus` (api.js)
  //   alarm     { set(minutes), clear() }
  function createQueue({ storage, send, alarm, now = () => Date.now(), batchSize = BATCH_SIZE }) {
    async function read() {
      const saved = (await storage.get([KEY]))[KEY];
      const items = saved && Array.isArray(saved.items) ? saved.items.filter((i) => i && i.id && i.task) : [];
      return { seq: (saved && saved.seq) || 0, retries: (saved && saved.retries) || 0, items };
    }

    // Changes of the saved queue run one after the other, so none overwrites another.
    let changes = Promise.resolve();
    function change(fn) {
      const done = changes.then(async () => {
        const queue = await read();
        fn(queue);
        await storage.set({ [KEY]: queue });
        return queue;
      });
      changes = done.catch(() => {});
      return done;
    }

    const isFresh = (item) => now() - item.queuedAt < MAX_AGE_MS;

    // Saves the assignments as PENDING.
    function enqueue(tasks) {
      return change((queue) => {
        const items = new Map(
          queue.items.filter((i) => i.status !== STATUS.SYNCED && isFresh(i)).map((i) => [i.id, i])
        );
        for (const task of tasks) {
          const id = idOf(task);
          const old = items.get(id);
          // Refused before, and nothing changed: it would only be refused again.
          if (old && old.rejected && JSON.stringify(old.task) === JSON.stringify(task)) continue;
          items.delete(id); // a Map keeps the place of an old key: the new copy goes last
          items.set(id, {
            id, rev: ++queue.seq, task, status: STATUS.PENDING, attempts: 0, error: null, rejected: false, queuedAt: now(),
          });
        }
        queue.items = [...items.values()].slice(-MAX_ITEMS);
      });
    }

    // Updates the items of these copies; one that was replaced or removed meanwhile is left alone.
    function mark(sent, fields) {
      const revs = new Set(sent.map((i) => i.rev));
      return change((queue) => {
        for (const item of queue.items) {
          if (!revs.has(item.rev)) continue;
          Object.assign(item, fields);
          if (fields.status !== STATUS.PENDING) item.attempts++;
        }
      });
    }

    async function stillQueued(items) {
      const revs = new Set((await read()).items.map((i) => i.rev));
      return items.filter((i) => revs.has(i.rev));
    }

    // Sends these items. When the backend refuses the request, it is split in two until the assignment
    // to blame is alone, so one bad assignment never blocks the others.
    async function sendItems(items, answers, refusals) {
      const batch = await stillQueued(items); // the queue may have been cleared, or a copy replaced
      if (batch.length === 0) return;
      try {
        answers.push(await send(batch.map((i) => i.task)));
      } catch (error) {
        if (REJECTED.has(error.httpStatus) && ++refusals.count <= MAX_REFUSALS) {
          if (batch.length === 1) {
            refusals.errors.push(error);
            await mark(batch, { status: STATUS.FAILED, error: reasonOf(error), rejected: true });
            return;
          }
          const half = Math.ceil(batch.length / 2);
          await sendItems(batch.slice(0, half), answers, refusals);
          await sendItems(batch.slice(half), answers, refusals);
          return;
        }
        const waits = NEEDS_LOGIN.has(error.code);
        await mark(batch, { status: waits ? STATUS.PENDING : STATUS.FAILED, error: reasonOf(error) });
        throw error;
      }
      await mark(batch, { status: STATUS.SYNCED, error: null });
    }

    async function sendAll() {
      const { items, retries } = await read();
      if (!items.some((i) => isSendable(i) && isFresh(i))) {
        await alarm.clear();
        return null;
      }
      await alarm.set(retryMinutes(retries));
      await change((queue) => {
        queue.items = queue.items.filter((i) => i.status !== STATUS.SYNCED && isFresh(i));
      });

      const answers = [];
      const refusals = { count: 0, errors: [] }; // refused requests / refused assignments
      const tried = new Set();
      try {
        for (;;) {
          // Read again each time: assignments may have been added while the last batch was sent.
          const next = (await read()).items.filter((i) => isSendable(i) && !tried.has(i.rev)).slice(0, batchSize);
          if (next.length === 0) break;
          for (const item of next) tried.add(item.rev);
          await sendItems(next, answers, refusals);
        }
      } catch (error) {
        if (NEEDS_LOGIN.has(error.code)) {
          await alarm.clear();
        } else {
          await alarm.set(retryMinutes(retries));
          await change((queue) => {
            queue.retries = retries + 1;
          });
        }
        throw error;
      }

      await alarm.clear();
      await change((queue) => {
        queue.retries = 0;
      });
      if (answers.length > 0) return { ...addUp(answers), ...(refusals.errors.length > 0 ? { rejected: refusals.errors.length } : {}) };
      if (refusals.errors.length > 0) throw refusals.errors[0];
      return null; // the queue was cleared meanwhile
    }

    // Sends everything that waits. One at a time: a call during another one starts after it.
    // Returns the backend's answer, or null when there was nothing to send. Throws when it failed.
    let sending = Promise.resolve();
    function flush() {
      const done = sending.then(sendAll);
      sending = done.catch(() => {});
      return done;
    }

    // Forgets everything, also what is about to be sent. For signing out: the assignments of one
    // student must not be sent with the login of the next.
    async function clear() {
      await change((queue) => {
        queue.items = [];
        queue.retries = 0;
      });
      await alarm.clear();
    }

    return { enqueue, flush, clear, items: async () => (await read()).items };
  }

  const api = { KEY, ALARM, STATUS, BATCH_SIZE, MAX_ITEMS, MAX_AGE_MS, MAX_RETRY_MINUTES, MAX_REFUSALS, retryMinutes, createQueue };
  root.TaskHubQueue = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
