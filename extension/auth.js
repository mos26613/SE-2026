// Signing in to Task Hub from the extension (User Story 2.4.5, AB#590).
//
//   signIn(email, password)  POST /api/auth/login, and saves the two tokens the server answers with
//   signOut()                forgets them
//   authorizedFetch(...)     Api.authorizedFetch with the saved access token. When the server says it
//                            expired (401), gets a new one with POST /api/auth/refresh and tries again, once
//   state()                  { signedIn, email }, for the popup. Never the tokens
//
// The password is only passed on to the server: never saved, kept or logged. The tokens and the email
// are one secret, "authSession", encrypted like every secret (US 2.4.3, secure_storage.js). One secret,
// so the access token and the refresh token always belong together.
//
// A refresh token works once, so only one refresh runs at a time, and only the background worker
// refreshes. No chrome.* calls here: the secrets and the API are passed in, so tests/auth.test.js
// runs this file in Node. Never loaded on Moodle pages.
(function (root) {
  const SESSION = "authSession";
  // A token the student pasted in a version before US 2.4.5. It still works until it expires.
  const PASTED = "jwtToken";

  const isText = (v) => typeof v === "string" && v !== "";

  //   secrets   { getSecret, setSecret } from secure_storage.js
  //   api       api.js
  function createAuth({ secrets, api }) {
    // Changes of the saved session run one after the other, and `generation` grows with every sign-in
    // and sign-out, so a refresh that ends after one of them does not bring the old session back.
    let writes = Promise.resolve();
    let generation = 0;
    let refreshing = null;

    function inOrder(write) {
      const done = writes.then(write);
      writes = done.catch(() => {});
      return done;
    }

    async function load() {
      const saved = await secrets.getSecret(SESSION);
      if (saved === null) return null;
      try {
        const session = JSON.parse(saved);
        if (isText(session.accessToken) && isText(session.refreshToken)) return session;
      } catch {
        // not ours: as if nobody is signed in
      }
      return null;
    }

    async function save(session) {
      await secrets.setSecret(SESSION, JSON.stringify(session));
      await secrets.setSecret(PASTED, null);
    }

    async function forget() {
      await secrets.setSecret(SESSION, null);
      await secrets.setSecret(PASTED, null);
    }

    async function accessToken() {
      const session = await load();
      return session ? session.accessToken : secrets.getSecret(PASTED);
    }

    function toSession(answer, email) {
      if (!answer || !isText(answer.access_token) || !isText(answer.refresh_token)) {
        throw new api.ApiError(api.CODES.SERVER);
      }
      return {
        accessToken: answer.access_token,
        refreshToken: answer.refresh_token,
        email: isText(answer.email) ? answer.email : email || null,
      };
    }

    async function signIn(email, password) {
      const answer = await api.publicFetch("/auth/login", {
        body: { email, password },
        refusals: {
          401: api.CODES.BAD_CREDENTIALS,
          403: api.CODES.EMAIL_NOT_VERIFIED,
          422: api.CODES.INVALID_EMAIL,
          429: api.CODES.TOO_MANY_ATTEMPTS,
        },
      });
      const session = toSession(answer, email);
      generation++;
      await inOrder(() => save(session));
      return { signedIn: true, email: session.email };
    }

    async function signOut() {
      generation++;
      await inOrder(forget);
      return { signedIn: false, email: null };
    }

    async function state() {
      const session = await load();
      return session ? { signedIn: true, email: session.email } : { signedIn: false, email: null };
    }

    // A new access token in place of `expired`.
    async function refresh(expired) {
      const started = generation;
      const session = await load();
      // Another request refreshed it, or the student signed in, since `expired` was read.
      if (session && session.accessToken !== expired) return session.accessToken;

      let next;
      try {
        if (!session) throw new api.ApiError(api.CODES.AUTH_EXPIRED); // a pasted token can't be refreshed
        const answer = await api.publicFetch("/auth/refresh", {
          body: { refresh_token: session.refreshToken },
          refusals: { 401: api.CODES.AUTH_EXPIRED, 429: api.CODES.TOO_MANY_ATTEMPTS },
        });
        next = toSession(answer, session.email);
      } catch (error) {
        // Only a refused refresh ends the session. Offline or a server error: the tokens are kept,
        // and the next sync tries again.
        if (error.code === api.CODES.AUTH_EXPIRED) {
          await inOrder(() => (generation === started ? forget() : null));
        }
        throw error;
      }
      await inOrder(() => (generation === started ? save(next) : null));
      if (generation === started) return next.accessToken;
      const token = await accessToken(); // signed out (none) or in again (a new one) meanwhile
      if (!token) throw new api.ApiError(api.CODES.NO_TOKEN);
      return token;
    }

    function refreshOnce(expired) {
      if (!refreshing) {
        refreshing = refresh(expired).finally(() => {
          refreshing = null;
        });
      }
      return refreshing;
    }

    async function authorizedFetch(path, options = {}) {
      const started = generation;
      const token = await accessToken();
      try {
        return await api.authorizedFetch(path, { ...options, token });
      } catch (error) {
        if (error.httpStatus !== 401) throw error;
      }
      const next = await refreshOnce(token);
      // Signed out or in again meanwhile, perhaps as someone else: this request is not theirs to send.
      if (generation !== started) throw new api.ApiError(api.CODES.NO_TOKEN);
      return api.authorizedFetch(path, { ...options, token: next });
    }

    return { signIn, signOut, state, authorizedFetch };
  }

  const exported = { SESSION, PASTED, createAuth };
  root.TaskHubAuth = exported;
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
})(typeof globalThis !== "undefined" ? globalThis : this);
