# Security headers and local network access (Bug AB#642)

Related work items: Bug AB#642, US 1.3.2 (AB#231), US 1.4.1 (AB#246).

## What the dashboard sends

nginx (the `frontend` container) adds these headers to every answer. They are in
`frontend/security-headers.conf`, which `frontend/nginx.conf` includes in each `location`: an
`add_header` inside a location cancels the ones set outside it, so a header set only at the top would
be missing from `index.html` and from the files under `/assets/`.

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy` | see below | Only our own scripts run. An injected `<script>`, or a script from another site, is refused. The Supabase session is kept in `localStorage`, so this matters |
| `X-Frame-Options` | `DENY` | Old browsers: no other site can show the dashboard in a frame |
| `X-Content-Type-Options` | `nosniff` | A file is used only as the type the server says |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Other sites (Moodle, Google) see only our origin, never the page's path |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | The dashboard uses none of them |

`server_tokens off` hides the nginx version.

### The Content-Security-Policy

| Directive | Allows | Because of |
|---|---|---|
| `default-src 'self'` | our own files | everything not listed below |
| `script-src 'self' 'sha256-…'` | our files, and the one inline script in `index.html` by its hash | light or dark mode before the first paint (US 4.1.5). No `unsafe-inline`, no `unsafe-eval` |
| `style-src 'self' 'unsafe-inline'` | our CSS and `style` attributes | React's `style={…}` and the page marker's positions |
| `img-src 'self' data: blob:` | our images, inline SVGs, exam pages | the page marker and the confirm screen (Feature 5.2) |
| `worker-src 'self' blob:` | the PDF reader's worker | `pdfjs-dist` (US 5.2.1) |
| `connect-src 'self' http://localhost:8000 https://*.supabase.co wss://*.supabase.co` | the backend and Supabase | the API calls and sign-in |
| `frame-ancestors 'none'` | no one | clickjacking |
| `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` | | the usual hardening |

**When you change the script in `index.html`**, its hash changes: put the new one in
`security-headers.conf`. `frontend/src/test/securityHeaders.test.js` fails until you do, and prints
nothing else wrong. To compute it:

```
node -e "const s=require('fs').readFileSync('frontend/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1];console.log('sha256-'+require('crypto').createHash('sha256').update(s).digest('base64'))"
```

**With another backend address** (`VITE_API_URL` other than `http://localhost:8000`), add it to
`connect-src`, or the dashboard can't reach the API. The production server needs no change: there the API has
the dashboard's own address, which is `'self'` ([infrastructure/production.md](../infrastructure/production.md)).

The headers come from nginx, so `npm run dev` (Vite, port 5173) does not send them; the e2e tests run
there too. They were checked against the built dashboard behind this nginx config in Chromium: sign-in,
the dashboard, the calendar, light and dark mode, the chat, and attaching and flattening a real 7-page
PDF, with no CSP refusal; an injected inline script was refused, and a frame showed nothing.

## Only this computer

`docker-compose.yml` publishes the ports on `127.0.0.1` (`127.0.0.1:3000:3000`, `127.0.0.1:8000:8000`).
Before, they were open on every address, so anyone on the same Wi-Fi could open the dashboard and call
the backend. To try the dashboard from a phone on the same network, change `127.0.0.1:3000:3000` back
to `3000:3000` on your computer only, and don't commit it.
