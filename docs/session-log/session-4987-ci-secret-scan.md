# Session 4987 — CI's secret scan reads the commits

The `gitleaks` hook's upstream entry scans the staged diff. CI ran it through `prek run --all-files`, where nothing is staged, so it passed without reading anything, in `lint` and in the weekly deep checks. A docs-only PR did not run it at all.

- The hook keeps its pin and its commit-time scan; its entry is now `scripts/gitleaks-hook.sh`. On a GitHub runner that scans commits instead: `origin/<base>..HEAD` on a PR, the whole history otherwise. No workflow passes it anything, so each job that runs the hook gets the right scan. `docs-lint` runs it too.
- It fails on a shallow checkout and on a range with no commits: gitleaks itself calls an empty range "no leaks found".
- The whole history took 74 s on four cores, so it runs on every `main` run and not only weekly.
- One scan over every ref and tag found nothing real. Three `private-key` hits were PEM marker strings in one early commit of a deleted file; `.gitleaks.toml` allowlists that commit and path.

Shown red in a throwaway clone with a made-up token in an unpushed commit: `GITHUB_ACTIONS=true GITHUB_BASE_REF=main prek run --all-files gitleaks` passed with the old entry and failed with the new one, naming the rule, file and commit. A missing base, an empty range and a shallow clone each failed, a clean range passed, and a staged token still failed at commit time.
