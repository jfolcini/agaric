# Session 5706 — Rows named in capitals

`e2e-tauri/smoke.e2e.ts` "tells a screen reader of lines within the row it asks about (#8272)" made `main` red after #8361, which it has nothing to do with.

- The test reads a page's list rows and keeps the two that end in `ab` and `last`. The row between them holds the page's name, which ends in the test process's number in base 36. That number ended in `ab` this time, so the test counted three rows and waited for two until its time was up.
- The two rows are in capitals now. The name has none.
