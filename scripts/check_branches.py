#!/usr/bin/env python3
"""Run the project's checks on every open branch, so a failure points straight at its branch.

Two passes (both by default):

  1. Each branch alone. Every branch is checked out in its own git worktree, merged with the
     latest main (a conflict is reported, not fixed), and the checks for the parts of the
     project it changes are run (backend, frontend, extension, database migrations).

  2. All branches together. Starting from main, the branches are merged one after another in
     pull-request order (a stack of PRs follows its chain). Then every check runs once. If a
     check fails, a binary search over the merges finds the first branch after which it fails:
     that branch broke it, even if the branch passes on its own.

Nothing is pushed and your own working folder is not touched: all the work happens in
worktrees next to the repository, in ../se2026-branch-check/. Results:
  ../se2026-branch-check/report.html     one table: branch x check, with the logs
  ../se2026-branch-check/logs/...        the full output of every check

Usage (from the project folder):
  python scripts/check_branches.py                     every open pull request
  python scripts/check_branches.py --only alone        only pass 1
  python scripts/check_branches.py --only together     only pass 2
  python scripts/check_branches.py fix/597-mark-task-done fix/605-signup-password-hint
  python scripts/check_branches.py --all-checks        every check on every branch
  python scripts/check_branches.py --e2e               also the Playwright system tests

Needs: git, Python with the backend's requirements-dev.txt installed, Node.js/npm. The npm
packages are installed once per package-lock.json and shared by all the worktrees.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

REPO_SLUG = "mos26613/SE-2026"
WINDOWS = os.name == "nt"
NPM = "npm.cmd" if WINDOWS else "npm"
NPX = "npx.cmd" if WINDOWS else "npx"


# --- The checks ---------------------------------------------------------------------------------

@dataclass
class Check:
    name: str
    area: str  # backend / frontend / extension / supabase / e2e
    folder: str  # where it runs, inside the worktree
    command: list[str]
    npm_area: str | None = None  # the folder whose node_modules it needs


def all_checks(python: str) -> list[Check]:
    return [
        Check("backend: flake8", "backend", "backend", [python, "-m", "flake8"]),
        Check("backend: pytest", "backend", "backend", [python, "-m", "pytest", "-q", "-p", "no:cacheprovider"]),
        Check("frontend: vitest", "frontend", "frontend", [NPX, "vitest", "run"], npm_area="frontend"),
        Check("frontend: build", "frontend", "frontend", [NPM, "run", "build"], npm_area="frontend"),
        Check("extension: tests", "extension", "extension", [NPM, "test"], npm_area="extension"),
        Check("migrations: check", "supabase", ".", [python, "supabase/scripts/check_migrations.py"]),
        Check("e2e: playwright", "e2e", "frontend", [NPX, "playwright", "test"], npm_area="frontend"),
    ]


# A change in one of these runs every check: they affect the whole project.
EVERYTHING = (".github/", "docker-compose", "requirements", ".env.example")


def areas_changed(files: list[str]) -> set[str]:
    areas = set()
    for f in files:
        if f.startswith(EVERYTHING):
            return {"backend", "frontend", "extension", "supabase"}
        top = f.split("/", 1)[0]
        if top in ("backend", "frontend", "extension", "supabase"):
            areas.add(top)
    return areas


# --- Small helpers ------------------------------------------------------------------------------

def run(cmd, cwd, log: Path | None = None, env=None, timeout=1800) -> tuple[bool, str]:
    """Run a command; return (passed, last lines of its output). The full output goes to `log`."""
    started = time.time()
    try:
        p = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout)
        out, ok = (p.stdout or "") + (p.stderr or ""), p.returncode == 0
    except FileNotFoundError as e:
        out, ok = f"Command not found: {e}", False
    except subprocess.TimeoutExpired:
        out, ok = f"Timed out after {timeout} s", False
    if log:
        log.parent.mkdir(parents=True, exist_ok=True)
        log.write_text(f"$ {' '.join(map(str, cmd))}\n(in {cwd}, {time.time() - started:.0f} s)\n\n{out}", encoding="utf-8")
    return ok, out


def git(*args, cwd) -> str:
    ok, out = run(["git", *args], cwd)
    if not ok:
        raise RuntimeError(f"git {' '.join(args)} failed:\n{out}")
    return out.strip()


def safe_name(branch: str) -> str:
    return branch.replace("/", "__")


def say(msg=""):
    print(msg, flush=True)


# --- Which branches -----------------------------------------------------------------------------

def open_pull_requests() -> list[dict]:
    """The open PRs of the repository (public: no token needed), oldest first."""
    url = f"https://api.github.com/repos/{REPO_SLUG}/pulls?state=open&per_page=100"
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "se2026-check"})
    with urllib.request.urlopen(req, timeout=20) as r:
        prs = json.load(r)
    return sorted(
        ({"branch": p["head"]["ref"], "base": p["base"]["ref"], "number": p["number"], "title": p["title"],
          "author": p["user"]["login"]} for p in prs if p["head"]["repo"] and p["head"]["repo"]["full_name"] == REPO_SLUG),
        key=lambda p: p["number"],
    )


def branches_ahead_of_main(repo: Path, days: int = 14) -> list[dict]:
    """Without GitHub's API: the remote branches with commits that main does not have, recent ones only,
    fewest new commits first (so a stack of branches comes out in its order)."""
    out = git("for-each-ref", "--format=%(refname:short) %(committerdate:unix)", "refs/remotes/origin", cwd=repo)
    found = []
    for line in out.splitlines():
        ref, when = line.rsplit(" ", 1)
        branch = ref.removeprefix("origin/")
        if branch in ("main", "HEAD", "origin") or time.time() - int(when) > days * 86400:
            continue
        ahead = int(git("rev-list", "--count", f"origin/main..{ref}", cwd=repo))
        if ahead:
            found.append((ahead, {"branch": branch, "base": "main", "number": None, "title": "", "author": ""}))
    return [p for _, p in sorted(found, key=lambda x: x[0])]


def merge_order(prs: list[dict]) -> list[dict]:
    """PRs into main first (by number); each stacked PR right after the PR it is built on."""
    by_base: dict[str, list[dict]] = {}
    for p in prs:
        by_base.setdefault(p["base"], []).append(p)
    ordered, seen = [], set()

    def visit(base):
        for p in by_base.get(base, []):
            if p["branch"] not in seen:
                seen.add(p["branch"])
                ordered.append(p)
                visit(p["branch"])

    visit("main")
    ordered += [p for p in prs if p["branch"] not in seen]  # based on a branch that is not open
    return ordered


# --- npm packages, installed once per package-lock.json -----------------------------------------

def link_dir(link: Path, target: Path):
    if WINDOWS:  # a junction needs no admin rights
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)
    else:
        link.symlink_to(target, target_is_directory=True)


def unlink_dir(link: Path):
    """Remove the link itself, never the shared packages behind it."""
    if WINDOWS:
        if link.exists():
            os.rmdir(link)  # removes a junction without following it
    elif link.is_symlink():
        link.unlink()


def ensure_node_modules(worktree: Path, area: str, cache: Path, log_dir: Path) -> bool:
    folder = worktree / area
    lock = folder / "package-lock.json"
    if not lock.exists():
        return False
    target = folder / "node_modules"
    if target.exists() or target.is_symlink():
        return True
    digest = hashlib.sha256(lock.read_bytes()).hexdigest()[:16]
    shared = cache / f"{area}-{digest}"
    if not (shared / "node_modules").exists():
        say(f"    installing {area} npm packages once (package-lock {digest})...")
        ok, _ = run([NPM, "ci", "--no-audit", "--no-fund"], folder, log_dir / f"npm-ci-{area}.log")
        if not ok:
            return False
        shared.mkdir(parents=True, exist_ok=True)
        shutil.move(str(target), str(shared / "node_modules"))
    link_dir(target, shared / "node_modules")
    return True


# --- Worktrees ----------------------------------------------------------------------------------

@dataclass
class Worktree:
    path: Path
    repo: Path

    def remove(self):
        for area in ("frontend", "extension"):
            unlink_dir(self.path / area / "node_modules")
        run(["git", "worktree", "remove", "--force", str(self.path)], self.repo)
        if self.path.exists():
            shutil.rmtree(self.path, ignore_errors=True)


def new_worktree(repo: Path, root: Path, name: str, start: str) -> Worktree:
    path = root / "worktrees" / name
    if path.exists():
        Worktree(path, repo).remove()
    run(["git", "worktree", "prune"], repo)
    git("worktree", "add", "--detach", "--force", str(path), start, cwd=repo)
    return Worktree(path, repo)


def run_checks(wt: Worktree, checks: list[Check], cache: Path, log_dir: Path, python: str) -> dict[str, tuple[bool, str]]:
    results = {}
    for c in checks:
        if c.npm_area and not ensure_node_modules(wt.path, c.npm_area, cache, log_dir):
            results[c.name] = (False, "npm ci failed (see npm-ci log)")
            say(f"    FAIL  {c.name} (npm install failed)")
            continue
        env = dict(os.environ, CI="1", E2E_PYTHON=python, PYTHONDONTWRITEBYTECODE="1")
        log = log_dir / f"{c.name.replace(': ', '-').replace(' ', '_')}.log"
        ok, out = run(c.command, wt.path / c.folder, log, env=env)
        results[c.name] = (ok, str(log))
        say(f"    {'ok   ' if ok else 'FAIL '} {c.name}")
    return results


# --- Pass 1: each branch alone ------------------------------------------------------------------

@dataclass
class BranchResult:
    branch: str
    pr: dict | None
    note: str = ""
    conflict: bool = False
    areas: set = field(default_factory=set)
    checks: dict = field(default_factory=dict)


def check_alone(repo, root, cache, prs, checks, all_checks_flag, python) -> list[BranchResult]:
    results = []
    for i, p in enumerate(prs, 1):
        branch = p["branch"]
        say(f"\n[{i}/{len(prs)}] {branch}  (PR #{p['number']}, into {p['base']})" if p.get("number") else f"\n[{i}/{len(prs)}] {branch}")
        log_dir = root / "logs" / "alone" / safe_name(branch)
        shutil.rmtree(log_dir, ignore_errors=True)
        r = BranchResult(branch, p if p.get("number") else None)
        try:
            wt = new_worktree(repo, root, "alone", f"origin/{branch}")
        except RuntimeError as e:
            r.note = f"cannot check out: {e}"
            results.append(r)
            continue
        try:
            files = git("diff", "--name-only", "origin/main...HEAD", cwd=wt.path).splitlines()
            r.areas = areas_changed(files)
            ok, out = run(["git", "-c", "user.name=check", "-c", "user.email=check@local", "merge", "--no-edit",
                           "--no-ff", "origin/main"], wt.path, log_dir / "merge-main.log")
            if not ok:
                r.conflict = True
                conflicted = git("diff", "--name-only", "--diff-filter=U", cwd=wt.path).splitlines()
                r.note = "conflicts with main: " + ", ".join(conflicted[:8])
                say(f"    CONFLICT with main: {', '.join(conflicted[:8])}")
                run(["git", "merge", "--abort"], wt.path)
            todo = [c for c in checks if all_checks_flag or c.area in r.areas or c.area == "e2e"]
            if not todo:
                r.note = r.note or "no code changes (nothing to check)"
                say("    nothing to check: " + (", ".join(files[:5]) or "no changes against main"))
            r.checks = run_checks(wt, todo, cache, log_dir, python)
        finally:
            wt.remove()
        results.append(r)
    return results


# --- Pass 2: all branches together, with a binary search for the culprit ------------------------

@dataclass
class TogetherResult:
    merged: list[tuple[str, str]] = field(default_factory=list)  # (branch, commit after its merge)
    conflicts: list[tuple[str, str]] = field(default_factory=list)  # (branch, what it conflicts with)
    skipped: list[tuple[str, str]] = field(default_factory=list)  # (branch, the stacked base that was left out)
    checks: dict = field(default_factory=dict)
    culprits: dict = field(default_factory=dict)  # check -> branch
    base: str = ""


def check_together(repo, root, cache, prs, checks, python) -> TogetherResult:
    say("\n=== All branches together ===")
    res = TogetherResult()
    log_dir = root / "logs" / "together"
    shutil.rmtree(log_dir, ignore_errors=True)
    wt = new_worktree(repo, root, "together", "origin/main")
    try:
        res.base = git("rev-parse", "HEAD", cwd=wt.path)
        left_out: set[str] = set()
        for p in prs:
            branch = p["branch"]
            if p["base"] in left_out:  # built on a branch that could not be merged: it has the same conflict
                left_out.add(branch)
                res.skipped.append((branch, p["base"]))
                say(f"  left out   {branch} (built on {p['base']})")
                continue
            ok, out = run(["git", "-c", "user.name=check", "-c", "user.email=check@local", "merge", "--no-edit",
                           "--no-ff", f"origin/{branch}"], wt.path, log_dir / "merges" / f"{safe_name(branch)}.log")
            if ok:
                res.merged.append((branch, git("rev-parse", "HEAD", cwd=wt.path)))
                say(f"  merged     {branch}")
            else:
                files = git("diff", "--name-only", "--diff-filter=U", cwd=wt.path).splitlines()
                run(["git", "merge", "--abort"], wt.path)
                left_out.add(branch)
                # Which of the branches merged before it changed the same files: that is the other side.
                partners = []
                for other, _ in res.merged:
                    touched = git("diff", "--name-only", f"origin/main...origin/{other}", cwd=wt.path).splitlines()
                    if set(files) & set(touched):
                        partners.append(other)
                what = ", ".join(files[:8]) + (f"  <->  {', '.join(partners)}" if partners else "  <->  main")
                res.conflicts.append((branch, what))
                say(f"  CONFLICT   {branch}: {what}  (left out)")
        say("\n  running every check on the merged code:")
        res.checks = run_checks(wt, checks, cache, log_dir, python)

        for c in checks:
            if res.checks.get(c.name, (True,))[0]:
                continue
            say(f"\n  '{c.name}' fails: finding the branch that broke it...")
            commits = [res.base] + [sha for _, sha in res.merged]
            if not passes_at(wt, commits[0], c, cache, log_dir, python):
                res.culprits[c.name] = "main (already fails before any branch)"
                say("    it already fails on main")
                continue
            lo, hi = 0, len(commits) - 1  # passes at lo, fails at hi
            while hi - lo > 1:
                mid = (lo + hi) // 2
                if passes_at(wt, commits[mid], c, cache, log_dir, python):
                    lo = mid
                else:
                    hi = mid
            res.culprits[c.name] = res.merged[hi - 1][0]
            say(f"    -> broken by {res.merged[hi - 1][0]}")
    finally:
        wt.remove()
    return res


def passes_at(wt: Worktree, commit: str, check: Check, cache, log_dir, python) -> bool:
    for area in ("frontend", "extension"):
        unlink_dir(wt.path / area / "node_modules")  # package-lock may differ at this commit
    git("checkout", "--force", "--detach", commit, cwd=wt.path)
    r = run_checks(wt, [check], cache, log_dir / "bisect" / commit[:9], python)
    return r[check.name][0]


# --- Report -------------------------------------------------------------------------------------

def write_report(root: Path, alone: list[BranchResult], together: TogetherResult | None, checks: list[Check]):
    def cell(result, root):
        if result is None:
            return '<td class="na">–</td>'
        ok, log = result
        rel = os.path.relpath(log, root) if log and os.path.exists(log) else ""
        link = f' <a href="{html.escape(rel)}">log</a>' if rel else ""
        return f'<td class="{"ok" if ok else "fail"}">{"✔" if ok else "✘"}{link}</td>'

    names = [c.name for c in checks]
    rows = []
    for r in alone:
        pr = f'<a href="https://github.com/{REPO_SLUG}/pull/{r.pr["number"]}">#{r.pr["number"]}</a> → {html.escape(r.pr["base"])}' if r.pr else ""
        rows.append(f"<tr><th>{html.escape(r.branch)}</th><td>{pr}</td><td>{html.escape(', '.join(sorted(r.areas)))}</td>"
                    + "".join(cell(r.checks.get(n), root) for n in names)
                    + f'<td class="{"fail" if r.conflict else ""}">{html.escape(r.note)}</td></tr>')
    together_html = ""
    if together:
        merged = "".join(f"<li>{html.escape(b)}</li>" for b, _ in together.merged)
        conflicts = "".join(f"<li><b>{html.escape(b)}</b>: {html.escape(f)}</li>" for b, f in together.conflicts) or "<li>none</li>"
        conflicts += "".join(f"<li>{html.escape(b)}: left out, it is built on {html.escape(base)}</li>" for b, base in together.skipped)
        culprits = "".join(f"<li><b>{html.escape(c)}</b> fails, first after merging <b>{html.escape(b)}</b></li>"
                           for c, b in together.culprits.items()) or "<li>every check passes on all the branches together</li>"
        trow = "".join(cell(together.checks.get(n), root) for n in names)
        together_html = f"""<h2>All branches together</h2>
