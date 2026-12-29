# Session 5468 — Closing anything gives the keyboard back to where you were writing

Aim: #8039, its ten boxes, in its order. What closes over the text gives the caret back; the page title and the text are one column for the keyboard; and seven small faults of focus and pointer are gone.

The first box went into the dialog primitives (`useReturnFocus`), not into each of the eighteen callers the issue names. Radix gives the focus back to a trigger, and most of our layers are opened by a key, a slash command or a menu row that has gone by then. The block being written is reopened with its caret as the layer *starts* to close, since the exit takes 200 ms and the next letters come sooner; they are held (`startTypeAhead`) and typed into the block. A caller's own `onCloseAutoFocus` still decides, at the end of the exit.

Traps on the way:

- The type-ahead has to be handed over before the editor takes the focus, and started as `open` turns false, or the first letters are lost either way.
- A layer opened from a row of the block menu remembers the row, which is gone when it closes. The menu notes what it was opened from (`noteMenuOpener`), and the layer falls back on that.
- An image opened from page mode gave the focus back to its button inside the editor's text, where `Ctrl+K` and Escape do nothing. A control in an editor's text gets no focus back.
- The page header is not inside `.page-editor` in the document: it is drawn in the view's header outlet. Up from the first line looks for the title there.
- A block opened by `setFocused` alone has its caret at the end; the store's opening place takes `'start'` now.
- The existing tooltip spec reached its tooltip through the very fault this closes (Escape out of a Select).

Not seen on a phone: that Android's Back leaves the field focused. The spec grows the window by a keyboard's height, which is what the webview sees.

Every new test was run red on the build before its fix. Suites: the related unit tests, and the e2e specs of dialogs, menus, pages, journal, phone and page mode on the mock and on the bridge.
