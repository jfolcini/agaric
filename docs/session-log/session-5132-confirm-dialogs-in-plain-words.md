# Session 5132 — Confirm dialogs ask in plain words, and red means it cannot be undone

The log of #7696, which merged without one. It is written afterwards from that PR's text and diff. #7604, its third part.

Confirm dialogs asked "Are you sure?" in different ways, and many were red for things the Trash or History brings back. Every one now follows the four rules in `docs/UX.md` § Button hierarchy: the title asks the question and names the thing, the text says only what the title does not, the buttons are *Cancel* and the title's verb, and red is for what nothing in the app brings back.

**Decisions and traps**

- A dialog that is not red starts on its confirm button, as `ConfirmDialog` already did. So Enter moves a page to the Trash, which can restore it.
- No longer red: moving to the Trash, reverting and restoring history, reverting an agent's session, resetting shortcuts, unpairing, stopping a pairing. The *Delete* row of a menu stays red (#7602): only dialogs changed.
- *Disconnect all sessions* lost its dialog, since agents reconnect at once.
- A phone's sheet slides out after the caller has let go of the thing its title names. `ConfirmDialog` keeps the question it asked until it is gone.
- A name without a blank wraps inside the title (`wrap-anywhere`), and a sheet's title leaves room for the close button.
- Taking a property off a page says "from this page", or it reads like deleting the property everywhere.
- The check behind *It's empty. You can't undo this.* looks at pages, so a space with saved views and no pages counts as empty and its saved views go with it.

**Tests**

- `confirm-buttons.test.ts` read the English texts for a button that starts with *Yes* or is *No*. #7709 moved it into `plain-words.test.ts`.
- Edited: tests that expected a red button with *Cancel* focused, for the dialogs that are no longer red. The tests of the *Disconnect all* dialog went with it.
- Before its CI run: the related unit tests (6290) and 240 Playwright tests on the mock, picked by the dialogs they open.
