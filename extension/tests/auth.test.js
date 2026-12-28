// Signing in to Task Hub from the popup (User Story 2.4.5, AB#590, Task 594).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
//
// The real background.js with a fake `chrome` and a fake backend (helpers/background_harness.js):
// signing in, the automatic refresh, a refresh that fails, and signing out. The form is in popup.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const { MSG } = require("../messages.js");
const Api = require("../api.js");
const { SESSION } = require("../auth.js");
const { storageKey, createSecureStorage } = require("../secure_storage.js");
const { loadBackground, fakeStorage, TEST_JWT } = require("./helpers/background_harness.js");

const EMAIL = "student@example.com";
const PASSWORD = "Sup3r-private-pass";
const TASKS = [{ moodle_id: "1", title: "Homework", due_date: "2026-12-20T21:59:00.000Z" }];
// Shaped like JWTs; built from parts so the secret scanner (Gitleaks) does not take them for real ones.
const jwt = (name) => ["accessheader", `${name}payload`, "accesssignature"].join(".");
const OLD = { access: jwt("old"), refresh: "refresh-old-value" };
const NEW = { access: jwt("new"), refresh: "refresh-new-value" };

const json = (status, body = {}) => ({ ok: status < 400, status, json: async () => body });
const tokens = (pair) => json(200, { access_token: pair.access, refresh_token: pair.refresh, token_type: "bearer", expires_in: 3600, email: EMAIL });

// A fake backend: one answer (or function) per path. /tasks/sync accepts only `valid` tokens.
function backend({ login, refresh, valid = [] } = {}) {
  return (url, init) => {
    if (url.endsWith("/auth/login")) return typeof login === "function" ? login() : login;
    if (url.endsWith("/auth/refresh")) return typeof refresh === "function" ? refresh(JSON.parse(init.body)) : refresh;
    const token = init.headers.Authorization.replace("Bearer ", "");
    return valid.includes(token) ? json(200, { synced: 1 }) : json(401, { detail: "Invalid or expired token" });
  };
}

async function signedInStorage(pair = OLD, extra = {}) {
  const storage = fakeStorage(extra);
  await createSecureStorage({ storage, keyStore: storage.keyStore })
    .setSecret(SESSION, JSON.stringify({ accessToken: pair.access, refreshToken: pair.refresh, email: EMAIL }));
  return storage;
}

async function start(t, options) {
  const logged = [];
  const original = { error: console.error, log: console.log, info: console.info, warn: console.warn };
  for (const level of Object.keys(original)) console[level] = (...args) => logged.push(args.map(String).join(" "));
  const bg = await loadBackground({ tabs: { forceScrape: () => ({ tasks: TASKS }) }, ...options });
  t.after(() => {
    Object.assign(console, original);
    bg.restore();
  });
  // A message from the popup: no tab, unlike a content script.
  const popup = (message) => new Promise((resolve) => bg.listeners.message(message, { url: "chrome-extension://id/popup.html" }, resolve));
  return {
    ...bg, logged, popup,
    signIn: () => popup({ type: MSG.SIGN_IN, email: EMAIL, password: PASSWORD }),
    state: async () => (await popup({ type: MSG.GET_SIGN_IN_STATE })).data,
    sync: () => bg.send({ type: MSG.MANUAL_SYNC_TRIGGER }),
    paths: () => bg.fetches.map((f) => f.url.replace(Api.API_BASE_URL, "")),
    session: async () => JSON.parse(await bg.secrets.getSecret(SESSION)),
  };
}

const SIGNED_OUT = { signedIn: false, email: null };

// --- Signing in (Task 591) ---

