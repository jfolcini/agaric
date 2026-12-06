# Session 4669 — the Tasks and Completed panels no longer blink on a day with nothing to list

Loading a journal day, or a date page, with no open or completed tasks flashed the Due panel (*Tasks*, its *Group* button and a skeleton) and the Done panel's skeleton, which then vanished when the reads came back empty. Both panels rendered while a read was in flight and returned null only once it had settled empty. The references panels below a page already avoided this with a `settledFor` gate.

Both panels now render nothing until they have a row: `DuePanel` returns null while its day rows, open tasks and projected entries are all empty, and `DonePanel` while its blocks are. Their loading skeletons and `ListViewState` wrappers were unreachable after that and are gone. To keep a shown panel from vanishing while it re-reads, `useDuePanelData` no longer clears the day's rows and titles on a property-change refetch, only when the day or space changes. `DonePanel` already kept its rows through a refetch (`keepPreviousData`).

`micro-animations.spec.ts` pinned the Due panel's loading skeleton, so that test is deleted with the skeleton.

Checks: the new `journal-panels.spec.ts` test records every panel mount on a day two back, which the seed leaves empty. It goes red on the mock with either panel's old null check (`["due","due"]`, `["done"]`), and on the bridge with the Due panel's. The new test passes on both, and the whole spec on the bridge. The vitest cases for the in-flight panels and the hook's same-day refetch each go red under their mutation. Vitest over every suite that names the panels or the hook passed, as did typecheck and the mock specs that touch either panel.
