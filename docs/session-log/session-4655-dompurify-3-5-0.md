# Session 4655 — a second DOMPurify advisory turned main red

Main's CI on 1811468af failed in `lint`, at the `npm-audit` hook only. A new high-severity advisory, GHSA-hrxw-jjj6-2g2j (another `SAFE_FOR_TEMPLATES` bypass through a nested `<form>`), covers every DOMPurify below 3.5.0, including 3.4.18, which session 4652 had just taken for GHSA-qm7q-q8h9-jg8q. DOMPurify ships in the app through Mermaid, which sanitizes every rendered diagram's SVG with it. The advisory gate blocks every push to main and every release tag, so 1.0.2 waits on this, and fixing main comes before merging #7284.

The fix moves the lock's DOMPurify from 3.4.18 to 3.5.0, the first patched release. It was published 2026-11-22, so it clears the 7-day release-age gate; 3.5.1 has not yet. `npm update dompurify --package-lock-only` chose 3.5.0 under `min-release-age` and changed only DOMPurify's three lock lines. Mermaid declares `^3.3.3`, so no direct dependency or override is needed. Between 3.4.18 and 3.5.0 the published package changes the sanitizer and the typings and docs of its DOM-returning modes; Mermaid asks for a string, and the app does not import DOMPurify itself.

**Traps.** `seed-worktree.sh` linked this worktree's `node_modules` to the main checkout's, which still held DOMPurify 3.4.17, so the first test run never loaded 3.5.0. The checks below ran after a local `npm ci`.

**Checks:**
- `scripts/npm-audit-retry.sh`, the hook CI runs: fails with main's lock (GHSA-hrxw-jjj6-2g2j), passes on this branch.
- With 3.5.0 installed: the Mermaid vitest files, 25 tests; mock-lane Playwright for `mermaid-roundtrip`, `diagram-legibility`, `diagram-scrollbar` and `diagram-reduced-motion`, 26 tests.
