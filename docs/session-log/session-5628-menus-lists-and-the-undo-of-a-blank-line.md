# Session 5628 — menus, lists and the undo of a blank line

Asked: the review findings of the last day on menus, page lists and the page header, blocking or not.

## What changed for a user

- **The first `↓` in Pages, Trash, History, on a tag's page and in the references shows the cursor on the first row.** It sat there unseen, so the first press lit the second. From a row a click chose below the first, or while the focus ring marks the row, `↓` moves on as before; a control in a row that has the focus, or a mouse press in the list, marks nothing (`:focus-visible` matches after such a press once the key is down, so `isFirstKeyAfterPress` tells it apart); `↑`, `Home` and `End` are unchanged. In the Pages search box the first `↓` lands on the first page found.
- **Android's Back leaves one level** in a tag's colours and in a saved view's own menu, as in the page menu (#8208). Only on a phone: `Escape` on a desktop still closes the menu.
- **The word and block count stands under the page menu**, outside what scrolls, in the sheet and in the popover. It stays while the phone's sheet shows a second level.
- **Hovered rows stand out in One Dark Pro, Dracula and Solarized Dark**: from 1.08:1 to at least 1.12:1 on a card. The stronger ground took lighter text with it, so every pair keeps its contrast.
- **The first field ticked on a tag's page leaves the list of fields in view.** Reproduced with the table's read held back: the table above then pushed the list off the screen.
- **`Ctrl+Z` after a blank line was tidied away undoes the change before it.** The line's own step stayed on the stack, so the key did nothing one could see. The line now goes by undoing the step that made it, a redone or restored line's too; a line that was there before keeps its steps.
- **The interface zoom's keys do nothing on a phone**, where they were taken and nothing zoomed.
- **A list with `- $$ tier` and `- price $$5` on a canvas card is text.** The closing sign has to end its line.
- **A graph with no filter set that shows nothing says so**, not that only the journal is hidden.

- **A menu, a popover, a select or the editor's own list opened over a message can be used at once.** Sonner's messages lay over everything, so after a delete the last rows of the block menu could not be pressed for about eight seconds. A message still lies over a dialog, a sheet and their scrim. One rule in `controls.css` does it for all of them; a modal opened while a menu or a label is still up stays over that.

## For developers

- **Typing in a palette or dialog opened from a block was dead in `npm run dev`.** StrictMode unmounts a layer once as it opens; `useGiveBackOnClose` took that for the close and kept the keys for the editor. `hold` ends the keeping.
- `TURN_INTO_PRIORITY` names the toolbar's 94; `arrowsGoTo` ends its listener with its menu; the canvas toolbar keeps a rectangle in state and its virtual ref in a memo; `useSavedViews` has one chain for its two offers to take a change back; comments and checks that said nothing are gone.
- The browser tests that waited for a message to go now take a few seconds each, from 11 to 46. The saved view's test, the slowest left, is three.
- `test-setup.ts` takes the painted list cursor away before each test, since what the first arrow key does depends on it.

## Left out, with what was seen

- **A sign of the cursor's row once the wheel has scrolled it away.** The row is unmounted, or mounted out of view: telling needs a script that tracks what is visible, and the next arrow key brings the row back.
- **One call of `notifyUndoNewAction` for its three branches**: more than thirty assertions on the exact arguments would change for nothing seen.
- **`redo`'s `saving.length > 0` guard** is needed: without it a redo no longer runs at once and the undo suite hangs.
- **`toldBackground`** is needed: `useTheme` calls `rememberWindowBackground` from every empty state and diagram, and each call would send an event.
- **`template` in `usePageTemplateMeta` and the sum in `PageHeader`**: written out, either puts `PageHeader` over the complexity cap it sits at.
- **React's `flushSync` error on a page command**: seven commands from the palette, by click and by Enter, after an edit, on the dev server: the console stayed clean.

## Shown red

Each by `just falsify`, at the assertion meant for it: the parts of the first `↓` rule, a press, a focused control and the row brought into view among them; the row of a list that takes the focus (`useFocusedRowEffect`), which Linked references had not marked; both Back handlers, and the phone condition; the footer in the sheet and in the popover; the scroll on a tag's page; the tidied line (its read, the create or restore guard, restore alone, and a line written in and emptied, whose steps stay); the zoom on a phone; the closing sign; the StrictMode close; the empty graph; the height cap of the right-click menu, which had no test. The hover test was red on the old themes, and the three things opened over a message on a build without the rule.
