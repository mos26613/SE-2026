// Secure calls from the extension to the Task Hub backend (User Story 2.4.4, AB#485).
//
// Every request to our backend goes through authorizedFetch(), which makes sure that:
//   - the address is HTTPS. Plain http:// is allowed only for localhost, while developing (Task 498);
//   - the student's Task Hub login token goes in the Authorization header. Without a token nothing is
//     sent at all, instead of a request the server can only refuse (Task 499);
//   - a request that hangs is stopped after 15 seconds, and a timeout, a dropped connection or a
//     server error becomes a clear message in Hebrew instead of a stack trace (Task 501).
// It throws an ApiError whose `status` is the sync status to save (NO_TOKEN, AUTH_EXPIRED or ERROR).
//
// No chrome.* calls here: the token and fetch are passed in, so tests/api.test.js runs this file
// in Node. background.js loads it with  import "./api.js"  (sets globalThis.TaskHubApi).
(function (root) {
  // Update for production, to the backend's https:// address (and add it to host_permissions).
  const API_BASE_URL = "http://localhost:8000/api";
  const REQUEST_TIMEOUT_MS = 15000;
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
  };
  const MESSAGES = {
    INSECURE_URL: "החיבור לשרת Task Hub אינו מאובטח (HTTPS), ולכן הנתונים לא נשלחו.",
    NO_TOKEN: "לא מחובר/ת ל-Task Hub. הדבק/י את טוקן ההתחברות למטה ואז סנכרן/י שוב.",
    BAD_TOKEN: "טוקן ההתחברות ל-Task Hub אינו תקין. הדבק/י אותו מחדש למטה.",
    AUTH_EXPIRED: "ההתחברות ל-Task Hub פגה. הדבק/י טוקן חדש למטה.",
    TIMEOUT: "שרת Task Hub לא ענה בזמן (15 שניות). נסה/י לסנכרן שוב בעוד רגע.",
    NETWORK: "אין חיבור לשרת Task Hub. בדוק/בדקי את החיבור לאינטרנט ונסה/י שוב.",
    SERVER: "שרת Task Hub נתקל בשגיאה. נסה/י לסנכרן שוב מאוחר יותר.",
    HTTP: "שרת Task Hub דחה את הבקשה",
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

  async function readDetail(response) {
    try {
      const body = await response.json();
      return body && typeof body.detail === "string" ? body.detail : null;
    } catch {
      return null;
    }
  }

  // Sends one request to the backend and returns its JSON answer. Throws ApiError.
  //   path       "/tasks/sync"
  //   token      the student's Task Hub login token (chrome.storage.local jwtToken)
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
    if (!looksLikeJwt(token)) throw new ApiError(CODES.BAD_TOKEN);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
          credentials: "omit", // the token is the only credential; never send cookies to the API
          redirect: "error", // a redirect could move the token to another address
        });
      } catch (error) {
        throw new ApiError(controller.signal.aborted ? CODES.TIMEOUT : CODES.NETWORK);
      }

      if (response.status === 401) throw new ApiError(CODES.AUTH_EXPIRED, { httpStatus: 401 });
      if (response.status === 403) {
        // Our login was refused, unless the server refused plain HTTP (ENFORCE_HTTPS).
        const detail = await readDetail(response);
        throw new ApiError(detail === HTTPS_REQUIRED ? CODES.INSECURE_URL : CODES.AUTH_EXPIRED, { httpStatus: 403 });
      }
      if (response.status >= 500) throw new ApiError(CODES.SERVER, { httpStatus: response.status });
      if (!response.ok) {
        throw new ApiError(CODES.HTTP, {
          httpStatus: response.status,
          message: `${MESSAGES.HTTP} (${response.status}).`,
        });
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

  const api = {
    API_BASE_URL, REQUEST_TIMEOUT_MS, HTTPS_REQUIRED, STATUS, CODES, MESSAGES,
    ApiError, isSecureApiUrl, looksLikeJwt, authorizedFetch,
  };
  root.TaskHubApi = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
