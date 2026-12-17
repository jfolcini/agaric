# Session 4811 — Pages' Has property compares by type; the path filter checks its glob

Found by the feature-docs review (session 4800). On the Pages view, *Has property* **is** / **is not** forced a text value (#4553's acceptance criterion 7), so a number, date or page property never matched **is** and always matched **is not**. The popover now reads the property definitions on every surface and emits the value in the property's declared kind; the backend already compiled typed values. Pages keeps its four operators, filtered to the type's own set, so a boolean key offers only exists / doesn't exist there. **is not** keeping pages without the property is intended (`compile_property_eq`) and is now documented.

The Page path editor validates the glob with the search parser's `validateGlob` and shows the error inline with Apply off, so an unclosed `[` no longer reaches the backend.

**Ran.** Reds before the fix: the AC7 test (value box was text) and the new boolean and malformed-glob tests; falsified `canApply` and the kind gate; bridge spec `pages-filter-facets.spec.ts` red with the value kind pinned to Text. vitest over PageBrowser, AdvancedQuery and search-query (756 passed), typecheck, oxlint, bridge `pages-filter-facets` (3) and mock `pages-filter` (18). Edited assertion: AC7, which pinned exactly the old text-only behaviour.

Review round: a page-valued chip read the raw id; the chip row and the add/remove announcements now build labels with `builderLeafLabel` (as Advanced Query does), which also titles Links to / Linked from chips. Red first: a PageBrowser unit test on the chip group, remove button and announcement.
