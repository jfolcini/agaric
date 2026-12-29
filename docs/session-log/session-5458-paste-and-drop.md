# Session 5458 — Paste and drop keep links, code, cells and files

Issue #8033: ten faults where what was copied or dragged did not arrive as it was. The clipboard content in the tests is as the programs write it (`src/editor/__tests__/clipboard-html/`), and `e2e/paste-from-programs.spec.ts` pastes each into block mode, page mode and a table cell on the real commands.

## Decisions

- **Slack's emoji come from the picture's address**, not from the name through the picker's list as the issue suggested: the names differ from the list's for hundreds of emoji and mean another one for some. The address holds the code points. A workspace's own emoji stays `:name:`.
- **The line break after a copied line is dropped, one alone is kept**: a paste of nothing but a line break still splits the line.
- **A file goes to the line it is dropped on**, at rest or open. A drop beside or below the text is still refused; making a last line for it is the issue's optional second step.
- **On Linux a paste, a drop and a middle click are caught at the window and sent again** with what the backend read from GTK (`src/lib/gtk-clipboard.ts`, `commands/gtk_clipboard.rs`), so block mode, page mode and the title keep the one path they have. The commands take no path: they read what is on the clipboard or was last dragged, nothing else.
- **A picture dragged inside the window lands nowhere.** Chromium gives such a drag the picture as a file, so the line it was let go on attached it a second time. Moving a picture by dragging was never offered. Only a drag that has the file is marked: in the app on Linux a picture whose drag the page puts data in is offered to other programs without its image.
- **Text wins over a file only when it comes as HTML**: Excel puts a picture of the cells beside them. A copied file has no HTML, and a browser's copied picture has HTML without words.
- **Code pasted in a table's cell or a list's item is its lines in that place**, not a block of its own: a block there cuts the table in two. So does a web page's list in a cell.

## What WebKitGTK gives a page (2.52, measured in the app)

- A drag of files: types `text/uri-list` and `text/html`, `files` empty, the uri-list unreadable, and the HTML names only the first file. A link's drag has `text/plain` beside them, which is how the two are told apart while hovering.
- GTK hands the full list to the webview's `drag-data-received`, which the app listens to as well; that is where the second file comes from.
- A paste of copied files: the type `text/uri-list` and no data.
- A middle click's paste event holds the clipboard. Letting the web view insert its own text gives the clipboard too.
- WebDriver's middle press pastes nothing, so the spec presses through `xdotool`. A page's `copy` event can put a `file:` address on the clipboard, so the paste of a file needs no other program.

## Traps

- Playwright's mouse drag gives no `Files` type for a picture; a drag by `xdotool` in a headed browser does. The page test for it is therefore a unit test with the types of the real drag.
- `Uint8Array.from` over the text of a large file takes seconds; `base64ToBytes` is a loop.
- `npm run format` reformats HTML and with it the spaces the fixtures are about; the folder is in `.oxfmtrc.json`'s ignore list.
- An upright 10-inch tablet is a phone layout, so the message over the toolbar shows only when it lies on its side.

## Seen, not fixed

- In the app on Linux `Ctrl+Z` in a page's title takes back neither typing nor a paste.
- A middle click on a line at rest pastes nothing: it takes a click to open the line first.
