# Session 5292 — a saved query kept up to date, and its cost at 100K blocks

Two parts of #7855 on top of sessions 5287 and 5291.

- **On the real backend**, `advanced-query-saved-views.spec.ts` builds a query,
  saves it, leaves, comes back, ticks a result so that it no longer matches,
  sees it go, and leaves and comes back once more.
  Red at `expect(row).toHaveCount(0)` with the `['advancedQuery']` line of
  `refetchQueries` (`src/hooks/block-value-write.ts`) invalidating another key:
  `just falsify` around `just e2e-bridge e2e/advanced-query-saved-views.spec.ts`.
- **`run_advanced_query_sorted_100k`** in `interactive_slo` times the first page
  of a filter with a page-title sort, and its count. It has no budget yet: the
  weekly run prints its mean, and one can be set from those. Its probe checks
  the count and the order of the pages, and goes red with the titles' sort keys blanked.
- **Other surfaces, looked at once and not kept:** the same drawn conditions
  against what Pages and Search build from them, and full-text terms beside a
  drawn filter, over 700 vaults. No wrong answer. *Last edited* and page-name
  patterns were left out, since each surface reads them its own way.
- **Ran:** that spec on the bridge, the one bench without LTO
  (`cargo bench -p agaric --features test-util --bench interactive_slo --
  run_advanced_query_sorted_100k`), typecheck and lint.
