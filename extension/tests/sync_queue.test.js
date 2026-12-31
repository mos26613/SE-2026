// The offline queue (User Story 2.2.4, AB#477): the queue itself with fakes, then the real background.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const Q = require("../sync_queue.js");
const { fakeStorage, loadBackground, flush, TEST_JWT } = require("./helpers/background_harness.js");

const task = (id, extra = {}) => ({
  moodle_id: String(id), title: `HW ${id}`, course_name: "Algorithms", moodle_course_id: "10", ...extra,
});
const many = (n) => Array.from({ length: n }, (_, i) => task(i + 1));
const fail = (code, httpStatus = null) => Object.assign(new Error(code), { code, httpStatus });

// A queue with fake storage, backend, alarm and clock. Change `ctx.send` to change the backend's answer.
function setup({ storage = fakeStorage(), send } = {}) {
  const ctx = { storage, sent: [], alarm: null, alarms: [], time: 1_800_000_000_000 };
  ctx.send = send || (async (tasks) => ({ synced: tasks.length }));
  ctx.queue = Q.createQueue({
    storage,
    now: () => ctx.time,
    send: async (tasks) => {
      ctx.sent.push(tasks.map((t) => t.moodle_id));
      return ctx.send(tasks);
    },
    alarm: {
      set: async (minutes) => { ctx.alarm = minutes; ctx.alarms.push(minutes); },
      clear: async () => { ctx.alarm = null; },
    },
  });
  ctx.statuses = async () => Object.fromEntries((await ctx.queue.items()).map((i) => [i.id, i.status]));
  return ctx;
}
const offline = async () => { throw fail("NETWORK"); };

// The queue itself
test("a task is saved as PENDING before it is sent, and SYNCED after", async () => {
  const c = setup();
  await c.queue.enqueue([task(1)]);
  assert.deepEqual(await c.statuses(), { 1: "PENDING" });
  assert.equal(c.sent.length, 0);
  assert.deepEqual(await c.queue.flush(), { synced: 1 });
  assert.deepEqual(await c.statuses(), { 1: "SYNCED" });
  assert.equal(c.alarm, null);
  assert.equal(await c.queue.flush(), null, "nothing is left to send");
  assert.equal(c.sent.length, 1);
});

test("SYNCED tasks leave the queue at the next change", async () => {
  const c = setup();
  await c.queue.enqueue([task(1)]);
  await c.queue.flush();
  await c.queue.enqueue([task(2)]);
  assert.deepEqual(await c.statuses(), { 2: "PENDING" });
});

test("a dropped connection keeps every task as FAILED with the reason, and they are sent when it is back", async () => {
  const c = setup({ send: offline });
  await c.queue.enqueue(many(3));
  await assert.rejects(c.queue.flush(), { code: "NETWORK" });
  for (const item of await c.queue.items()) {
    assert.deepEqual([item.status, item.error, item.rejected, item.attempts], ["FAILED", "NETWORK", false, 1]);
  }
  assert.equal(c.alarm, 1);
  c.send = async (tasks) => ({ synced: tasks.length });
  assert.deepEqual(await c.queue.flush(), { synced: 3 });
  assert.equal(c.alarm, null);
});

for (const [code, status] of [["TIMEOUT", null], ["SERVER", 503], ["HTTP", 429]]) {
  test(`${code} ${status || ""} is tried again later`, async () => {
    const c = setup({ send: async () => { throw fail(code, status); } });
    await c.queue.enqueue(many(2));
    await assert.rejects(c.queue.flush(), { code });
    assert.equal(c.sent.length, 1, "not split");
    assert.equal(c.alarm, 1);
    assert.deepEqual(await c.statuses(), { 1: "FAILED", 2: "FAILED" });
  });
}

test("the wait doubles from 1 to 30 minutes, and starts over after a success", async () => {
  const c = setup({ send: offline });
  await c.queue.enqueue([task(1)]);
  const waits = [];
  for (let i = 0; i < 7; i++) {
    await assert.rejects(c.queue.flush());
    waits.push(c.alarm);
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 30, 30]);
  c.send = async () => ({ synced: 1 });
  await c.queue.flush();
  c.send = offline;
  await c.queue.enqueue([task(2)]);
  await assert.rejects(c.queue.flush());
  assert.equal(c.alarm, 1);
});

