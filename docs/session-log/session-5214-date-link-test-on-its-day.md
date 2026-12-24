# Session 5214 — a test that broke on 24 December

`PageModeEditor`'s *a date page that cannot be created says so, and links nothing* typed 2026-12-24 and expected the create to fail. The seeded vault has a page for today, so from midnight UTC on that day nothing was created and nothing failed: `main` went red on aaf6b63 and every PR would have.

- Both tests that link a day's page now use a day in the past, which never becomes today again.
- The other unit test files that hold a day still to come (25 files, 1833 tests) pass with the clock at 2026-12-25 and 2026-12-31 (`faketime`).
