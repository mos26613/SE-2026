# 0005. Host the app on one Azure VM, behind Caddy

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** Elkana Drin, Moshe Grossman

## Context

The app must run in the cloud, so that a student needs only a web address and the extension. The budget is
the $100 credit of Azure for Students, without a domain of our own. The database and sign-in are already
in the cloud (Supabase). The extension and Google sign-in need https.

## Options considered

1. **One VM running our Docker Compose setup:** the same images we test locally, one bill, full control. We look after the machine ourselves.
2. **Managed containers (e.g. Azure Container Apps):** no machine to look after, but new tools to learn in the last two weeks and a cost that is harder to predict.

For https in front of the containers: **Caddy** gets and renews the certificate by itself; **nginx** needs
certbot and a renewal job next to it.

## Decision

One VM, with `compose.prod.yaml` and Caddy. The dashboard and the API share one address: Caddy sends `/api`
to the backend and the rest to the dashboard, so there is one certificate and no CORS between them.

## Consequences

- The server's secrets are in one `.env` on the VM, and students need none.
- Updating is `git pull` and one command, with a short interruption while the containers restart.
- One VM is a single point of failure, which is acceptable for a course project.
- The free Azure name shares its certificate limit with all of `azure.com`. Caddy has a second authority to fall back on; a domain of our own would remove the dependency.
