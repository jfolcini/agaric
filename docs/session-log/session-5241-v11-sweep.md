# Session 5241 — Small fixes from the reviews of 1.1's PRs

One PR for the notes merged PRs left behind (#7771, #7797, #7802, #7701, #7735 and a list only a developer meets). Each premise was read in the code first.

What a user can notice:

- /due, /scheduled and repeat-until write through `optimisticWrite`, like every other value of a block. Picked right after Enter, the date used to be sent before the block's own create, and Undo and closing the window did not wait for it.
- A tag chip removed with the keyboard hands the focus to the next chip, else to the block's row, or in a page's header to *Add tag*, or to *Page actions* when the page has no property and the tag row leaves with its last tag. A removed alias does the same, ending in the alias field: `FilterPill` passes the focus along any row of pills, and `onFocusLost` says where the last one's goes. The hand-over runs in a layout cleanup, the last moment the × still has the focus. Only the row under the block cursor can take focus, so the row's chip also moves the cursor there. In Page mode a block has no such row, and the last chip's focus still goes nowhere.
- The sync toast says *added or changed*: an edited block is kept as well.
- An inline formula no longer makes its line taller. KaTeX's stylesheet is in no cascade layer, so the utility needs `!`; `leading-none` still left a third of a pixel, `leading-0` leaves none.
- An Undo while a tick is being drawn ends the drawing, so a Redo does not draw it again.

The mock's `move_blocks_batch` is now one `move_block` after the other, as the backend's is. It used to read every old slot before the first move, so an undo put two neighbours back in the wrong order. A fixture whose last op is another move hides that (the move lays the order down again); the fixture ends with an edit instead.

Left out: `PropertyField`'s double date comparison (the date-field PR's file), `BlockZoomBar` (its fix moves an icon out of the breadcrumb primitive and touches two dozen test renders), and `SelectionToolbar`'s `accentSwatches` (building it from `accentTokenSwatches` means cutting a prefix off each value, longer than the five lines it replaces).

Red first:

| Test | Red |
| --- | --- |
| `use-block-date-picker.test.ts`, *right after Enter*, on `main`'s hook | 3 failed: `[ 'create_block', 'set_due_date' ]` for `[ 'create_block' ]` |
| `BlockTagChip.test.tsx`, `PageTagSection.test.tsx`, without `passFocusOn(button)` | 2 failed: `toHaveFocus` |
| `BlockTagChip.test.tsx`, without `!removed.current` | the cursor moved when the page closed |
| `e2e/reading-room.spec.ts`, equal heights, without `leading-0!` | 34.21875 for 32, and 32.21875 in Hyperlegible |
| `e2e/tags-lifecycle.spec.ts`, the header's last tag, with `addTagRef` always | nothing focused |
| `PageAliasSection.test.tsx`, *focus*, without its `onFocusLost` | the field not focused |
| `TaskMarkerButton.test.tsx`, without the reset | the box still has `task-ticked` |
| `conformance.test.ts`, on `main`'s handlers | 5 failed: the order after the undo, and the move into another space succeeded |
| `BatchActionToolbar.focusReturn.test.tsx`, without `{ preventScroll: true }` | `focus` called without it |

`scripts/ui-review.mjs` was interrupted with SIGINT to its process group while the tour ran: no process was left. The change to `android-e2e-safe-area.mjs` was not run; it needs a device.
