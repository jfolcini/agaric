<!-- markdownlint-disable MD060 -->
# Editor

The editor is a block-based outliner built on TipTap (ProseMirror).
Only the focused block is editable at any moment — every other block renders as a read-only static block.
This *roving editor* keeps memory bounded and undo history isolated per edit session.

A click or tap on a static block starts editing it with the caret where it landed, in its text, its marks, a list, a table or code, and a double-click selects the word under it.
From the keyboard, `Enter` or `F2` on the block under the selection cursor edits it with the caret at its end; with nothing selected, `Ctrl+↓` / `Ctrl+↑` put that cursor on the first / last block.

## Surfaces around the focused block

The block being edited sits in a box that holds its whole row: a task's checkbox, the text and the chips under it, on a page and on a journal day.
Page mode draws no box per block.
A page's first block, while it is empty, reads *Start writing, or type / for commands*, in either mode, at rest and while edited, so focusing it changes nothing but the caret.

While a block is edited, or page mode's document, the **FormattingToolbar** shows, one per view, pinned under the view header in room the view keeps for it, its buttons over the reading column, so showing it moves no text; it acts on the edited block and goes once nothing is edited.
With *Tab indents blocks* off in Settings → Editor, `Shift+Tab` from the text moves into it and `Tab` back.
The journal's week and stream views show one bar for all their days.
On touch it sits above the keyboard instead.
It carries icon buttons grouped by purpose, with a rule between groups: *Format*, *Turn into*, *Internal link* and *Insert tag*; the Task group (*Toggle TODO state*, *Cycle priority*, one *Date* menu holding *Insert date*, *Set due date* and *Set scheduled date* by name, then *Properties*); *Undo* and *Redo*; then *More* (`MoreHorizontal`), which always holds the rarer inserts, *Block reference*, *Insert query*, *Emoji*, *New line* and *Insert table*, each group set apart, and takes the lowest-priority buttons when the bar is narrow.
On touch *New line* stays on the bar, the one line break a phone's keyboard cannot type.
On a phone the Date menu is a bottom sheet, as More is.
On a phone *Toggle TODO state*, then *Indent* and *Outdent*, keep their places on the bar ahead of *Undo* and *Redo*.

When you select text inside a block, the **SelectionBubbleMenu** appears above the selection, so the block below stays in view; it opens below only where there is no room above, as on a line right under the editing toolbar.
It hosts the six mark toggles (Bold / Italic / Code / Strike / Highlight / Underline), a *Highlight colour* button and an External Link button.
*Highlight colour* opens the highlight's colours, the theme's default and Obsidian's six (red, orange, yellow, green, blue, purple): one highlights the selection in that colour, or recolours the highlight it is in.
The toolbar's Format popover carries the same colours, for touch.
A coloured highlight is stored as Obsidian writes it, a colour emoji right after the opening `==` (`==🔴text==`), so *Edit as Markdown*, export, the Markdown mirror and import all keep it, and each colour draws from its own theme token.
It only appears on non-empty selections so it doesn't get in the way of typing.
From the keyboard, with *Tab indents blocks* off in Settings → Editor, Tab moves into it, `←` / `→` move between its buttons, and `Enter` or `Space` presses one.

## Markdown surface

Type, paste, or use the toolbar:

