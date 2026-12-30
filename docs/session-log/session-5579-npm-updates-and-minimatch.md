# Session 5579 — npm updates, and the minimatch fix they waited for

Dependabot's #8159 (`@vitejs/plugin-react` 6.4.0) and #8161 (`lucide-react` 1.96.0, `markdown-it` 15.2.1, `match-sorter` 8.4.1, `zustand` 5.1.1) failed `npm audit` on GHSA-p9q2-3w37-w9wr, which `main` has too: `minimatch` from 11.0.0 up to 11.0.25, under `glob` and `@wdio/cli`. Both are development tools. This takes the two updates and the fix together, for one CI run instead of three.

- **Younger than seven days, on the maintainer's yes:** `minimatch` 11.0.25 was five days old. It requires `@isaacs/nonrecursive-glob-match` 1.1.13, published the same day. `npm install --package-lock-only --min-release-age=0 --before=2026-12-25T21:30:00Z` resolved both and nothing newer. The published code of both was read against the versions we had: neither has an install script, opens a connection or starts a program, and npm shows build provenance for each.
- **`brace-expansion`** goes to 5.1.6 (17 December), which `minimatch` 11.0.25 asks for; the second copy under `@wdio/cli` is gone.
- **The two waivers in `.nsprc`** stay: they cover `minimatch` 10.2.6, which has no patched release. Their notes name the new 11.x version.
