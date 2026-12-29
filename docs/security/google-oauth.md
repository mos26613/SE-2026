# Connecting a Google account (US 4.4.1, AB#31)

A student connects their Google account once, so that later stories (4.4.2 to 4.4.4) can add their
Moodle deadlines to Google Calendar. This page covers the flow, how the tokens are protected, and how
to set up Google Cloud.

## The flow

```mermaid
sequenceDiagram
  participant S as Student (browser)
  participant D as Dashboard
  participant B as Backend
  participant G as Google
  participant DB as Supabase
  S->>D: Google Calendar page, "Connect Google Calendar"
  D->>B: GET /api/google/connect (login token)
  B-->>D: consent URL (state = encrypted {student id, PKCE verifier, 10 min expiry})
  D->>G: browser goes to the consent screen
  G-->>D: /google/callback?code=...&state=... (or ?error=access_denied)
  D->>B: POST /api/google/callback {code, state} (login token)
  B->>B: state valid, not expired, made for this student?
  B->>G: exchange code + PKCE verifier + client secret
  G-->>B: refresh token, granted scopes, id_token (email)
  B->>DB: save the refresh token ENCRYPTED, as the student (RLS)
  B-->>D: connected as student@gmail.com
```

Disconnect: `POST /api/google/disconnect` revokes the token at Google and deletes the row.

**Why the callback goes through the dashboard, not straight to the backend.** The browser coming back
from Google carries no login token. A backend callback could not act as the student, so it would need
the Supabase `service_role` key (which bypasses Row Level Security) or a server-side session store.
Through the dashboard, every database call acts as the student, as in the rest of the app.

## Safeguards

| Risk | What we do |
|---|---|
| The app reads or changes the student's own calendars | Scope `calendar.app.created` only: the app can create its own secondary calendar ("Moodle deadlines") and manage events on it, nothing else. Plus `openid email` to show which account is connected |
| A stolen database row or backup | The refresh token is encrypted with Fernet (AES-128-CBC + HMAC-SHA256) before it is saved. The key, `GOOGLE_TOKEN_ENCRYPTION_KEY`, is only in the server's environment |
| Another student finishes my connection (login CSRF) | The `state` holds the student's id and is checked against the login token of whoever sends it |
| The code leaks from the address bar or a Referer | PKCE: the code is useless without the verifier, which is inside the encrypted state. The callback page removes code and state from the address bar at once (`history.replaceState`) and calls the API with `referrerPolicy: 'no-referrer'`. Google's codes are single-use and short-lived |
| A replayed or old state | The state expires after 10 minutes (Fernet TTL) and is encrypted and signed with the server's key |
| React runs the effect twice in dev mode | The callback page sends the code only once (a code works once; a second try would show an error after a success) |
| The student unticks the calendar permission on Google's screen | The backend checks the granted scopes and asks to connect again |
| Google gives no refresh token to a student who allowed access before | `access_type=offline` and `prompt=consent` on every connect |
| Connecting again leaves the old access behind | Only when the student connects a different Google account: the old account's token is revoked after the new one is saved. Connecting the same account again revokes nothing, because Google's revoke ends the app's whole access to that account, the new token too. If either e-mail is unknown nothing is revoked; an old access left behind is still listed in the student's Google account (Third-party connections) |
| The database write fails after Google gave a token | The new token is revoked at once, so no access is left without a record (not when the saved connection is the same account, whose saved token would die with it) |
| Tokens in logs | Codes, tokens, the state, the client secret and the key are never logged (tested) |
| The session expired while the student was at Google | The callback page asks to sign in and connect again |

## Database

`supabase/migrations/20261203170000_google_connections.sql`: table `google_connections`, one row per
student (`user_id`, `google_email`, `refresh_token_encrypted`, `scopes`, `connected_at`), Row Level
Security with the same "own rows only" policy as `tasks`, and the same privileges as the other tables
(no `TRUNCATE`, nothing for `anon`).

`supabase/migrations/20261208140000_google_calendar.sql` (US 3.4.1) adds `google_connections.calendar_id`,
the app's own calendar in that account, and the table `google_calendar_events`, which deadlines were
added to it. Using the connection is described in [docs/integrations/google-calendar.md](../integrations/google-calendar.md).

**Changing `GOOGLE_TOKEN_ENCRYPTION_KEY` makes every saved connection unreadable:** students must connect
again. Keep the key with the other secrets and do not rotate it casually.

## Setting up Google Cloud (once, by the team lead)

Google reorganises its console from time to time; if a menu name below differs, look for the same step under a similar name.

1. **Project.** In [console.cloud.google.com](https://console.cloud.google.com), create a project
   (e.g. "MASHAB Task Hub").
2. **Enable the API.** APIs & Services → Library → **Google Calendar API** → Enable.
3. **Consent screen** (Google Auth Platform):
   - **Branding:** app name, user support email, developer contact email.
   - **Audience:** User type **External**, publishing status **Testing**. Add the team's Google accounts
     as **Test users** (up to 100). In Testing, only test users can connect, and Google does not review
     the app.
   - **Data Access:** add the scopes `openid`, `.../auth/userinfo.email` and
     `https://www.googleapis.com/auth/calendar.app.created`.
4. **OAuth client.** Clients → Create client → Application type **Web application**.
   - Authorized redirect URIs: `http://localhost:3000/google/callback` (docker compose, the default
     there), `http://localhost:5173/google/callback` (`npm run dev`), and the deployed site's
     `https://<address>/google/callback`. Each must match `GOOGLE_REDIRECT_URI` exactly.
   - If Google sends you to a page that does not open (`localhost:5173/google/callback` while the app
     runs in Docker on port 3000), set `GOOGLE_REDIRECT_URI=http://localhost:3000/google/callback` in
     `.env`, add that address here, and restart: `docker compose up -d`.
   - Copy the **Client ID** and **Client secret**.
5. **The root `.env`** (never commit it, never paste the values in chats or PRs):
   ```
   GOOGLE_CLIENT_ID=<client id>
   GOOGLE_CLIENT_SECRET=<client secret>
   GOOGLE_TOKEN_ENCRYPTION_KEY=<output of the command below>
   ```
   ```
   python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```
6. **The table.** Run `supabase/migrations/20261203170000_google_connections.sql` in the Supabase SQL Editor
   (or `supabase db push`).

Without these settings the feature is off: `/api/google/status` answers `available: false` and the page
says it is not available.

## Tests

- `backend/tests/test_google_connect.py`: the consent URL (scopes, PKCE), the state (other student,
  expired, forged, other key), encryption, the token exchange (`httpx.MockTransport`), every endpoint
  with a fake Google, reconnecting, a failed save, disconnecting, and that nothing secret is logged.
- `frontend/src/test/googleConnect.test.jsx`: the Google Calendar page and the callback page
  (code sent once under StrictMode, address bar cleared, no Referer, cancelled consent, no session).
