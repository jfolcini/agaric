# Session 4977 — A new page can start from a template

Built *New page: start from one of your templates* (#7618). In a space with templates the New page window has a row **Start from**: *Empty page*, chosen, then the templates of the space by name. A space without templates shows the window as it was.

**The lines go in before the page opens.** An open page without lines gets an empty first one (`useBlockAutoCreateFirstBlock`), which would stand above the template's. So `NewPageDialog` creates the page, calls `insertTemplateBlocks`, and opens the page last, with the `{{cursor}}` block as the block to go to: `handlePageSelect` already took one. Without a `{{cursor}}` it is the first line, where every new page has its caret. `page title` in the lines is the title the page was created under, which for a blank title is the free `Untitled N`.

**One undo.** The refs of the insert are recorded as one step on the new page. Opening a page does not clear its undo history, only leaving one does, so the order of the two does not matter. No `merge: false` as in the slash command: a page just made has no step to join.

**A page that was there gets nothing.** The issue expects a quick Enter on a taken title to reach the create. It does not: the submit looks the name up first, shows *already exists*, and a second Enter opens the page; an existing test pins that and it stays. The create can still answer with an existing page, when the lookup failed or the page came after it, so `createPage` now says whether it made the page (`isNew`), and the template goes only into a page it made.

**One in-flight guard.** The wait now runs from Enter until the page opens, not only for the create, so the guard moved from `usePageCreation` to the window, its only caller.

A failed insert opens the page empty with the slash command's own message. A list of templates that cannot be read is logged and leaves the row out.

**A long name ran off a phone's screen.** `SelectContent` had no greatest width. It now has the width Radix measures as free, so a long name wraps, in every select. Seen with twenty templates and one long name, in light and dark, on the desktop, on a phone, and on a phone with 420 px left above the keyboard, in English and German.

**The buttons stay in sight.** With the row, a taken title pushed *Open it* a quarter off a phone's sheet with 420 px left above the keyboard. The part between the heading and the buttons is now the sheet's or the dialog's scrolling body, which takes the place of the scroll area the similar pages had of their own. *Already exists* stands right under the title, so it is not what scrolls away.

**A change of space** while the window is open drops the templates of the space before, also when the new ones cannot be read, and ignores an answer that comes late.

Red first: `npx vitest run src/components/dialogs/__tests__/NewPageDialog.test.tsx src/hooks/__tests__/usePageCreation.test.ts` with both sources as on `main` gave 16 failures, on the missing row, the missing `isNew` and the missing third argument. The tests for what stays as it was (no row in a space without templates, an empty page, templates that cannot be read) were green there and are shown red below.

Falsified with `just falsify`, each on the predicted assertion:

- Unit tests: the row always shown; the order reversed; the template put into an existing page; a template chosen without being picked; the typed title in the lines; the caret block dropped; the undo refs dropped; the row left on for a taken title; the failure not reported; the guard, its release and the button state removed one at a time; the list not read again after a change of space, not dropped, or answered late; the first line, and the `{{cursor}}`, not passed on; `isNew` inverted on either return.
- `e2e/new-page-from-template.spec.ts` on the bridge: no lines put in (four of five tests), the caret not passed, the row left on, the select's greatest width removed (`viewport ratio 0.798`), and the scrolling body replaced by a plain one (*Open it* at `viewport ratio 0.75`).

Without the recorded refs the bridge spec stays green, because undo then falls back to the newest group of ops, which here is the insert. The unit test asserts the recorded step.

Edited assertions: `usePageCreation` returns `isNew` (four); `onOpenPage` gets a third argument on the create paths (two in the window's tests, one in `PageBrowser.crud.test.tsx`); the hook's *ignores a second create while the first is in flight* went with its guard, and the window's *a second Enter while the lines are put in makes nothing more* covers it.
