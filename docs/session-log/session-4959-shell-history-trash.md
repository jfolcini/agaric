# Session 4959 — Small faults around the window, History and Trash

Five faults, no issue. They ship with other small design fixes in one PR opened from `claude/design-faults-1`, to save CI runs; the evidence is in its body.

## What shipped

- **Sidebar**: a collapsed sidebar came back open at the next launch. Its state went into a cookie nothing read. It is now the device preference `agaric:sidebarOpen` beside the width, and the cookie code is gone.
- **Tabs**: the strip scrolls to the tab that becomes active. The effect hangs on the tab becoming active, not on the index: closing a tab to its left shifts the index, and the strip must not move then. `nearest` on both axes keeps the page still.
- **Trash**: one line under the title and in the empty state says when an item is deleted for good. The number is `TOMBSTONE_RETENTION_DAYS`, exported from Rust into the bindings. A deleted page no longer names itself as its own origin. The list's height gives up the line's height, or a phone gets two nested scrollers; it keeps a 12rem floor, as History's does, for a phone on its side.
- **History**: a `delete_block` op holds only the block's id, so the view asks `batch_resolve` for the names with each page of entries. The backend returns soft-deleted blocks and leaves out purged ones, which read *(deleted for good)*. It does not go through `resolveTitles`: that cache still names a block purged since.
- **Palette**: when nothing matches, the views the text names come above *Create page*. Text must start a word of a `go-` command's label: `pen` is inside every "Open …", and Enter runs the first row. An apostrophe or a hyphen starts a word too, or `agenda` misses the French *Ouvrir l’agenda*. *Open Agenda* is new. *Open Journal view* now leaves the Agenda, as the sidebar's Journal row does; without that the two commands opened the same screen.

## Traps

- cmdk's `CommandEmpty` hides itself while any row shows, so the palette needs no branch for "no view matches".
- `findByText` on the Trash line passed while the bin was still loading and killed no mutant; the test waits for the row or the empty state first.
- An e2e `toHaveCount(0)` on the breadcrumb passed before the names had loaded. The unit test covers it; the e2e line was dropped.
- A unit test cannot show scrolling. `e2e/tab-switcher.spec.ts` opens eleven tabs and checks that only the strip scrolled.

## Reds

Written before the code and run on `main`'s:

- `npx vitest run` on `use-sidebar-state`, `TabBar`, `useTrashBreadcrumbs`, `TrashView`, `HistoryView`, `palette-commands`, `CommandPalette`: the new cases fail on their own assertion.
- `e2e/sidebar-resize.spec.ts`: `expanded` instead of `collapsed` at the next launch.
- `e2e/palette-modes.spec.ts`: no *Open Trash* row.
- `just falsify src/components/layout/TabBar.tsx "if (isActive) node.current" "if (false) node.current" -- npx playwright test e2e/tab-switcher.spec.ts`: the last tab is not in the viewport.
