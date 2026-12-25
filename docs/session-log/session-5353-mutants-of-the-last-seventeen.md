# Session 5353 — The mutants left in the last seventeen pull requests before 1.1.0

Tests only, for the mutants that still survived in what merged between #7862 and #7913, after #7914 and #7917.

**Backend.** Every line those pull requests changed was mutated, not only the files the weekly run looks at, and each mutant was run against the tests of its own package and then against the app's.

- An import that merges two copies of a block now shows which device had its copy replaced.
- A line written on a day that was merged into another goes to the day that is kept.
- An inline query with a property filter that holds a page keeps that page through an export and an import. The words that describe such a filter had no test at all.
- A query block that names a page is no link from the page it stands on.
- A block that was in the Trash when a deletion for good arrived, and that another device kept, has the Trash time of the page it is kept on, so both come back together.

**Frontend.** The query and search views, the page browser, the search help, the date chips, the text view of a page and the block properties have a test for each survivor that one can tell apart. Two of those would have cost the user something: plain text pasted after `((` would have taken the brackets with it, and clearing a date could have pulled the focus back to its row from where the user had put it since.

**What no test can tell apart.**

- `{ replaceAll: true }` only names what a caller means. `editBlock` looks for `base` and nothing else, so an empty object does the same.
- `usePageRefs` does not run its query without a space, so what it would ask then never matters, nor does a list of dependencies that never changes.
- `FilterChipRow` compares an index with a string that is never one of its own.
- `QueryResult` has a stand-in for an empty group, which the parser never makes.
- The query engine skips reading the definition of a key that has a column of its own; reading it gives the same order.
- `use-in-page-replace` falls back on the text it wrote if the block is gone between the save and the read after it. No test makes that happen.
- `import_and_project_saving` names the blocks trashed through another space's doc among the changed ones. In every sync test that gets there, the block was in the Trash already, so naming it again changes nothing.
