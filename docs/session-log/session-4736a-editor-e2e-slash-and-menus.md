# Session 4736a — editor e2e coverage: slash families, Turn into, Format and block menus

Issue #7343, editor area, first of two PRs. The area report's rows were re-checked against `main` at 390ca64 before building; every row taken here was still uncovered.

## Defect: the `/effort` and `/repeat` parents did nothing

Picking either parent ran no handler (the tables only had the `effort-` and `repeat-` prefixes), and `/turn` was a no-op by design. A parent that has no action of its own now opens the slash menu on its family (`openFamily` in `use-block-slash-commands/helpers.ts`), through the `openSlashPicker` path the Turn-into chord already used. `/assignee` and `/location` keep opening the property drawer; `/callout` keeps inserting an info callout. `/turn` takes the same handler, so the three parents behave alike; its unit test that pinned the no-op now pins the family menu. Page mode runs the same handler: adding the parents to page mode's at-once set changed nothing a test could see, on a saved block or a fresh one, so that change was dropped.

## Defect found while building: `/callout <variant>` nested the marker

On a block that already was a callout, the slash variant wrote `> [!TIP] > [!INFO] …`; the toolbar's variant picker strips the old marker first. `handleCallout` now strips it the same way (`stripBlockMarker`). Red first: the new `/callout rows` test received the nested marker.

## Rows dropped or moved

- The bulk Set task state rows exist only in page mode's block menu (block mode's selection uses the batch bar), so that test went to `page-mode-block-menu.spec.ts`, which is on `REAL_BACKEND_SPECS`.
- The toolbar's Insert query leaves the block's editor mounted and empty until the block is left, while the backend already holds the query; clicking back in loads it, so nothing is lost. Noted on #7343, not fixed here.
- `/turn` parent (an L row the report said to skip) is covered now that it does something.

## Falsification

Each mutation was applied in one shell command that backed up and restored the file, rebuilt the bundle, ran the named tests, and rebuilt again after the restore.

| scenario | mutation | red |
|---|---|---|
| `/effort`, `/repeat` parent opens its family (block + page mode) | `useSlashCommandProperty`: drop `effort: openFamily, repeat: openFamily` | menu not visible after the pick (4 tests) |
| each /effort preset | `effort-` prefix writes `'1h'` | Expected "15m", received "1h" |
| each /location preset | `location-` handler gets label `LOCATION Office` | Expected "Home", received "Office" |
| ASSIGNEE / LOCATION parents open the drawer | `handleAssigneeOrLocation` opens nothing | drawer `Block properties` not visible (2 tests) |
| ASSIGNEE Custom... | assignee `custom` preset opens nothing | drawer not visible |
| LOCATION Custom... | location `custom` preset opens nothing | drawer not visible |
| each /repeat cadence | `repeat-` prefix writes `'daily'` | Expected "weekly", received "daily" |
| repeat limits / until / remove | `count = 3` | Expected 5, received 3 |
| (same) | Limit remove deletes `repeat-count` twice, not `repeat-until` | `repeat-until` row still there, expected null |
| (same) | `repeat-until` opens the picker in `due` mode | Expected the day, received undefined |
| /turn rows (slash) | `turn-` prefix handler does nothing | stored content differs (deep equal) |
| /turn parent | `turn: () => {}` (the old no-op) | `TURN INTO Heading 2` row never shows |
| /callout rows | `callout-` prefix always `info` | stored `> [!INFO]` for TIP |
| toolbar Heading 3, Text | `onTurnInto` returns early | stored content differs |
| toolbar callout variants | `onCallout` ignores `detail.type` | stored `> [!INFO]` for Tip |
| context menu Turn into rows | row action skips `onTurnInto` | stored content differs |
| /callout rows | `callout-` prefix always `info` (after the nesting fix) | stored `> [!INFO]` for TIP |
| Format menu marks (5) | Format row presses run nothing | stored text unmarked, e.g. expected `the *claim* here` |
| Italic second press | `toggleItalic` → `setItalic` | second press leaves `the *claim* here` |
| highlight colours | swatch sets `color: null` | Expected `==🟠claim==`, received `==claim==` |
| table menu moves (blocks + page mode) | Move row up targets `at.row` | row order after the menu move, both modes |
| (same) | Alt+Shift+Up moves to `at.row` | row order after the key, both modes |
| (same) | Move column left targets `at.col` | header order, both modes |
| (same) | Move column right targets `at.col` | header order, both modes |
| (same) | Sort descending sorts `asc` | row order after the sort, both modes |
| image size and alignment presets | `image_width` write always `'50'` | Expected "75", received "50" |
| (same) | `image_alignment` write always `'left'` | Expected "center", received "left" |
| toolbar Insert query | the More row's action does nothing | the builder's `Tag prefix` never shows |
| Copy page reference | writes `((id))` | Expected `[[id]]`, received `((id))` |
| Copy block content | copies the subtree | received the child's lines too |
| Copy subtree content | copies the block alone | the child's lines missing |
| Collapse / Expand row | the row's action toggles nothing | child still shown after Collapse |
| (same, Expand half) | expanding never drops the id from the collapsed set | child not shown after Expand |
| page-mode bulk Set task state rows (bridge) | each row sets `DONE` | Expected TODO/DOING/null, received DONE |

The parents' red was shown on `main`'s code before the fix too: the menu closed on the pick.

## Runs

- New and changed specs on the mock (`PW_PORT=5617`, three workers, `--repeat-each=2`): 156 passed. The page-mode bulk test on the bridge (`AGARIC_E2E_BRIDGE`, freshly built `bridge`): passed.
- `npx vitest run src/components/block-tree/use-block-slash-commands`: 148 passed. `npm run typecheck`, `npm run lint`: clean.