<table><tr>{''.join(f'<th>{html.escape(n)}</th>' for n in names)}</tr><tr>{trow}</tr></table>
<h3>Which branch broke it</h3><ul>{culprits}</ul>
<h3>Conflicts while merging (left out)</h3><ul>{conflicts}</ul>
<details><summary>Merge order ({len(together.merged)} branches)</summary><ol>{merged}</ol></details>"""
    page = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Branch check</title><style>
body{{font-family:system-ui,sans-serif;margin:24px;color:#222}} table{{border-collapse:collapse;margin:8px 0 20px}}
th,td{{border:1px solid #ccc;padding:4px 8px;text-align:left;font-size:13px;white-space:nowrap}}
td.ok{{background:#e6f6e6}} td.fail{{background:#fde2e2}} td.na{{color:#aaa}} a{{color:#2457c5}}
</style></head><body><h1>Branch check, {time.strftime('%d/%m/%Y %H:%M')}</h1>
<h2>Each branch alone (merged with the latest main)</h2>
<table><tr><th>Branch</th><th>PR</th><th>Changes</th>{''.join(f'<th>{html.escape(n)}</th>' for n in names)}<th>Note</th></tr>
{''.join(rows)}</table>{together_html}</body></html>"""
    (root / "report.html").write_text(page, encoding="utf-8")


