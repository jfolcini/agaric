# Subagent builders

Outside a cloud session, builders are subagents in worktrees of their own: `git fetch origin && git worktree add ../wt-x -b <branch> origin/main`, then `bash scripts/seed-worktree.sh` inside it. Run up to 6 at once, since they share one machine's memory and disk.

A subagent owns its item as a builder subsession does, but its turn cannot outlast a CI run and it runs no git. So you write its session log, commit, push, launch its reviewer (a different subagent told to invoke `review-branch`) and take ship-issue steps 7–11 yourself, and a finding, a conflict or a red check goes back to the same subagent (SendMessage) to be fixed. Explore and Plan agents have no Write or Edit tool: they return their result in their final message.

- Remove a worktree once its PR has merged (`git worktree remove ../wt-x`, which refuses while uncommitted work is left): a finished one keeps its build on disk.
- Run one heavy Rust build or gate per lock, and fill the idle window with light work. On a box with room for more than one build, builders take a lock per lane (`AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock`), one lane per two or three Rust builders, no more lanes than concurrent builds fit in memory: `flock` is not fair, so one lock shared by many builders starves some. A builder holds its lane's lock once for its whole chain. Benches and full-suite runs stay with you as tracked background tasks, since a subagent's background job dies with its turn.
- One worktree per agent. A `git stash`, push, falsification or prek run in a shared tree changes what the other agent tests, and so does your own commit, whose hooks stash unstaged edits: commit only when nothing else runs there. Each worktree compiles its own `src-tauri/target`; check `df -h` before a build and reclaim with `rm -rf src-tauri/target/debug/incremental` or cargo-sweep (`docs/BUILD.md` § Troubleshooting). Keep target dirs apart, symlinks included; `prepare-external-bins.mjs` looks under the worktree's own `src-tauri/target`.
- An agent that dies leaves its edits in its worktree. Resume it with SendMessage, or start one continuation agent there that reviews the inherited diff critically, fixes what is wrong and verifies in the foreground. It first diffs the dead agent's falsification backups (`/tmp/*.bak`, the scratchpad) against the tree, then reads the whole diff for debug output (`console.*`, `dbg!`, `println!`) and hunks from another issue, none of which the stub grep catches.

Subagent brief; keep the git and background lines verbatim:

```text
**Task:** [one line]
**Working directory:** <this agent's worktree>
**Setup:** . "$HOME/.cargo/env"; run each Rust chain as `AGARIC_HEAVY_LOCK=/tmp/agaric-cargo-<lane>.lock scripts/heavy-lock.sh bash -c '<chain>'`   (Rust only)
**Files to create/modify:** path — what
**Rules:** `.claude/skills/agaric-pr/SKILL.md` § Premise check (last bullet), § Red first, § Siblings and stale copies. A false premise stops the build: report it.
**Ladder:** read the code you touch first, then stop at the first rung that holds (AGENTS.md § How we work).
**Do NOT modify:** AGENTS.md; anything outside the list above.
**Do NOT run any git command** (stash/reset/checkout/add/commit); only edit files.
**NEVER use background execution or monitors**; run every command in the foreground, read the output before your final message, and do not end while anything is pending.
**Verification:** `just check-fe` | `just check-be`, then `just e2e-related --run --run-bridge` with this worktree's `PW_PORT` (WebdriverIO specs it prints: `just e2e-real`).
**Report:** each red with its command, each existing test assertion changed (old and new), what you fixed in sibling paths, and the verification summary lines with test counts.
```