test("signing in calls POST /api/auth/login, and the next sync uses the new token", async (t) => {
  const bg = await start(t, { storage: fakeStorage({ syncStatus: "NO_TOKEN", lastMoodleFetch: 5 }), fetchImpl: backend({ login: tokens(NEW), valid: [NEW.access] }) });
  assert.deepEqual(await bg.state(), SIGNED_OUT);
  assert.deepEqual(await bg.signIn(), { success: true, data: { signedIn: true, email: EMAIL } });

  const [login] = bg.fetches;
  assert.equal(login.url, `${Api.API_BASE_URL}/auth/login`);
  assert.equal(login.init.method, "POST");
  assert.deepEqual(login.body, { email: EMAIL, password: PASSWORD });
  assert.equal(login.headers.Authorization, undefined);
  assert.equal(login.init.credentials, "omit");
  assert.equal(login.init.redirect, "error");

  assert.deepEqual(await bg.state(), { signedIn: true, email: EMAIL });
  assert.equal(bg.storage.data.syncStatus, "NOT_SYNCED", "the warning is gone");
  assert.equal(bg.storage.data.lastMoodleFetch, 0, "the next Moodle page syncs right away");
  assert.equal(bg.badge.text, "");
  assert.equal((await bg.sync()).success, true);
  assert.equal(bg.fetches.at(-1).headers.Authorization, `Bearer ${NEW.access}`);
});

test("the password and the tokens are never saved as text, sent back to the popup or logged", async (t) => {
  const bg = await start(t, { storage: fakeStorage({}), fetchImpl: backend({ login: tokens(OLD), refresh: () => json(500) }) });
  const answer = await bg.signIn();
  await bg.sync(); // 401, and a refresh that fails: both logged
  const seen = JSON.stringify([bg.storage.data, bg.storage.writes, bg.broadcasts, answer, bg.logged]);
  for (const secret of [PASSWORD, OLD.access, OLD.refresh, EMAIL]) {
    assert.ok(!seen.replace(JSON.stringify(answer), "").includes(secret), secret);
    if (secret !== EMAIL) assert.ok(!JSON.stringify(answer).includes(secret), secret);
  }
  assert.ok(bg.logged.length > 0);
  const saved = await bg.session();
  assert.deepEqual(Object.keys(saved).sort(), ["accessToken", "email", "refreshToken"]);
  assert.ok(bg.storage.data[storageKey(SESSION)].iv, "encrypted (US 2.4.3)");
});

for (const [what, response, code] of [
  ["a wrong password", () => json(401, { detail: "Incorrect email or password." }), "BAD_CREDENTIALS"],
  ["an email that was not verified", () => json(403, { detail: "Please verify your email first" }), "EMAIL_NOT_VERIFIED"],
  ["a malformed email", () => json(422, { detail: [] }), "INVALID_EMAIL"],
  ["too many attempts", () => json(429), "TOO_MANY_ATTEMPTS"],
  ["a server error", () => json(502), "SERVER"],
  ["a server that refuses plain HTTP", () => json(403, { detail: Api.HTTPS_REQUIRED }), "INSECURE_URL"],
  ["an answer without tokens", () => json(200, {}), "SERVER"],
  ["no connection", () => { throw new TypeError("Failed to fetch"); }, "NETWORK"],
]) {
  test(`signing in with ${what}: a message in Hebrew, and nothing is saved`, async (t) => {
    const bg = await start(t, { storage: fakeStorage({ syncStatus: "NO_TOKEN" }), fetchImpl: backend({ login: response }) });
    assert.deepEqual(await bg.signIn(), { success: false, error: Api.MESSAGES[code] });
    assert.match(Api.MESSAGES[code], /[א-ת]/);
    assert.deepEqual(await bg.state(), SIGNED_OUT);
    assert.equal(bg.storage.data.syncStatus, "NO_TOKEN");
    assert.deepEqual(bg.paths(), ["/auth/login"], "a refused sign-in is not retried");
  });
}

test("a wrong password does not sign out who was signed in", async (t) => {
  const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ login: json(401) }) });
  await bg.signIn();
  assert.equal((await bg.session()).accessToken, OLD.access);
});

test("a page's content script cannot sign in, sign out or ask who is signed in", async (t) => {
  const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ login: tokens(NEW) }) });
  for (const message of [{ type: MSG.SIGN_IN, email: EMAIL, password: PASSWORD }, { type: MSG.SIGN_OUT }, { type: MSG.GET_SIGN_IN_STATE }]) {
    assert.deepEqual(await bg.send(message), { success: false, error: "Not allowed" });
  }
  assert.equal(bg.fetches.length, 0);
  assert.equal((await bg.session()).accessToken, OLD.access);
});

// --- The automatic refresh (Task 592) ---

