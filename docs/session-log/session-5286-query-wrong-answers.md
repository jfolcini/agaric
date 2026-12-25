# Session 5286 — five wrong answers of the query builder

Random filters over random vaults, held to a plain evaluator (#7855, on its own
branch), disagreed with the engine on five things a query in 1.1.0 can do.

- **A page name is read as typed.** The builder and MCP agents send the pattern
  as typed and the engine compared it raw with the lower-cased title:
  `Projects/*` and `alpha` found nothing. Search and the Pages view prepare the
  pattern in their callers, so the engine now calls the same `prepare_globs`.
  The mock folded the pattern itself, which is why no spec saw it; the new spec
  runs on the real commands.
- **Leaving out a page name keeps what is on no page.** `NOT IN` over a NULL
  page dropped every tag. Search's `not-path:` shares the leaf and changes too.
- **Sorting by page title sorts blocks by their page.** The join was on the
  block's own id, so only pages had a title. It also compared raw titles, which
  put `alpha` after `Zed`; it now reads the Pages view's Alphabetical key.
- **A date held as text is not a number.** `2026-01-05` summed as 2026, and
  `1.2.3` as 1.2: a limitation the code recorded, two GLOBs to remove. #6206's
  test used `1-2` as its misfit; it uses `7` now, which still passes the guard.
  A number left as text under a `datetime` key summed too: that type was
  missing from the list of those with a column of their own.
- **"Sum" before its property is picked, over no results,** failed with "row
  not found": a bare `NULL` is no aggregate, so nothing came back to read.

Reds: each fix undone, its test failing on the assertion it is for.