def print_summary(alone, together):
    say("\n" + "=" * 70)
    if alone:
        say("Each branch alone:")
        for r in alone:
            failed = [n for n, (ok, _) in r.checks.items() if not ok]
            status = "CONFLICT " if r.conflict else ""
            status += ("FAIL: " + ", ".join(failed)) if failed else ("ok" if r.checks else "-")
            say(f"  {r.branch:55} {status}  {r.note if r.note and not r.conflict else ''}")
    if together:
        say("\nAll together:")
        for c, b in together.culprits.items():
            say(f"  {c} fails first after merging: {b}")
        if not together.culprits:
            say("  every check passes")
        for b, f in together.conflicts:
            say(f"  conflict, left out: {b} ({f})")
        if together.skipped:
            say(f"  also left out (built on a left-out branch): {', '.join(b for b, _ in together.skipped)}")


# --- Main ---------------------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("branches", nargs="*", help="branches to check (default: every open pull request)")
    ap.add_argument("--only", choices=["alone", "together"], help="run only one of the two passes")
    ap.add_argument("--all-checks", action="store_true", help="run every check on every branch")
    ap.add_argument("--e2e", action="store_true", help="also run the Playwright system tests (slower)")
    ap.add_argument("--python", default=sys.executable, help="the Python that has the backend packages")
    ap.add_argument("--prs-json", help=argparse.SUPPRESS)  # a saved copy of the open PR list (no network)
    args = ap.parse_args()

    repo = Path(git("rev-parse", "--show-toplevel", cwd=Path.cwd()))
    root = repo.parent / "se2026-branch-check"
    cache = root / "npm-cache"
    root.mkdir(exist_ok=True)

    say("Fetching from GitHub...")
    git("fetch", "--prune", "origin", cwd=repo)
    if args.branches:
        prs = [{"branch": b, "base": "main", "number": None, "title": "", "author": ""} for b in args.branches]
    else:
        try:
            raw = json.loads(Path(args.prs_json).read_text(encoding="utf-8")) if args.prs_json else open_pull_requests()
            prs = merge_order(raw)
            say(f"{len(prs)} open pull requests.")
        except OSError as e:
            say(f"Could not read the pull requests from GitHub ({e}); using the branches that are ahead of main.")
            prs = branches_ahead_of_main(repo)
    checks = [c for c in all_checks(args.python) if args.e2e or c.area != "e2e"]

    alone = [] if args.only == "together" else check_alone(repo, root, cache, prs, checks, args.all_checks, args.python)
    together = None if args.only == "alone" or len(prs) < 2 else check_together(repo, root, cache, prs, checks, args.python)

    write_report(root, alone, together, checks)
    print_summary(alone, together)
    say(f"\nReport: {root / 'report.html'}")
    bad = any(not ok for r in alone for ok, _ in r.checks.values()) or any(r.conflict for r in alone) \
        or (together and (together.culprits or together.conflicts))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
