# Session 5547 — menus say what they are for and take the keys

Asked: the first heading of #8057, *Menus, dialogs and messages*, without what went ahead in session 5534.

- **The page menu.** *Move to space* is a section as *Export* is: the arrows go through its spaces, it opens in place on a desktop and drills in on a phone. Right opens a section and goes in, Left closes it. A scroll of more than a line closes the menu, since it hung beside whatever came under it. The block menu needed nothing there: its backdrop has held the page still since #8088.
- **Toolbar menus** take the focus when a key opened them. Opened by a press they leave it in the text, or a mark set at an empty caret would go, and the next up or down arrow goes to their rows, unless a `[[` or `/` list is open or an input method is composing. The menu of a table's handle is left out: its handles are there only while the text has the focus, and the toolbar's *Table* holds the same rows.
- **Rows.** An icon on each row of the lists' right-click menus, and *Delete* red below a line in every menu. The design rule kept red for what nothing brings back; in a menu it now marks the row, while a dialog's button keeps the old rule.
- **Sheets on a phone** that open by holding a row say which row, since they cover it, and *Group* says its title once. Back in *Add filter* leaves the form for the list.
- **The canvas.** A card's menu opens at the pointer, and a right click on a connector selects it. Empty canvas and the graph open no menu of the system's since #8087.
- **Messages.** A captured note's message offers *Open*. A date in a message does not break over two lines.
- Escape is never announced as "Overlays closed", which it was when nothing had been open, and one something else has used closes no more.
- The start screen's text waits a moment, so a quick start does not flash it. The hints that name a key (*Shift+Click*, *Alt+1*) go with the keyboard, not the width.

## Checks

- Each new test was run once with its fix taken out and failed on its own assertion.
- `PageHeader.test.tsx` and `PageHeaderMenu.test.tsx` asked for the spaces as a menu in the menu; they are a group in it now. The toolbar menus' "leaves the focus in the text" says it is a press that opened them. *Escape announces "Overlays closed"* went with the announcement.
- `DuePanel.test.tsx` and `DonePanel.test.tsx` listed every icon by hand and failed on the new ones; the icons they do not look for are the real ones now.
