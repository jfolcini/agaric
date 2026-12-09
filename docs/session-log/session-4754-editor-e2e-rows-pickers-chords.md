# Session 4754 — editor e2e coverage: block rows, reorder on the bridge, pickers, emoji, Markdown source, chords

Issue #7343, editor area, second of two PRs (the first, #7372, merged). Rows re-checked against `main` before building.

## Defect found while building: the emoji picker named the wrong category

After a category tab's jump, the highlighted tab and the pinned label named the category above the one jumped to: the active group was read from the first *rendered* virtual row, which is an overscan row above the viewport. It now reads the first row ending below the scroll top. Red first: the new category-tab test saw `Animals & nature` selected after picking *Food & drink*.

## Rows dropped or reshaped

- `::` *Create key*: the `::` picker lists only existing keys (`searchPropertyKeys`); there is no create row to test.
- Bulk Set task state rows are page mode's (covered in #7372); block mode's selection uses the batch bar, covered here.
- The embed's *show all in source* opens the source page; it does not expand the embed in place, as the report guessed.
- Emoji *Frequently used*, the static task checkbox in a table cell and the legacy-draft banner stay out, as the area report recommends.

## Notes

- The `[[` Create test waits for the chip in the editor before leaving the block: on the bridge the page is created before the chip goes in, and leaving sooner saved the block without it.
- Every batch-bar action ends the selection, so the test selects again before each.
- Delete all on an emptied Markdown buffer leaves the page's fresh empty block; the test checks the seeded blocks are gone.

## Falsification

Each mutation applied in one shell command that backed the file up, restored it on exit, rebuilt the bundle (or, for the reorder spec, the `bridge` bin), ran the named test, and rebuilt after the restore.

| scenario | mutation | red |
|---|---|---|
| batch bar DOING / DONE / Clear | each state button sets `TODO` | stored states differ from the button's |
| batch bar Clear selection | the button does nothing | the bar stays (expected 0) |
| row checkbox | its change does nothing | the bar never shows `2` |
| swipe right indents | the indent band calls nothing | parent stays the page, expected GS_1 |
| short swipe left outdents | the outdent band calls nothing | parent stays GS_1 |
| revealed Delete | the tap only resets the row | GS_2 still listed |
| chip key renames the property | the rename runs only for an unchanged key | `setting` holds nothing |
| select value from the option list | the option's click commits nothing | Expected "gamma", received "alpha" |
| ref value by page search | writes the block's own id as the ref | received the block id, not the page |
| `{{` Insert embed… | the row is not recognised as the embed affordance | no embed targets listed |
| link popover Link text | the label is ignored | stored `see https://example.com` |
| link popover invalid URL | the refusal sets no error | no alert |
| emoji category tab | every tab jumps to the first category | grapes never in view |
| (same; the active-group fix) | the active group read from the first rendered row again | Food & drink tab not selected |
| emoji skin tone | the pick ignores the tone | stored `👍️`, expected `👍🏽` |
| Ctrl+Shift+D | the chord closes the picker instead | no date picker |
| F2 on the cursor block | only Enter edits | no editor on GS_1 |
| Enter on the cursor block | only F2 edits | no editor on GS_1 |
| embed show all in source | the button does nothing | title stays Quick Notes |
| reorder by mouse drag and by Space / arrow / Space (bridge) | Rust `move_block_inner` stores the block one slot later | stored order differs, both tests |
| `[[` Create row (bridge) | the Create row never creates | no link chip in the editor |
| Markdown source Delete all (bridge) | the confirm saves nothing | the buffer stays open |
| conflict dialog Keep editing (bridge) | Keep editing overwrites | the buffer is replaced and the page saved |

## Runs

- Mock lane specs, three workers, `--repeat-each=2`: 72 passed. Bridge specs (`AGARIC_E2E_BRIDGE`, freshly built `bridge`): 42 passed.
- `npx vitest run src/components/EmojiPicker`: 38 passed. `npm run typecheck`, `npm run lint`, `node --test scripts/e2e-related.test.mjs`: clean.
