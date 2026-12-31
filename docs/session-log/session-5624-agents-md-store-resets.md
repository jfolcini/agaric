# Session 5624: AGENTS.md on store resets

**Date:** 2026-12-31. **Asked:** correct the outdated sentence in `src/stores/__tests__/AGENTS.md` (text approved by the maintainer).

- The page told test authors to reset the global stores in `beforeEach` because they leak between tests. `src/test-setup.ts` has done that for every store since the unit test clean-up, and empties `localStorage` and `sessionStorage` too, so the sentence now says that.
