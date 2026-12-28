# Architecture Decision Records

An ADR records one significant technical decision: its context, the options considered, and the consequences.

## How to add one

1. Copy [`template.md`](template.md) to `NNNN-short-title.md`, using the next number.
2. Fill it in with status **Proposed**.
3. Open a pull request so the team can discuss it.
4. Once it's agreed, set the status to **Accepted** and merge.

ADRs are never deleted. If a decision changes, write a new ADR and mark the old one **Superseded by NNNN**.

## Index

| # | Title | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-technology-stack.md) | Technology stack | Accepted |
| [0003](0003-anonymize-pii-before-ai.md) | Anonymize personal data before sending it to the AI | Accepted |
| [0004](0004-moodle-calendar-service.md) | Read deadlines from Moodle's calendar service, with page scraping as a fallback | Accepted |
| [0005](0005-hosting-on-an-azure-vm.md) | Host the app on one Azure VM, behind Caddy | Proposed |
