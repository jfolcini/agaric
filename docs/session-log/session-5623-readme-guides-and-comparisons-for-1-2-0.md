# Session 5623 — README, guides and comparisons for 1.2.0

Every statement about Agaric in the README, the guides, the store listing and the four comparison pages was read against `docs/features/` and the code. What was no longer true is corrected: 13 lines in the README, the guides, the listing and `docs/features/sync.md`, and 41 passages in the comparisons.

- No Status cell and no score of the comparisons changed; the reason beside the Query system score did.
- "Two devices on different versions do not sync" was too strict: only a different engine format stops a sync (`ENGINE_FORMAT_VERSION`), and 1.1.1, 1.1.2 and `main` share one. The README and the sync page now say so without naming versions.
- The names the app gives property types (*choice*, *page*, *yes/no*) are in the README; the comparisons keep *select* and *ref*, which are the words of the code.

Ran: markdownlint on the changed files, `node --test scripts/msstore-listing.test.mjs`.
