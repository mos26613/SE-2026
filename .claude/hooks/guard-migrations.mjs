#!/usr/bin/env node
// Claude Code hook (PreToolUse): keeps the database migrations safe.
//
// A migration that is on main has already run on the team's databases (and maybe on the live one), so
// changing it does nothing there, and the databases drift apart without anyone noticing. A change is a
// NEW migration file. This hook stops Claude before it edits, overwrites, moves or deletes such a file,
// and tells it what to do instead. It also checks the name of a new migration: the CI migration test
// (supabase/scripts/test_migrations.sh) adds a file named with the current UTC time, so a new name must be
// earlier than now, and later than every migration on main so that it runs last.
//
// Wired in .claude/settings.json. Claude Code sends the tool call as JSON on stdin; exit code 2 blocks the
// call and the text on stderr goes back to Claude. Any other problem lets the call through (exit 0): a
// broken guard must not stop the work. Tests: node --test .claude/hooks/guard-migrations.test.mjs
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATIONS_DIR = "supabase/migrations";
const NAME = /^(\d{14})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;
// Bash commands that change a file. Reading one (cat, grep, git diff) is fine.
const WRITES = /(^|[\s;&|(])(rm|mv|cp|tee|truncate|dd)\s|sed\s+(-[a-zA-Z]*i|--in-place)|perl\s+-[a-zA-Z]*i|>|git\s+(checkout|restore|rm|mv)\b/;

/** The migrations that are on main, as file names. Falls back to HEAD; [] when git is not there. */
export function migrationsOnMain(root, run = execFileSync) {
  for (const ref of ["origin/main", "main", "HEAD"]) {
    try {
      const out = run("git", ["ls-tree", "--name-only", `${ref}:${MIGRATIONS_DIR}`], {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      });
      return out.split("\n").map((s) => s.trim()).filter(Boolean);
    } catch {
      // try the next ref
    }
  }
  return [];
}

/** The 14-digit UTC time, like the migration names: 20261229093000. */
export function utcStamp(date) {
  return date.toISOString().replace(/\D/g, "").slice(0, 14);
}

/** A migration file path relative to the repository root, or null if the path is not a migration. */
function migrationName(filePath, root) {
  if (!filePath) return null;
  const relative = path.relative(root, path.resolve(root, filePath)).split(path.sep).join("/");
  return path.posix.dirname(relative) === MIGRATIONS_DIR ? path.posix.basename(relative) : null;
}

/**
 * Why this tool call must not run, or null when it may.
 *   call     { tool_name, tool_input } as Claude Code sends it
 *   root     the repository's root
 *   onMain   the migration file names on main
 *   now      the clock
 *   exists   whether a file exists (for a Write that creates a new file)
 */
export function check(call, { root, onMain, now = new Date(), exists = existsSync }) {
  const tool = call?.tool_name;
  const input = call?.tool_input || {};
  if (tool === "Bash") {
    const command = String(input.command || "");
    const touched = onMain.filter((name) => command.includes(name));
    if (touched.length && WRITES.test(command)) {
      return `${touched.join(", ")} is a migration on main: it has already run on the team's databases, ` +
        "so it must not be changed, moved or deleted. Write the change as a new migration file in " +
        `${MIGRATIONS_DIR}/ (and its rollback in supabase/rollbacks/).`;
    }
    return null;
  }
  if (!["Edit", "MultiEdit", "Write"].includes(tool)) return null;
  const name = migrationName(input.file_path, root);
  if (!name) return null;
  if (onMain.includes(name)) {
    return `${name} is a migration on main: it has already run on the team's databases, so editing it ` +
      "changes nothing there. Write the change as a new migration file instead, named " +
      `<UTC timestamp earlier than now>_<what_it_does>.sql, safe to run twice (if not exists / ` +
      "drop ... if exists), with a rollback in supabase/rollbacks/<same name>.down.sql.";
  }
  // A new file: check its name. Editing a migration of this branch again is fine.
  if (tool === "Write" && !exists(path.resolve(root, input.file_path))) {
    const match = NAME.exec(name);
    if (!match) {
      return `${name}: a migration is named <14-digit UTC timestamp>_<snake_case>.sql, e.g. ` +
        `${utcStamp(now)}_add_something.sql (supabase/scripts/check_migrations.py).`;
    }
    const stamp = match[1];
    if (stamp >= utcStamp(now)) {
      return `${name}: the timestamp must be earlier than the current UTC time (${utcStamp(now)}). ` +
        "The CI migration test adds a file named with the current time, and a later name fails it.";
    }
    const newest = onMain.map((n) => NAME.exec(n)?.[1]).filter(Boolean).sort().at(-1);
    if (newest && stamp <= newest) {
      return `${name}: the timestamp must be later than the newest migration on main (${newest}), ` +
        "so that the new file runs last.";
    }
  }
  return null;
}

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  let call;
  try {
    call = JSON.parse(text);
  } catch {
    process.exit(0);
  }
  const root = process.env.CLAUDE_PROJECT_DIR || call.cwd || process.cwd();
  const reason = check(call, { root, onMain: migrationsOnMain(root) });
  if (reason) {
    process.stderr.write(`Blocked by .claude/hooks/guard-migrations.mjs: ${reason}\n`);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => process.exit(0));
}