test("an expired access token is refreshed, the sync is retried once, and the new pair is saved", async (t) => {
  const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ refresh: tokens(NEW), valid: [NEW.access] }) });
  const answer = await bg.sync();
  assert.equal(answer.success, true);
  assert.deepEqual(bg.paths(), ["/tasks/sync", "/auth/refresh", "/tasks/sync"]);
  assert.deepEqual(bg.fetches[1].body, { refresh_token: OLD.refresh });
  assert.deepEqual(bg.fetches[2].body, { tasks: TASKS });
  assert.equal(bg.storage.data.syncStatus, "CONNECTED");
  assert.deepEqual(await bg.session(), { accessToken: NEW.access, refreshToken: NEW.refresh, email: EMAIL });
});

test("a token that works is not refreshed", async (t) => {
  const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ valid: [OLD.access] }) });
  await bg.sync();
  assert.deepEqual(bg.paths(), ["/tasks/sync"]);
});

test("the sync is retried only once, even when the new token is refused too", async (t) => {
  const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ refresh: tokens(NEW) }) });
  const answer = await bg.sync();
  assert.equal(answer.error, Api.MESSAGES.AUTH_EXPIRED);
  assert.deepEqual(bg.paths(), ["/tasks/sync", "/auth/refresh", "/tasks/sync"]);
  assert.equal(bg.storage.data.syncStatus, "AUTH_EXPIRED");
  assert.equal(bg.storage.data.syncLock, null);
});

test("after a worker restart the refreshed pair is the one used", async (t) => {
  const storage = await signedInStorage();
  const first = await start(t, { storage, fetchImpl: backend({ refresh: tokens(NEW), valid: [NEW.access] }) });
  await first.sync();
  const second = await start(t, { storage, fetchImpl: backend({ valid: [NEW.access] }) });
  assert.equal((await second.sync()).success, true);
  assert.deepEqual(second.paths(), ["/tasks/sync"]);
});

test("two requests that find the token expired refresh it once: a refresh token works only once", async () => {
  const storage = await signedInStorage();
  const secrets = createSecureStorage({ storage, keyStore: storage.keyStore });
  const calls = [];
  const api = {
    ...Api,
    publicFetch: async (path) => {
      calls.push(path);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return (await tokens(NEW)).json();
    },
    authorizedFetch: async (path, { token }) => {
      if (token !== NEW.access) throw new Api.ApiError("AUTH_EXPIRED", { httpStatus: 401 });
      return "ok";
    },
  };
  const auth = require("../auth.js").createAuth({ secrets, api });
  assert.deepEqual(await Promise.all([auth.authorizedFetch("/a"), auth.authorizedFetch("/b")]), ["ok", "ok"]);
  assert.deepEqual(calls, ["/auth/refresh"]);
});

// --- A refresh that fails (Task 593) ---

test("a refused refresh: the tokens are deleted, and the student must sign in again", async (t) => {
  const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ refresh: json(401) }) });
  const answer = await bg.sync();
  assert.equal(answer.success, false);
  assert.equal(answer.error, Api.MESSAGES.AUTH_EXPIRED);
  assert.match(answer.error, /התחבר\/י שוב/);
  assert.deepEqual(bg.paths(), ["/tasks/sync", "/auth/refresh"]);
  assert.equal(bg.storage.data.syncStatus, "AUTH_EXPIRED");
  assert.equal(bg.badge.text, "!");
  assert.deepEqual(await bg.state(), SIGNED_OUT);
  assert.ok(!(storageKey(SESSION) in bg.storage.data));
});

for (const [what, refresh, code] of [
  ["a server error", () => json(502), "SERVER"],
  ["too many attempts", () => json(429), "TOO_MANY_ATTEMPTS"],
  ["no connection", () => { throw new TypeError("Failed to fetch"); }, "NETWORK"],
]) {
  test(`a refresh that fails with ${what} keeps the tokens, and the next sync tries again`, async (t) => {
    let answer = refresh;
    const bg = await start(t, { storage: await signedInStorage(), fetchImpl: backend({ refresh: () => answer(), valid: [NEW.access] }) });
    assert.equal((await bg.sync()).error, Api.MESSAGES[code]);
    assert.equal(bg.storage.data.syncStatus, "ERROR");
    assert.deepEqual(await bg.state(), { signedIn: true, email: EMAIL });
    answer = () => tokens(NEW);
    assert.equal((await bg.sync()).success, true);
  });
}

