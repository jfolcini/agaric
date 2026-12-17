# Session 4813 — the query builder picks a Backlinks target by page title

Found by the feature-docs review (session 4800). The inline query builder's Backlinks type asked for a raw page ULID. It now uses the app's existing page picker (the Pages browser's ref-value input, exported as `PageRefInput`), storing the same `type:backlinks target:<ULID>`, so existing query blocks are unaffected; an existing target shows as "Selected: <title>" and the plain-English summary names the page. The placeholder and helper strings are gone and the label reads "Target page" in all five locales.

**Ran.** Reds before the fix: four QueryBuilderModal tests; falsified the summary title and the picker's onChange (bridge spec `query-blocks.spec.ts` "the builder picks a backlink target by page title"). vitest over i18n, dialogs and PageBrowser (776 passed), typecheck, oxlint. Edited assertions: four QueryBuilderModal tests that pinned the raw-ID text box.
