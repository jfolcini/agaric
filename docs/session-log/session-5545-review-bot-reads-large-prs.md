# Session 5545 — The review bot reads a pull request of more than 300 files

GitHub gives no diff of more than 300 files. On #8126 (404 files) the review bot sent four helpers to read the files instead and gave its verdict before any of them had answered: "not reviewed", after 88 seconds.

Its prompt in `claude-code-review.yml` now says to compare `pr/` with the workspace root part by part and to wait for every helper before the verdict. The maintainer approved the sentence. The rules for blocking and approving are the same.

No test: the workflow runs `main`'s copy, so the next review of a pull request that large is the check.
