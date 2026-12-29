# Session 5454 — pictures, PDFs and recordings

Issue #8034: nine faults with attached files, found by using the app on a phone and a desktop.

- **PDF reader:** it takes the keyboard as it opens, zooms by buttons, keys, wheel and two fingers, and `Ctrl+F` finds in the PDF instead of in the page behind it.
- **Recordings:** a playing recording stays mounted when its line scrolls away. Its other half, a click into the line stopping it, is #8030's.
- **Attached pictures:** the size bar touches its picture, so the mouse can reach it. The viewer fills the window and zooms into the point.
- **Attach file…** is a row of the toolbar's *More* menu and takes several files.
- **A picture removed from the text takes its file along.** `delete_removed_pictures` runs when the line is left, and the backend decides: it spares a picture any block's text names (the Trash counts), one attached to another block, one with a size, an alignment or a caption, and one whose `add_attachment` was compacted, which no undo could rebuild. No new op type: the deletes join the edit's undo entry. A paste became an undo entry for the same reason, or its undo left the file under the line.

Traps:

- The editor's own undo puts the picture back without asking for the file, so nothing may be deleted while it can still run. Block mode's history ends with the line. Page mode's spans the whole page, so there the file goes as page mode closes, and until then the picture is only not drawn below the text.
- On the real backend the removed picture is drawn under its line for a few frames, until its delete returns; the mock is too fast to show it.
- An undo pressed as the line is left runs in the same tick, so `picturesLeft` takes its undo hold synchronously, inside `unmount()`, not in an effect.
- An undo or a redo can delete a file too. `refuse_taking_a_shown_file` refuses one that another block names by then, after every reverse of the step is applied, as the step may take that text back as well.
- The text of a line that is left may go to another line (a merge, a split that fails), so the store and the database can both lack a picture that is still on screen. What the editor showed as it was left decides, not the stored text. The review found this as a lost file.
- The two backend rules differ about the Trash on purpose. A removal spares a picture a trashed block names. An undo does not count it, as an undone split leaves its new line there, and the next undo would be refused.
- A fixture cannot name an op-added picture in a block's text: each stack mints its own id. Those rules are in `removed_picture_tests.rs` and `attachment-undo-redo.test.ts`.

Red first, each seen failing before its fix: `removed-picture.spec.ts` on the bridge (`AGARIC_E2E_BRIDGE=… npx playwright test e2e/removed-picture.spec.ts`), and `npx vitest run` on `highlight-remove.test.ts` and `attachment-undo-redo.test.ts`. Each backend condition was then taken out in turn, and its case in `removed_picture_tests` went red (`cargo nextest run --workspace -E 'test(removed_picture_tests)'`).