test("a token pasted in an older version works until it expires, and signing in replaces it", async (t) => {
  const bg = await start(t, { storage: fakeStorage({ jwtToken: TEST_JWT }), fetchImpl: backend({ login: tokens(NEW), valid: [NEW.access, TEST_JWT] }) });
  assert.equal((await bg.sync()).success, true);
  await bg.signIn();
  assert.equal(await bg.secrets.getSecret("jwtToken"), null);
  await bg.sync();
  assert.equal(bg.fetches.at(-1).headers.Authorization, `Bearer ${NEW.access}`);

  const expired = await start(t, { storage: fakeStorage({ jwtToken: TEST_JWT }), fetchImpl: backend() });
  assert.equal((await expired.sync()).error, Api.MESSAGES.AUTH_EXPIRED);
  assert.deepEqual(expired.paths(), ["/tasks/sync"], "there is nothing to refresh it with");
  assert.equal(await expired.secrets.getSecret("jwtToken"), null);
});

// --- Signing out ---

test("signing out deletes the tokens and this student's data, and nothing is sent any more", async (t) => {
  const storage = await signedInStorage(OLD, { syncStatus: "CONNECTED", lastSyncTime: "2026-12-01T08:00:00Z", dateReview: { items: [{ title: "x" }] } });
  const bg = await start(t, { storage, fetchImpl: backend({ valid: [OLD.access] }) });
  assert.deepEqual(await bg.popup({ type: MSG.SIGN_OUT }), { success: true, data: SIGNED_OUT });
  assert.deepEqual(await bg.state(), SIGNED_OUT);
  assert.ok(!(storageKey(SESSION) in storage.data));
  assert.equal(storage.data.syncStatus, "NO_TOKEN");
  assert.equal(storage.data.lastSyncTime, null);
  assert.equal(storage.data.dateReview, null);
  assert.equal(bg.badge.text, "!");
  assert.equal((await bg.sync()).success, false); // the consent went with the sign-out (AB#666)
  await bg.popup({ type: MSG.GIVE_CONSENT });
  assert.equal((await bg.sync()).error, Api.MESSAGES.NO_TOKEN);
  assert.equal(bg.fetches.length, 0);
});

for (const status of [200, 401]) {
  test(`signing out while a refresh runs (answer ${status}) does not bring the session back`, async (t) => {
    const bg = await start(t, {
      storage: await signedInStorage(),
      fetchImpl: backend({
        valid: [NEW.access],
        refresh: async () => {
          await bg.popup({ type: MSG.SIGN_OUT });
          return status === 200 ? tokens(NEW) : json(401);
        },
      }),
    });
    assert.equal((await bg.sync()).success, false);
    assert.deepEqual(await bg.state(), SIGNED_OUT);
  });
}

test("signing in while an old refresh is refused keeps the new session", async (t) => {
  const bg = await start(t, {
    storage: await signedInStorage(),
    fetchImpl: backend({
      login: tokens(NEW),
      refresh: async () => {
        await bg.signIn();
        return json(401);
      },
    }),
  });
  await bg.sync();
  assert.equal((await bg.session()).accessToken, NEW.access);
});

test("a saved session that is not readable counts as signed out", async (t) => {
  for (const bad of ["not json", "null", JSON.stringify({ accessToken: "x" })]) {
    const storage = fakeStorage({});
    await createSecureStorage({ storage, keyStore: storage.keyStore }).setSecret(SESSION, bad);
    const bg = await start(t, { storage });
    assert.deepEqual(await bg.state(), SIGNED_OUT, bad);
  }
});

// --- The development backend, without Supabase ---

test("the development backend's token is sent only to this computer", () => {
  const dev = "dev-access-AbC_123-x";
  assert.equal(Api.isUsableToken(dev, "http://localhost:8000/api/tasks/sync"), true);
  assert.equal(Api.isUsableToken(dev, "https://api.example.com/api/tasks/sync"), false);
  assert.equal(Api.isUsableToken(`${dev}\nX: y`, "http://localhost:8000/api"), false);
  assert.equal(Api.isUsableToken("anything", "http://localhost:8000/api"), false);
  assert.equal(Api.isUsableToken(TEST_JWT, "https://api.example.com/api"), true);
});
