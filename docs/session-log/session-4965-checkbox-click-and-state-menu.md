# Session 4965 — a click ticks a task, a menu sets any state

#7596, its first part. A click on a task's checkbox stepped through every state, so one click too many cancelled the task. `clickedTaskState` is the new rule: a closed task opens again, any other is done. `TaskMarkerButton` takes the state to set and holds the menu of all four, so the blocks, page mode, embeds and list rows all have both.

**Decisions and traps**

- The list rows take the rule and the menu here and not in the issue's second part: they draw the same button. Their toast, *Undo* and undo step are still that part's.
- Page mode's checkbox is React too (`ReactRenderer`), so the button's own menu works there. React listens on the container of each portal, which is inside the editor, so the checkbox stops the event before `PageBlockMenu`'s listener on the editor's DOM hears it. A guard there was written, survived its falsification, and was deleted.
- The menu renders inside its row in the React tree, so its clicks, keys and touches would reach the row: a list row would open its page. One wrapper stops them for the popover and the sheet. On touch Radix closes a sheet from a click at the document, which the wrapper also stops, so the wrapper closes the menu on any click.
- The hold prevents the `pointerdown`: that is what a list row's hold menu checks before it starts. It does not stop its propagation, as Radix's outside-press check needs the event at the document.
- Focus goes back to what had it, which is the editor when the menu opened over the block being edited.

**Red first** (`just falsify`): each line of the hold, the menu's event wrapper, the focus return and the rule was broken once and turned the test that names it red in `TaskMarkerButton.test.tsx` or `task-states.test.ts`.