test("the worker stopped while sending: the alarm was already set, and a new worker sends the task", async () => {
  const storage = fakeStorage();
  const dead = setup({ storage, send: () => new Promise(() => {}) });
  await dead.queue.enqueue([task(1)]);
  dead.queue.flush(); // never ends
  while (dead.sent.length === 0) await new Promise(setImmediate);
  assert.equal(dead.alarm, 1);
  const next = setup({ storage });
  assert.deepEqual(await next.statuses(), { 1: "PENDING" });
  await next.queue.flush();
  assert.deepEqual(next.sent, [["1"]]);
});

test("at most 200 tasks per request, and the answers are added up", async () => {
  const c = setup();
  await c.queue.enqueue(many(450));
  assert.deepEqual(await c.queue.flush(), { synced: 450 });
  assert.deepEqual(c.sent.map((s) => s.length), [200, 200, 50]);
});

test("a connection lost between two batches: only what was not sent is sent again", async () => {
  const c = setup();
  let calls = 0;
  c.send = async (tasks) => { if (++calls === 2) throw fail("NETWORK"); return { synced: tasks.length }; };
  await c.queue.enqueue(many(250));
  await assert.rejects(c.queue.flush());
  assert.deepEqual(await c.queue.flush(), { synced: 50 });
  assert.equal(c.sent.at(-1)[0], "201");
});

for (const status of [400, 413, 422]) {
  test(`one task the backend refuses (${status}) does not block the others`, async () => {
    const c = setup();
    c.send = async (tasks) => {
      if (tasks.some((t) => t.moodle_id === "7")) throw fail("HTTP", status);
      return { synced: tasks.length };
    };
    await c.queue.enqueue(many(10));
    assert.deepEqual(await c.queue.flush(), { synced: 9, rejected: 1 });
    const bad = (await c.queue.items()).filter((i) => i.status !== "SYNCED");
    assert.deepEqual(bad.map((i) => [i.id, i.status, i.rejected, i.error]), [["7", "FAILED", true, "HTTP"]]);
    assert.equal(c.alarm, null, "trying the same task again would not help");
  });
}

test("a refused task is sent again only after it changed", async () => {
  const c = setup({ send: async () => { throw fail("HTTP", 422); } });
  await c.queue.enqueue([task(1)]);
  await assert.rejects(c.queue.flush(), { httpStatus: 422 });
  await c.queue.enqueue([task(1)]);
  assert.equal(await c.queue.flush(), null);
  assert.equal(c.sent.length, 1);
  c.send = async () => ({ synced: 1 });
  await c.queue.enqueue([task(1, { title: "Fixed" })]);
  assert.deepEqual(await c.queue.flush(), { synced: 1 });
});

test("a backend that refuses everything does not get hundreds of requests", async () => {
  const c = setup({ send: async () => { throw fail("HTTP", 422); } });
  await c.queue.enqueue(many(200));
  await assert.rejects(c.queue.flush(), { httpStatus: 422 });
  assert.equal(c.sent.length, Q.MAX_REFUSALS + 1);
  assert.equal(c.alarm, 1, "the rest waits for the next try");
});

for (const code of ["NO_TOKEN", "BAD_TOKEN", "AUTH_EXPIRED"]) {
  test(`${code}: the tasks wait for the login, with no retries by themselves`, async () => {
    const c = setup({ send: async () => { throw fail(code, code === "AUTH_EXPIRED" ? 401 : null); } });
    await c.queue.enqueue([task(1)]);
    await assert.rejects(c.queue.flush(), { code });
    assert.deepEqual(await c.statuses(), { 1: "PENDING" });
    assert.equal(c.alarm, null);
    c.send = async () => ({ synced: 1 });
    assert.deepEqual(await c.queue.flush(), { synced: 1 });
  });
}

test("a newer copy replaces the older one: only the newest is sent", async () => {
  const c = setup();
  await c.queue.enqueue([task(1, { title: "old" }), task(2)]);
  await c.queue.enqueue([task(1, { title: "new" })]);
  let got;
  c.send = async (tasks) => { got = tasks; return { synced: tasks.length }; };
  await c.queue.flush();
  assert.deepEqual(got.map((t) => t.title), ["HW 2", "new"]);
});

test("a copy replaced while the old one is being sent is sent too, not marked SYNCED by mistake", async () => {
  const c = setup();
  const titles = [];
  c.send = async (tasks) => {
    titles.push(tasks[0].title);
    if (titles.length === 1) await c.queue.enqueue([task(1, { title: "new" })]);
    return { synced: 1 };
  };
  await c.queue.enqueue([task(1, { title: "old" })]);
  await c.queue.flush();
  assert.deepEqual(titles, ["old", "new"]);
  assert.deepEqual(await c.statuses(), { 1: "SYNCED" });
});

