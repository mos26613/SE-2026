// Tests of the migrations guard (.claude/hooks/guard-migrations.mjs). Run: node --test .claude/hooks/guard-migrations.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { check, migrationsOnMain, utcStamp } from "./guard-migrations.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ON_MAIN = ["20261222090000_task_trash.sql", "20261227160000_task_unseen.sql"];
const NOW = new Date("2026-12-29T09:30:00Z");
const options = { root: ROOT, onMain: ON_MAIN, now: NOW, exists: () => false };
const file = (name) => path.join(ROOT, "supabase", "migrations", name);

test("editing or overwriting a migration on main is blocked, with what to do instead", () => {
  for (const tool_name of ["Edit", "MultiEdit", "Write"]) {
    const reason = check({ tool_name, tool_input: { file_path: file("20261227160000_task_unseen.sql") } }, options);
    assert.match(reason, /already run/);
    assert.match(reason, /new migration file/);
  }
});

test("a relative path is recognised too", () => {
  const reason = check({ tool_name: "Edit", tool_input: { file_path: "supabase/migrations/20261222090000_task_trash.sql" } }, options);
  assert.match(reason, /already run/);
});

test("a new migration with a good name is allowed", () => {
  assert.equal(check({ tool_name: "Write", tool_input: { file_path: file("20261229080000_reminder_calendar.sql") } }, options), null);
});

test("a new migration named later than now, or before the newest on main, is blocked", () => {
  const later = check({ tool_name: "Write", tool_input: { file_path: file("20261229100000_too_late.sql") } }, options);
  assert.match(later, /earlier than the current UTC time \(20261229093000\)/);
  const older = check({ tool_name: "Write", tool_input: { file_path: file("20261220000000_too_early.sql") } }, options);
  assert.match(older, /later than the newest migration on main \(20261227160000\)/);
  const badName = check({ tool_name: "Write", tool_input: { file_path: file("add-reminders.sql") } }, options);
  assert.match(badName, /14-digit UTC timestamp/);
});

test("editing a migration of this branch that is not on main yet is allowed", () => {
  const ours = { tool_name: "Edit", tool_input: { file_path: file("20261229080000_reminder_calendar.sql") } };
  assert.equal(check(ours, options), null);
  const rewrite = { tool_name: "Write", tool_input: { file_path: file("20261229080000_reminder_calendar.sql") } };
  assert.equal(check(rewrite, { ...options, exists: () => true }), null);
});

test("other files, rollbacks and other tools are not its business", () => {
  for (const file_path of ["backend/app/main.py", "supabase/rollbacks/20261227160000_task_unseen.down.sql", "supabase/migrations/README.md"]) {
    assert.equal(check({ tool_name: "Edit", tool_input: { file_path } }, options), null, file_path);
  }
  assert.equal(check({ tool_name: "Read", tool_input: { file_path: file("20261227160000_task_unseen.sql") } }, options), null);
});

test("shell commands that change a migration on main are blocked; reading one is fine", () => {
  for (const command of [
    "rm supabase/migrations/20261227160000_task_unseen.sql",
    "sed -i 's/a/b/' supabase/migrations/20261227160000_task_unseen.sql",
    "echo x > supabase/migrations/20261227160000_task_unseen.sql",
    "git mv supabase/migrations/20261222090000_task_trash.sql supabase/migrations/x.sql",
    "git checkout -- supabase/migrations/20261222090000_task_trash.sql",
  ]) {
    assert.match(check({ tool_name: "Bash", tool_input: { command } }, options) || "", /must not be changed/, command);
  }
  for (const command of [
    "cat supabase/migrations/20261227160000_task_unseen.sql",
    "git diff origin/main -- supabase/migrations/20261227160000_task_unseen.sql",
    "python3 supabase/scripts/check_migrations.py",
  ]) {
    assert.equal(check({ tool_name: "Bash", tool_input: { command } }, options), null, command);
  }
});

test("utcStamp writes the time like the migration names", () => {
  assert.equal(utcStamp(NOW), "20261229093000");
});

test("migrationsOnMain reads the repository's migrations from git", () => {
  const names = migrationsOnMain(ROOT);
  assert.ok(names.includes("20261101000000_initial_schema.sql"), names.slice(0, 3).join());
  assert.deepEqual(migrationsOnMain(ROOT, () => { throw new Error("no git"); }), []);
});

test("as Claude Code runs it: exit 2 and the reason on stderr, exit 0 when allowed or on bad input", () => {
  const hook = path.join(ROOT, ".claude", "hooks", "guard-migrations.mjs");
  const run = (input) => spawnSync(process.execPath, [hook], { input, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT } });
  const blocked = run(JSON.stringify({ tool_name: "Edit", tool_input: { file_path: file("20261101000000_initial_schema.sql") } }));
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /Blocked by \.claude\/hooks\/guard-migrations\.mjs/);
  assert.equal(run(JSON.stringify({ tool_name: "Edit", tool_input: { file_path: path.join(ROOT, "README.md") } })).status, 0);
  assert.equal(run("not json").status, 0);
});

test("settings.json wires the hook and the permission rules", () => {
  const settings = JSON.parse(readFileSync(path.join(ROOT, ".claude", "settings.json"), "utf8"));
  const hooks = settings.hooks.PreToolUse.flatMap((h) => h.hooks.map((x) => ({ matcher: h.matcher, command: x.command })));
  assert.ok(hooks.some((h) => /guard-migrations\.mjs/.test(h.command) && /Edit/.test(h.matcher) && /Bash/.test(h.matcher)));
  assert.ok(settings.permissions.deny.includes("Read(./.env)"));
  assert.ok(settings.permissions.ask.some((rule) => rule.startsWith("Bash(git push")));
});
