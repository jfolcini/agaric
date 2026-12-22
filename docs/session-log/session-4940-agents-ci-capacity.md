# Session 4940 — the CI-capacity rule names its exception

`AGENTS.md` said a PR behind `main` needs `main` merged in whenever something merged since its run touches its files. Since #7601 `scripts/merge-ready.sh` leaves out Markdown and `mutation-accepted.tsv` when git merges them cleanly, so the two texts disagreed. The maintainer approved the added sentence on 2026-12-22.

Markdown only: no suite ran beyond the commit hooks.
