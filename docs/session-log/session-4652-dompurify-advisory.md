# Session 4652 — DOMPurify advisory turned main red

Main's CI on c2f4c2de6 failed in `lint`, at the `npm-audit` hook only. A new moderate advisory, GHSA-qm7q-q8h9-jg8q (a `SAFE_FOR_TEMPLATES` bypass, fixed in 3.4.18), covers DOMPurify 3.4.17. DOMPurify ships in the app: Mermaid pulls it in and sanitizes every rendered diagram's SVG with it. The advisory gate blocks every push to main and every release tag, so 1.0.2 waits on this. PRs that change no dependency manifest only warn.

The fix moves the lock's DOMPurify from 3.4.17 to 3.4.18. That is a patch release, published 2026-11-14, so it clears the 7-day release-age gate. `npm update dompurify` would have taken 3.5.0, a minor, and a patch is the smaller change to what the diagram sanitizer strips. Mermaid declares `^3.3.3`, so 3.4.18 needs no new direct dependency or override. The lock entry was set by hand to 3.4.18's tarball and integrity. `npm ci` then accepted the hash, and `npm install --package-lock-only` left the lock unchanged.

**Checks:**
- `scripts/npm-audit-retry.sh`, the hook CI runs: it failed on main at 3.4.17 (run 47186911705) and passes on this branch.
- The Mermaid vitest files: 24 tests.
- Mock-lane Playwright for `mermaid-roundtrip`, `diagram-legibility`, `diagram-scrollbar` and `diagram-reduced-motion`: 26 tests.
