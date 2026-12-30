# Session 5573 — tabs, sidebar, Back and the side pane, second half

Asked: #8052, the second half of its first heading; the first is in session 5521.

## What changed

- **Tabs.** A menu to close a tab, the others or those to its right; a button for a new tab; a tab opened behind stands beside the page it came from, with those opened from it; the wheel scrolls the strip.
- **Back and Forward** list their steps on a right click or a hold.
- **The sidebar's edge** folds at 120 px and unfolds in the same drag. It is a separator that the arrow keys move, up to half of the window; the narrow window's drawer has none.
- **Bookmarks.** The list goes on under a hairline, the open page's row is scrolled into sight, and a row's name has the room of its hidden button. A row moved by keyboard leaves the cursor of the view's own list alone.
- **A page dragged over text** shows a line where its link would land, or a ring on a block at rest.
- **F6** goes round the sidebar, the page and the side pane, each back to where the focus was.
- The side pane keeps its width over a restart.

## Traps

- dnd-kit adds its key listener to the document when an item is picked up, so a list that listens there already hears the arrows first. The first fix looked at `defaultPrevented` in the list and changed nothing in the app; its unit test prevented the default earlier than dnd-kit does. The row prevents it now, in React's handler, which runs before the document's.
- Leaving an empty block deletes it. What takes the focus from one for a while has to call `hold()` of `rememberFocus()`, as menus do.
- What focus moves away must not change the page before the press that moved it has ended: a line taken away above the pointer puts the release on another block. `afterPress` (`useEditorBlur.ts`) waits for it.
- After the first half was squashed into `main`, a merge of `main` met its own changes in nine files. The squash's tree equalled the branch's old head merged with the `main` before it, so that `main` was merged first and the squash with `-s ours`.

## Checks

- Each new test was shown red by breaking the code it covers.
- In a production build, before the review: 48 specs on the mock (369 passed, one red: `chrome-shortcuts-sheet`, whose filter word now finds F6 too, corrected) and 59 on the real commands (424 passed). After the review's fixes and with `main` up to #8160 merged in: 23 specs on the mock (183 passed) and 25 on the real commands (340 passed). Three more pull requests on `main` merged without a conflict; after them the types and the unit tests of the shared files were run.
- The new and changed browser tests 20 times each with four workers: all passed, 200, 120, 80 and 320 on the mock and 40 on the real commands.
- The review found the bookmark's keys, F6 from an empty line and from a page's title, F6 in Focus mode, the drop line over code, a tab parted from its own tabs, the edge in the drawer and its value past half of the window. Its second look found that a click after F6 from an empty line was lost, and that F6 could type into a block left earlier. All are fixed.
- Not checked: a real screen reader, a real phone, WebKitGTK and macOS.
