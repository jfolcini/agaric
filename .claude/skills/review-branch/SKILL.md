---
name: review-branch
description: Reviews an Agaric branch against main on separate axes — AGENTS.md standards, the issue's spec, and UX when the diff touches UI — re-runs the reds the author claims and the inner-loop gates, and reports each finding with a concrete failure and a disposition. Use as ship-issue's independent reviewer, as batch-issues' per-item reviewer, or when asked to review a branch before its PR opens.
argument-hint: <branch> [#issue] [--base <branch>]
---

# Review a branch

Review `$ARGUMENTS`. The base is `origin/main`, or `origin/<branch>` when `--base` names one (work stacked on an unmerged branch); `<base>` below means that ref. You report; the author fixes, so leave the branch as you found it. Read [agaric-pr](../agaric-pr/SKILL.md): its § Red first, § Siblings and stale copies and § Disposing of a finding are rules you apply. Keep the axes apart: a change can meet the standards and miss the spec, or the reverse, and one axis must not hide the other.

1. **Pin the diff.** `git fetch origin <base branch> <branch>`. Unless the request gives you a checkout that is already on the branch and stays untouched while you review, check it out in a worktree of its own (`git worktree add ../wt-review origin/<branch>`, then `bash scripts/seed-worktree.sh` inside it). The diff is `git diff <base>...HEAD`, the commits `git log --oneline <base>..HEAD`. Done when the diff is non-empty and you have read every hunk.
2. **Find the spec and the claims.** The spec is the brief the request quotes, or the issue from the arguments, the branch name or the commit messages; read an issue with its comments, where the latest status comment outranks the body. The author's claims (each red with its command, falsifications, suites run) are in the session log the diff adds. Check each load-bearing claim about a dependency or a cited source against that source itself. Done when you hold the spec, or know the work has none, the list of claimed reds, and a verdict on each load-bearing claim.
3. **Standards.** Read every hunk against `AGENTS.md` and the nested `AGENTS.md` of each directory it touches. Over-building is a finding: a helper, option, branch, abstraction, guard or paragraph the change did not need. So is a comment that narrates code, a twin path left alone without a reason, and a removed name, number or path that survives in a comment, doc or spec: grep each one. Done when every hunk has been checked against the rules for its directory.
4. **Spec.** Mark each requirement of the issue met, partial or missing; then list what the diff does that the issue did not ask for, and what looks done but behaves wrongly. Done when every requirement carries a mark.
5. **UX**, when the diff touches UI (`src/components/`, `src/editor/`, `src/index.css`, locale strings): discoverability, consistency with the design system, touch parity, empty states, keyboard, accessibility. Done when each changed surface is checked, or the axis is marked n/a.
6. **Re-run.** Reproduce each claimed red as `AGENTS.md` § Acceptance is falsification describes; a red that does not reproduce is a finding. Then run the gates whose inputs the diff touches, over the committed branch, in the foreground (a subagent's background job dies with its turn):
   - TS: `npm run typecheck`, `just lint`, `just test-fe-related --range <base>...HEAD`.
   - Rust: `just clippy`, `just test-be-related --range <base>...HEAD`.
   - Every diff: `prek run --files <changed>` and `prek run --hook-stage manual --files <changed>`.
   - Code: `just e2e-related --range <base>...HEAD --run --run-bridge`, Playwright on this worktree's own `PW_PORT`, and the WebdriverIO specs it prints with `just e2e-real`; where it prints "the whole lane", CI's run is the check.

   Done when each claimed red is reproduced or reported, each gate's summary line has been read with its test count, and `git status` is clean.
7. **Report.** Each finding names the failure it causes and who meets it; a finding without one is dropped, except over-building, whose disposition is delete. Use this shape, findings worst first within each axis, never ranked across axes:

   ```text
   review-branch <branch> @ <short sha>: <n> findings
   Standards
   - <path>:<line> — <defect>. Fails when <scenario>. → fix | comment | issue
   Spec
   - …
   UX (or n/a)
   Re-run: <each red: reproduced or not>; <each gate: pass or fail, test count>
   ```

   Done when it is delivered as your final message.
