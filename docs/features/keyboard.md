<!-- markdownlint-disable MD060 -->
# Keyboard

Every action in Agaric is keyboard-reachable.
The shortcuts follow your keyboard layout.
A letter is the key that types it; on a Russian or Greek keyboard, `Ctrl` with the key that is `K` on a US one is `Ctrl+K`.
A digit is its key in the top row, also where that key types a symbol: on a French keyboard `Ctrl` with `&` is `Ctrl+1`, without `Shift`.
A key that types a character goes on typing it, so some chords are not there on some keyboards:

- on a French one `Ctrl+6`, whose key is the `-` that zooms out;
- on a Swiss one `Ctrl+Shift+1`, and on a Hungarian one `Ctrl+Shift+3`, which type the `+` that zooms in;
- on a Belgian one `Ctrl+Alt+6`, because AltGr types its `§` on other keyboards;
- on Windows `Ctrl+Alt` with a digit where AltGr types a character with that key (`²` on a German keyboard, `~` on a French one);
- on a Hebrew one the letters `Q` and `W`, whose keys type `/` and `'`.

On a Mac `Ctrl` is `⌘` and `Alt` is `⌥`; where a shortcut has a key of its own there, the table names it.

On Linux the screen reader Orca takes single letters as jump keys of its own in every window like Agaric's, also while you write.
`Orca+Z` (`Insert+Z`) turns them off.

The tables below list the default shortcuts; Settings → Keyboard and the *Quick reference* (`?`, `/help`, or Settings → About) show them with your own changes.

## Where to customise

Settings → Keyboard.
On a touch device the tab and the shortcut hints across the app appear once a hardware keyboard has been used; until then the Quick reference is the *Writing guide*, with the syntax part only.
Keys have the names printed on a keyboard of the app's language, here and in every hint: `Shift` is `Umschalt` in German.
Both fields take those names and the English ones.
The search field finds a shortcut by its action, its section, its keys however you write them (`ctrl k`, `Cmd+K`, `⌘K`), or the word *Customized*, and `Escape` empties it, as it does any search field of a view.
Each row shows the action, then its current keys, or *No key*, then an edit button that opens a field for the new ones: press them, or type them (`Ctrl + Alt + K`).
A press does nothing but fill the field.
Type the keys the field itself needs: `Ctrl+A`, `C`, `V`, `X` and `Z`, and a key without `Ctrl`, `Alt` or `⌘` that is not an F-key.
`Enter` saves and `Escape` leaves it as it was.
Leave the field empty and save, and the action has no key; its button, menu entry or palette command still works.
The Quick capture row, the first, works the same way.
The system holds that shortcut, so a press sets it only with a letter, a digit, an F-key or a named key like `Space`, and on a Mac only with a letter that is where a US keyboard has it.
A binding Agaric cannot read is flagged as you type.
A customised row also has *Reset to default*, and *Reset all to defaults*, beside the search field, resets every row after a confirmation; it is off while nothing is customised.
Your bindings are kept on this device and apply at once to every open window.
A shortcut that another action in the same context already uses is flagged *Conflicts with: …* as you type it; you can save it all the same.
*Navigation*, *Editing*, *Block tree* and *Editor formatting* are one context, the block being edited.
The same chord in contexts that never overlap (`Ctrl+B` bold in the editor, the sidebar outside it) is not a conflict.

## What's not rebindable

- The **picker triggers** — `[[`, `#`, `@`, `((`, `{{`, `/`, `::`, `:` — are part of the editor's character grammar, not shortcuts.
  They can't be moved.
- Some keys are fixed: their rows in Settings → Keyboard have no edit button.
  They are the editor's structural keys (`Enter`, `Escape`, `Backspace`, `Shift+Enter`, `Tab`, the arrow keys and their `Shift` chords), `Ctrl+B` / `Ctrl+I`, `Ctrl+Shift+V`, `Alt+↓`, the command palette's own keys, `F8`, Trash's batch keys, the History list's navigation keys, the canvas's arrow and `Tab` keys, closing a focused tab, and mouse chords.

## Editor & block operations

