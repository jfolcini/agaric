# Session 5699 — No overlap comment on pull requests

The maintainer: "A ci job is spamming my prs, check for example #8295, we need to avoid this". It was `pr-overlap.yml`: on each pull request it posted a table of the files other open pull requests change too (#3672, August).

Deleted with its two scripts, `scripts/pr-file-overlap.mjs` and `scripts/pr-overlap-diverged.sh`, rather than kept as a silent job summary: nobody reads a summary of a job that is never red, and nothing else reads its output. What it warned of is checked now: CI tests a pull request merged into `main` (#7457), and `scripts/merge-ready.sh` refuses a merge when `main` has since changed one of its files.

`gradle-verification-commit.yml` and `advisory-waiver-prune.yml` can still comment, only after they have committed a fix to that pull request.
