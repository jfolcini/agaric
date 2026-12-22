# Session 4985 — a clean merge with main needs no second CI run

The maintainer decided on 2026-12-22 that a PR git merges with `main` without a conflict no longer needs another CI run when `main` has changed one of its files. The author tests the PR merged with current `main` locally and merges it at its reviewed head; the full run on `main` checks everything afterwards. On that day `main` was merged into open PRs 35 times, 26 of them without a conflict, and each cost a full run and a new review.

`scripts/merge-ready.sh <pr> --tested-with <main sha>` judges *main moved* from that commit instead of the one CI tested. It takes the full sha only, because a branch name would compare as `main` itself and always pass, and it reads the compare's `status` to refuse a commit that is not on `main`. The script does not simulate the merge or record who tested what.

The recipe in the `agaric-pr` skill starts from `origin/main` and merges the PR head with `--no-commit`: the tree is the same as merging the other way, and the PR's changes are then the uncommitted work `just check-fe`, `just check-be` and `just e2e-related` pick from.

The skill also says to add `re-review` only once the PR shows the new head and its CI run exists. Added seconds before GitHub registered the push, it started no review on #7627 and #7628.

Red first, `node --test scripts/merge-ready.test.mjs`: the four new or changed `main moved` tests failed before the script changed. Afterwards, accepting any compare status, dropping `identical`, judging from CI's commit and accepting any string as the sha each turned a test red. Suites run: that file, and the script against the live #7628.