| Shortcut | Action |
| --- | --- |
| `Enter` | Split block at the cursor, over a selection in its place; at the block's start, add an empty block above it; at the end of a block whose sub-items show, add the first of them (fold it, or `Shift+Tab` after, for a block at its own level) |
| `Escape` | Leave the block, keeping what you typed, and select it |
| `Escape` (in a window, menu or find bar opened while writing) | Close it; the caret is back where it was, and you go on typing |
| `Alt+F10` | Go to the bubble over the selected text, else to the formatting bar; `Escape` goes back to the text |
| `Enter` / `F2` (on the block under the selection cursor) | Edit that block, the caret at its end: after `Escape`, or once `Ctrl+↓` has put the cursor on a block |
| `↑` / `↓` | On the block's first / last line: go to the block above / below, keeping the caret's horizontal position, also over a shorter line on the way. `←` at the block's start goes to the end of the block above, `→` at its end to the start of the block below; so do `Ctrl+←` / `Ctrl+→` (`Option` on macOS), which move by word |
| `Page Up` / `Page Down` | Scroll a page, the caret going along |
| `Ctrl+Home` / `Ctrl+End` | Go to the block's start / end, and from there to the page's; in page mode, to the page's at once. On macOS `⌘↑` / `⌘↓` |
| `Shift+↑` / `Shift+↓` | Extend the text selection a line; once it reaches the block's start / end, select the block and the one above / below, and go on selecting blocks |
| `Shift+Enter` | Soft line break inside the current block |
| `Backspace` (at block start) | Merge into the previous block; on a list block or a task, take its marker or checkbox off first |
| `Delete` (at block end) | Merge the next block in; a task's checkbox goes first |
| `Ctrl+Shift+←` / `Ctrl+Shift+→` | Select by word, the system's own keys |
| `Ctrl+Shift+↑` | Move block up |
| `Ctrl+Shift+↓` | Move block down |
| `Enter` / `Shift+Enter` (in a table) | Go to the cell below; in the last row, add a row |
| `Alt+Shift+↑` / `Alt+Shift+↓` (in a table) | Move the cursor's table row up / down; the header row stays first |
| `Alt+Shift+←` / `Alt+Shift+→` (in a table) | Move the cursor's table column left / right. On macOS these four stay the system's selection keys (Option+Shift+arrows), so move from the Table menu or by dragging, or rebind them |
| `Tab` / `Shift+Tab` | Indent / outdent the focused block. On by default; turn it off with *Tab indents blocks* in Settings → Editor to get plain focus navigation back, and give *Indent block* and *Outdent block*, which have no other default key, one of your own in Settings → Keyboard. While a picker has something to pick, `Tab` picks it |
| `Tab` / `Shift+Tab` (in a code block) | Put two spaces at the cursor / take two off the start of its line; with a selection, both act where it starts and on each further line it covers; follows *Tab indents blocks* too |
| `Enter` / `F2` (on a selected equation) | Edit its LaTeX; right after a display equation was written, `Enter` starts the next block |
| `Ctrl+.` | Collapse / expand block children |
| `Alt+.` (`⌘⇧O` on macOS) | Zoom in to the focused block |
| `Escape` | Zoom back out |
| `Ctrl+Alt+1` … `Ctrl+Alt+6` | Turn the block into a heading of that level, taking off its list style (in page mode, every block the selection touches) |
| `Ctrl+Alt+0` | Turn the block into plain text, taking off its list style (in page mode, every block the selection touches) |
| `Ctrl+Shift+7` / `Ctrl+Shift+8` | Turn the block into a numbered / bulleted item (in page mode, every block the selection touches) |
| `Ctrl+Enter` / `Ctrl+L` | Cycle the block's task state; in the Agenda, the journal's task lists and a page's reference sections, that of the task whose row has the keyboard |
| `Ctrl+Shift+1` / `2` / `3` (`⌘⌥⇧1` / `2` / `3` on macOS) | Set priority 1 / 2 / 3 (high / medium / low) |
| `Ctrl+Shift+P` | Open the **Property Drawer** for the block |
| `Ctrl+Shift+D` | Insert a date at the cursor. A due date has no key until you set one for *Set due date* in Settings → Keyboard; until then, and for a scheduled date, use the toolbar's *Date* menu or `/due` / `/schedule`. In page mode that key dates every selected block |
| `Ctrl+Shift+Y` | Open block history |
| `Ctrl+Shift+J` | Duplicate block and its subtree, with its task state, priority, dates, list style, properties and attachments; in page mode every selected block, after the last |
| `Ctrl+Shift+V` | Paste as plain text: the clipboard's lines go into the block as they are, with no blocks made and no markdown read |
| `Ctrl+Shift+L` | Turn block into another type |
| `Backspace` (on empty block) | Delete the block |
| `Backspace` (at the start) / `Delete` (at the end) | Join the block to the one above / the next one to it; a task's checkbox goes first |
| `Alt+Enter` (on or beside a page link or block reference) | Follow the link, as a click does; in blocks and in page mode |
| `Alt+↓` (on a focused block reference) | Open its peek |

