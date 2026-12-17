# Session 4809 — Search weeks follow the week-start setting; whole word counts every script's letters

Bugs found by the feature-docs review (session 4800). The maintainer chose that Search's week filters follow the week-start setting.

Search's `this-week` / `next-week` now use the agenda's week-start setting: the app sends it as `SearchFilter.week_starts_on_sunday` (serde default Monday, so old callers keep their behaviour), and the frontend resolver for OR queries and query blocks (`resolve-date.ts`) reads the same setting. MCP `search` stays on Monday: the setting lives in the device's local storage, which the MCP server cannot read.

Whole word in the Search view used `(?-u:\b)`, so only ASCII letters were word characters and `caf` matched inside `café`. It now uses `\b{start-half}` / `\b{end-half}`, which check only the neighbouring character, as find in page's `isWholeWord` does. Also fixed: the `state_filter` comment (the parser rejects custom states), the in-app whole-word help note, `docs/architecture/search.md` (property mapping described deleted code; date resolution), and `docs/SEARCH.md`.

**Ran.** Reds: `whole_word_counts_every_letter` (before the fix), `weeks_follow_a_sunday_week_start` and the vitest resolver and wire tests (by falsification), and the bridge spec `search-filters.spec.ts` "due:this-week follows the week-start setting" (by falsification). `just clippy`, typecheck, vitest over `src/lib` and search components (8204 passed), scoped nextest (93 passed), bridge `search-filters` + `search-toggles` (36 passed). Edited assertions: the old whole-word pattern-string and CJK tests (replaced by behaviour tests), and exact `search_blocks` filter objects gaining `weekStartsOnSunday: false`.

Review round: the in-app search help still said weeks start on Monday; it now points to the week-start setting in all five locales.
