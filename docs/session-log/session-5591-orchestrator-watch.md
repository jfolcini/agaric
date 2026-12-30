# Session 5591 — The orchestrator's watch, and builders that open their own PRs

The sweep of 30 December slowed down with 28 PRs open. Three habits of the orchestrator cost the most, and the skills now say otherwise:

- It handed out the turns for opening a PR, so branches waited whenever it was busy. Builders now open their PRs themselves once CI has room, which also means fewer than ten PRs open; the orchestrator only names a PR that one has to wait for.
- It noticed conflicts late. GitHub sends a builder no event when its PR starts to conflict or when another PR merges, so CI ran on for heads that could not merge. `scripts/watch-prs.sh` prints both, together with failed checks, PRs that can merge, room in CI while drafts wait, and a red `main`. It is meant for the Monitor tool: one line per change, and the whole state on its first pass.
- It started new builders while finished branches queued. Merged PRs are the measure, not open ones.
- It took ready PRs one at a time. Six that had waited for a red `main` were merged into one local tree, tested once and landed within two minutes, so the skill describes that.

`node scripts/ci-capacity-report.mjs` does not run in a cloud session, even with `--repo`: the proxy refuses the cache list. The skill does not send an orchestrator there for that reason.

Checks: `shellcheck`, and the watch run against the open PRs of the day, where it named the conflicting, failing and mergeable ones that the API showed.
