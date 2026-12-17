# Session 4812 — UI strings that contradicted shipped behaviour

Found by the feature-docs review (session 4800). Fixed in English, German, Spanish, French and Portuguese: the `repeat-origin`, `repeat-count` and `repeat-seq` descriptions; the type-change "kept as text" wording (description and both unfit counts); the manual-address hint (pairing across networks works by QR or pairing code); the internet-facing port hint (the port is kept across restarts); the page-template tooltip (inserting adds blocks to the current page); and the search help example, now `path:2026-01-*`, since journal titles are plain dates. `useJournalAutoCreate` logged nothing on a failed probe (`.catch(() => {})`, banned by AGENTS.md § Logging); it now warns.

Left as is: `search.filterSyntaxIntro` still shows `path:Journal/*`, pinned by two e2e specs.

**Ran.** Red by falsification: "logs a warning and does not create the page" fails with the warn removed. vitest over i18n and the affected components (1106 passed), the hook test (32), typecheck, oxlint. No existing assertion changed.
