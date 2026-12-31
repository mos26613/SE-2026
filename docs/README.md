# Documentation

| Document | Purpose |
|---|---|
| [requirements.md](requirements.md) | Functional and non-functional requirements |
| [ai-assistance.md](ai-assistance.md) | Working with Claude Code: `CLAUDE.md`, the permission rules and the migrations hook |
| [architecture.md](architecture.md) | System overview, components and deployment |
| [adr/](adr/) | Architecture Decision Records: why key decisions were made |
| [ui/redaction.md](ui/redaction.md) | Marking screen: hiding personal information before the AI (US 5.2.1) |
| [security/password-reset.md](security/password-reset.md) | Password reset flow, sign-out on all devices and its one-hour limit (US 1.1.3) |
| [ui/appeal.md](ui/appeal.md) | Appeal page: grader comments and my answer, review and confirm before sending (US 5.4.1) |
| [ui/chat.md](ui/chat.md) | Study assistant chat: what it answers, refusals, prompt injection, own data only (US 5.3.4), quick questions (US 5.3.5), the daily AI quota (US 5.1.2) |
| [privacy-policy.md](privacy-policy.md) | The privacy policy the Chrome Web Store page and the extension link to (AB#666) |
| [security/google-oauth.md](security/google-oauth.md) | Connecting a Google account: OAuth with PKCE, the encrypted refresh token, the scope (US 4.4.1) |
| [integrations/google-calendar.md](integrations/google-calendar.md) | Adding deadlines to Google Calendar: the app's calendar, events that update instead of duplicating, errors (US 3.4.1) |
| [prompts.md](prompts.md) | The AI system prompts: versions, how to change one, the regression tests (US 5.1.4) |
| [performance/indexing.md](performance/indexing.md) | Database indexes and query-plan benchmark |
| [performance/dashboard_load.md](performance/dashboard_load.md) | Dashboard load time under 3 s: measurements before and after, the size budget (US 4.1.2) |
| [infrastructure/docker.md](infrastructure/docker.md) | The production images: what stays out of the backend image, the 250 MB and startup checks in CI, the request size limit (US 1.4.3) |
| [infrastructure/production.md](infrastructure/production.md) | The live server: Caddy and https, the settings in its `.env`, start, update and logs |

Keep these documents up to date as the project evolves. A change that affects requirements or architecture should update the relevant document in the same pull request.
