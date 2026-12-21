# Password reset (US 1.1.3, AB#189)

## Flow

1. **Request:** the student enters an email on `/forgot-password`. The dashboard calls
   `POST /api/auth/reset-password-request`. The answer is the same for registered and unknown emails, so
   the page never reveals whether an account exists. Supabase sends the email (valid 1 hour:
   *Authentication → Providers → Email → Email OTP Expiration = 3600*).
2. **Link:** the link opens `FRONTEND_URL/reset-password#access_token=...&type=recovery`. The address must
   be listed under *Authentication → URL Configuration → Redirect URLs* in Supabase.
   - `FRONTEND_URL` must be set (docker compose sets `http://localhost:3000`). If it is empty, Supabase
     sends the student to its *Site URL*, the home page, and the backend logs a warning on startup.
   - The backend asks Supabase for the **implicit flow** (`flow_type="implicit"` in `SupabaseResetter`), so
     the token is in the link itself. The library's default, PKCE, sends `?code=pkce_...` instead, which only
     the program that asked for the email can exchange, with a secret it kept: the reset page in the student's
     browser could not, and the reset never finished.
3. **New password:** the form is shown only to someone who came from that link (the `type=recovery` in the
   address, or the `PASSWORD_RECOVERY` event). A signed-in student who just opens `/reset-password` gets
   the "invalid link" page. The dashboard calls `POST /api/auth/reset-password-confirm` with the recovery
   token and the new password.
4. **Sign-out everywhere:** after the password changes, the backend revokes every refresh token of the
   student (`logout?scope=global`), so other devices must sign in again.

## If the sign-out step fails

The password is already changed at that point, so the API answers **200** with `signed_out_everywhere: false`
and a message that says so. The other devices stay signed in until their session expires (at most 1 hour).
An error answer would only make the student retry a reset that already worked (and get "must be different
from your current password").

## Known limit: access tokens live up to one hour

Revoking refresh tokens stops new tokens from being issued, but an access token that was already issued
stays valid until it expires (Supabase default: 1 hour). Since US 1.1.4 the backend checks tokens locally
(`docs/performance/auth_latency.md`), so it cannot notice a revoked session earlier.

Options if one hour is too long:
- set `JWKS_LOCAL_VERIFY=false`: every request asks Supabase, a revoked session stops working at once, at
  the price of one Supabase call per request;
- lower *Authentication → JWT expiry* (for example to 900 seconds). The dashboard refreshes tokens by itself;
  check the extension's token refresh first.

Decision for now: accept the one-hour limit and keep local verification.

## Bug AB#635, found in December 2026 (TC AB#612)

In a manual run against real Supabase, the link in the reset email opened the home page, and the reset could
not finish. There were two causes: `FRONTEND_URL` was empty (also in `.env.example`), and the backend's
Supabase client used PKCE. Both are fixed as described in step 2.

The automated system test (`frontend/e2e/password-reset.e2e.js`) runs in dev mode, with an in-memory email
and link, so it does not check the Supabase settings. Run Test Case AB#612 by hand against the real project
after a change to these settings.