test("two flushes at once send each task once", async () => {
  const c = setup();
  await c.queue.enqueue(many(3));
  const [a, b] = await Promise.all([c.queue.flush(), c.queue.flush()]);
  assert.deepEqual([a, b], [{ synced: 3 }, null]);
  assert.equal(c.sent.length, 1);
});

test("enqueues at the same moment lose nothing", async () => {
  const c = setup();
  await Promise.all(many(10).map((t) => c.queue.enqueue([t])));
  assert.equal((await c.queue.items()).length, 10);
});

test("clear() forgets everything, also the batches still waiting in a running send", async () => {
  const c = setup();
  c.send = async (tasks) => { await c.queue.clear(); return { synced: tasks.length }; };
  await c.queue.enqueue(many(300));
  await c.queue.flush();
  assert.equal(c.sent.length, 1);
  assert.deepEqual(await c.queue.items(), []);
  assert.equal(c.alarm, null);
});

test("tasks older than 7 days are not sent, and at most 1000 are kept (the newest)", async () => {
  const c = setup();
  await c.queue.enqueue([task("old")]);
  c.time += Q.MAX_AGE_MS;
  assert.equal(await c.queue.flush(), null);
  await c.queue.enqueue(many(1005));
  const items = await c.queue.items();
  assert.equal(items.length, Q.MAX_ITEMS);
  assert.equal(items[0].id, "6");
});

test("damaged data in storage counts as an empty queue", async () => {
  for (const bad of [null, "x", 5, {}, { items: "x" }, { items: [null, 1, {}, { id: "1" }] }]) {
    const c = setup({ storage: fakeStorage({ syncQueue: bad }) });
    assert.equal(await c.queue.flush(), null);
    await c.queue.enqueue([task(1)]);
    assert.deepEqual(await c.queue.flush(), { synced: 1 });
  }
});

// The real background.js
const ok = () => ({ ok: true, status: 200, json: async () => ({ synced: 1 }) });
const down = () => { throw new TypeError("Failed to fetch"); };
const RETRY = { name: Q.ALARM };

async function start(t, options = {}) {
  const net = { answer: options.answer || ok };
  const bg = await loadBackground({ ...options, fetchImpl: (url, init) => net.answer(url, init) });
  t.after(bg.restore);
  bg.net = net;
  return bg;
}
async function sync(bg, tasks = [task(1)]) {
  bg.storage.data.lastMoodleFetch = 0;
  const slot = await bg.send({ type: "SYNC_SLOT_REQUEST" });
  return bg.send({ type: "SCRAPED_DATA", payload: tasks, isManual: false, token: slot.token });
}

test("background: offline, then the alarm sends the saved task and updates the status and badge", async (t) => {
  const bg = await start(t, { answer: down });
  assert.equal((await sync(bg)).success, false);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
  assert.equal(bg.storage.data.syncQueue.items[0].status, "FAILED");
  assert.deepEqual(bg.alarms, { [Q.ALARM]: 1 });

  bg.net.answer = ok;
  await bg.listeners.alarm(RETRY);
  assert.deepEqual(bg.fetches.at(-1).body, { tasks: [task(1)] });
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
  assert.ok(bg.storage.data.lastSyncTime);
  assert.equal(bg.badge.text, "✓");
  assert.deepEqual(bg.alarms, {});
});

for (const event of ["alarm", "startup", "installed"]) {
  test(`background: a new worker sends what the stopped one left (${event})`, async (t) => {
    const first = await start(t, { answer: down });
    await sync(first);
    const next = await start(t, { storage: first.storage });
    await next.listeners[event](event === "alarm" ? RETRY : { reason: "update" });
    assert.equal(next.fetches.length, 1);
    assert.equal(next.storage.data.syncStatus, "CONNECTED");
  });
}

test("background: a worker stopped in the middle of a sync does not stay on SYNCING", async (t) => {
  const dead = await start(t, { answer: () => new Promise(() => {}) });
  sync(dead);
  while (dead.fetches.length === 0) await new Promise(setImmediate);
  assert.equal(dead.storage.data.syncStatus, "SYNCING");
  const next = await start(t, { storage: dead.storage });
  await next.listeners.alarm(RETRY);
  assert.equal(next.fetches.length, 1);
  assert.equal(next.storage.data.syncStatus, "CONNECTED");
});

