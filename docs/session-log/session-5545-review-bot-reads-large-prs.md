# Session 5545 — The review bot reads a pull request of more than 300 files

GitHub gives no diff of more than 300 files. On #8126 (404 files) the review bot sent four helpers to read the files instead and gave its verdict before any of them had answered: "not reviewed", twice, after 88 seconds each. Helpers run in the background unless they are asked for in the foreground.

Its prompt in `claude-code-review.yml` now says to compare `pr/` with the workspace root part by part, to start every helper in the foreground, and to give the verdict once each has answered. The rules for blocking and approving are the same.

Tried with the same command line on a small task with four helpers: all four ran in the foreground and the verdict held all four answers. The workflow itself runs `main`'s copy, so the next review of #8126 is the check.