| Mark / structure | Trigger |
| --- | --- |
| Bold | `Ctrl+B` |
| Italic | `Ctrl+I` |
| Inline code | `Ctrl+Shift+K` |
| Strikethrough | `Ctrl+Shift+S` |
| Highlight | `Ctrl+Shift+H` |
| Underline | `Ctrl+U` (stored as `<u>…</u>`) |
| Heading levels | `Ctrl+Alt+1` … `Ctrl+Alt+6`, toolbar → Heading popover, or slash menu (`/h1` … `/h6`) |
| Blockquote | Toolbar, or slash menu (`/quote`) |
| Code block | Toolbar (with language picker), or slash menu (`/code`) |
| Divider | Slash menu (`/divider`) |
| Callout | Slash menu (`/callout`); types: tip / note / info / warning / error. Stored as `> [!TYPE] title`. Obsidian's types and aliases and GitHub's and GitLab's alerts (`[!faq]`, `[!IMPORTANT]`, `[!bug]`, …) show in the nearest of those five styles, and any other type, hyphenated ones such as `[!my-type]` too, as a note; the type is kept as typed. `[!comment]`, which an Obsidian `%%comment%%` block becomes on import or paste ([import-export.md](import-export.md)), shows as a note, the quietest of the five. A `-` after the type (`> [!faq]- Why?`) shows the callout folded to its title, a `+` open, each with a toggle to open or fold it, and a change of callout type keeps the `-` or `+`; folding is not saved, and the block being edited, and page mode, show the callout whole. A callout is a card tinted in its style's colours, headed by the style's icon and name, in blocks, while edited and in page mode; a quote is a plain bar on the left |
| Ordered / unordered list | Toolbar, or markdown shortcut (`1.`, `-`). A task is the third kind of list: it shows its checkbox, never a bullet or a number. Making a block a task (the task button, `Ctrl+Enter`, `/todo` and its siblings, the block menu, the batch toolbar, a typed checkbox) takes its bullet or number off, and making a task bulleted or numbered (the toolbar, `/bullet-list`, `/numbered-list`, *Turn into*, the block menu, a typed `-` or `1.`) takes its task state off; cycling a task back to no state brings no list style back. A task between two numbered blocks ends their run. One page-level `Ctrl+Z` takes back a change of kind (a list block made a heading, a callout, a quote, code or a task; a task made bulleted or numbered) together with the kind it took off |
| Footnote | `[^label]` typed converts on its `]` (one `Ctrl+Z` gives the text back); a block whose text starts with `[^label]:` and a space defines it. A reference shows as a superscript number, 1, 2, 3 in the order labels are first referenced on the page, and a definition shows the same number as its marker (a definition nothing refers to shows its label as written); clicking a reference focuses its definition. A reference nothing on the page defines is muted and underlined with dots; outside the block being edited a click, tap or Enter on it says so. In a block the numbers follow the saved text, so a reference typed into the block being edited shows its label until you leave the block; page mode renumbers as you type. The stored text keeps the label as written |
| Table | Slash menu (`/table` opens a size grid at the caret, starting at 3×3: arrows resize it, Enter inserts). A cell holds text: a quote, list, heading or code marker typed or pasted there stays text, as its Markdown row can store nothing else (#6530). With the cursor in a table, in blocks and in page mode, a handle on its row (on the table's left edge, or its right edge in a right-to-left table) and one on its column (on the top edge) open that row's or column's operations: insert before or after, move, sort the rows by the column (ascending or descending) and delete; dragging a handle moves the row or column where it is dropped, with the mouse or a finger, and `Alt+Shift+↑` / `↓` / `←` / `→` move it from the keyboard. *Add row* under the last row and *Add column* after the last column (on the left in a right-to-left table) add one at the end; there `Alt+Shift+←` moves a column towards the end too. The toolbar's *Table* menu and page mode's table bubble list the same operations. The header row stays first: it neither moves nor is sorted. A sort compares numbers as numbers and ISO dates (`2026-11-12`) as dates when every non-empty cell of the column is one, otherwise text, in the language's order with digits by value; empty cells go last and tied rows keep their order. It rewrites the rows once (a Markdown table stores no sort order), and one `Ctrl+Z` takes back a sort or a move (#6607). A table is drawn as the code block is, with rounded corners, a frame in the border colour and lighter rules between its cells |
| Task | A checkbox and a space typed at the start of the block, with or without a `-` and a space before it: `[ ]` TODO, `[/]` DOING, `[x]` or `[X]` DONE, `[-]` CANCELLED. The marker disappears and the block takes the state; `Ctrl+Enter`, the checkbox and the toolbar cycle it from there. `TODO` stays a word |

Markdown shortcuts trigger as you type (`#`, `##`, ``` ` ```, `**bold**`, `_italic_`, `~~strike~~`, `==highlight==`, `[text](url)`, `1.`, `-`, `>`, `[ ]`, `[/]`, `[x]`, `[-]`).
A mark delimiter follows CommonMark's flanking rule, typed, pasted or stored alike: one with a space on its inner side stays text, so `5 * 3 = 15 and 2 * 4 = 8` is not italic, while a mid-word `un*break*able` is.
A delimiter run never closes the mark it opened, so `a====b` stays text.

## Markdown syntax around the cursor

Settings › Editor › *Show Markdown syntax around the cursor* (on by default, as Obsidian's Live Preview; turned off per device) draws the syntax of the formatting a plain caret is in or touches, in blocks and in page mode alike: the markers of bold, italic, code, strikethrough and highlight (`**`, `*`, a backtick, `~~`, `==`), a heading's `#` run, and an external link's `[` and `](url)`; underline, stored as `<u>` HTML, shows none.
The syntax is drawn for you to read and is never in the text, the clipboard or the saved block; a bare URL (which is stored as it reads) shows none, a range selection (a drag, `Shift` with the arrows, a double click, select all) shows none, so the text being selected holds still, and nothing is drawn while the editor does not have focus (focus in its link popover still counts).
While the mouse button is down nothing new is drawn, so a click's syntax appears when the button is released.

- **A page, tag or block-ref chip shows its syntax beside it** while the caret is right before or after it, or it is selected: `[[` and `]]` around a page link, `#` before a tag, `((` and `))` around a block reference.
  It is read-only and not a marker: the chip stays one atom with its id, Backspace and Delete take it whole as they do with the setting off, and the arrows step over it.
  The syntax is no part of the selection, the text, the clipboard or the history, and a range selection shows none.
- **A quote, a callout, a code block and math show their syntax the same way, to read only**, in blocks and in page mode: the line the cursor is on in a quote starts with its `>` (`> >` in a quote in a quote, and `> [!NOTE]`, with its `-` or `+` fold marker, on a callout's first line), a code block shows its fences and language on lines of their own above and below the code, math shows its `$` beside the cursor, or its `$$` above and below a selected display equation, whose LaTeX its own source field edits, and a footnote reference shows its `[^` and `]` beside the cursor.
  The editor's own keys act on them as with the setting off (Backspace at the start of a quote line takes it out of the quote), the caret stays where it was as the syntax appears and goes, and what you type inside is saved as the block's Markdown.

- **A marker is one unit.**
  Backspace right after it, or Delete right before it, removes the formatting from the whole range, lowers the heading one level (a level 1 becomes a paragraph) or unlinks the text, as one undo step; at the start of a block this is not a join with the block above, and in a list block it comes before the list's own Backspace.
  `#` typed left of a heading's run raises the level.
- **The arrows and a click cross a marker without moving in the text**, so there is one caret stop at each edge of a formatted range: left of a closing marker typing stays formatted, right of it typing is plain.
  At the end of a block, ArrowRight steps past the closing marker first and the next one leaves the block (in page mode, into the next block, left of the markers at its start; ArrowLeft into the block above lands right of the markers at its end).
  End on a block's last line lands past every closing marker there, so typing after it is plain; Home stays right of a heading's `#` run, at the start of its text.
- A link's URL is edited in the link popover (`Ctrl+K`, or the selection bubble's link button), not in its `](url)`.
- While an IME composes, the markers stay where they are until it ends.

## External links

- **Add a link to selected text**: `Ctrl+K` opens the **LinkEditPopover**.
  Enter the URL; the selection becomes a clickable link.
- **Add a link by pasting**: paste a URL while text is selected — the selection becomes the link's label.
- **Edit an existing link**: click the link → LinkEditPopover opens for edit.
- **Remove a link**: open the popover → *Remove*.
- **Hover preview** (desktop): hovering a link shows a tooltip with the page's title and favicon (cached locally; first hover triggers a fetch).
- **Long-press copy** (mobile): long-press a link to bring up *Copy URL*.
- **A link to a heading on the page**: a `[label](#heading-slug)` link in a block, a summary or a Markdown preview scrolls to that heading on the page instead of leaving the app, and so do `Ctrl+click` and *Open link* on it while editing, in blocks or page mode.

### Issue and pull-request status

A link to a GitHub issue or pull request, or to a GitLab issue or merge request, shows that item's state where its ↗ arrow sits, in blocks, in the block being edited, in page mode and on canvas cards.
Its hover preview names the state too, and a screen reader hears it after the link's text.
GitHub links are `github.com/<owner>/<repo>/issues/<n>` and `/pull/<n>`; GitLab links are `/-/issues/<n>`, `/-/work_items/<n>` and `/-/merge_requests/<n>` on a server you added.
Each state has its own icon and colour:

- **Issues**: *Open issue*, *Issue in progress* (a GitHub issue whose project *Status* is In progress), *Issue closed as completed*, *Issue closed as not planned*, *Issue closed as duplicate*, and *Closed issue* for any other close; a GitLab issue is open or closed.
- **Pull and merge requests**: *Draft pull request*, *Open pull request*, *Merged pull request*, *Closed pull request*.

It needs the link's host in [Settings › GitHub & GitLab](views.md#settings); until a host is added there, nothing is contacted.
A state is refreshed about every half hour, and offline a link keeps its last known state.

## Block operations

[keyboard.md](keyboard.md) is the source of truth for bindings; this table is the editor's action inventory.

| Action | Trigger |
| --- | --- |
| Split block | `Enter`. The text after the caret becomes a new block, read as typed, as page mode reads a new block: a task marker, `key:: value` line or `#name` it holds becomes its task state, property or tag when you leave it. Enter at the start of a block moves its text down unchanged |
| Leave the block | `Escape` keeps what you typed and selects the block, so the block-selection keys act on it, moving nothing on the page; a second `Escape` clears the selection, and `Ctrl+Z` undoes the edit like any other. An empty block is not selected: leaving tidies it away, as a click elsewhere does |
| Continue a list | `Enter` on a bullet / numbered block creates the next block with the same list style; `Enter` on an *empty* styled block leaves the list instead |
| Line break inside a block | `Shift+Enter`, or the toolbar's *New line* button, in its More with a fine pointer (virtual keyboards have no Shift+Enter). A single line break is a line of the same block, stored as one newline and shown as a break; a blank line separates blocks |
| Merge into previous | `Backspace` at start of block. On a bullet / numbered block the first `Backspace` clears the list style; the second merges (or, on an empty block, deletes it). A split or a merge saves as one step, so one `Ctrl+Z` takes it back |
| Indent / dedent | `Tab` / `Shift+Tab`, or `Ctrl+Shift+→` / `Ctrl+Shift+←`; on touch, the toolbar's *Indent* and *Outdent* buttons (a phone's keyboard has no Tab), in blocks and in page mode |
| Move block up / down | `Ctrl+Shift+↑` / `Ctrl+Shift+↓` |
| Go to the block above / below | `↑` on a block's first visual line, `↓` on its last, one press a block, the caret keeping its horizontal position on the neighbour's last / first line; `←` at a block's start / `→` at its end, and in a right-to-left paragraph `→` at its start (on the right) / `←` at its end |
| Select blocks from the text | `Shift+↑` / `Shift+↓` once the text selection reaches the block's start / end: the block and the one above / below are selected, and further presses select blocks |
| Move the selection cursor | `Ctrl+↑` / `Ctrl+↓` move a cursor over the blocks without selecting (with nothing selected, they put it on the last / first block); `Ctrl+Space` adds or removes the block under it, and `Enter` or `F2` edits it |
| Collapse / expand children, or a heading's section | `Ctrl+.` (or click the chevron) |
| Open Property Drawer | `Ctrl+Shift+P` |
| Set priority directly | `Ctrl+Shift+1` / `Ctrl+Shift+2` / `Ctrl+Shift+3` (P1 / P2 / P3) |
| Insert a date at the cursor | `Ctrl+Shift+D` |
| Set a due / scheduled date | Toolbar (no default keyboard binding) |
| Cycle task state | `Ctrl+Enter` or `Ctrl+L` |
| Multi-select adjacent blocks | `Shift+Click`, `Ctrl+Click`, `Ctrl+A` (within page); on a link or block reference, `Shift+Click` opens its page in the [side pane](views.md#side-pane) instead. From two selected blocks the batch toolbar sets their task state or priority or deletes them; one selected block acts through its block menu |
| Delete block | Toolbar → *Delete*, the block menu's *Delete* or the batch toolbar's (each toast offers *Undo*, as a swipe's does, the batch's bringing back every block it deleted), or `Ctrl+Backspace` on an empty block |
| Drag to reorder | Drag the gutter handle; on touch, hold a block, then drag it |
| Block menu (touch) | Hold a block and let go |
| Swipe-to-delete (touch) | Swipe left on a block |
| Zoom into a block | `Alt+.`, toolbar → Zoom, or click the block-zoom breadcrumb (`Escape` zooms out) |

`Tab` / `Shift+Tab` indent and dedent by default.
If you'd rather keep them as plain focus navigation, turn off *Tab indents blocks* in Settings → Editor; either way they're suppressed while a picker popup is open.

## Drag and drop

A block's text, or a task's checkbox, starts the left edge the page title does, and so do *Add block* and the references heading; the drag handle and a parent's collapse chevron hang in the gutter left of it, the chevron just before the text, and a faint guide runs down each nesting level beneath it.
On touch there is no handle: hold anywhere on a block for 400 ms (it lifts), then drag it; let go without moving and its menu opens instead.
On a phone a top-level parent's chevron sits at the right end of its row, in blocks and in page mode, as the margin left of the text is too narrow for a 44 px target.
A phone indents each level a little less than a desktop.
A heading has a chevron too when it has something to fold, in blocks and in page mode: its fold hides its children, then the blocks after it at its depth up to the next heading of the same or a higher level, never past its parent's end, so a folded H1 hides its H2 sections, and unfolding it shows each fold inside as it was.
A folded heading drags with its section, which one `Ctrl+Z` puts back (an unfolded one moves alone), and `Ctrl+Shift+↑` / `Ctrl+Shift+↓`, indent and outdent move it with its section too, each put back by one `Ctrl+Z` as well, stepping any block past a folded section as one.
A selection that holds a folded heading takes its section with it for delete, copy, cut, move, indent and outdent, though selecting a range picks only the rows you see.
A block moved, indented or dropped into a folded section unfolds it, and so does `Enter` at the heading's end, where the new block is the section's first line; find and a link to a block in a folded section open it.
The drop indicator shows the projected nesting depth — horizontal offset during drag determines whether you're moving the block as a sibling, a child, or to an outer level.
Offscreen blocks become zero-height placeholders to preserve scroll position.
Auto-scroll engages when dragging near the top or bottom of the viewport.

You cannot drop a block into its own subtree.

## Edit as Markdown

Page kebab → *Edit as Markdown*, or the *Edit as Markdown* link in page mode's footer, swaps the page's blocks for a plain-text editor holding the page as markdown, line by line: the page's own properties, aliases and tags as YAML front matter when it has any, then each block as the page shows it.
A plain block is its own paragraph, a bulleted one `- text`, a numbered one `1. text` by its place in the list, a task `- [ ] text` (`[/]`, `[x]` and `[-]` for its other states), a heading `## text`; a blank line goes between blocks, but not between neighbouring list lines.
A block's children are indented under its text, and its `key:: value` property lines (a repeating task's `repeat`, `repeat-until` and `repeat-count` among them) sit under it at its text's column; a task writes its priority, dates and rule as Obsidian Tasks signifiers at the end of its line instead (`- [ ] text ⏫ 🔁 every week 📅 2026-10-05`), as the export does ([import-export.md](import-export.md#import-settings--data)).
Every line shows its markdown exactly as typed, with no formatting and no shortcut turning it into something else.
The title and attachments keep their own UIs and are not in it.

- **Each line keeps its block.**
  The line a block starts on carries the block's id out of sight, and keeps it while you edit the text.
  Cut a block's lines (a paragraph with the blank line after it) and paste them where a line starts, or drag them there, to move or re-nest the block; cutting only the start of a line leaves the line its block.
  Deleting a block's lines deletes it, and a new paragraph or list line creates one.
  Enter keeps the id on the line where the text it splits starts, so what follows is a new block.
  Joining two blocks' lines (Backspace at the start of one, or Delete at the end of the one before) keeps the first block and deletes the second.
  A copy pasted (or dragged with `Ctrl`) is a new block, and so are lines pasted or dropped from another page's buffer and text from anywhere else: a `^ID` in it is text.
  Copying out of the buffer gives the lines as plain text, without ids.
- **Enter starts a new block**, as in page mode: a sibling of the block the cursor is in, at the same level.
  After a paragraph, a heading or any other line with text, including a block's further line, it leaves a blank line and starts the next line at that block's indentation (a `+` item under another block), so what you type next is a block of its own beside it, and text split off a heading stays a heading of its level; after a bulleted or numbered block's further line, though, it starts the next line with that block's marker, numbered one up, and after a task's further line it leaves a plain block.
  With the cursor before a line's text, the text keeps its indentation and the cursor moves down with it, after its indentation and list marker, as page mode's Enter at a block's start leaves it.
  `Shift+Enter` breaks the line inside the block instead.
  On a `-`, `*`, `+`, `1.` or `1)` line Enter starts the next line with the same indentation and marker, numbered one up, and a task line goes on as `- [ ]`; on a line holding only its marker it removes the marker, ending the list, and leaves a blank line, another under the cursor where a list line follows.
  In a fenced code block and in the front matter it breaks the line.
  `Ctrl+Z` and `Ctrl+Shift+Z` undo and redo in the buffer a run of typing at a time.
- **The block editor's keys work on blocks** ([keyboard.md](keyboard.md#edit-as-markdown)), through the same bindings and your rebinds.
  `Tab` and `Shift+Tab` (or `Ctrl+Shift+→` / `Ctrl+Shift+←`) indent the blocks at the cursor, each with its further lines and children, under the block before them, and take them a level out, leaving a block with no sibling before it, or a top-level one, where it is; with *Tab indents blocks* off in Settings → Editor, Tab moves focus instead.
  `Ctrl+Shift+↑` / `Ctrl+Shift+↓` move the blocks at the cursor with their children past their sibling, a selection's siblings together, so the save moves those blocks; they stop at the top and bottom of the parent and at the front matter.
  `Ctrl+Enter` steps the task of the block at the cursor as the block editor does: none, `[ ]`, `[/]`, `[x]`, `[-]`, none, a task taking its block's bullet or number off.
  `Ctrl+Alt+1` … `Ctrl+Alt+6` turn the block at the cursor into that heading, as *Turn into* does.
  A block one of these changes is written again as the page writes it: at the column its parent's text starts, a plain block under another block as a `+` item, and with the blank lines it needs.
  Every block keeps its id through all of these, and one `Ctrl+Z` undoes each.
  `Escape` leaves the buffer.
- **Pickers write markdown.**
  `[[` opens the page picker and the page picked is written `[[Title]]`; `#`, where a tag can start (at the start of a line or after a space, not in a fenced code block), opens the tag picker and writes `#name`, or `#[[name]]` when the bare form would read as another tag; `((` searches blocks and writes `((ID))`.
  *Create* writes the name as typed, and the save creates the page or tag.
  An open picker takes `Enter`, `Tab` and `Escape`.
- **The block editor's toolbar is above the buffer**, the same buttons in the same order, each writing its markdown on the line at the cursor or on the block the cursor is in (the block a line starts, or the one whose line starts the lines the cursor is in).
  *Format* wraps the selection in a mark's markdown (`**`, `*`, `` ` ``, `~~`, `==`, `<u>`), and again unwraps it.
  *Turn into* rewrites the block as the block editor's Turn into does: `# text` for a heading, `>` before each of its lines for a quote, a fence around them for code, `1.` and `-` for a numbered and a bulleted list (taking a task's checkbox off), and *Divider* makes its text `---`.
  *Internal link* closes `[[ ]]` around the selection, or types `[[`; *Block reference* types `((` and *Insert tag* `#`, each opening its picker on what follows.
  *Cycle priority*, and the Date menu's *Set due date* and *Set scheduled date*, write the block's `priority::`, `due_date::` and `scheduled_date::` line under its text, or on a task its `⏫`, `📅` and `⏳` at the end of its line, as the export writes them; *Insert date* writes `[[YYYY-MM-DD]]`; *Insert query* makes the block's text the `{{query …}}` built; *Emoji* writes the emoji at the cursor; *Toggle TODO* steps its checkbox; *New line* is `Shift+Enter`; *Undo* and *Redo* are the buffer's; the buffer adds its own *Discard changes*, which is Cancel.
