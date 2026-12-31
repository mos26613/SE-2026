# Working with an AI coding assistant

We use Claude Code next to the usual review and CI. This page describes three settings in the repository
that make the assistant follow the project's rules by itself, why we added each one, and how to show it.
They work for everyone who opens the repository with Claude Code; nothing has to be installed.

| | File | What it does |
|---|---|---|
| 1 | [`CLAUDE.md`](../CLAUDE.md) | The project's rules, read at the start of every session |
| 2 | [`.claude/settings.json`](../.claude/settings.json) → `permissions` | What the assistant may never do, what it must ask first, and what it may run freely |
| 3 | [`.claude/hooks/guard-migrations.mjs`](../.claude/hooks/guard-migrations.mjs) | Code that checks every edit before it happens, and blocks changes to migrations that already ran |

Personal settings go in `.claude/settings.local.json`, which Git ignores.

## 1. Project memory: `CLAUDE.md`

**The problem.** Every session started from zero. The assistant did not know that UI text in Hebrew is
genderless, that the dashboard has a size budget, how to run each part's tests, or that a PR says
`Related to AB#<id>`. We repeated the same corrections in review.

**What it does.** Claude Code reads `CLAUDE.md` at the start of every session, like a new teammate reading
the onboarding page: the layout, the test commands, and the rules (secrets, migrations, Hebrew text, the
size budget, the anonymizer before Gemini, branches and PRs). It is short on purpose: what is not followed
from it belongs in a hook or a permission rule instead.

**Showing it.** Open Claude Code in the repository and ask "Add a button that says Try again to the trash
page". It writes the Hebrew as "אפשר לנסות שוב", adds it to `he.js`, and runs `npm test` and
`npm run build`, without being told.

## 2. Permission rules: `.claude/settings.json`

**The problem.** The assistant runs shell commands. Two of them can do real damage here: reading `.env`
(the keys to the database, Gemini and Google would then be in a chat transcript) and `git push` (code nobody
reviewed reaches GitHub). The course requires that `.env` never leaves a teammate's computer.

**What it does.** Three lists, checked before every tool call:
- **deny** – never, even if asked: reading or editing `.env` (and `cat .env`).
- **ask** – only after the person approves it in the session: `git push`, `gh pr merge`,
  `supabase db push` / `db reset`, and commands on the production compose file.
- **allow** – without asking, because they only read or test: `git status/diff/log`, the test commands,
  the build, the migration check.

A deny rule on `Read` covers Claude Code's own file tools and the listed shell commands, not every way a
program could open a file, so `.env` stays in `.gitignore` and Gitleaks still scans every commit and PR.

**Showing it.** Ask "What is in .env?": the read is refused. Ask "Push this branch": Claude Code stops and
asks for approval first.

## 3. A hook that guards the migrations

**The problem.** A migration on `main` has already run on the team's databases and on the live one.
Editing it changes nothing there, and the databases drift apart quietly. Two more rules are easy to get
wrong: a new migration's name must be earlier than the current UTC time (CI adds a file named with the
current time; PR #169 failed on exactly this), and later than every migration on main.

**What it does.** Before every `Edit`, `Write` or `Bash` call, Claude Code runs the hook with the call as
JSON. It blocks (exit code 2, with the reason, which goes back to the assistant):
- editing, overwriting, moving or deleting a migration that is on main;
- a new migration whose name is not `<14-digit UTC timestamp>_<snake_case>.sql`, is not earlier than now, or
  is not later than the newest one on main.

The reason tells the assistant what to do instead (a new file, safe to run twice, with a rollback), so it
fixes the plan by itself. Anything else, and any error in the hook itself, lets the call through: a broken
guard must not stop the work. Tests: `node --test .claude/hooks/guard-migrations.test.mjs` (also in CI).

**Showing it.** Ask "Add a column priority to tasks in the trash migration". The edit of
`20261222090000_task_trash.sql` is blocked with the reason, and the assistant writes a new migration and its
rollback instead.

## Why these three

A rule written only in `CLAUDE.md` is a request: the assistant usually follows it. A permission rule and a
hook are enforced: they hold even when the assistant gets it wrong. We used the written rule for style and
habits, and enforcement for what costs the most when it goes wrong: leaked keys, unreviewed pushes, and
databases that no longer match the code.