test("background: another alarm, or an empty queue, sends and saves nothing", async (t) => {
  const bg = await start(t, { answer: down });
  await bg.listeners.alarm(RETRY);
  assert.equal(bg.fetches.length, 0);
  assert.equal(bg.storage.data.syncStatus, undefined);
  await sync(bg);
  const before = bg.fetches.length;
  await bg.listeners.alarm({ name: "something-else" });
  assert.equal(bg.fetches.length, before);
});

test("background: a retry that fails again waits longer and never throws", async (t) => {
  const bg = await start(t, { answer: down });
  await sync(bg);
  await bg.listeners.alarm(RETRY);
  assert.deepEqual(bg.alarms, { [Q.ALARM]: 2 });
  assert.equal(bg.storage.data.syncStatus, "ERROR");
});

for (const status of ["LOGGED_OUT", "SESSION_EXPIRED"]) {
  test(`background: a retry sends the tasks but keeps the ${status} warning`, async (t) => {
    const bg = await start(t, { answer: down });
    await sync(bg);
    bg.storage.data.syncStatus = status;
    await bg.listeners.alarm(RETRY); // fails
    assert.equal(bg.storage.data.syncStatus, status);
    bg.net.answer = ok;
    await bg.listeners.alarm(RETRY);
    assert.equal(bg.storage.data.syncStatus, status);
    assert.equal(bg.storage.data.syncQueue.items[0].status, "SYNCED");
    assert.ok(bg.storage.data.lastSyncTime);
  });
}

// Signing in and out (US 2.4.5): one student's tasks are never sent with another's login.
const ANNA = "anna@example.com";
const BEN = "ben@example.com";
const tokenOf = (email) => ["accessheader", `${email.split("@")[0]}payload`, "accesssignature"].join(".");
const json = (status, body = {}) => ({ ok: status < 400, status, json: async () => body });

// A backend with sign-in. `world.sync` answers /tasks/sync and `world.refresh` /auth/refresh.
async function students(t, storage = fakeStorage()) {
  const world = { sync: ok, refresh: () => json(401) };
  const bg = await start(t, {
    storage,
    answer: (url, init) => {
      if (url.endsWith("/auth/login")) {
        const { email } = JSON.parse(init.body);
        return json(200, { access_token: tokenOf(email), refresh_token: "r", email });
      }
      return url.endsWith("/auth/refresh") ? world.refresh() : world.sync(url, init);
    },
  });
  const popup = (message) => new Promise((resolve) => bg.listeners.message(message, { url: "chrome-extension://id/popup.html" }, resolve));
  Object.assign(world, {
    bg,
    signIn: async (email) => {
      assert.equal((await popup({ type: "SIGN_IN", email, password: "x" })).success, true);
      // Signing in sends the queue without waiting for it: wait until nothing happens any more.
      for (let before = -1; before !== bg.storage.writes.length;) {
        before = bg.storage.writes.length;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    // The next student agrees to the notice again before signing in (AB#666).
    signOut: async () => {
      assert.equal((await popup({ type: "SIGN_OUT" })).success, true);
      assert.equal((await popup({ type: "GIVE_CONSENT" })).success, true);
    },
    // Every task the backend was sent, as "whose token: task id".
    sent: () => bg.fetches.filter((f) => f.url.endsWith("/tasks/sync")).flatMap((f) =>
      f.body.tasks.map((x) => `${f.headers.Authorization.includes("anna") ? "anna" : "ben"}: ${x.moodle_id}`)),
    ids: () => ((bg.storage.data.syncQueue || {}).items || []).map((i) => i.id),
  });
  return world;
}

test("signing out empties the queue and cancels the retry", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  w.sync = down;
  await sync(w.bg);
  assert.deepEqual(w.ids(), ["1"]);
  assert.deepEqual(w.bg.alarms, { [Q.ALARM]: 1 });
  await w.signOut();
  assert.deepEqual(w.ids(), []);
  assert.deepEqual(w.bg.alarms, {});
  w.sync = ok;
  await w.signIn(BEN);
  assert.ok(!w.sent().some((s) => s.startsWith("ben")));
});

test("signing out works even when the queue can't be emptied, and the next student still gets nothing", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  w.sync = down;
  await sync(w.bg);
  const { set } = w.bg.storage;
  w.bg.storage.set = async (items) => { if ("syncQueue" in items) throw new Error("storage"); return set(items); };
  await w.signOut();
  w.bg.storage.set = set;
  w.sync = ok;
  await w.signIn(BEN);
  assert.ok(!w.sent().some((s) => s.startsWith("ben")));
  assert.deepEqual(w.ids(), []);
});

