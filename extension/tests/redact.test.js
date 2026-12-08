// No secrets in the console (User Story 2.4.3, AB#484, Tasks 495 and 497).
// Run from the repo root:  node --test extension/tests/   (or `npm test` inside extension/)
const test = require("node:test");
const assert = require("node:assert/strict");
const { redact, Log, MASK } = require("../redact.js");

// Built from parts so the secret scanner (Gitleaks) does not take them for real secrets.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzdHVkZW50LTEyMyJ9", "c2lnbmF0dXJlLWJ5dGVz"].join(".");
const PLAIN_JWT = ["headerpart", "payloadpart", "signaturepart"].join(".");
const COOKIE = "a1b2c3d4e5f6g7h8";
const SESSKEY = "Xy12AbCdEf";

test("login tokens are hidden, inside any text", () => {
  for (const text of [JWT, `token is ${JWT}!`, `Authorization: Bearer ${JWT}`, `Bearer ${COOKIE}`, PLAIN_JWT]) {
    const out = redact(text);
    assert.ok(!out.includes(JWT) && !out.includes(COOKIE) && !out.includes(PLAIN_JWT), out);
    assert.ok(out.includes(MASK), out);
  }
});

test("Moodle's session cookie and sesskey are hidden", () => {
  const out = redact(`MoodleSessionjct=${COOKIE}; path=/ https://moodle.jct.ac.il/login/logout.php?sesskey=${SESSKEY}&x=1`);
  assert.ok(!out.includes(COOKIE), out);
  assert.ok(!out.includes(SESSKEY), out);
  assert.match(out, /MoodleSessionjct=\[redacted\]/);
  assert.match(out, /sesskey=\[redacted\]&x=1/);
});

test("token=, password= and secret= pairs are hidden in text, JSON and URLs", () => {
  const out = redact(`?token=${COOKIE} {"password": "hunter22"} secret=${SESSKEY} jwtToken: ${COOKIE}`);
  for (const secret of [COOKIE, "hunter22", SESSKEY]) assert.ok(!out.includes(secret), out);
});

test("ordinary log text is left as it is", () => {
  for (const text of [
    "[TaskHub] Sync failed:",
    "https://moodle.jct.ac.il/mod/assign/view.php?id=123",
    "לא מחובר/ת ל-Task Hub. הדבק/י את טוקן ההתחברות למטה ואז סנכרן/י שוב.",
    "2026-12-06T12:40:25.700Z",
    "version 1.0.0",
    "NO_TOKEN",
  ]) {
    assert.equal(redact(text), text);
  }
});

test("in objects, fields named like secrets are hidden and the rest is cleaned too", () => {
  const out = redact({
    status: "ERROR",
    jwtToken: JWT,
    headers: { Authorization: `Bearer ${JWT}`, "Content-Type": "application/json" },
    cookie: COOKIE,
    nested: [{ url: `https://moodle.jct.ac.il/?sesskey=${SESSKEY}`, count: 3 }],
    empty: null,
  });
  assert.equal(out.status, "ERROR");
  assert.equal(out.jwtToken, MASK);
  assert.equal(out.headers.Authorization, MASK);
  assert.equal(out.headers["Content-Type"], "application/json");
  assert.equal(out.cookie, MASK);
  assert.equal(out.nested[0].count, 3);
  assert.ok(!out.nested[0].url.includes(SESSKEY));
  assert.equal(out.empty, null);
});

test("an Error becomes its name, code and redacted message; nothing else it carries is logged", () => {
  const error = new Error(`request failed for Bearer ${JWT}`);
  error.code = "NETWORK";
  error.request = { headers: { Authorization: `Bearer ${JWT}` } };
  const out = redact(error);
  assert.equal(typeof out, "string");
  assert.match(out, /^Error \[NETWORK\]: request failed for Bearer \[redacted\]$/);
});

test("circular and very deep objects do not break logging", () => {
  const loop = { name: "a" };
  loop.self = loop;
  assert.equal(redact(loop).self, "[circular]");
  const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } };
  assert.doesNotThrow(() => redact(deep));
});

test("numbers, booleans, null and undefined pass through", () => {
  assert.deepEqual([1, true, null, undefined].map((v) => redact(v)), [1, true, null, undefined]);
});

test("Log.* passes redacted arguments to the same console level", (t) => {
  const seen = [];
  const original = { error: console.error, warn: console.warn, info: console.info, log: console.log };
  for (const level of Object.keys(original)) console[level] = (...args) => seen.push([level, ...args]);
  t.after(() => Object.assign(console, original));

  Log.error("[TaskHub] failed:", new Error(`bad ${JWT}`));
  Log.warn("[TaskHub] page", { url: `https://moodle.jct.ac.il/?sesskey=${SESSKEY}` });
  Log.info("[TaskHub] reason:", "NOT_LOGGED_IN");
  Log.log("[TaskHub] skipping");

  assert.deepEqual(seen.map((s) => s[0]), ["error", "warn", "info", "log"]);
  const all = JSON.stringify(seen);
  assert.ok(!all.includes(JWT) && !all.includes(SESSKEY), all);
  assert.deepEqual(seen[2], ["info", "[TaskHub] reason:", "NOT_LOGGED_IN"]);
});
