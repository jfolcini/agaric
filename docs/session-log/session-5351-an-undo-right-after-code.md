# Session 5351 — an undo right after /code

Three full end-to-end passes before 1.1.0, the bridge and then the mock, on a clock just after midnight, at noon and in the evening. One failure was the app's.

- **Ctrl+Z right after `/code` on a bulleted block stayed on screen only.** `kind-change-undo` "after /code" failed once in a pass. The test presses Ctrl+Z once the code is stored, which can be before the save has answered. The text given back then still equals the text last saved, so `RESTORE_LIST_STYLE`'s flush saved nothing and dropped the timer that would have; and `/code`'s own clear of the style, sent after its save, removed the bullet just given back. The block stayed code in the vault until it was left, and lost its bullet for good. The restore now waits for the page's writes (`undoHolds`), as the page's undo does.

The new test holds back the answer to the clear: red on every run before the fix, with the values the pass had, and green after (`npx playwright test e2e/kind-change-undo.spec.ts -g "before the save of"` with `AGARIC_E2E_BRIDGE` set). `/quote` and page mode's `/h2` pass under the same hold without the fix, so they have no such test.
