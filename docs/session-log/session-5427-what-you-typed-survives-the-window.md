# Session 5427 — What you typed survives the window

Issue #8017: sixteen places where text, marks or a recording were lost because a window closed, a save failed or a field was not ready yet. The maintainer approved the list on 29 December 2026.

## One way for all windows

- **A window that can be opened again as it was keeps its text; one that cannot asks.** Quick capture, New page and a bug report keep what was typed as a device preference (`textDraft` in `src/lib/preferences.ts`), so it outlives a restart too, until it is sent or cancelled. A crash report has its own two, so it leaves the report the user was writing alone. The PDF reader asks through `ConfirmDialog`, since its marks belong to the open file. While it holds marks, or the recorder audio, the window carries `data-unsaved` and the app's shortcuts and the mouse's Back stand down: each took the page away with what the window held.
- **Cancel means Cancel.** It still drops the text. Only Quick capture's offers Undo, as the issue decided, and its phone buttons lie beside each other.
- **The X of a running voice recording saves it**; Cancel is the way to drop one. The screen is held awake while it records.

## The other fixes

- **Letters typed while a page is being made, or as the welcome fades**, wait in `src/editor/type-ahead.ts` and are typed into the first line's editor through its own `handleTextInput`, Enter as a key of its own. A press of the pointer, five seconds, or the focus going on to another field drops them. Only keys with a name are kept, so letters of a soft keyboard typed in that moment are not.
- **A title that could not be saved stays in the field**, marked invalid, with the caret behind it after Enter; Esc gives the old one back. Retry is offered only for a failure that is no refusal: a taken name fails again however often it is sent.
- **Done adds the alias being typed**, and leaving the page drops it.
- **A page that cannot be read** shows `PageLoadGate` in place of its blocks and of what adds to them. `loadFailed` is a flag of the page store, set when the first read fails. A reload that fails keeps its toast, also on a page read as empty: page mode writes in it before the store holds a block.
- **A deleted tag goes to the Trash**, with Undo. The backend needed no change: restoring brings back both the attached tag and the one in the text, and is refused with its reason while another tag has the name.

## Traps

- Do not stop key events in the PDF reader to keep the app from hearing them: its page keys listen on `document` and pdf.js (Delete, undo of a mark) on `window`.
- On the dev server React mounts twice, so the first load of a page is overtaken by a second. A test that fails one `load_page_subtree` sees the page load; fail it until told otherwise.
- `user.type` clicks the field first, and a press drops the type-ahead. Its tests use `user.keyboard`.
- The first key after Escape in the welcome spec came at 0 ms, which nobody does; it holds Escape for 80 ms.

## Review

The independent review found seven faults, all fixed here: the page closing under page mode when a reload failed, the type-ahead taking keys meant for the palette and joining two lines, Back dropping PDF marks, Cancel on a crash report clearing the user's own, Esc after changing a refused title, and typing behind a kept page title instead of over it.

## Tests

Each fault was seen red first, on the component as it was or by reverting the line that fixes it (`just falsify`):

- `npx playwright test e2e/pdf-viewer-keys.spec.ts`, `e2e/quick-capture.spec.ts`, `e2e/new-page-dialog.spec.ts`, `e2e/onboarding-first-run.spec.ts`, `e2e/chrome-toast-actions.spec.ts` with `PageEditor.tsx` and `DaySection.tsx` of `main` (the page looks empty: three cases and the week).
- On the real commands (`just e2e-bridge`): `e2e/page-alias-add.spec.ts`, `e2e/rename-nested.spec.ts`, `e2e/rename-invalidation.spec.ts`, and `e2e/tag-management.spec.ts` with `purgeBlock` put back after the delete.
- Unit: `VoiceNoteDialog`, `PairingDialog`, `RenameDialog`, `PageHeader`, `type-ahead`, `BugReportDialog`, `NewPageDialog`, `QuickCaptureDialog`.

The whole vitest suite passed. No module the branch changes is covered by `run-mutation.mjs`. That Android keeps the screen on while recording was not tried on a phone.
