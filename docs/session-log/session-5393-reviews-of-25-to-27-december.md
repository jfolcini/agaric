# Session 5393 — What the reviews of 25 to 27 December left open

The maintainer asked for every finding of the last two days' merged pull requests, blocking or not.

- **A bulk property set wrote to tasks its table does not show.** The query engine hides a task on the journal template; `tagged_rows` knew only `template`, so *Set on tagged blocks* counted and wrote it. `list_referencing_keys` had the same gap, which cost an empty section. Both follow `build_query_ctx` now, and the mock shares one `isTemplateBlock`.
- **`list_suggested_properties` stays as it was.** The journal template's task is edited there on purpose, each new day copies what it holds, and the drawer is the block's own, not a table. A test and a fixture step hold it.
- **`tag_referencing_keys.json` held less than it said.** Its keys on the template and in the Trash had no definition, so the page was stored as text and no rule was needed to leave it out. They are declared `ref` now.
- **Undo on a restored version's notice takes a click while the history sheet is open.** One more selector in `index.css`. A phone's nav drawer has its own `data-slot`, so it stays out. The spec used to close the sheet first, and said why.
- **The `?? content` fallback in `use-in-page-replace.ts` has its test**, against session 5355, which said none could reach it. It was never in `mutation-accepted.tsv`: no mutation module covers the file.
- The reason beside the `macos_terminate` mutants, two docs on how a tag's table is kept, the comments that named `release.yml` for steps of `_desktop-build.yml`, and a comment pasted into six specs, now the helper `pickWithEnter`.

**Left to the maintainer:** a tag's usage count (`cache/tags.rs`) includes the journal template's tasks, which its page does not list. The SQL is one condition in four places. The count is a cache, so a change of `todo_state` and of `journal-template` would also have to refresh the counts of the tags on the blocks concerned.
