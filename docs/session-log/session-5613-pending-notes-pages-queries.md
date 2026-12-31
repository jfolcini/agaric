# Session 5613 — Pending review notes: pages and queries

Clears the lines of #7338 about pages, Tags, Trash, History, tabs, Month, queries and property names, in one pull request.

What a user sees change:

- Trash and History: *Load more* stands under the last row instead of at the foot of the window. A long page title in a Trash row is cut on its one line: it was cut without "…" on a phone and wrapped in a wide window.
- Queries: `operator:neq` on `priority` and `todo_state` was dropped on the way to the backend, so it searched for the value itself. A `type:` query says in words what it lists. A stored query the backend refuses offers *Edit query*. A quoted value keeps its spaces when its filter is saved untouched. Ctrl+Z on a changed column filter leaves the focus on the chip.
- Grouping by a property: the group without a value has the key `""` in the engine, in place of `none`, which a property can hold as its value. MCP's `query` answers it too.
- History keeps a revert and the revert of it on rows of their own. The caret after an undo that takes a sentence from the middle is past the full stop that stays. `/due`, `/schedule` and `/repeat-until` save the typing first, so Ctrl+Z takes the date back and not the typed command.
- A folder's rename says how many pages were changed meanwhile and left out. A saved Pages view on a deleted tag is no longer "changed" when it is opened.
- A toast that slides in under a press takes no part in it: one CSS rule, on `:active`.
- Quick capture's window stays when the user closed it to the tray in between and opened it again.

Traps:

- `set_due_date` and `set_scheduled_date` return no op refs, so their undo is positional and the backend groups it with an edit less than half a second older. The end-to-end test waits that out; nobody picks a date so fast.
- The key `none` had a copy in `useAdvancedQuery` (`titleSources`), which would have asked for the title of the empty key.
- The mark for an undo in History covers every op of a revert, so keeping all undos apart gave one revert of several edits a row for each. Those written at once stay together.
- Several specs here are `@real-backend`: the mock lane selects none of their tests and says so.

Struck or left, with the reason on the issue: `TagList` (tags named before the rule can hold a space, so both lookups are needed), the outliner's names from the Trash and the mirror's names at the moment one arrives (both rare, and each needs a new read or a stored copy).

Shown red first, each by the assertion meant (vitest unless named):

- `inline-query-equivalence` (*compares by the operator that `type:property` names*), `QueryResult` (*says the older query … in words*, *offers the form for a stored query that the backend refuses*), `PropertyForm`, `column-filters` (*changes the filter of a chip*), `useTrashBreadcrumbs`, `history-utils`, `click-caret`, `useSavedPagesViews`, `useQuickCaptureShortcut`, `useAdvancedQuery`: the change taken out of the source.
- nextest `a_property_value_spelled_none_is_not_in_the_group_without_a_value`: the key put back to `none`.
- Playwright `trash-load-more` (the button stood 2887 and 2484 px under the last row), `trash-badge` *a very long page title*, `chrome-toast-actions` *a press that a toast slides in under*, `block-undo-chains-page-undo` *after /due*, *after /schedule* and *after /repeat-until*.
- `journal-month-words` *full to its last line*, with `AROUND_TASKS` 8 px less and 8 px more: the pane scrolls, or 20 px stay empty.

Review (none blocking), all fixed: two stale mentions of the key `none`, the tag check written twice in `filtersOnTags`, two comments wrapped badly, no undo test for `/repeat-until`, and the cut title in the Trash had no hover text (`TruncatedText` now).

`tag-page-table` *on a phone the table scrolls inside its own area* failed once in a run of 319 bridge tests with three workers and passed 28 repeats after; not caused here as far as the code shows (nothing of it is in the diff), cause not found.
