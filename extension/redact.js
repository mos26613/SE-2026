// No secrets in the console (User Story 2.4.3, AB#484, Task 495).
//
// Every log line of the extension goes through Log (Log.error / warn / info / log), never console.*
// directly (tests/storage_isolation.test.js checks this). Log passes each argument through redact()
// first, which hides:
//   - login tokens (JWTs: three base64url parts with dots), and "Bearer <token>";
//   - Moodle's session cookie (MoodleSession...=value) and its sesskey (in Moodle URLs and forms);
//   - token=, password=, secret= ... pairs in text and URLs;
//   - in objects, the value of any field whose name says it is secret (token, jwt, password, cookie, ...).
// An Error becomes "Name: message" with the message redacted: its other fields (a request, a
// response) are never logged.
//
// Loaded everywhere: by background.js (import), popup.html and the content scripts (manifest.json).
// No chrome.* calls here, so tests run it in Node.
(function (root) {
  const MASK = "[redacted]";
  const MAX_DEPTH = 4;
  // Field names whose values are never logged.
  const SECRET_FIELD = /token|jwt|password|passwd|secret|authorization|cookie|sesskey|session_?key|api_?key|credential/i;

  const TEXT_RULES = [
    // A JWT (Supabase access token), the classic eyJ... form, and any three long base64url parts.
    [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+/g, MASK],
    [/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, MASK],
    [/\b(Bearer)\s+[^\s"',;]+/gi, `$1 ${MASK}`],
    [/\b(MoodleSession\w*)=[^;\s"',&]+/gi, `$1=${MASK}`],
    [/\b(sesskey|token|access_token|refresh_token|jwt(?:Token)?|password|passwd|secret|api_key|apikey)(["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, `$1$2${MASK}`],
  ];

  function redactText(text) {
    let out = String(text);
    for (const [pattern, replacement] of TEXT_RULES) out = out.replace(pattern, replacement);
    return out;
  }

  // A copy of `value` that is safe to log. Strings, Errors and plain objects / arrays are cleaned;
  // numbers, booleans, null and undefined pass as they are.
  function redact(value, depth = 0, seen = new WeakSet()) {
    if (typeof value === "string") return redactText(value);
    if (value === null || typeof value !== "object") {
      return typeof value === "function" || typeof value === "symbol" ? String(value) : value;
    }
    if (value instanceof Error || (typeof value.message === "string" && typeof value.name === "string" && "stack" in value)) {
      const code = value.code ? ` [${redactText(value.code)}]` : "";
      return `${value.name}${code}: ${redactText(value.message)}`;
    }
    if (seen.has(value)) return "[circular]";
    if (depth >= MAX_DEPTH) return "[…]";
    seen.add(value);
    if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1, seen));
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_FIELD.test(key) && item !== null && item !== undefined && item !== ""
        ? MASK
        : redact(item, depth + 1, seen);
    }
    return out;
  }

  // console.* with every argument redacted. console is read on each call, so tests can replace it.
  const Log = {};
  for (const level of ["error", "warn", "info", "log"]) {
    Log[level] = (...args) => root.console[level](...args.map((arg) => redact(arg)));
  }

  const api = { MASK, SECRET_FIELD, redact, redactText, Log };
  root.TaskHubRedact = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
