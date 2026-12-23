# Session 5120 — Settings itself, and errors

Last of the five PRs of #7604. Settings says less, shows only what works on the device, and a failure says what is safe and what to do.

- **What does nothing here is not shown**, and the settings search does not list it either: `desktopOnly`, `keyboardHints` and the Markdown folder's own rows in `settings-index.ts` follow the same conditions as the rows.
- **A phone gets no link preview at all.** Holding a link fetched the site's title there, and with the switch hidden that could not have been turned off.
- **The start screen tells two kinds of failure apart** (`stores/boot.ts`): a reason the backend writes for the reader stays, a technical one becomes advice. *Copy details* keeps the original.
- **The two startup rows had one name in four languages.** A test holds that no two settings of a section share a name.
- **The code of an internal error is in *Copy details* only**, as the issue decides. A failure shown inside another text has no button; its code is in the log.
- The Android check of the safe area, on a branch of its own: the welcome's *Start writing* puts the caret in the first line, and the bottom bar is away while a text field has focus, so the check leaves the editor before it looks for the bar.

Shown red with `just falsify <file> <old> <new> -- npx vitest run <test>`: each condition that hides a row and its search entry, the boot failure's two kinds, the taken key before it is saved, the row being edited kept in a search, the built-in properties that open by themselves.

Not run here: WebdriverIO, whose helper for the edit history changed.
