# Session 5097 — Query has the Saved views menu that Pages has

One line of #7603, PR 8. Advanced Query listed its saved views inside the query form, each with *Load*, *Rename* and *Delete* buttons, and *Board* was off until a group key was picked.

`SavedViewsDropdown` is now both views' menu, generic over the view. It stands beside *Edit query*, outside the form that folds away, so a view is one click from the results. A Query view has more to it than *Delete*, so its row ends in a ⋯ that turns the menu into that view's own, with a way back, as the *Add filter* menu does for a form; a list that unfolds rows under the view would open them below the fold of the menu's scroll area. #7619 adds *Copy as query block* there. A Pages view keeps its bin.

As in Pages, *Delete* no longer asks: the toast has *Undo* and the Trash keeps the view. `useDeleteSavedView` is the one copy of that.

`setView('board')` groups by state when nothing is chosen, in the store so that layout and key change together.

The two buttons wrap where a line does not hold both: in German at 360 px *Edit query* ran off the screen.

**Edited assertions**

- `SavedViews`, `AdvancedQueryView` and `advanced-query-saved-views`, `advanced-query-layout`: the list, its *Load* button and the question before a delete are gone, so they go through the menu; the focus goes to the menu's button, which stays, in place of *Edit query*.
- `AdvancedQueryView`, `QueryControlsBar`, `advanced-query-board`: *Board* was off with no group key.
- `useSavedPagesViews`: the hook no longer hands out delete and restore; the case calls the same functions itself.
- `SaveViewDialog`: its text named sort and filters only, and a query keeps more.

**Red first**, with the new specs over `main`'s source, on the bridge: `advanced-query-saved-views` waits for a *Saved views* button, `advanced-query-board` finds *Board* disabled. `advanced-query-layout`, on the mock without the wrap, finds *Edit query* only partly on screen.

**Mutants** (`just falsify`, one at a time) on the menu's list and way back, its focus, the close before the rename dialog, the view named on the button, delete and its Undo, both refusals, the three board conditions: killed, but one. Without the no-space guard in `handleSave` the save fails in `requireActiveScope` with the same toast, and the guard is what the type asks for. Three more survivors were code the menu did not need, and are gone, or a close that only a phone's sheet needs, which has its case now.