## Page title

| Shortcut | Action |
| --- | --- |
| `Enter` | Save the title and go on in the page's text: the caret is at the start of the first block on screen, or in a new one on an empty page. On a page shown as a canvas or as Markdown, and on a tag's page, it only saves the title |
| `↓` (on the title's last line) | The same; where the page has no text to go to, the caret stays |
| `↑` (on the first line of the page's first block) | Back into the title, at its end |
| `Escape` | Take back what was typed since the title was last saved, and leave it |

With nothing focused on a page, as when it was opened from the keyboard, `Enter` puts the caret in the first block on screen; `↓` and `Space` scroll.

## Formatting marks

| Shortcut | Action |
| --- | --- |
| `Ctrl+B` | Bold (inside the editor; outside it the same chord toggles the sidebar) |
| `Ctrl+I` | Italic |
| `Ctrl+Shift+K` | Inline code |
| `Ctrl+Shift+S` | Strikethrough |
| `Ctrl+Shift+H` | Highlight |
| `Ctrl+U` | Underline |
| `Ctrl+\` | Clear the formatting; a link keeps its address |
| `Ctrl+Shift+C` | Code block (convert current block) |
| `Ctrl+K` | Add / edit external link on the selection (inside the editor; outside it the same chord opens the command palette) |
| `Backspace` (right after a link, tag or reference chip) | Delete the whole chip |

With the cursor inside a word and nothing selected, a mark's key and `Ctrl+\` act on that word; at its edge the mark is on for what is typed next.

## Page-level (works inside or outside the editor)

| Shortcut | Action |
| --- | --- |
| `Ctrl+Z` | Undo (in a focused block, its typing first and then the page's previous operation; otherwise [the last thing you did](editor.md#pitfalls-to-know) since this screen came up) |
| `Ctrl+Y` / `Ctrl+Shift+Z` | Redo, the same way |
| `Ctrl+Shift+E` | Copy the current page to the clipboard as Markdown |
| `Ctrl+Shift+G` | Show current page in the graph (local mode) |
| `Ctrl+E` / `Ctrl+Shift+M` | Switch the page on screen between editing blocks and editing it as one document ([page mode](editor.md#page-mode)), or a [canvas](editor.md#canvas) page between the canvas and its outline; nothing where the switch is not offered |
| `Ctrl+Space` (`⌘⇧Enter` on macOS) | In a block: leave it, selected, with the selection cursor (a focus ring) on it. With blocks selected and focus in the block list: add or remove the block under the cursor |
| `↑` / `↓` | With blocks selected and none being edited: select the block above / below instead; in the journal's Week and Stream these keys, `Shift+↑` / `Shift+↓` and `Ctrl+↑` / `Ctrl+↓` go on into the next day, and on a tag's page into the notes listed under it |
| `Delete` / `Backspace` | With blocks selected and none being edited: delete them; the toast offers *Undo* |
| `Tab` / `Shift+Tab` | With blocks selected and none being edited: indent / outdent them (follows *Tab indents blocks*) |
| The block menu's keys | With blocks selected and none being edited, they act on all of them: indent, move, fold, task state, priority, headings, lists and *Turn into*. With one selected, also duplicate, zoom in, properties and history. One `Ctrl+Z` takes a key back for all the blocks, also where they are on several days of the journal, and so do the menu's own rows, of which *Move to page…* and *Read aloud* are then left out |
| `Ctrl+↑` / `Ctrl+↓` | With blocks selected and focus in the block list: move the cursor to the block above / below without changing the selection. `Shift+↑` / `Shift+↓` select a range from the cursor. With no block selected or being edited: put the cursor on the last / first block |
| `Ctrl+A` | Select the text of the block being edited, and again for all blocks; with no block being edited, or an empty one, all blocks at once |
| `Ctrl+C` / `Ctrl+X` | Copy / cut the text highlighted over blocks (`Delete` and `Backspace` remove it, what you type or paste replaces it) or the selected blocks, or with only the caret in a block that block, with everything under them ([Copying blocks](editor.md#copying-blocks)) |
| `Ctrl+V` | Paste below the selected blocks, or at the end of the page when none is; a cut and pasted block is the same block, moved ([details](editor.md#pitfalls-to-know)) |

## Edit as Markdown

The buffer uses the block editor's bindings, your rebinds included, on the blocks its lines hold ([details](editor.md#edit-as-markdown)).

| Shortcut | Action |
| --- | --- |
| `Enter` | Start a new block; on a list line, continue the list with the same marker (on a line holding only its marker, end the list); in a fenced code block or the front matter, a new line |
| `Shift+Enter` | Line break inside the block |
| `Tab` / `Shift+Tab` | Indent / outdent the blocks at the cursor or selection, with their children (follows *Tab indents blocks*; a key of your own for *Indent block* and *Outdent block* works whatever that says) |
| `Ctrl+Shift+↑` / `Ctrl+Shift+↓` | Move the block at the cursor, with its children, past its sibling |
| `Ctrl+Enter` / `Ctrl+L` | Step the task of the block at the cursor |
| `Ctrl+Alt+1` … `Ctrl+Alt+6` | Turn the block into that heading |
| `Ctrl+Alt+0` | Turn the block into plain text |
| `Ctrl+Shift+7` / `Ctrl+Shift+8` | Turn the block into a numbered / bulleted item |
| `Ctrl+B`, `Ctrl+I` and the block editor's other keys for marks | Put the mark's signs around the selection or the caret, or take them off |
| `Ctrl+S` | Save |
| `Ctrl+E` / `Ctrl+Shift+M` | Go to page mode, saving a changed buffer first |
| `Escape` | Close an open picker; else close the buffer, asking first when it changed |

## Global navigation

The global shortcuts follow Obsidian's.

| Shortcut | Action |
| --- | --- |
| `Ctrl+F` | Find within the current page (in-page find bar), or in the open PDF; in a view with a search box, go to that box |
| `Ctrl+H` (`⌘⌥F` on macOS) | Find and replace within the current page (the find bar with its replace row). With the focus in the Search view, it opens that view's replace row instead, with the cursor in *Replace with* |
| `F3` / `Shift+F3` | Next / previous in-page match |
| `Ctrl+Shift+F` | Open the **Search** view (find across pages), on the text selected in the page when there is any; in that view, go back to its box |
| `↓` / `↑` (in the Search view) | From the box to the first result / from the first result back to the box |
| `Ctrl+K` | Open the command palette (outside the editor), or close it; the header's *Go to…* button opens the same palette |
| `Ctrl+O` | Open the quick switcher: the palette's page search with matching pages before commands, inside the editor too |
| `Ctrl+P` | Open the palette's commands, inside the editor too |
| `Ctrl+.` | Run the last palette command again, or open the palette's commands before there is one; in the editor the chord collapses the block instead |
| `Ctrl+Alt+←` / `Ctrl+Alt+→` | Back / forward, as the header's arrows. The mouse's back and forward buttons do the same, for desktops that keep `Ctrl+Alt+←/→` for workspaces |
| `?` | Open the *Quick reference*: every shortcut with your keys, the Markdown syntax and the `agaric://` links |
| `Escape` | Close all overlays; clear selection. In Focus mode, the last press leaves it: from a block, the first leaves the block, the second clears its selection, the third leaves Focus mode |
| `Alt+1` … `Alt+9` | Switch to the Nth space (alphabetical), also while typing; on macOS only outside a text, where `⌥` with a digit types a character. The digits are the top row's: on Windows `Alt` with the number pad types a character |
| `F6` / `Shift+F6` | Next / previous part of the window: the sidebar, the page and the side pane, each back to where the focus was; on a canvas `F6` is its toolbar's |
| `Ctrl+B` | Toggle the sidebar (outside the editor, a search or name field included); in Focus mode, leave it |
| `F11` (`⌘⇧R` on macOS) | Focus mode on or off, also while typing |
| `F8` | Go to the message on screen, also while typing: `Tab` then reaches its ×, then its button, such as *Undo* |
| `Ctrl+N` | Open the **New page** dialog (type a title, Enter creates; a blank title makes an Untitled page) |
| `Ctrl+Q` | Quit Agaric (Linux; `⌘Q` is macOS's own, and elsewhere *Quit Agaric* has no key until you set one). It does nothing over a voice note or marks on a PDF that are not saved yet, and leaves the key to any other shortcut you set it for |
| `Ctrl+T` | Open a page in a new tab (desktop): the palette's page search opens, pages before commands, and the page picked or created there opens in a new tab |
| `Ctrl+Enter` (in the command palette) | Open the highlighted page in a background tab (desktop), as `Ctrl+click` or a middle click on it does |
| `Tab` (in the command palette) | Open the menu of the highlighted page or block, as a right click on it does |
| `Page Up` / `Page Down` (in the command palette) | Move ten rows up or down |
| `1` … `9` (in the palette's commands, before typing) | Run the Nth row |
| `Backspace` (in the palette's commands, tags or shortcuts, before typing) | Back to the palette's page search |
| `Ctrl+W` | Close active tab (desktop) |
| `Delete` / `Backspace` (on a focused tab) | Close that tab (desktop) |
| `Ctrl+Shift+T` | Reopen the last closed tab, on its pages and at its place (desktop; each window keeps its recently closed tabs for the session) |
| `Ctrl+1` … `Ctrl+8` / `Ctrl+9` | Select the Nth tab / the last tab (desktop) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` (`⌃Tab` / `⌃⇧Tab` on macOS) | Next / previous tab (desktop) |
| `Space`, `←` / `→`, `Space` | On a focused tab: pick it up, move it, drop it; `Escape` puts it back (desktop) |
| `Ctrl+,` | Open Settings, on the section you left it at; also while typing |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom the whole interface in / out / back to 100% (desktop; a message says the level, with *Reset*; it is kept per device and shown in Settings → Appearance → Zoom). In the PDF reader they zoom the PDF |
| `+` / `-` / `0` (in the Graph view or an image viewer) | Zoom in / out / reset |
| `Ctrl+Alt+N` (`⌘⌥N` on macOS) | Open [Quick capture](journal-and-agenda.md#quick-capture), from anywhere, even while the app is in the background (desktop; the first row of Settings → Keyboard). On Linux under Wayland it works only while Agaric is in front |

## Journal

| Shortcut | Action |
| --- | --- |
| `Alt+←` / `Alt+→` | Previous / next day, week or month, as the header's arrows |
| `Alt+T` | Jump to today, from any view |
| `Alt+D` / `Alt+W` / `Alt+M` / `Alt+S` / `Alt+A` | Open Day, Week, Month, Stream or Agenda, from any view |
| Any letter, or `Enter` (Day view, on a day with no page yet) | Start that day's page; the letter is its first |
| `↑` / `↓` (Week list and Stream, on the first / last line of a day) | Go on into the day above / below |
| Arrow keys, `PageUp` / `PageDown`, `Home` / `End` (Month view) | Go to a day, a month back / on, the ends of the week |
| `←` / `→`, `↓` (the Week view's columns, on a day's header) | Go to another day's header, into its tasks |

## Canvas (when the canvas has focus)

| Shortcut | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Select the next / previous card in reading order: rows top to bottom, each row left to right. Past the last card, `Tab` moves on to the cards' links and the toolbar; `Shift+Tab` past the first card leaves the canvas |
| `Ctrl+A` | Select all cards |
| `Esc` | Clear the selection; in a card's editor, finish editing |
| `Enter` / `F2` | Edit the selected card |
| `N` | Add a card |
| Arrow keys | Move the selected cards; with `Shift`, further |
| `Alt+Shift+Arrow` | Resize the selected card |
| `Alt+Arrow` | Add a card on that side of the selected card, connected from it |
| `Delete` / `Backspace` | Delete the selected cards or connector |
| `Shift+F10` | Open the menu of the selected cards; for one card, *Connect to…* joins it to another and *Connections* selects one of its connectors |
| `Alt+F10` / `F6` | Move the focus to the toolbar of the selected cards or connector; `Esc` returns to the canvas, keeping the selection |
| `+` / `-` / `0` / `1` | Zoom in / out / to 100 % / to fit |

## List & history views

| Shortcut | Action |
| --- | --- |
| `↑` / `↓`, in History `j` / `k` too | Move up / down the list (Pages, Trash, History); the first `↓` shows the cursor on the first row |
| `Home` / `End` | First / last item (History view) |
| `PageUp` / `PageDown` | Page through the list (History view) |
| `Space` | Toggle selection on the focused row (Pages, Trash, History) |
| `Shift+F10` or the Menu key | Open the menu of the row the arrow keys are on (Pages view) |
| `Enter` | Revert the selected entries, asking first (History view) |
| `Shift+Click` | Select from the row picked last to this one, in place of what was selected |
| `Ctrl+Click` | Toggle a single item in / out of the selection |
| `Ctrl+A` | Select all visible |
| `Shift+R` | Restore the selected items or, with none selected, the one under the cursor (Trash; more than five ask first) |
| `Shift+Delete` or `Shift+Backspace` | Permanently delete the selected items, asking first (Trash) |

## Picker popups (when visible)

| Shortcut | Action |
| --- | --- |
| `↑` / `↓` | Move selection in the picker |
| `Enter` / `Tab` | Insert the highlighted result |
| `Space` | Type a space into the query; the popup stays open |
| `Esc` | Close the picker without inserting |
