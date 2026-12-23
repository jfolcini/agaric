# Session 5074 — one Add filter menu

PR 6 of #7603. Pages, Query, Search, Graph, the Agenda and a page's references each had their own way to add a filter: a grouped popover, a list that wrote syntax, a *Select a dimension* form with *Cancel* and *Apply*, two selects and a button. All six now pass their rows to one component, `AddFilterMenu`: a row adds its filter at once or turns the menu into its own small form with an arrow back. It is a popover on a computer and a sheet on a phone, so the filters sheet of #7609 can open it as it is.

The forms are shared where the views ask the same thing (`filters/forms/`). A property is picked from the space's list (`PropertyKeySelect`) and never typed, which goes for *Group by*, the summaries and *Build query* too; *Tag* there is the tag list the filters use. A tag whose name has a space is written by its id, because the older query text ends a name at the first space. *Orphan*, *Stub* and *glob* are gone from the screen; the filter types keep their names in code.

Two consequences to know. A key the app keeps for itself (`template`) can no longer be named in *Has property*, as it is in no list; a saved filter that has it still works, and so does the typed search syntax. And a page's references show no controls below six, so a spec that filters references seeds six (`seedLinksTo`). Once shown for a page they stay until the page changes: the count is 0 while a filtered list is read again, and the row would blink.

Reds, each with the code broken on purpose: a row that only closes, the focus not put back on the row, the form still open on the next press (`AddFilterMenu.test.tsx`); the app's own keys offered, defined before used (`PropertyKeySelect.test.tsx`); a value kept when the property changes its type, an empty path called invalid (`AddFilterPopover.test.tsx`); *is not* a source page added as *is* (`BacklinkFilterForm.test.tsx`); *No* added as *Yes*, a used filter offered again (`GraphFilterBar.test.tsx`); a second property filter refused (`AgendaFilterBuilder.test.tsx`); a tag with a space written by name, the opened block's tag not marked (`QueryBuilderModal.test.tsx`); the controls shown for five (`LinkedReferences`, `UnlinkedReferences`, `OutgoingLinks` tests); and on the real backend the controls hidden for six (`e2e/references-filters.spec.ts`).

A mutation run over the new files found four guards nothing could reach (a second *Add is off* check, a number check on a number field, a stopped submit, a second filter of internal keys), and they were deleted. What still survives is placeholders, layout classes and fallbacks the types ask for.

The independent review found nine agenda tests that looked their checkboxes up by a label two elements share since #7698, an option of `usePropertyKeysCache` nothing passed any more, a comment naming a deleted form, and the *Tag* wording of Query without a test. All are fixed in this PR. It also asked to write every picked tag by its id, since the name `art` finds `article` too. Tried on the real backend, that dropped a block with the tag written inline (`#[id]` reads attached tags only), so the name stays, as before this PR, and a comment says why.

CI's real-backend lane then found one more: the menu gave the focus back to its button after it had closed, so *New page* pressed right after a filter opened a dialog that could not be typed in. The menu now leaves the focus where it went (`keepFocusThatMovedOn`), shown red in `AddFilterMenu.test.tsx`. The same run failed a test of *Edit as Markdown* that looks for the buffer by role while it holds the page menu's sheet half closed, which hides the view behind it. It passed before only because the references' filter row holds a live region, and that page has too few references to show the row now; the test asks for the hidden element.

Ran: the whole unit suite, `npm run typecheck`, `npm run lint`, the hooks, and every e2e spec the branch touches, on the mock and on the real backend. Left to CI: `e2e/perf.spec.ts` and the WebdriverIO lane.

## After #7716

#7716 put a phone's filters in a sheet. The merge puts this menu in that sheet on Pages and Graph,
and its specs and the pictures of the menus use the new names of the filters.
