// Secure calls from the extension to the Task Hub backend (User Story 2.4.4, AB#485).
//
// Every request to our backend goes through authorizedFetch(), or publicFetch() for signing in and
// refreshing the login (US 2.4.5, auth.js), which make sure that:
//   - the address is HTTPS. Plain http:// is allowed only for localhost, while developing (Task 498);
//   - the student's Task Hub login token goes in the Authorization header. Without a token nothing is
//     sent at all, instead of a request the server can only refuse (Task 499);
//   - a request that hangs is stopped after 15 seconds (28 for a sync), and a timeout, a dropped connection or a
//     server error becomes a clear message in Hebrew instead of a stack trace (Task 501).
// It throws an ApiError whose `status` is the sync status to save (NO_TOKEN, AUTH_EXPIRED or ERROR).
//
// No chrome.* calls here: the token and fetch are passed in, so tests/api.test.js runs this file
// in Node. background.js loads it with  import "./api.js"  (sets globalThis.TaskHubApi).
(function (root) {
  // The server's API, from config.js (AB#666): localhost in the repository, the site's address in the
  // extension downloaded from the site (scripts/package.mjs). Loaded before this file; in Node, required.
  const Config = root.TaskHubConfig || (typeof require === "function" ? require("./config.js") : null);
  const API_BASE_URL = Config ? Config.apiUrl : "http://localhost:8000/api";
  const REQUEST_TIMEOUT_MS = 15000;
  // A sync takes longer: the backend waits up to 20 seconds for the AI (SYNC_AI_SECONDS), then saves the
  // tasks (Bug AB#657). Not more than this: Chrome stops a worker whose request has no answer after 30 s.
  const SYNC_TIMEOUT_MS = 28000;
  const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
  // What the backend answers with 403 when it gets plain HTTP in production (backend/app/transport.py).
  const HTTPS_REQUIRED = "HTTPS is required";

  const STATUS = { NO_TOKEN: "NO_TOKEN", AUTH_EXPIRED: "AUTH_EXPIRED", ERROR: "ERROR" };
  const CODES = {
    INSECURE_URL: "INSECURE_URL",
    NO_TOKEN: "NO_TOKEN",
    BAD_TOKEN: "BAD_TOKEN",
    AUTH_EXPIRED: "AUTH_EXPIRED",
    TIMEOUT: "TIMEOUT",
    NETWORK: "NETWORK",
    SERVER: "SERVER",
    HTTP: "HTTP",
    // Signing in (US 2.4.5)
    BAD_CREDENTIALS: "BAD_CREDENTIALS",
    EMAIL_NOT_VERIFIED: "EMAIL_NOT_VERIFIED",
    INVALID_EMAIL: "INVALID_EMAIL",
    TOO_MANY_ATTEMPTS: "TOO_MANY_ATTEMPTS",
  };
  const MESSAGES = {
    INSECURE_URL: "החיבור לשרת Task Hub אינו מאובטח (HTTPS), ולכן הנתונים לא נשלחו.",
    NO_TOKEN: "לא מחובר/ת ל-Task Hub. התחבר/י למטה ואז סנכרן/י שוב.",
    BAD_TOKEN: "ההתחברות ל-Task Hub אינה תקינה. התחבר/י שוב למטה.",
    AUTH_EXPIRED: "ההתחברות ל-Task Hub פגה. התחבר/י שוב למטה.",
    TIMEOUT: "שרת Task Hub לא ענה בזמן. נסה/י שוב בעוד רגע.",
    NETWORK: "אין חיבור לשרת Task Hub. בדוק/בדקי את החיבור לאינטרנט ונסה/י שוב.",
    SERVER: "שרת Task Hub נתקל בשגיאה. נסה/י שוב מאוחר יותר.",
    HTTP: "שרת Task Hub דחה את הבקשה",
    BAD_CREDENTIALS: "האימייל או הסיסמה שגויים.",
    EMAIL_NOT_VERIFIED: "האימייל עדיין לא אומת. לחץ/י על הקישור ששלחנו אליך בהרשמה.",
    INVALID_EMAIL: "כתובת האימייל אינה תקינה.",
    TOO_MANY_ATTEMPTS: "יותר מדי ניסיונות. המתן/י דקה ונסה/י שוב.",
  };
  const STATUS_FOR_CODE = {
    NO_TOKEN: STATUS.NO_TOKEN,
    BAD_TOKEN: STATUS.NO_TOKEN,
    AUTH_EXPIRED: STATUS.AUTH_EXPIRED,
  };

  class ApiError extends Error {
    constructor(code, { httpStatus = null, message = MESSAGES[code] } = {}) {
      super(message);
      this.name = "ApiError";
      this.code = code;
      this.httpStatus = httpStatus;
      this.status = STATUS_FOR_CODE[code] || STATUS.ERROR; // the sync status to save
    }
  }

  // https:// anywhere; http:// only on this computer (the backend in development).
  function isSecureApiUrl(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && LOCAL_HOSTS.has(parsed.hostname);
  }

  // A Supabase access token is a JWT: three base64url parts separated by dots.
  function looksLikeJwt(token) {
    return typeof token === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
  }

  // May this token be sent to `url`? A JWT; or, only to a backend on this computer, the token it gives
  // out when it runs without Supabase ("dev-access-...", backend/app/routers/auth.py).
  function isUsableToken(token, url) {
    if (looksLikeJwt(token)) return true;
    return typeof token === "string" && /^dev-access-[A-Za-z0-9_-]+$/.test(token) && LOCAL_HOSTS.has(new URL(url).hostname);
  }

  async function readDetail(response) {
    try {
      const body = await response.json();
      return body && typeof body.detail === "string" ? body.detail : null;
    } catch {
      return null;
    }
  }

  // Sends one request to the backend and returns its JSON answer. Throws ApiError.
  //   refusals   { httpStatus: error code } for the answers that mean something for this request
  async function send(url, { method, headers, body, refusals, fetchImpl, timeoutMs }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: { "Content-Type": "application/json", ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          credentials: "omit", // the token is the only credential; never send cookies to the API
          redirect: "error", // a redirect could move the token or password to another address
        });
      } catch (error) {
        throw new ApiError(controller.signal.aborted ? CODES.TIMEOUT : CODES.NETWORK);
      }

      const httpStatus = response.status;
      // The server refused plain HTTP (ENFORCE_HTTPS): nothing to do with the login.
      if (httpStatus === 403 && (await readDetail(response)) === HTTPS_REQUIRED) {
        throw new ApiError(CODES.INSECURE_URL, { httpStatus });
      }
      if (refusals[httpStatus]) throw new ApiError(refusals[httpStatus], { httpStatus });
      if (httpStatus >= 500) throw new ApiError(CODES.SERVER, { httpStatus });
      if (!response.ok) {
        throw new ApiError(CODES.HTTP, { httpStatus, message: `${MESSAGES.HTTP} (${httpStatus}).` });
      }

      try {
        return await response.json();
      } catch {
        // The answer stopped half way (or the timer fired while reading it).
        throw new ApiError(controller.signal.aborted ? CODES.TIMEOUT : CODES.NETWORK);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  // A request with the student's login.
  //   path       "/tasks/sync"
  //   token      the student's Task Hub access token
  //   body       sent as JSON
  //   fetchImpl, baseUrl, timeoutMs   for tests
  async function authorizedFetch(path, {
    method = "POST",
    body,
    token,
    fetchImpl = root.fetch,
    baseUrl = API_BASE_URL,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = {}) {
    const url = `${baseUrl}${path}`;
    if (!isSecureApiUrl(url)) throw new ApiError(CODES.INSECURE_URL);
    if (!token) throw new ApiError(CODES.NO_TOKEN);
    if (!isUsableToken(token, url)) throw new ApiError(CODES.BAD_TOKEN);
    return send(url, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      body,
      refusals: { 401: CODES.AUTH_EXPIRED, 403: CODES.AUTH_EXPIRED },
      fetchImpl,
      timeoutMs,
    });
  }

  // A POST before there is a login: signing in, and refreshing the login (US 2.4.5).
  async function publicFetch(path, {
    body,
    refusals = {},
    fetchImpl = root.fetch,
    baseUrl = API_BASE_URL,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = {}) {
    const url = `${baseUrl}${path}`;
    if (!isSecureApiUrl(url)) throw new ApiError(CODES.INSECURE_URL);
    return send(url, { method: "POST", headers: {}, body, refusals, fetchImpl, timeoutMs });
  }

  const api = {
    API_BASE_URL, REQUEST_TIMEOUT_MS, SYNC_TIMEOUT_MS, HTTPS_REQUIRED, STATUS, CODES, MESSAGES,
    ApiError, isSecureApiUrl, looksLikeJwt, isUsableToken, authorizedFetch, publicFetch,
  };
  root.TaskHubApi = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
