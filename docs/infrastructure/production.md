# The production server

How the live site runs: the files, the settings and the everyday commands. Why it is built this way:
[ADR 0005](../adr/0005-hosting-on-an-azure-vm.md).

```
browser, extension --https--> Caddy --/api/*, /health--> backend (FastAPI)
                                    --everything else--> frontend (nginx)
```

| File | What it is |
|---|---|
| `compose.prod.yaml` | The three containers. Only Caddy's ports, 80 and 443, are open |
| `deploy/caddy/Caddyfile` | The https address and which requests go where |
| `.env` (only on the server) | The settings below. Never in Git, never in a chat |

The dashboard and the API share one address, `https://<SITE_DOMAIN>`. The API's Swagger page (`/docs`) is
not published. `docker-compose.yml` is still the one for local development.

## Settings

In `.env` next to `compose.prod.yaml`, starting from `.env.example`. Run `chmod 600 .env` afterwards.

| Setting | Required | Value |
|---|---|---|
| `SITE_DOMAIN` | Yes | The server's name, without `https://`, e.g. `<name>.<region>.cloudapp.azure.com` |
| `ACME_EMAIL` | Yes | An email of the team, given to the certificate authorities |
| `SUPABASE_URL`, `SUPABASE_KEY` | Yes | The project's URL and its **anon** key |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Yes | The same two values. They end up in the public page, so never the `service_role` key |
| `DATA_ENCRYPTION_KEYS` | Yes | The key that belongs to **this database**. A new, empty database gets a new key ([how to make one](../security/data-at-rest.md)). A database that already holds notes needs the key they were saved with, or they can't be read |
| `GEMINI_API_KEY` | For the AI | |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_ENCRYPTION_KEY` | For Google Calendar | The encryption key follows the same rule: a new one for a new database. With another key on a database already in use, every student has to connect again |
| `EXTENSION_ORIGINS` | No | Not needed: the extension from `/task-hub-extension.zip` has the site in its `host_permissions`, so its calls need no CORS |
| `API_RATE_LIMIT_PER_MINUTE` | No | Requests per minute from one IP address, 1000 here. A class on the campus Wi-Fi shares one address |
| `WEB_CONCURRENCY` | No | Backend processes, 1 here. More of them split the rate limits between them (`backend/app/rate_limit.py`) |

`compose.prod.yaml` works out `FRONTEND_URL`, `CORS_ORIGINS`, `GOOGLE_REDIRECT_URI` and `VITE_API_URL` from
`SITE_DOMAIN`, and ignores what `.env` says about them. Keep a copy of the encryption keys in the team's
password manager: if they are lost, the data they protect is lost too.

**The extension:** the dashboard image makes `https://<SITE_DOMAIN>/task-hub-extension.zip`, the extension with
this address built in (`extension/scripts/package.mjs`, AB#666). It is rebuilt with every `--build`, so after a
change in `extension/` students download it again.

Outside the server, the address has to be listed in two places:

- **Supabase**, Authentication, URL Configuration: Site URL `https://<SITE_DOMAIN>` and Redirect URL `https://<SITE_DOMAIN>/**`.
- **Google Cloud**, the OAuth client's authorized redirect URIs: `https://<SITE_DOMAIN>/google/callback`.

## Commands

On the server, in the repository's folder.

| What | Command |
|---|---|
| Start, or update after `git pull` or a change in `.env` | `docker compose -f compose.prod.yaml up -d --build` |
| Apply a change in the Caddyfile | `docker compose -f compose.prod.yaml exec caddy caddy reload --config /etc/caddy/Caddyfile` |
| State | `docker compose -f compose.prod.yaml ps` |
| Logs | `docker compose -f compose.prod.yaml logs -f backend` (or `caddy`) |
| Stop | `docker compose -f compose.prod.yaml down` |

Never add `-v` to `down`: it deletes the certificate, and the authorities limit how many they give out.

**Check after every start:** `https://<SITE_DOMAIN>/health` must say `"mode": "supabase"` and `"ai": "on"`.
`"dev (in-memory)"` means that `SUPABASE_URL` is still the placeholder: anyone can use the site without
signing in, and nothing is saved.

## When https does not come up

Look at `docker compose -f compose.prod.yaml logs caddy`.

- **Timeout or connection refused:** port 80 or 443 is closed in Azure's network settings, or the DNS name does not point to this VM yet.
- **`rateLimited`:** all free Azure names share one limit at Let's Encrypt. Caddy then tries ZeroSSL and keeps trying by itself, so leave it running.