- **The block menu** opens from the toolbar's *Block actions* button, since a long press in a text field belongs to the phone, and acts on the block the cursor is in: its TODO and priority, Turn into, Move & arrange (Indent and Dedent take the lines indented under the block along, Move up and down are the move keys, Duplicate copies it with them as new blocks), Delete (with the lines under it), and Copy block reference (for a block already saved) and Copy page reference.
  Every line keeps its block through all of these, and `Ctrl+Z` undoes each.
- **Left out of the buffer**, each because it has no meaning there: Insert table and the table operations (a table is its `|` rows, typed as text), Properties and the menu's History (they act on the saved block, behind the buffer; a property is its `key:: value` line), Zoom in and Collapse (the buffer is the whole page, every line shown), Merge (Backspace at a line's start joins it to the one above), Open link and Copy URL (the menu does not open on a link), and the menu's content copies (select the lines and copy them).
  Attachments stay out of the buffer, so there is no attach action in it either.
- **On a phone** the toolbar is pinned above the keyboard and carries *Cancel* and *Save* in place of the buttons under the buffer, with *New line* for the line break a virtual keyboard has no key for.
- **The buffer reads by lines.**
  A blank line separates blocks, and lines with none between them stay one block (a line break, a table, a quote).
  A heading, a fence or a `---` typed under a paragraph starts a block of its own, and a heading owns nothing: what is indented under a block after a blank line is its child.
  `-` and `*` make a bulleted block, `1.` and `1)` a numbered one, `- [ ]` a task, whose Obsidian Tasks fields at the end of its line (`📅 2026-10-05`, `⏳`, `⏫`, `🔁 every week`, a done task's `✅`) the save writes as its dates, priority, repeat rule and completion date as an import reads them ([import-export.md](import-export.md#import-settings--data)), and `+` a plain block, the form a plain block under another block takes, so other tools read it as a nested list rather than code; a tab reaches the next multiple of four columns, as CommonMark reads it, so a tab-indented list nests; text typed right under a closing fence stays in the code block.
  A line that would read as something else is written with a leading `\`, which the save removes again (a paragraph opening `- x`, a `## x` line inside a paragraph), and a line holding only `\` is an empty block, or an empty line inside one.
  A fence left open in a block ends at the next line that carries a block, and the save warns which fence it closed.
  A paste and a Markdown file import read text this way too; a Logseq or Org import keeps its outline grammar ([import-export.md](import-export.md#import-settings--data)).
- **Property lines** read as import reads them, with one difference: `key::` with no value, with or without a trailing space, deletes the property the block holds; for a key it does not hold, the line stays in the block as text.
  A key names the built-in key or definition it matches ignoring case and `-`/`_`, and a ref-typed value is a block id, a `[[Title]]` or a plain title in the space.
  A value its definition refuses refuses the save.
  A value its line cannot hold as it is (one with a line break, which an agent can set, a space at either end, or one that is itself a quoted string) is written as a JSON string: `note:: "two\nlines"`, with `\"` for a quote and `\\` for a backslash inside.
  A value typed in double quotes is read the same way; any other value, backslashes included, is taken as it is.
- **A refused save names the line.**
  The message starts with `line N:`, the buffer line of the block the save stopped at, counted from the top of the buffer, and that line is selected so the cursor is on it.
  A depth or size limit names the line of the block where it was reached the same way.
- **Page properties** are the front matter at the top of the buffer, the export's and Obsidian's form: `---`, then `aliases: [a, b]`, `tags: [a, b]` and one `key: value` line per property, then `---`; a value with a line break is written `key: |`, its lines indented two spaces under it.
  Typing one on a page that has none creates it, and Logseq's `key:: value` lines above the first bullet (`alias::` and `tags::` among them) are read too, a quoted value as a block's is, and so are Obsidian's older singular `alias:` and `tag:`, as the aliases and tags.
  Save writes what changed as the page's property table, alias list and tag list write it: a key left out is deleted, a tag no tag of the space names is created.
  The keys the property table does not show (`created_at`, `template`, `bookmark` and the like) are not written, so leaving them out deletes nothing.
  A line that is not a `key: value` pair, a key the app keeps, a key written twice, a `---` nothing closes and a value its definition refuses each refuse the save, and the message names the line, the `---` being line 1.
- **Highlight and math from other tools** in a block the save changes or creates are written in Agaric's form, as import writes them ([import-export.md](import-export.md#import-settings--data)): Logseq's `^^x^^` as `==x==`, `\(x\)` as `$x$`, a `\[x\]` holding a LaTeX command as math, and a ```` ```math ```` fence as a `$$` block.
  An Obsidian `![[Note]]` that is the whole block is an embed of the page (`![[Note#Heading]]` of the heading's block), and one among other text a link, as import reads it.
  A block you leave alone keeps its text.
- `[[Page]]` and `#tag` resolve in the page's space as import resolves them ([import-export.md](import-export.md#import-settings--data)): its title ignoring case, then an alias, else created (a `[[Tag/x]]` with its tag `x`, [tags-and-links.md](tags-and-links.md)), the oldest page (the lowest id) where several match; the `[[` picker's `[[text]]` rule follows the same order over the full title, namespace included.
- **Ids that stay ids** (a `((ID))` block ref, a ref property's `key:: ID`, and a `[[ID]]`, `[[ID|label]]` or `#[ID]` whose title would not read back as it: a duplicate title, another space's page, a deleted one) show their target's title under them while hovered or while the cursor touches them, which a screen reader hears; a missing target shows the chip's broken-link label, struck through.
  Each one is edited whole: the arrow keys step over it, Backspace or Delete beside it removes it in one undo step, typing inside it does nothing, and a paste over a selection that splits one lands beside it, so it never removes text the selection did not hold whole.
  Selecting a whole id and typing replaces it.
  Save warns, without stopping, of any that point to nothing.
- `[[Page|label]]` links `Page` and shows `label` in its place, stored as `[[ULID|label]]` so the link still follows a rename; a label equal to the title is not stored.
  `[[Page#Heading]]` links the page titled `Page#Heading` when one exists, else `Page` (it never creates `Page#Heading`).
  Ctrl+K on a selected link chip opens the link popover on its label.
- **Save** (`Ctrl+S`) writes the whole buffer as one change, so one page-level `Ctrl+Z` undoes it.
  Saving an empty buffer asks first, since it deletes every block.
  **Cancel** (or `Escape`) closes the buffer; when it is not the page as loaded, in its text or in which line carries which block (a restored draft included), it asks first, and *Keep editing* goes back to the text.
- **Page**, left of Cancel and Save, goes to page mode instead of closing, as GitLab's *Switch to rich text editing*; `Ctrl+E` / `Ctrl+Shift+M` in the buffer does the same, and page mode opens with the cursor at the page's start.
  A buffer that is the page as loaded switches at once, writing nothing.
  A changed one is saved first, as Save saves it, and page mode opens once the save lands: an emptied buffer asks first, a page changed elsewhere opens the conflict dialog, whose *Merge* and *Overwrite* end in page mode, and a refused save, *Keep editing*, *Reload* or a cancelled emptying leave the buffer open, where the next Save closes it as usual.
  The save is one page-level undo step, as Save's: page mode opens with no undo history of its own, so `Ctrl+Z` in the document does not take it back, and `Ctrl+Z` outside the document does, in one step.
  On a page over page mode's block cap, *Page* is disabled and its tooltip says why.
- **Edit, Preview and Changes** above the buffer switch what shows in its place.
  *Preview* shows the buffer as the page shows its blocks: each block at its depth with its task checkbox, its text rendered, its property lines and the front matter as chips, and a `[[Name]]` or `#name` as the chip of the page or tag the save links (or creates).
  It reads the buffer with the save's grammar.
  *Changes* is the buffer's line diff against the page as loaded: each change's removed lines (`−`) then its added ones (`+`), the words that changed marked, three unchanged lines either side and longer runs folded.
  *Save* counts those changes (*Save (3 changes)*) and is off while the buffer is the page as loaded; on a phone, Preview and Changes put Save and Cancel under the view, since the toolbar goes with the buffer.
- **A save leaves a report** with *Undo*, which reverts the whole save while it is still the page's latest change; after that it says so and reverts nothing.
  A save that deleted blocks (the report then counts what it deleted, created, edited and moved), created pages or tags for names nothing matched (listed as links, so a typo in a `[[Name]]` shows), or saved something differently than written (one line each) keeps its report until you dismiss it; any other save shows *Markdown saved* for a few seconds.
- **If the page changed elsewhere** (another device, an agent, another tab) since you opened the buffer, Save lists what changed there instead of saving: each block added, removed or changed, as its lines read in the buffer.
  *Merge* saves your text with those changes folded in, as one change, and closes the buffer like Save.
  Where both sides changed the same lines of a block differently, your version is saved as a new block just before the page's; a block you removed that was changed or moved to another parent there stays; a block you changed or moved to another parent that was removed there comes back as a new block; a block moved differently on each side keeps the page's parent, and children reordered differently on each side keep your order.
  Each of these shows a warning.
  *Reload* swaps your text for the page as it is now, *Keep editing* leaves your text so you can copy it out, and *Overwrite* saves your text over those changes: edits made there are reverted, blocks added there are deleted, a line whose block was deleted there comes back as a new block with a warning naming the line, and a page renamed there is linked by its old name, which creates a new page.
- **Unsaved text is kept** on this device as a draft, with the block each line carries, and restored the next time you open *Edit as Markdown* on that page, until you save or discard it.
  A restored draft still catches what changed on the page since.
  A draft kept by an earlier version (its blocks `^ID` anchors in its text, or written before the buffer read by lines) is not loaded into the buffer, which could save it as other blocks: it shows read-only above it with *Copy earlier edits*, until editing, saving or discarding the buffer replaces it.
- The front matter's lines carry no id.

## Page mode

Settings › Editor › *Edit pages as* sets how pages open on this device: **Blocks**, the default, one block at a time, or **Page**, the page as one document whose paragraphs are its blocks at their depths, the cursor moving across them freely.
The page header's *Blocks | Page* switch, or `Ctrl+E` / `Ctrl+Shift+M`, changes it for the page on screen; on a touch phone the switch is a row of the header's *Page actions* menu, *Edit as page* or *Edit as blocks*, so the header keeps to one row.
The journal's Daily view opens its day's page the same way, its switch at the end of the row above the day (on a touch phone, a row of the *Page actions* menu that ends it); the Weekly and Stream views, a day's blocks under each date, stay in blocks whatever the setting says, and Monthly is a calendar with no editor.

The page reads as a document, as GitLab's rich text editor shows one: no box around each block and no mark on the one the cursor is in, paragraphs spaced apart and list items closer, and headings with space above them and a rule under the first two levels.
While it is edited it sits in a frame, with a footer under the text; at rest neither shows, so the page looks as it does in block mode, and both keep their room, so editing moves nothing.
The footer holds a hint, *Supports Markdown.
Type / for commands*, whose halves open side sheets (bottom sheets on a phone): every Markdown construct the editor reads, with what you type and what it becomes, and every slash command page mode offers, by the menu's categories, with its shortcut; both filter.
Beside it is the *Edit as Markdown* link, as GitLab's *Switch to plain text editing*: it saves the text and opens the page's Markdown buffer, whose *Page* link comes back (see [Edit as Markdown](#edit-as-markdown)).
The journal's day has no Markdown mode, so no link.

- **Every block keeps its id.**
  Enter splits a block and Backspace or Delete joins two, as in block mode, and `Tab` and `Shift+Tab` (or `Ctrl+Shift+→` / `Ctrl+Shift+←`) indent and outdent the blocks at the cursor with their children, as block mode does; with *Tab indents blocks* off in Settings → Editor, Tab moves focus instead.
  `Ctrl+Alt+1` … `Ctrl+Alt+6` make every block the selection touches that heading, taking off its list style, as in block mode; a block that opens with code, a quote or a table is left as it is.
  Cut and paste within the page moves blocks, so their `((refs))` and history go with them; a copy pasted is new blocks.
  Paragraphs pasted from elsewhere become blocks of their own, except inside a list or a table in a block, where they stay.
  Markdown text pasted from elsewhere (a list, a heading, a code fence, a task line, marks or links) comes in as the blocks it reads as: each list item a block, a nested item one deeper, a task's checkbox becoming its state once the cursor leaves the block, marks and links as marks; the first block joins the text before the cursor and the last the text after it.
  It reads as block mode's paste does, so both make the same blocks: a `-` or `*` item is a bulleted block and a `1.` item a numbered one, its style written once the block is saved, and a `+` item a plain one.
  HTML from a web page comes in the same way, read by its elements as block mode's paste reads it: an `<ul>` item is a bulleted block, an `<ol>` item a numbered one, and text showing Markdown (`**x**`) stays text.
  Plain text naming a page (`[[Name]]`, `[[Name|label]]` or Logseq's `[label]([[Name]])`) or holding Logseq's `^^highlight^^`, LaTeX's `\(…\)` / `\[…\]` or Obsidian's `![[Note]]`, one line or several, goes through block mode's paste once the page is saved, so the name links the page of that name, created when there is none, and the form is written as Agaric's, as in block mode; the caret ends up after the paste.
  `Ctrl+Z` in the document does not take it back, the page's undo does (after `Escape`).
  Pasted inside a table or a list in a block, over a selection across blocks, with HTML beside the text on the clipboard (a web page's), or dropped, its names stay text.
  A task line's Obsidian Tasks fields (`📅 2026-10-05` and the like) stay text here, unless the paste goes through block mode's paste as above, which reads them as its dates, priority and repeat rule.
  `Ctrl+Shift+V` pastes the lines as they are.
- **It saves as you type**, after a short pause and every few seconds of typing that does not pause, as block mode keeps its draft, and when you leave the editor or the page, before an export, and when the app is hidden or closed.
  When a save fails, a notice says so, and the switch to blocks and *Edit as Markdown* keep the page in page mode until a save succeeds.
- **The switch keeps your place**, either way: the cursor where it was in its block, if you were typing, and the block at the top of the page where it was, the first switch included.
  The blocks stay on screen until page mode has drawn the page, so a switch never shows a blank or loading frame.
- **`Escape` leaves the text**, saving it, and leaves the focus on the document's frame, ringed, as block mode leaves the block selected; `Tab` from there goes back to the cursor.
  A key pressed while a chip or a block's chevron has the focus is that control's: `Tab` moves the focus on and never indents.
  `Escape` on a chip leaves the text all the same.
- **Block mode's formatting toolbar shows where block mode's does** while you edit the text: pinned under the page header in the room the view keeps for it, so clicking into the document moves no text, and gone once the focus leaves the document for anything but the toolbar and its menus.
  With *Tab indents blocks* off, `Shift+Tab` from the text moves into it and `Tab` back.
  Its buttons act as in block mode, on the cursor's block, with two differences: *Turn into* (text, a heading, a list, a quote, code, a callout) acts on every block the selection touches, and the task button sets TODO on every block the selection touches, or clears it once all of them are tasks.
  A heading or code takes off a block's list style, and a list style a heading, as in block mode.
  *Turn into* shows the cursor's block's list style.
- **`Ctrl+Z` outside the document** takes back the page's saves as block mode's takes back its edits: the saves of one block's text are one step, and a save that writes several blocks, or adds, moves or deletes one, is a step of its own.
  A block brought back by an undo in the document is a step of its own too, so the next `Ctrl+Z` outside takes it back, not the delete before it.
- **A new or empty page takes typing at once**, as block mode focuses the first block it makes on one; a page with text opens without taking the focus.
- **Changes from elsewhere** (another device, an agent) come in while the page is open, block by block: a new block appears in its place, a moved one moves, a deleted one goes.
  Text you were typing into a block deleted elsewhere is kept as a new block, and a notice says so.
  A write the backend refuses makes the save read the page again and try once more, never in a loop.
  A block it refuses (a pasted link to a page in another space, say) waits, with the blocks under it, until it changes; the rest of the page still saves.
- **The Markdown syntax around the cursor** (*Show Markdown syntax around the cursor*, above) works here as in block mode, around the cursor's block only.
- **It shows** text with its marks, headings, code blocks with their highlighting, math, Mermaid, images written in the text, and links, tags and block references as chips that open what they point to, with the `[[`, `#` and `((` pickers.
  As in block mode, `Ctrl+click` or a middle click on a link or block reference opens it in a tab behind, `Shift+click` opens its page in the [side pane](views.md#side-pane), and `Alt+Enter` follows the one at the cursor.
  A block reference peeks on hover and a page link previews its page on Ctrl (Cmd) + hover, as in block mode.
- **Bubble menus act on what the cursor rests in**, with block mode's words and icons.
  In a link: its URL, *External link* (block mode's link popover, as `Ctrl+K` opens it), *Open link* and *Remove*.
  In a table: *Table*, block mode's row and column operations, beside the table's own handles.
  In a code block: its language (block mode's picker) and *Copy code*.
  A selected image has the image bubble below.
  None shows over a text selection, which has the marks bubble.
- **The block you point at shows block mode's grip, and its chevron if it has something to fold (blocks under it, or a heading's section),** left of its text, on its first line; the chevron also shows while the cursor is in its block.
  Drag the grip to move the block with the blocks under it (a collapsed heading with its section): the bar shows where it lands, before or after the block under the pointer, and dragging sideways moves it a level in or out within what the blocks around allow; the save writes the move (`Ctrl+Z` undoes it), and Escape cancels the drag.
  A click on the grip opens the block menu; the grip is no tab stop, so from the keyboard the menu key or `Shift+F10` opens the cursor's block's, or a focused chevron's block's.
  The chevron, `Ctrl+.` in the block or the menu's *Collapse* collapses a block with blocks under it, hiding them, and expands it again; which blocks are collapsed is block mode's own (per page, on this device), so a block collapsed in either mode is collapsed in the other.
  A collapsed block above the cursor shows what it hides until the cursor leaves, as block mode shows a block it focuses.
  Enter in a collapsed block, or a paste of several blocks into it, keeps what it hides under it: the text after the cursor goes to a new block after them (at the block's start, an empty block goes before it); in a collapsed heading Enter expands it instead, so the new block opens its section.
  Backspace at the start of the block after them joins its text to the collapsed block, as block mode's merge does, and Delete at the end of a collapsed block joins the block after them, so a block you cannot see is never joined into.
- **A right click on a block opens block mode's block menu on it**, and so do a click on its grip, and the menu key and `Shift+F10` on the cursor's block.
  Its rows act on the block under the pointer, not the cursor's: indent, dedent, move up and down, duplicate, merge, delete and Turn into edit the document (Turn into is the slash menu's, and a list target also writes the block's list style), and the save writes them (`Ctrl+Z` undoes them); task state, priority, properties and history run block mode's commands after the save; the copy rows and a link's open and copy URL work as in block mode.
  Right-clicking text selected inside one block keeps the webview's own menu, so Copy and Paste stay reachable; right-clicking inside a selection across blocks opens the menu for all of them (Copy selection is its copy; `Ctrl+C` and `Ctrl+V` still work), with block mode's batch toolbar's rows that set one task state on all of them (TODO, DOING, DONE) or clear it, leaving the blocks under them that are not selected as they were.
  Duplicate copies the text and its blocks, as a copy pasted does, not their task state or properties.
  The rows' shortcuts act at the cursor, as in block mode: `Ctrl+Shift+↑` / `Ctrl+Shift+↓` move the blocks the selection spans, `Ctrl+Shift+J` duplicates the cursor's block and `Ctrl+Shift+Y` opens its history.
  Left out: Zoom in.
- **On touch** the toolbar is pinned above the keyboard, as block mode's is, and the cursor scrolls into view above it; tapping elsewhere or closing the keyboard takes it away.
  It ends with *Block actions*, which opens the block menu on the cursor's block, or on the selection when it spans blocks: its rows move, indent, collapse, duplicate and delete blocks in place of the grip, the right click and the menu key, none of which a touch screen has.
  A hold in the text selects text, as in any text field.
  The marks are in the toolbar's *Format*, as in block mode on touch, with no bubble over a selection, and a cursor in a link shows the link's bubble alone; a chip opens what it points to, with no preview on hover; a block's chevron shows while the cursor is in its block.
- **The slash menu and the `::` and `{{` pickers are block mode's**, and act on the block the cursor is in.
  A command that sets the block's task state, priority, a date, a property or its list style, or opens the date picker, the property drawer, the query builder or the voice recorder, waits for the save that creates the block, so it works in a new, empty block too; its checkbox, badge, chips or marker then show.
  `/attach` opens the file dialog at once, and the file chosen is attached as a pasted one is, once the block is saved.
  A heading, a callout, a divider or *Turn into* rewrites the block's text in the document (a heading, code, a quote or a callout also takes off the block's list style, at once, written once the block exists), and a mark, a link, a tag, a block reference, an embed, an emoji or a table goes in at the cursor, all saved like typing.
  `::` starts a `key::` line, which becomes the property once the cursor leaves the block, and `{{` offers the query builder, whose query becomes the block's, and embeds.
  `/duplicate` and `/template` are not offered: they add blocks outside the document.
  Escape closes a menu and changes nothing.
  `:` and a name opens the emoji picker, unless it is turned off in Settings › Editor, and `{{query` shows its hint, which `Tab` takes, both as in block mode.
- **Tasks show block mode's checkbox** beside their text, and a done or cancelled task is struck through and muted except while the cursor is in it.
  Clicking the checkbox or `Ctrl+Enter` / `Ctrl+L` (in any block, a new empty one too) steps the state as in block mode: none, TODO, DOING, DONE, CANCELLED, none.
  A state changed elsewhere shows when the page reloads, and `Ctrl+Z` in the document never takes it back.
- **Priorities and dates show block mode's badge and chips** under the block's text, muted and smaller, as text rather than pills; the priority and an overdue or today's due date keep their colour, and a P1 its solid fill.
  Clicking the badge steps the priority as in block mode, and `Ctrl+Shift+1`, `2` or `3` sets it on the block the cursor is in.
  Clicking a due or scheduled chip opens block mode's date picker, titled by the date it edits, with that date selected and its month shown; the date chosen is the block's, *Clear date* removes it, and the cursor stays where it was.
  `Ctrl+Shift+D` opens the picker to link a date's page at the cursor.
  `/due` and `/schedule` give a block a date it does not have yet, and the chip's picker or the property drawer clears one.
  A change made elsewhere shows when the page reloads, and `Ctrl+Z` in the document never takes it back.
- **Properties show block mode's chips** under the block's text, with a repeating task's rule as its own chip, shown with the dates.
  The property chips show on the block the pointer, the cursor or the focus is in, and are hidden elsewhere, keeping their place so nothing moves as they show; `Tab` still reaches them; the app's own keys (a task's `created_at` and `completed_at`, an image's size) show nowhere, as in block mode.
  Clicking a chip's value opens block mode's property editor, and its key renames it; clearing the value deletes the property.
  The `+N` pill, or `Ctrl+Shift+P` in any block, opens the property drawer.
  When the editor or the drawer closes, the block's chips are read again, and the cursor is where it was.
  Completing a repeating task brings its next occurrence into the page, with its rule and dates.
  A change made elsewhere shows when the page reloads, and `Ctrl+Z` in the document never takes it back.
- **Bullet and numbered blocks show block mode's marker** before their text, numbered as block mode numbers them: a block's place in the run of numbered siblings it is in, starting again after a sibling that is not numbered (blocks nested between two numbered siblings do not restart it).
  A task is a list kind of its own, as in block mode: it shows its checkbox and no marker, and the toolbar, slash menu, block menu and typed markers that make a block a task or a list take the other kind off.
  Typing `-`, `*` or `+` and a space at the start of a block, then a character, makes it a bullet, and `1.` (any number) and a space, then a character, makes it numbered; the prefix leaves the text.
  A `[` after the `-` and space waits, so a typed `- [ ]` and space is still a task marker.
  Enter in a list block gives the block it makes the same style; Enter on an empty one leaves the list instead.
  Backspace at the start of a list block takes its style off, and a second Backspace joins it to the block before.
  A style shows at once and is written once the block exists.
  `Ctrl+Z` takes back the typing, not the style: right after the prefix it gives back what was typed as text (`- a`), the next `Ctrl+Z` takes that typing back, and the style stays, as block mode's `Ctrl+Z` gives back its one-item list with the style kept.
  Backspace right after the prefix deletes the character typed, where block mode's gives back its one-item list.
  A style changed elsewhere shows when the page reloads.
- **Attachments show as in block mode** under the block's text: an image, a PDF or a text file's preview, and the attachment badge with their count, which shows and hides as the property chips do.
  Clicking an image opens it full screen.
  The badge opens block mode's attachment list, where an attachment is renamed or deleted.
  A file pasted into a block, or dropped on one, is attached to it as in block mode, an image also going in at the cursor while the cursor is in that block; a file pasted into a new block is attached once the block is saved, and one that cannot be attached says so.
  An attachment added, renamed or deleted elsewhere shows when the page reloads, and `Ctrl+Z` in the document never takes it back.
- **A referenced block's reference count shows as block mode's**, and shows and hides as the property chips do.
  Activating it switches the page to block mode, zoomed on the block, where its incoming links list ([tags-and-links.md](tags-and-links.md)).
- **Queries and embeds show as in block mode**: a `{{query …}}` block shows its results, and an `{{embed …}}` block the embedded block, in place of its text.
  With the cursor in the block, its text shows instead, to edit as any other text; the arrow keys step into it.
  An edit of the text shows in the results once the cursor leaves the block.
  A click on a result row puts the cursor in the text, an embed's *Open source* goes where block mode's goes, and the results follow a save of this page, as block mode's do.
  The query's edit button opens block mode's query builder, whose Save writes the query.
  An embed of a block of this page shows that block's text as saved.
  An embed cannot be unlocked for editing in place, as it can in block mode: edit the block on its own page.
- **A task marker, a `key:: value` line or a `#name` left as text** becomes the block's task state, property or tag once the cursor leaves its block, or you leave page mode, as block mode makes them when you leave a block.
  The marker is a checkbox and a space at the start of the block, typed or pasted, with or without a `-` and a space before it (`[ ]`, `[/]`, `[x]`, `[-]`), and leaves the text; a marker the block held before you edited it stays text (a block Enter made held nothing, here as in block mode), and `TODO` stays a word.
  A `key:: value` line (on its own line, `Shift+Enter`) leaves the text once its property is written; one the backend refuses stays text, with a notice, and a line whose key the block held as text before you edited it stays text.
  A tag is the existing tag of that name in any case, else a new one.
  Undo takes back the typing it came from; a chip that undo leaves behind (typing paused between undo groups) is deleted like any other.
- **A page of more blocks than `PAGE_MODE_BLOCK_CAP` opens in blocks**, and *Page* in the switch says why in its tooltip, as a phone's *Edit as page* row does under its label (#5743).
  A page that grows past it while open in page mode goes back to blocks, with a notice.
  Page mode draws every block, so a key costs more the longer the page; `scripts/measure-page-mode-webkit.mjs` measures it against block mode on WebKitGTK, Linux's webview.

## Canvas

A page can be a canvas: a board on which each of its top-level blocks is a card, placed freely and joined to other cards by connectors (#7214).
Every card stays a block, so search, tags, links, backlinks, the agenda, history and sync see it as one.

- **Turning a page into a canvas**: the page header's *Page actions* menu has a checkable *Canvas* row, on any page but a journal day or a tag.
  Checking it lays the page's top-level blocks out in a grid, as one undo step, so `Ctrl+Z` turns the page back.
  Unchecking it keeps where each card sits, so checking it again brings the layout back.
- **Viewing**: a canvas page opens as a canvas on every device.
  The header's *Canvas | Blocks | Page* switch shows its blocks as an outline for the visit, without changing the page; `Ctrl+E` goes between the canvas and the outline, and on a touch phone the *Page actions* menu has the same choices.
  The page's references show under the outline only.
  Opening a card from search, a backlink or a link selects it, with the canvas centred on it; a block nested under a card is not drawn, so the outline goes to it once switched to.
  *Open in Blocks view* in a selected card's `⋯` menu goes the other way: the outline for the visit, with that block open for editing.
- **Moving around**: the wheel pans, `Ctrl`+wheel or a pinch zooms, and the zoom buttons, `+`, `-`, `0` (100 %) and `1` (fit) do too.
  Zoomed far out, a card shows only its first line.
- **Cards**: a double-click on empty canvas, *Add card* or `N` adds a card and opens it for typing; a new card left blank is removed.
  `Enter`, `F2` or a double-click edits a card's text, with formatting and the `[[`, `#` and `((` pickers; `Enter` inside a card breaks the line, and `Esc` or a click outside saves it.
  A click or tap on a link, block reference or tag in a card follows it, whether the card is being edited or not: another page opens there, and a card of the same canvas is selected and centred.
  A click selects a card, `Shift`- or `Ctrl`-click adds one, a drag on empty canvas selects the cards it touches, and `Ctrl+A` selects them all.
  From the keyboard, `Tab` and `Shift+Tab` select the next or previous card in reading order, and `Alt+F10` or `F6` moves to the toolbar over the selection; a screen reader hears each card by its first line, and what a selection, move, resize, delete or keyboard connect changed.
  A drag or the arrow keys move the selection on a grid, a single selected card resizes from its eight handles or with `Alt+Shift` and an arrow key, and `Delete` sends the selection to the Trash, with any blocks nested under the cards.
  The toolbar over the selection sets its shape (rectangle, ellipse or diamond) and colour, and its `⋯` menu (`Shift+F10`) edits the card, connects it, lists its connections, opens the Blocks view at it, copies a link to it or deletes it.
  Each move, resize or restyle is one undo step.
- **Connectors**: dragging one of a card's side dots onto another card joins them with a curved arrow, at most one in each direction between two cards.
  A click on a side dot, or `Alt` and an arrow key with one card selected, adds a card on that side, open for typing, joined from it and with its shape, colour and size; dragging a dot onto empty canvas adds one there.
  From the keyboard, *Connect to…* in a selected card's `⋯` menu searches the page's other cards by name and joins the card to the one chosen; a card it already runs to is marked, and choosing it selects that connector.
  A click selects a connector, and its toolbar sets its line, ends and colour, or deletes it.
  *Connections* in the card's `⋯` menu lists its connectors, to and from it, and selects the one chosen, so `F6` reaches its toolbar.
  A double-click on a connector, or *Label* in its toolbar, opens a field for its label: `Enter` or a click outside saves it, `Esc` cancels, and an empty label removes it.
  The label shows in a chip at the middle of the connector, and hides when zoomed far out.
  A connector whose card is deleted disappears, and comes back if the card is restored.
- **Touch**: on a tablet a tap selects a card or a connector, a drag moves a card, resizes it from a handle or connects it from a side dot, and a drag on empty canvas pans; two fingers zoom.
  Hold a card and let go for its menu, hold empty canvas and then drag to select the cards the drag touches, and tap a card twice to edit it.
  On a phone the canvas is for viewing: a finger pans, zooms, follows links and selects a card, whose toolbar holds *Edit in Blocks view*, the outline with that block open for editing.
- **Elsewhere**: a nested block is not drawn on the canvas, and the outline, the Markdown export and the mirror show the cards as a plain outline, without their layout.

## File attachments

- **Drag-and-drop** files into the editor to upload them.
  An upload shows a progress toast, and a rejected file a rejection toast.
- **Paste** images directly into a block.
- **Click** an image in the editor to open the **ImageLightbox** (full-screen viewer with zoom, pan and keyboard navigation).
- **Any inline image folds** to a labelled chip, and stays folded across surfaces and reloads (#4711).
- **Drag the corner handle** of an image to resize it in the editor, or, with the handle focused, use the arrow keys; `Home` or a double-click on the handle restores the natural size.
  The width is stored as Obsidian's alt suffix, `![alt|300](url)`, so it syncs and images from an imported vault render at their size (#4712).
- **Select** an image in the text (click it, or arrow onto it), in blocks and in page mode, for its bubble: *Edit alt text* writes the alt into the image's Markdown, keeping its `|width` (`![alt|300](src)`, as typed in *Edit as Markdown*), *Open image … in full screen* opens it in the ImageLightbox (not offered for a web image the external-image setting withholds), and *Remove image* deletes it.
- **PDF attachments** open in the **PdfViewerDialog**, whose *Highlight* and *Comment* annotate the PDF and *Save* stores the annotated copy in its place: the block's links to the PDF move to the copy, and the original is deleted once they have.
  A link to it copied into another block still names the original.
- **A PDF highlight or comment becomes a block** (#1452, #6629).
  *Save* adds a child of the block that owns the PDF for each new highlight and each new pinned comment: its text is the highlighted passage or the comment, and its source chip (`report.pdf · p. 12`) opens the reader on that page.
  It is a normal block, so search finds it and it can be tagged, linked or made a task; deleting it leaves the PDF alone, and Undo right after the save takes it back.
  Each later *Save* moves every such block, in whatever page or space it now is, to the newer copy before the original is deleted.
- **A link to an attachment** in a block's text, `[label](attachment:<id>)` as an import writes a linked file or an embedded one that is not an image, shows with a paperclip; clicking it (Ctrl/Cmd+Click while editing) downloads the file.
- **Audio attachments** play inline.
  `/voice` records a voice note from the microphone and attaches it to the block; recording stops on its own just before the 50 MB attachment limit.
  It records through `MediaRecorder` where that records WebM or MP4, and elsewhere, as on WebKitGTK, as Ogg Opus from an `AudioWorklet`, WebCodecs `AudioEncoder` and an in-repo Ogg writer.
  `/voice` is not offered where neither works (#5364, #5730).
- **`/meeting`** opens the *New meeting* dialog: a title (*Meeting* when blank), a date (the journal day the block is on, else today), a template of the space, and the recording's audio, transcript and summary, each optional, the summary written as page content or attached as a `.summary.md`.
  It makes the page `<title> <YYYY-MM-DD>`, tagged `#meeting` with the `meeting_date` property, puts the files on its recording block and links the page at the end of the block the command ran in, in one transaction, so the toast's Undo takes the whole meeting back.
  It is not offered in page mode.
  *New meeting* in the command palette opens the same dialog, dated today, and links the meeting from that day's journal.
  The dialog opens on the template the last meeting in the space was made from on this device (#5364).
  A template's block reading `<% recording %>` becomes the meeting's recording block; `/template` leaves that block out and keeps its children.
- **A recording** is a block's audio with its `<name>.transcript.md` and `<name>.summary.md` attachments (suffixes in any case).
  The block shows the player first, then the summary open, then the transcript closed, then its other attachments (#5410).
  It draws them as one card: the app's own player (play, seek bar, time, speed, download), then the summary and the transcript, each section folding and downloading from its header.
  A block with one audio pairs any transcript and summary with it; a block with several pairs them by name (`rec.ogg` with `rec.transcript.md`); a block with no audio shows them as plain Markdown previews.
  An audio the webview cannot play shows as its file chip, so it can still be downloaded.
- **A transcript seeks its recording.**
  The transcript names a speaker where the speaker changes.
  A paragraph (paragraphs are separated by a blank line) that starts with `[h:mm:ss]` or `[mm:ss]` and a space, such as `[00:12] **Bob:** Hi.`, is a segment: hours are one or more digits, minutes and seconds two digits below 60.
  Its timestamp is a button that moves the player there, and while the transcript is open the segment under the playhead is marked.
  Any other paragraph, and any other bracket, is plain Markdown; a transcript with no timestamps reads as plain Markdown, with no seek buttons.
- Files render with type-specific icons chosen by MIME type (PDF, Word, Excel, image, generic).

Code: `src/components/attachments/`, `src/components/rendering/`

## Drafts (autosave)

Edits to the focused block save locally on every interaction — both on blur and on a debounced timer while typing.
If the app crashes or you close it mid-edit, the draft restores on next open.
Drafts that never resolved against a real block are swept periodically.

Code: `src/hooks/useDraftAutosave.ts`, `src-tauri/src/commands/drafts.rs`

## Read aloud

On macOS, Windows and Android the OS voice reads a block with its descendants, from the block menu; on a block selection it reads the selected blocks.
*Read page aloud* in the command palette reads the open page from its title.
*Read selection aloud* in the block menu reads the text selected in the block being edited.
It speaks what the block shows: links and tags by their titles, code, formulas and diagrams named, and properties skipped.
The block being spoken is highlighted.
A toast offers Stop, and closing the toast stops too; *Stop reading aloud* in the palette, navigating away or closing the page also ends it.
Voice and rate are the OS's; on macOS and Windows, with no voice installed, a toast points to the OS speech settings.
Android speaks through `TextToSpeech` (`SpeechPlugin.kt`) and hides *Read aloud* until its engine starts with an installed voice.
*Read aloud* is hidden on Linux, which has no engine (#5745).

Code: `src/lib/speech/`, `src/hooks/useReadAloud.ts`, `src-tauri/src/commands/speech.rs`

## Saving and loading

### Typing commits while you type

Typing commits to the op log on a short idle debounce, not only when you leave the block, so two devices editing the same block interleave through the `LoroText` character CRDT instead of one blur overwriting the other (#2600).
A per-block undo coalesce key keeps those commits a single `Ctrl+Z`.
A commit, on idle or on blur, from an editor that has not shown a peer's edit to the block keeps that edit unless the two changed the same text, and so does page mode's save of a block: `edit_block` takes the text the editor started from and replays its change on the current text (#6533).

Code: `src/hooks/useDebouncedContentCommit.ts`, `src-tauri/agaric-engine/src/edit_rebase.rs`

### Instant block edits

Structural block edits (create, remove, reorder, indent and dedent, move) apply instantly and confirm or roll back on the IPC result (#2849).
New blocks carry a client-generated ULID, so focus and selection never relocate to a server-assigned id.

Code: `src/lib/block-id.ts`, `src/stores/page-blocks-reducers.ts`, `src/stores/page-blocks-move.ts`

### Empty blocks tidy away

A block left blank and carrying nothing (no children, no task state or dates, no properties, tags or attachments, and unreferenced) is removed when you leave it, and never the last block of a page.
Blocks already stored that way are soft-deleted into Trash by a cursor-gated boot sweep, so they are recoverable (#4729).
Neither delete takes a slot on the undo stack: `Ctrl+Z` stays yours.

Code: `src/stores/empty-block-cleanup.ts`, `src-tauri/agaric-engine/src/empty_blocks.rs`

### Page-open prefetch

Hovering or focusing a page link, or a Pages-list row scrolling into reach, warms that page's block subtree before the click lands, hiding the load round-trip (#2850).
It is a one-shot speculative handoff with a short TTL, not a persistent cache, that `load()` consumes while running every existing guard unchanged.

Code: `src/lib/prefetch-page-subtree.ts`, `src/hooks/usePagePrefetchIntent.ts`

## Wide diagrams and math

Mermaid diagrams and display math scroll rather than shrink past legibility.
Diagrams take their colours from the theme tokens.
Both open in a zoomable full-screen viewer with *Copy source*, and diagrams also with *Download SVG* (#5638).

Code: `src/components/rendering/`

## Code blocks

Code blocks support a curated set of grammars rather than the full highlight.js bundle — the exact list lives in `src/lib/lowlight-curated.ts`.
Pick the language from the toolbar's code-block popover; the block shows its language name in the corner.

Syntax highlighting is local.
Fenced markdown imports respect the language hint.

## Mermaid diagrams

Fence a code block as `mermaid` and the editor renders the diagram inline.
Edit-on-click swaps back to the source; click outside to re-render.

## Inline references and queries

See [pickers-and-slash.md](pickers-and-slash.md) for the trigger characters and [tags-and-links.md](tags-and-links.md) for the resolution model and inline query blocks.

An inline query block is written in the search box's syntax, `{{query tag:#work state:TODO}}`, and runs every token and free text the search box runs, `OR` between filters and parentheses included ([tags-and-links.md](tags-and-links.md#inline-query-blocks)).
The block keeps the query as typed, which is also what the query builder's *Advanced* tab saves for a filter the syntax can say.
Shown as a table, its columns are picked and ordered, and the choice is kept in the block; its property and task-state cells are edited in place.

## Pitfalls to know

- **The editor focuses one block at a time.**
  Clicking a different block flushes the current one's content before unmounting; if you bind a custom UI to "the focused block", be aware that the focused block changes on click.
- **Markdown shortcuts don't trigger after the cursor moves to a non-start position.**
  `#` at the start of an empty block becomes a heading; mid-paragraph it stays literal.
- **`Ctrl+Z` inside the editor undoes typing, then the page.**
  `Ctrl+Z` outside the editor (i.e. when you've clicked away) undoes the previous page-level operation (block create / delete / move / etc.).
  On a page, a block's `Ctrl+Z` undoes its typing while the editor has any to undo; the next press saves the block and undoes the page's previous operation, and the caret stays: in the same block, showing its restored text, or, when the undo took that block away (the block Enter made), in the block above it.
  `Ctrl+Y` / `Ctrl+Shift+Z` redo the same way.
  Typing already saved while you typed is one page-level step with the block's later saves, so after `Ctrl+Z` has taken the typing back in the editor, the next press undoes that step, which leaves the text as it is and shows its toast.
  In the journal the page is the day: a block's press reaches its own day's undo, and `Ctrl+Z` outside the editor undoes the day you last worked in, never another day's.
  A sync from your other devices keeps the page's undo and redo: `Ctrl+Z` still takes back your own last change and `Ctrl+Y` redoes what you undid; an undo of a change another device has since written over puts back your text from before it.
  An agent's write, or a Markdown file read back into the page, clears them instead, and the next `Ctrl+Z` takes back that write.
  A change of a block's kind is one page-level step with the list style or task state it took off.
  Inside the editor, the undo of a change that took a list block's bullet or number off (the block made a heading, code, a quote or a callout) gives it back with the text, except to a block that has become a task since (a task shows no bullet or number, so the undo leaves it a task), and a redo takes it off again; the undo of a heading typed with `#` first gives back the `#` as text.
  Nothing else in the editor gives it back: making the block text again, with *Turn into* or a Backspace on its `#`, leaves it plain.
  A change that empties the editor's history (in block mode, a command that rewrites the block's text, such as `/h2`) or leaves the text alone (a task made a list, or a list a task) is taken back by a page-level `Ctrl+Z` only, which on a page is the next press in the block.
- **Paste of a URL only creates a link when text is selected.**
  Otherwise it inserts the URL as plain text.
  Use the LinkEditPopover for a no-text link.
- **Pasting text of more than one line pastes blocks, spliced like a text editor.**
  It reads as the *Edit as Markdown* buffer does, the format block copy writes, so a copy pastes back as it was: a `-` or `*` item is a bulleted block, a `1.` item a numbered one and a `+` item a plain one (HTML from a web page is read by its elements and pasted in that format, so a `<ul>` item is a bulleted block, an `<ol>` item a numbered one and a checkbox item a task, and a heading owns nothing): the first block joins the block at the cursor (at the start of a plain paragraph it brings its task state, list style and properties; after text, and in a heading or a quote, whose marker counts as text, it joins as the text you pasted, so the block keeps its type), the text after the cursor ends the last one (after a code block, on a block of its own), a selection is replaced, and the caret ends up just before that text.
  One undo takes back the paste and nothing typed before it, and the "Pasted N blocks" toast offers *Undo* and *Paste as text* (the lines as they are, as `Ctrl+Shift+V` pastes them).
  A single line pastes into the block at the caret with its markdown read (`**bold**`, `[text](url)`, `![alt](src)`, `$math$`, …), but a single list line (`- x`, `1. x`) pastes as its block where a block starts, and after text through the editor's own paste; a task line and a bare URL keep their own paste.
  A single line naming a page (`[[Name]]`, `[[Name|label]]` or Logseq's `[label]([[Name]])`) pastes as text of more than one line does, joined at the cursor, so the name links the page of that name, created when there is none, and so does one holding Logseq's `^^highlight^^` or LaTeX's `\(…\)` / `\[…\]`, which the paste writes as Agaric's `==highlight==` and math, or Obsidian's `![[Note]]`, an embed of the page when pasted into an empty block and a link after or before text ([import-export.md](import-export.md#import-settings--data)); inside a table or a list in a block it stays text.
  A `#name` becomes the tag once the cursor leaves the block, as a typed one does.
- **A block splits on blur only when the edit added blocks** beyond what it was loaded with.
  So a block loaded with N paragraphs stays one block when one paragraph is deleted and another added, and likewise when N paragraphs are pasted over it: the same trade, taken so that a typo fix never splits a block that was stored that way.