test("a login that expired: the same student signs in again, and the queue is sent at once", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  w.sync = () => json(401);
  await sync(w.bg);
  assert.equal(w.bg.storage.data.syncStatus, "AUTH_EXPIRED");
  assert.deepEqual(w.ids(), ["1"]);
  assert.deepEqual(w.bg.alarms, {});
  w.sync = ok;
  await w.signIn(ANNA.toUpperCase());
  assert.equal(w.sent().length, 2);
  assert.equal(w.bg.storage.data.syncStatus, "CONNECTED");
});

test("a login that expired: another student signs in, and gets none of the first one's tasks", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  w.sync = () => json(401);
  await sync(w.bg);
  w.sync = ok;
  await w.signIn(BEN);
  assert.deepEqual(w.ids(), []);
  await sync(w.bg, [task(2)]);
  assert.deepEqual(w.sent(), ["anna: 1", "ben: 2"]);
});

test("nobody signed in: nothing is saved or sent, so the next student gets nothing", async (t) => {
  const w = await students(t);
  await sync(w.bg);
  assert.equal(w.bg.storage.data.syncStatus, "NO_TOKEN");
  assert.deepEqual(w.ids(), []);
  await w.signIn(BEN);
  assert.deepEqual(w.sent(), []);
});

test("another student signs in while a request is being sent: the rest of the queue is not sent as them", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  let switched = null;
  w.sync = () => {
    if (!switched) switched = w.signOut();
    return switched.then(ok);
  };
  await sync(w.bg, many(450));
  await w.signIn(BEN);
  assert.equal(w.sent().length, 200);
  assert.ok(w.sent().every((s) => s.startsWith("anna")));
});

test("another student signs in while the login is refreshed: the request is not sent again as them", async (t) => {
  const w = await students(t);
  await w.signIn(ANNA);
  w.sync = (url, init) => (init.headers.Authorization.includes("anna") ? json(401) : ok());
  let signedIn;
  w.refresh = async () => {
    await w.signOut();
    signedIn = w.signIn(BEN); // its retry waits behind this sync
    while (!w.bg.fetches.some((f) => f.url.endsWith("/auth/login") && f.body.email === BEN)) await new Promise(setImmediate);
    await flush();
    return json(200, { access_token: tokenOf(ANNA), refresh_token: "r2", email: ANNA });
  };
  await sync(w.bg);
  await signedIn;
  assert.deepEqual(w.sent(), ["anna: 1"]);
});

test("the queue's owner is not readable in storage", async (t) => {
  const w = await students(t);
  w.sync = down;
  await w.signIn(ANNA);
  await sync(w.bg);
  assert.ok(!JSON.stringify(w.bg.storage.data).includes(ANNA));
});

test("background: storage that can't hold the queue does not stop the sync", async (t) => {
  const storage = fakeStorage({ jwtToken: TEST_JWT });
  const set = storage.set;
  storage.set = async (items) => {
    if ("syncQueue" in items) throw new Error("QUOTA_BYTES quota exceeded");
    return set(items);
  };
  const bg = await start(t, { storage });
  assert.equal((await sync(bg)).success, true);
  assert.equal(bg.fetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
});

test("background: alarms that fail do not stop the sync", async (t) => {
  const bg = await start(t);
  bg.chrome.alarms.create = bg.chrome.alarms.clear = async () => { throw new Error("no alarms"); };
  assert.equal((await sync(bg)).success, true);
});

test("background: tasks the backend keeps refusing stay an error, without sending them again", async (t) => {
  const bg = await start(t, { answer: () => ({ ok: false, status: 422, json: async () => ({}) }) });
  assert.equal((await sync(bg)).success, false);
  assert.equal((await sync(bg)).success, false);
  assert.equal(bg.fetches.length, 1);
  assert.equal(bg.storage.data.syncStatus, "ERROR");
  assert.equal(bg.storage.data.syncLock, null);
});

test("background: the queue holds no login token", async (t) => {
  const bg = await start(t, { answer: down });
  await sync(bg);
  assert.ok(!JSON.stringify(bg.storage.data.syncQueue).includes(TEST_JWT));
});
