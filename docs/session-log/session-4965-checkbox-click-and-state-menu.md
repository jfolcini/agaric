# Session 4965 — a click ticks a task, a menu sets any state

#7596, its first part. A click on a task's checkbox stepped through every state, so one click too many cancelled the task. `clickedTaskState` is the new rule: a closed task opens again, any other is done. `TaskMarkerButton` takes the state to set and holds the menu of all four, so the blocks, page mode, embeds and list rows all have both.

**Decisions and traps**

- The list rows take the rule and the menu here and not in the issue's second part: they draw the same button. Their toast, *Undo* and undo step are still that part's.
- Page mode's checkbox is React too (`ReactRenderer`), so the button's own menu works there. React listens on the container of each portal, which is inside the editor, so the checkbox stops the event before `PageBlockMenu`'s listener on the editor's DOM hears it. A guard there was written, survived its falsification, and was deleted.
- The menu renders inside its row in the React tree, so its clicks, keys and touches would reach the row: a list row would open its page. One wrapper stops them for the popover and the sheet. On touch Radix closes a sheet from a click at the document, which the wrapper also stops, so the wrapper closes the menu on any click.
- The hold prevents the `pointerdown`: that is what a list row's hold menu checks before it starts. It does not stop its propagation, as Radix's outside-press check needs the event at the document.
- The first version kept the checkbox's `touchstart` from the row, whose swipe then measured a slide from where an earlier touch on it began: a hold that drifted 20 px deleted the block (the reviewer found it). The row now leaves only its hold and drag to the checkbox, as it does for a `((ref))` chip on a phone, so a slide from the checkbox still indents.
- Focus goes back to what had it, which is the editor when the menu opened over the block being edited. The picked state is written only after that: a repeating task's question gives the focus back to what has it as the question opens, and a sheet does not let the focus go before it closes.

**Red first:** `just falsify <file> <old> <new> -- npx vitest run <test>`, one break at a time.

| Broken in `TaskMarkerButton.tsx` | Red in `TaskMarkerButton.test.tsx` |
| --- | --- |
| the `touchend` prevented and the `touchmove` stopped while the menu is open; `LONG_PRESS_DELAY` | opens the menu, and its release is no tap |
| the `pointerdown` prevented; the `touchmove` stopped only while the menu is open | let go sooner is a tap |
| a mouse left out of the hold | with a mouse opens nothing |
| the menu closed on any click; its clicks kept from the row | sets the picked state and closes…; is a bottom sheet on a phone… |
| its keys kept from the row | opens on Shift+F10 and on the Menu key… |
| its presses, slides and right-clicks kept from the row | keeps a press, a slide and a right-click in it from the row… |
| the pick written at the click, not once the menu gave the focus back | sets the picked state and closes…; keeping a repeating task gives the focus back… in `task-state-menu.spec.ts`, from the popover and the sheet |
| the focus given back | the two key tests; gives the focus back to the field that had it… |
| the pick of the current state skipped | writes nothing when the current state is picked |
| the row's hold or lift left on the checkbox | a hold on the checkbox neither opens the row's menu… in `SortableBlock.test.tsx` |
| `aria-current`, `aria-expanded` | opens on a right-click with the four states… |
| the key test widened to F10 alone, or to any key with Shift; every key kept from the row | leaves every other key to the app |
| the right-click or the key not stopped at the checkbox | leaves the checkbox its own menu… in `PageBlockMenu.test.tsx` |

`clickedTaskState` without its CANCELLED arm, and `taskMarkerNameKey` turned round, redden `task-states.test.ts`.

Stryker over `TaskMarkerButton.tsx`, `task-states.ts` and `page-tasks.ts`: what survives in the changed lines is drawing (classes, the marked row's color, the haptic), and `onCloseAutoFocus`'s `preventDefault`, without which Radix focuses the same element again. `useSetRowTaskState.ts` keeps survivors in its error report, which the issue's second part replaces.

**Ran:** `task-state-menu.spec.ts` and every edited spec on the mock, the `REAL_BACKEND_SPECS` ones on the bridge, vitest, and `just ui-review` with the new `task-state-menu` shot, looked at in light and dark on both layouts. The full suites are CI's.
