# Session 4735 — review notes from #7353

Issue #7343, area `shortcuts`. #7353 and #7365 had merged by the time the independent review of #7353 reported. It found nothing blocking and left three notes, fixed here:

- `palette-keys.spec.ts`'s header claimed `palette-desktop.spec.ts` presses the palette's Ctrl+Enter and Tab. It presses neither; they are left to the chrome area.
- Trash's purge also takes Shift+Backspace (`useTrashListShortcuts.ts`), the chord Mac keyboards need. The catalog entry and the `docs/features/keyboard.md` row now name both.
- `list-keys-views.spec.ts` asserted `count > 2` for three lists; it now asserts the seed's exact counts (6, 3 and 6).

Its other point, that the Due panel and the Advanced Query board are not pressed, was settled in session 4722: existing specs cover both (`due-panel-keyboard-jumps.spec.ts`, `advanced-query-board.spec.ts`).

Ran: the three list tests, the palette spec and the help-sheet test with `--workers=1`, and the keyboard-config and help-sheet vitests.
