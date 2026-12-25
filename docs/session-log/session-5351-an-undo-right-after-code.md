# Session 5351 — an undo right after /code

Three full end-to-end passes before 1.1.0, the bridge and then the mock, on a clock just after midnight, at noon and in the evening. One failure was the app's.

- **Ctrl+Z right after `/code` on a bulleted block stayed on screen only.** `kind-change-undo` "after /code" failed once in a pass. The test presses Ctrl+Z once the code is stored, which can be before the save has answered. The text given back then still equals the text last saved, so `RESTORE_LIST_STYLE`'s flush saved nothing and dropped the timer that would have; and `/code`'s own clear of the style, sent after its save, removed the bullet just given back. The block stayed code in the vault until it was left, and lost its bullet for good. The restore now waits for the page's writes (`undoHolds`), as the page's undo does.

The new test holds back the answer to the clear: red on every run before the fix, with the values the pass had, and green after (`npx playwright test e2e/kind-change-undo.spec.ts -g "before the save of"` with `AGARIC_E2E_BRIDGE` set). `/quote` and page mode's `/h2` pass under the same hold without the fix, so they have no such test.

CI of the same pull request found one that was the test's. `embed-edit-in-place` blurs the editor right after the Enter that picks from the embed list. While the last query's results load, that Enter waits for them, and a blur is ignored for as long as the list shows, so the block stayed open. The test now waits for the list to close. With only the last query's answer 1.5 s late it failed 4 of 4 before and 0 of 4 after. Late frames and a slowed processor never show it: the order depends on the answer. A person who clicks away meanwhile closes the list, and the text typed stays unpicked.
