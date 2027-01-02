<!-- markdownlint-disable MD060 -->
# Editor

The editor is a block-based outliner.
In block mode the block you are editing is the only one in edit mode; the rest show as rendered text until you click into them.
[Page mode](#page-mode) edits the whole page as one document.

A click or tap on a block starts editing it with the caret under the pointer, also a little above or below the letters, and a double-click selects the word under it, in a heading or a formatted word too.
Opening a block moves nothing: its lines break where they did, its links keep their arrow, and its pictures and files stay below it.
The line you write on keeps some room from the toolbar and from the bottom edge.
Switching to another window saves the block and leaves it open, with the caret where it was.
From the keyboard, `Enter` or `F2` edits the block under the selection cursor, with the caret at its end; with nothing selected, `Ctrl+↓` / `Ctrl+↑` put that cursor on the first / last block.

## Surfaces around the focused block

The block being edited sits in a box that holds its whole row: a task's checkbox, the text and the chips under it.
Page mode draws no box per block.
While a block's menu is open, the block is tinted.
An empty block is a blank line; one that is all the page holds shows *Start writing, or type / for commands*.
A click on the empty part of a page or a journal day below its blocks starts a new one, or goes to the last one when that is empty.

While you edit, a formatting toolbar sits under the view header (above the keyboard on touch), one for the whole view, the journal's week and stream views included.
It holds *Format*, *Turn into*, *Internal link* and *Insert tag*; the task group (*Make this a task*, *Cycle priority*, a *Date* menu with *Insert date*, *Set due date* and *Set scheduled date*, and *Properties*); and *Undo* / *Redo*.
*More* holds the rarer inserts (*Block reference*, *Insert query*, *Emoji*, *New line*, *Attach file…*, *Insert table*) and whatever does not fit when the bar is narrow.
On touch the bar adds *Indent* and *Outdent* and keeps *New line* on the bar, since a phone's keyboard has neither Tab nor `Shift+Enter`.
On a phone the *Date* and *More* menus open as bottom sheets.
Closing a toolbar menu leaves you in the block with the caret where it was; `Escape` closes only the menu.
`Alt+F10` moves from the text into the bar, `←` / `→` move between its buttons, and `Escape` goes back to the text.
With *Tab indents blocks* off in Settings → Editor, `Shift+Tab` from the text moves into the bar too, and `Tab` back.

When you select text inside a block, a formatting bubble appears above the selection (below it only where there is no room above).
It holds the six mark toggles (Bold, Italic, Code, Strike, Highlight, Underline), *Highlight colour* and a link button, and says how many words are selected.
*Highlight colour* offers the theme's default, which has a dot, and Obsidian's six colours (red, orange, yellow, green, blue, purple): one highlights the selection in that colour, or recolours the highlight it is in.
A coloured highlight is saved as Obsidian writes it (`==🔴text==`), so it survives export, import and *Edit as Markdown*.
On touch the bubble stays hidden, so it does not fight the system's selection handles; the toolbar's *Format* carries the same marks, colours and link button.
A button that does nothing at the selection is greyed out, as every mark but *Code* is in inline code.
`Alt+F10` moves into the bubble, as `Tab` does with *Tab indents blocks* off; `←` / `→` move between its buttons, `Enter` or `Space` presses one, and `Escape` goes back to the text, still selected.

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
| Heading levels | `Ctrl+Alt+1` … `Ctrl+Alt+6`, `/h1` … `/h6`, or the toolbar's *Turn into* for the first three |
| Plain text | `Ctrl+Alt+0`, or the toolbar's *Turn into* › *Text* |
| Clear formatting | `Ctrl+\` |
| Blockquote | Toolbar, or `/quote` |
| Code block | `Ctrl+Shift+C`, the toolbar's *Turn into* › *Code*, `/code`, or three backticks and `Enter` or a space |
| Divider | `---`, `/divider`, or the toolbar's *Turn into* › *Divider*. The line's words stay; the divider goes in a block of its own below them, and writing goes on in the next block |
| Callout | `/callout` |
| Ordered / unordered list | `Ctrl+Shift+7` / `Ctrl+Shift+8`, the toolbar, or typing `1.` / `1)` / `-` and a space |
| Task | A checkbox and a space at the start of the block: `[ ]` or `[]` TODO, `[/]` DOING, `[x]` DONE, `[-]` CANCELLED |
| Footnote | `/footnote`, or `[^label]` where you want the number and a block starting `[^label]:` and a space for the note |
| Table | `/table` |

Markdown shortcuts trigger as you type (`#`, `##`, ``` ` ```, `**bold**`, `_italic_`, `***both***`, `~~strike~~`, `==highlight==`, `[text](url)`, `1.`, `1)`, `-`, `>`, `[ ]`, `[]`, `[/]`, `[x]`, `[-]`).
A sign typed over selected words in one block formats them instead of replacing them: `*` or `_` once for italic, twice for bold, three times for both, `` ` ``, `~` and `=` for code, strikethrough and highlight, and `[[` to look the words up as a page.
Over inline code, where a sign is only a sign, all but `` ` `` replace the words, as a letter does.
`Ctrl+Z` gives the words back as they were, still selected.
Misspelt words are underlined.
On Linux they are checked in the languages of your session and in the one Agaric is shown in, each once its Hunspell dictionary is installed.
Between backticks every sign stays as typed, also before the closing one, and no list of pages, tags or commands opens there.
A mark delimiter follows CommonMark's flanking rule: one with a space on its inner side stays text, so `5 * 3 = 15 and 2 * 4 = 8` is not italic, while a mid-word `un*break*able` is.
With the cursor inside a word and nothing selected, a mark's key or button formats the word and leaves the cursor where it is; at the word's edge the mark is on for what is typed next.

- **Callouts** come in five styles: tip, note, info, warning and error, each a tinted card with its icon and name.
  They are stored as `> [!TYPE] title`; Obsidian's types and GitHub's and GitLab's alerts show in the look of the nearest of the five styles under their own name (`[!faq]` is an orange *Faq*), any other type in that of a note, and the type is kept as typed.
  A `-` after the type (`> [!faq]- Why?`) shows the callout folded to its title and a `+` open, each with a toggle; folding is not saved, and the block being edited and page mode show the callout whole.
- **Task lines in a quote or callout** show their checkbox, to read only.
- **A quote in a quote** is written `> >` or, after a quoted line, `>>` as mail does.
- **Lists and tasks**: a block is a bullet, a number or a task, never two at once.
  A list item's wrapped lines start under its text, past the bullet or number.
  A typed `-` or `1.` makes the item on its space, and `Ctrl+Z` right after gives the sign back as text.
  Making a block a task takes its bullet or number off, and making a task bulleted or numbered takes its task state off; one page-level `Ctrl+Z` takes back the change with the kind it took off.
  A task marker typed at the start (with or without a `-` before it) disappears and sets the state; `Ctrl+Enter` and the toolbar cycle it from there, and `TODO` typed as a word stays a word.
  A click on the checkbox marks the task DONE, and opens a DONE or CANCELLED one again.
  Right-click it, hold it on touch, or press `Shift+F10` or the Menu key on it to pick any of the four states.
  The checkbox works the same wherever a task is listed: the *Tasks* and *Completed* panels, the week, the Agenda, a tag's page, *Incoming links*, query results and board cards.
  There a toast names the task and its new state, and its *Undo* puts the state back and takes away the next occurrence of a repeating task; so does `Ctrl+Z`, there or in any other list or table, as long as it is your newest change.
- **Footnotes**: `[^label]` converts on its `]` (one `Ctrl+Z` gives the text back), and a block starting `[^label]:` and a space defines it.
  A reference shows as a superscript number in the order the page first references it, and clicking it focuses its definition, whose own number leads back to the block that refers to it first; a reference nothing defines is muted and underlined with dots.
  Clicking that one says that no block defines it.
  `/footnote` puts the next free number at the cursor and takes you to its note, a new block at the end of the page, or of the block you are zoomed into.
  In block mode a reference typed into the block being edited shows its label until you leave the block.
- **Tables**: `/table` opens a size grid at the caret (arrows resize it, Enter inserts); on touch it puts in three rows and three columns at once.
  A column is never narrower than its longest word; a table wider than the column scrolls sideways in its own box and fades out on the side where it goes on.
  On a phone one of three columns or more keeps them wide enough to read a sentence in, and scrolls.
  `↑` in its first row and `↓` in its last leave it, from any column.
  In page mode `Shift+↓` and `Shift+↑` from the text beside it select it whole.
  A cell holds one line of text only, so `Enter` and `Shift+Enter` go to the cell below, and in the last row to a new one.
  Cells copied from a spreadsheet or a web page and pasted in a cell fill the table from there, adding the rows and columns they need.
  Cells copied reach a plain text field with a tab between two and a line for each row.
  With the cursor in a table, the handles beside its row and above its column open its operations: insert before or after, move, sort the rows by that column, align the column left, center or right, and delete; dragging a handle moves the row or column (`Escape` drops nothing), and `Alt+Shift` with an arrow does from the keyboard ([keyboard.md](keyboard.md#editor--block-operations)).
  *Insert row above* is off in the header row, which stays the first.
  *Add row* and *Add column* add one at the end, and the toolbar's *Table* menu lists the same operations; a phone has no handles, only that menu.
  The header row stays first; a sort compares numbers and ISO dates by value when the whole column holds them, and one `Ctrl+Z` takes back a sort or a move.

## Markdown syntax around the cursor

Settings › Editor › *Show Markdown syntax around the cursor* (on by default, per device) shows the syntax of the formatting the caret is in or touches, in blocks and in page mode, as Obsidian's Live Preview does: the markers of bold, italic, code, strikethrough and highlight, a heading's `#` run, and an external link's `[` and `](url)`.
The syntax is drawn for you to read and is never in the text, the clipboard or the saved block.
Underline and a bare URL show none.
Nothing shows during a range selection, so the selected text holds still, or while the editor does not have focus.

- **A page, tag or block-ref chip** is outlined when the arrow keys select it, and the next letter replaces it.
  It shows its `[[ ]]`, `#` or `(( ))` beside it while the caret touches it; the chip stays one unit, which Backspace and Delete take whole.
- **A quote, callout, code block, math and footnote reference** show their syntax the same way, to read only: a quote line's `>`, a callout's `> [!NOTE]`, a code block's opening fence and language, small in its corner, math's `$` or `$$`.
- **A marker is one unit.**
  Backspace right after it, or Delete right before it, removes that formatting (or lowers the heading a level) in one undo step, and the arrows cross it in one press: left of a closing marker you type formatted, right of it plain.
- A link's URL is edited in the link popover (`Ctrl+K`), not in its `](url)`.

## External links

- **Add a link**: select text and press `Ctrl+K` (or the bubble's link button), then enter the URL.
- **Paste a URL** to make it a link: over selected text the text becomes its label, otherwise the URL is its own label.
  Two URLs, or a URL with words after it, paste as the text they are, each URL a link.
  A URL you type becomes a link too, without the punctuation after it, once the caret leaves it.
  Correct a link that reads as its own address and it opens the corrected one.
- **Edit or remove a link**: with the caret in it, `Ctrl+K` opens the link popover, which also has *Remove*; on touch, tapping into the link shows the bubble with its link button.
- **Open a link**: click it; in the block you are writing in, and in page mode, `Ctrl+click`, since a click there places the caret. Or the block menu's *Open link*, beside *Copy URL*, when you right-click a link or hold it on touch.
- **Hover preview** (desktop): resting the pointer on a link, or focusing it, shows the site's title and icon, fetched once and kept on this device.
  Turning off *Fetch link previews on hover* in Settings → Editor stops that fetch, which tells the site you have the link; cached previews still show.
- **A link to a heading on the page** (`[label](#heading-slug)`) scrolls to that heading instead of leaving the app.

### Issue and pull-request status

A link to a GitHub issue or pull request, or to a GitLab issue or merge request, shows that item's state where its ↗ arrow sits, in blocks, in page mode and on canvas cards.
Its hover preview names the state too, and a screen reader hears it after the link's text.
GitHub links are `github.com/<owner>/<repo>/issues/<n>` and `/pull/<n>`; GitLab links are `/-/issues/<n>`, `/-/work_items/<n>` and `/-/merge_requests/<n>` on a server you added.
Each state has its own icon and colour:

- **Issues**: *Open issue*, *Issue in progress* (a GitHub issue whose project *Status* is In progress), *Issue closed as completed*, *Issue closed as not planned*, *Issue closed as duplicate*, and *Closed issue* for any other close; a GitLab issue is open or closed.
- **Pull and merge requests**: *Draft pull request*, *Open pull request*, *Merged pull request*, *Closed pull request*.

It needs the link's host in [Settings › GitHub & GitLab](settings.md); until a host is added there, nothing is contacted.
States refresh periodically, and offline a link keeps its last known state.

## Block operations

The keys for moving, indenting, folding, task state, priority, dates and the property drawer are in [keyboard.md](keyboard.md#editor--block-operations); this table covers what goes beyond a key.

| Action | Trigger |
| --- | --- |
| Split block | `Enter`. The text after the caret becomes a new block; a task marker, `key:: value` line or `#name` in it becomes its task state, property or tag when you leave it. Selected text is deleted first. At the start of a block, `Enter` puts an empty block above it and leaves the block, its dates and its task state as they are |
| Leave the block | `Escape` keeps what you typed and selects the block, so the block-selection keys act on it; a second `Escape` clears the selection. An empty block is not selected: leaving tidies it away |
| Continue a list | `Enter` on a bulleted or numbered block makes the next block the same style, and on a task an unchecked task; `Enter` on an *empty* one leaves the list instead, and on any other empty indented block moves it out a level |
| Line break inside a block | `Shift+Enter`, or the toolbar's *New line*. A blank line separates blocks |
| Merge into previous | `Backspace` at the start of a block. On a bulleted or numbered block the first `Backspace` clears the list style, on a task its checkbox alone, and the second merges. Under an empty line, just made or there before, it takes that line away, and the block keeps its dates, properties, links and sub-blocks; a heading or a quote with no text is an empty line too, but a block with nothing of its own becomes that heading or quote, and an empty task's checkbox goes to a block of text that has none. An empty line that has a date, a priority, a property, a tag, a file or a link to it stays: the block's text goes into it, or, where the block has one of these too, both stay and the cursor goes to the empty line. *In* an empty line it takes that line away, whatever it has, but of two empty lines one with a date or a priority stays (an empty task that has one loses its checkbox first), and in page mode one with anything else of its own too. One `Ctrl+Z` takes back a split or a merge; a checkbox taken off in page mode comes back with the page's undo, after `Escape` |
| Merge the next block in | `Delete` at the end of a block; a task below loses its checkbox first. On an empty block it removes that block and leaves the next as it is, unless the empty one has a date or the like: then the two are treated as by `Backspace`. In blocks, a divider, code, a table and a folded block are never merged in. A folded block that takes in one with sub-blocks, or a heading with its section, unfolds |
| Indent / outdent on touch | The toolbar's *Indent* and *Outdent*, or a swipe (below) |
| Select several blocks | Drag the mouse from beside their text, or from just above the first or below the last (`Escape` ends the drag), `Shift+Click` a range (from the block you are writing in, if you are), `Ctrl+Click` one at a time, `Ctrl+A` for the text of the block you are in and again for all on the page; on a link or block reference, `Shift+Click` opens its page in the [side pane](moving-around.md#side-pane) instead. On touch, *Select* in the block menu starts a selection; every block then shows its checkbox, and a tap ticks it |
| Change the selected blocks | The bar that shows at the foot of the page with two or more selected (on a phone from one) has *State* (with *No state*), *Priority*, *Date* (the due date, or the scheduled one if that is all a block has; *Clear* takes both), *Tag*, *Move to page…* and *Delete*, after how many blocks and words are selected. *Delete* asks first and counts the blocks inside the selected ones too. The block menu's rows and [its keys](keyboard.md#page-level-works-inside-or-outside-the-editor) act on all the selected blocks too, *Turn into* included. In the journal's Week and Stream a range goes on from one day into the next, and on a tag's page into the notes listed under it; one bar acts on them all. The selection stays for the next change until `Escape`, Android's Back, the bar's ✕ or a click beside the blocks; the menu of a block outside it, but by a hold, ends it too |
| Block menu | Click the grip beside a block, right-click the block, or press the menu key / `Shift+F10` on a selected one; on touch, hold it and let go (in the text you are writing, a hold selects a word) |
| Insert an emoji | *Insert emoji…* in the block menu: where you right-clicked, at the cursor in the block you are typing in, else at the block's end. The block is then open for typing. `:` and two letters, `/emoji` and the toolbar insert one too |
| Copy, cut and paste blocks | `Ctrl+C`, `Ctrl+X` and `Ctrl+V`, or the block menu's *Cut*, *Copy* and *Paste*; for a selection also the bar's *Copy* and *Cut*. See [Copying blocks](#copying-blocks) |
| Link to a block | The block menu's *Copy link*: a block reference where you paste it in Agaric, an `agaric://` link elsewhere. On a page link the menu has *Copy page link*, which copies the `[[link]]`, and this row is *Copy block link* |
| Copy in another form | The block menu's *Copy as*: *Block reference* (`((ref))`), *Page reference* (its page's `[[link]]`), *This block only*, *Plain text* or *Markdown* |
| Share a block's text (Android) | *Share…* in the block menu: Android's list of apps opens with the block and what is under it, or the selected blocks, as plain text |
| Move to another page | *Move to page…* in the block menu, the selection's bar or `/move`; in page mode, the block menu on the cursor's block or a selection, or `/move`. Pick a page of the space (recent ones first, or search titles and aliases), or *Create page* for a name no page has. The blocks go to its end with everything under them, and every link to them still works. The caret goes on in the block after them, or the one before. *Leave a link here* puts one line linking the page in their place. The toast offers *Open page* and *Undo*; until you leave the page, one `Ctrl+Z` (in page mode, after `Escape`) brings the blocks back and takes the link away. A page made on the way stays |
| Turn a line into a page | *Turn into* › *Page* in the block menu, on one block, in page mode too. The page takes the line as its title and the blocks under it as its text, a folded heading's section too, and a link to the page stands in the line's place. A link, a picture or bold in the line goes to the page as its first block, since a title holds plain words; an attached picture's file stays with the line. A line without words of its own, such as an equation or only a link, makes no page. The toast offers *Open page* and *Undo*, which brings all of it back and leaves the page empty |
| Delete block | The block menu's *Delete* or the selection's bar's, a swipe on touch, or `Backspace` on an empty block. The toast names it and offers *Undo*, until the block is back |
| Swipes (touch) | Swipe a block right to indent it, a short way left to outdent it; further left reveals *Delete*, and a full swipe, past more than half the row, deletes it. Any swipe on a row showing *Delete* only closes it, and so does a tap anywhere else. A finger on the text you are writing, on something that scrolls sideways (a wide table, equation or diagram) or on an image's corner handle swipes nothing |
| Drag to reorder | Drag the handle in the left gutter; on touch, hold a block until it lifts, then drag it. It stays closed where it lands, or open if you were writing in it, and what was selected stays selected |
| Zoom into a block | `Alt+.` (`⌘⇧O` on macOS) or the block menu's *Zoom in*; while zoomed, the breadcrumb goes to any ancestor and `Escape` zooms out. While you write, the caret goes to the first line inside, and back to the block when `Escape` zooms out. In a block with nothing inside there is an empty line to write on, gone again if you leave it empty. A heading whose section stands beside it, nothing indented under it, has no *Zoom in*; its count of references still zooms to it, since they are listed there |

Indenting, moving or *Turn into* leaves the caret, or the words selected, where they are.
`Tab` / `Shift+Tab` indent and outdent by default; turn off *Tab indents blocks* in Settings → Editor to keep them for focus navigation, and indent from the block menu or with a key you set for *Indent block* in Settings → Keyboard.
Due and scheduled dates are set from the toolbar's *Date* menu, or `/due` and `/schedule`; a due date also from the block menu's *Due date*, which opens into *Today*, *Tomorrow*, *Next week*, *No date* (when the block has one) and *Pick a date…*, or with a key you set for *Set due date*.

### Folding

A parent block folds with its chevron or `Ctrl+.`.
A heading with content after it folds too: its fold hides everything up to the next heading of the same or a higher level, so a folded H1 hides its H2 sections.
*Collapse all headings* and *Expand all headings*, in the page menu and the command palette, do it for the whole page, in blocks and in page mode; a list keeps its folds.
A folded heading moves, also to another page, indents, deletes and copies with its section, each undone by one `Ctrl+Z`.
Moving a block into a folded section, `Enter` at the heading's end, a search hit or a link to a block inside it unfolds it.
On a phone a parent's chevron sits at the end of its row.
A folded bulleted block shows a ring around its bullet instead of a chevron until you point at it.
A faint line runs down each nesting level from its parent's checkbox, bullet or first letter, in blocks and in page mode.

## Copying blocks

With only the caret in a block, `Ctrl+C` copies the block and everything under it, what a fold hides included, and `Ctrl+X` cuts it and leaves the caret in the block before it.
A cut of selected blocks selects the block above them, or the one below if there is none above, so `Ctrl+V` right after it lands there.
With text selected, both take the text, and so do *Cut* and *Copy* in the block menu.
In an empty block with nothing under it they do nothing, and the clipboard keeps what it had.

A drag that starts on text highlights the words it crosses, in one block or over many, and `Ctrl+C` or the system's *Copy* takes exactly those, with the nesting between them.
Within one block the block then opens with the words still selected, as after a double-click on a word or a triple-click on the text, so `Ctrl+B`, `Ctrl+X` and typing act on them.
Over several blocks `Ctrl+X`, `Delete` and `Backspace` remove the highlighted words and nothing else, in one undo step, and `Escape` or a click drops the highlight.
What you type replaces them: a letter, a word composed with an input method or a paste goes where the highlight began, in that same undo step, and the letters after it are typed as anywhere.
Where the highlight has only an embed, a query or a picture at the end the text would go to, there is no text to type in, and nothing changes; nor does a key in an open menu, a dialog or on a button. Shortcuts and other keys leave the blocks alone; in page mode every key acts on it.
What is left of the first and the last block becomes one line, with the caret where they join, and the blocks between go to the Trash.
The first block keeps its task state, dates and properties; the last one's go with it, as when you press `Backspace` at the start of a line.
What a fold hides, and what follows the highlight under a block that goes, stays and moves up.
The two ends do not join over two days of the journal, in a code block or a table, where only one is a quote, or where a file is attached to the last: each keeps what was not highlighted. `Ctrl+Z` in either day brings both back; when the other day has a newer change, that one has to be undone first. An embed, a query or a picture the highlight ends in stays whole.
A block is left out when the highlight only touches its edge: from the end of one line into the next, the next is shortened and the lines stay two, where page mode joins them.
`Ctrl+X` removes nothing when the clipboard refuses the copy, and what it cut pastes as new blocks.
The files of a block go with a highlight that takes all of it, in page mode too; a cut leaves those of a block that stays where they are.
Words highlighted in an embed are copied as they read.
A drag that starts beside the text selects whole blocks.
Either drag scrolls on near the top or bottom of the view.
On touch, *Select* in the block menu starts a selection.

A copy pastes into other apps as a nested list with its headings, checkboxes, links and formatting, and as plain text with dashes and indentation where an app shows no formatting.
Footnotes are raised numbers there, counted from 1 in what you copied, and a note starts with its own.
Pasted into Agaric it also keeps task states, priorities, dates, list styles, properties, references and attachments.
Each copy has attachments of its own, a duplicate too: removing a file from one block, or deleting a block for good, leaves the others' files alone.
An attachment removed for good before the paste is named in a message, and the text still arrives; one whose file is not on this device yet shows once it is.
Inside a list or a table in a block, and in *Edit as Markdown*, a paste brings the text alone.

## Drag and drop

Drag a block by its handle in the left gutter; on touch, hold the block until it lifts, then drag (let go without moving to open its menu instead).
A block dropped by touch opens for writing only if you were writing in it.
The drop indicator shows the nesting depth: moving sideways while dragging makes the block a sibling, a child, or moves it to an outer level.
The view scrolls when you drag near its top or bottom.
You cannot drop a block into its own subtree.

## Edit as Markdown

Page kebab → *Edit as Markdown*, or the *Edit as Markdown* link in page mode's footer, swaps the page's blocks for a plain-text editor holding the page as Markdown: front matter for the page's properties, aliases and tags, then each block as a paragraph, list item, task or heading, children indented under their parent and property lines under their block.
A task writes its priority, dates and repeat rule as Obsidian Tasks signifiers at the end of its line (`- [ ] text ⏫ 🔁 every week 📅 2026-10-05`), as the export does.
Every line shows its Markdown exactly as typed, with no formatting applied.
The title and attachments are not in it.
It opens at the block you were at, the one with the caret or else the one at the top of the view, and closing it goes back to the block; *Save* and *Cancel* stay at the bottom of the view, and on touch in the toolbar.

- **Each line keeps its block**: moving a block's lines (cut and paste, or drag) moves the block, deleting them deletes it, and joining two blocks keeps the first.
  A copy pasted, and lines pasted from elsewhere, are new blocks; a web page's text comes in as Markdown.
  Lines copied out of the buffer paste into a page as the same text from a file does, as blocks, and into other apps as plain text.
- **Keys** work as in the block editor, on the blocks the lines hold: `Enter` starts a sibling block, `Shift+Enter` breaks the line, `Tab` / `Shift+Tab` indent and outdent a block with its children, and every block keeps its id; one `Ctrl+Z` undoes each.
  The full list is in [keyboard.md](keyboard.md#edit-as-markdown).
- **Pickers write Markdown**: `[[` writes `[[Title]]`, `#` writes `#name`, and `((` writes `((ID))`; *Create* writes the name as typed, and the save creates the page or tag.
- **The toolbar** is the block editor's, writing Markdown at the cursor: marks wrap the selection, *Turn into* rewrites the block's markers, the pickers write their links, and priority and dates write a property line, or on a task its Obsidian Tasks signifiers.
  *Block actions* opens the block menu for the block at the cursor.
  Tables, properties, history, zoom and collapse are not offered: in the buffer they are plain text.
  On a phone the toolbar sits above the keyboard and carries *Cancel* and *Save*.
- **The buffer reads by lines.**
  A blank line separates blocks; lines with none between them stay one block.
  `-` / `*` make a bulleted block, `1.` / `1)` a numbered one, `- [ ]` a task (its Obsidian Tasks fields become its dates, priority and repeat rule), and `+` a plain block nested under another.
  A heading owns nothing: a block's children are what is indented under it.
  A line that would read as something else is saved with a leading `\`.
  A paste and a Markdown file import read text the same way ([import-export.md](import-export.md#import-settings--data)).
- **Property lines** (`key:: value`) read as import reads them; `key::` with no value deletes that property, and a value its definition refuses stops the save.
  A value holding a line break is shown as a quoted string (`note:: "two\nlines"`).
- **Page properties, aliases and tags** are the front matter at the top (`---`, `aliases: [a, b]`, `tags: [a, b]`, `key: value`, `---`), the form Obsidian and the export use; Logseq's `key:: value` lines above the first block are read too.
  Save writes what changed, so a key you delete is deleted; keys the property table hides are not shown and are kept.
- **A refused save names the line** (`line N: …`) and selects it; the reason stays in view at the foot of the window, above the toolbar on a phone.
- **Syntax from other tools** (Logseq highlights, LaTeX delimiters, Obsidian embeds) in a block you change is converted as import converts it; blocks you leave alone keep their text.
- **Links**: `[[Page]]` and `#tag` resolve in the page's space by title ignoring case, then by alias, else the save creates them.
  `[[Page|label]]` links `Page`, shows `label`, and follows a rename.
  `[[Page#Heading]]` and `[[Page#^id]]` link that block of `Page`, or `Page` itself when no block matches; a page titled `Page#Heading` takes precedence, but is never created.
- **Ids that stay ids** (a `((ID))` block reference, or a link whose title would not read back as the same page) show their target's title while the cursor touches them, and edit as one unit: the arrows step over them and Backspace removes one whole.
  Save warns of any that point to nothing.
- **Save** (`Ctrl+S`) writes the whole buffer as one change, so one page-level `Ctrl+Z` undoes it.
  Saving an empty buffer asks first, since it deletes every block.
  **Cancel** (or `Escape`) closes the buffer, asking first when it changed.
- **Page** (`Ctrl+E`) switches to page mode, saving a changed buffer first as Save does; if that save asks or fails, the buffer stays open.
  On a page over page mode's block limit, *Page* is disabled and says why.
- **Edit, Preview and Changes** above the buffer switch what shows: *Preview* renders the buffer as the page would show it, and *Changes* is its line diff against the page as loaded.
  *Save* counts the changes, on a phone's toolbar without the number, and is off while there are none.
- **A save leaves a report** with *Undo*, which reverts the whole save while it is still the page's latest change.
  A save that deleted blocks, created pages or tags (listed, so a typo in a `[[Name]]` shows), or saved something differently than written keeps its report until you dismiss it.
- **If the page changed elsewhere** (another device, an agent, another tab) since you opened the buffer, Save lists what changed there instead of saving.
  *Merge* folds those changes into yours and saves; where both sides changed a block, both versions are kept, and each such case shows a warning.
  A property both sides changed takes your value, and one that a side deleted and the other changed stays as the page has it; the warning gives the value lost.
  *Reload* swaps your text for the page as it is now, *Keep editing* leaves your text so you can copy it out, and *Overwrite* saves your text over those changes, reverting edits made there and deleting blocks added there.
- **Unsaved text is kept** on this device as a draft and restored the next time you open *Edit as Markdown* on that page, until you save or discard it.
  A draft from an older app version is shown read-only above the buffer with *Copy earlier edits*.

## Page mode

Settings › Editor › *Edit pages as* picks how pages open on this device: **Blocks** (the default, one block at a time) or **Page**, the whole page as one document you move through freely.
The page header's *Blocks | Page* switch, or `Ctrl+E` / `Ctrl+Shift+M`, changes it for the page on screen; on a phone it is *Edit as page* / *Edit as blocks* in the header's *Page actions* menu.
Switching moves no text: every line stands at the same place in both.
The journal's Daily view has the same switch; the Weekly and Stream views always show blocks.

While you edit, the footer's *Supports Markdown* and *Type / for commands* each open a reference sheet you can filter, and *Edit as Markdown* opens the [Markdown buffer](#edit-as-markdown) (not on a journal day).

- **Blocks stay blocks.**
  Each paragraph is a block at its depth and keeps its id, so references, history and sync follow it.
  Enter splits, Backspace and Delete join, `Tab` / `Shift+Tab` indent and outdent with children, and `Ctrl+Alt+1`–`6` make headings, all as in block mode.
  Enter at the end of a block whose sub-lines show starts the first of them.
  In a quote or callout, Enter on an empty last line starts a block after it, and so does a third Enter at the end of a code block.
  Backspace at the start of a quote or a code block makes it plain text first; the next one joins it.
  With only the caret in a block, `Ctrl+C` and `Ctrl+X` take the block as in block mode, and `Ctrl+A` selects the whole page at once.
  Cut and paste moves blocks, and a paste lands as in block mode ([Pitfalls](#pitfalls-to-know)); `Ctrl+Shift+V` pastes the lines as they are, in the block the cursor is in.
- **Dividers, equations, images and tables take part in the text.**
  Backspace under a divider or equation, or Delete above it, selects it, with a ring; the next one deletes it. At a table they go into its nearest cell.
  With a divider or image selected, Enter or a letter starts a line under it; Enter on an equation opens its LaTeX, but starts a line under a display equation just typed or whose LaTeX you have just closed.
  When a table, divider, equation or code block ends the page, `↓` from its last line, or a click under it, starts a new line; in blocks `↓` does too.
- **A click beside the text goes to the nearest line**, left of it or in the gap between two blocks, and a drag from there selects.
  Three clicks select the line's text alone.
- **It saves as you type**, and when you leave the editor or the page, export, or hide or close the app.
  A failed save shows a notice and keeps the page in page mode until a save succeeds; [the text is kept](#text-that-could-not-be-saved).
- **Switching keeps your place** (cursor and scroll), and holds for that page or day until the app closes or *Edit pages as* is changed; set back, it brings the page's own mode back too.
  `Escape` leaves the text with the page frame focused, and `Tab` returns to the cursor.
- **Undo**: `Ctrl+Z` in the text undoes typing, and `Ctrl+Y` or `Ctrl+Shift+Z` brings it back, however many times you pressed; outside it (after `Escape`) it undoes the page's saves, one block's text edits as one step and each structural change as its own.
- **Everything block mode shows is here**: task checkboxes, priority and date chips, attached tags, property chips (on the block you point at or edit; on touch, on every block), list markers, attachments, reference counts, query results and embeds.
  Clicking them, and their keys (`Ctrl+Enter`, `Ctrl+Shift+1`–`3`, on macOS `⌘⌥⇧1`–`3`, `Ctrl+Shift+P`, `Ctrl+Shift+D`), work as in block mode; with several blocks selected, `Ctrl+Enter` makes them all tasks, or none once all are, and the priority keys and `Ctrl+Shift+J` (duplicate) act on them all, as do the toolbar's task, priority and due and scheduled date buttons. A task or a priority is set only on what shows, not on what a collapsed block hides, and after `Ctrl+A` none of these keys does anything.
  A query or embed shows its text while the cursor is in it, and a click on a query's header puts it there; an embed cannot be unlocked in place.
  A reference count switches to block mode, zoomed on the block.
  Changes to these from other devices show when the page reloads, and the text's own `Ctrl+Z` does not undo them.
- **Typed markers become metadata**: a `[ ]`, `[]` or `[x]` task marker, `-`, `*`, `+`, `1.` or `1)` and a space at a block's start become its checkbox or list style at once, as in block mode, and `Ctrl+Z` gives the marker back as text; a `key:: value` line and a `#tag` do when you leave the block.
- **The toolbar, bubble menus, slash menu and `::` / `{{` pickers are block mode's**, acting on the cursor's block; *Turn into*, the task button and the priority button act on every block the selection touches, and one undo takes *Turn into* back for all of them.
  `/duplicate`, `/template` and `/meeting` are not offered.
- **Grip and chevron**: pointing at a block shows its grip and fold chevron; on touch the chevron always shows.
  Drag the grip to move the block and its children, or every selected block when it is one of several, which stay selected; click it, right-click the block, or press the menu key / `Shift+F10` for the block menu (no *Zoom in* or *Select*).
  *Insert emoji…* puts one where you right-clicked, or at the cursor from the keyboard.
  Right-clicking text selected inside one block keeps the system's Copy / Paste menu; right-clicking a selection across blocks opens the menu for all of them, except *Turn into*, which converts the block you clicked.
  Collapsing is shared with block mode.
- **On touch** the toolbar sits above the keyboard and ends with *Block actions*, the block menu for the cursor's block or selection. *Indent* and *Outdent* stay on it before *Turn into* and the task button, which that menu has too.
  A hold on a link, a chip or an image opens the menu too; one on the text selects a word.
  A tap just under the text puts the cursor at its end; further down it starts a new line, as in block mode.
- **Changes from other devices** arrive block by block while the page is open; text you were typing into a block deleted elsewhere is kept as a new block, with a notice.
- **Long pages open in blocks**: *Page* is disabled on a page past the limit its tooltip names, and a page that grows past it while open goes back to blocks with a notice.

## Canvas

A page can be a canvas: a board on which each of its top-level blocks is a card, placed freely and joined to other cards by connectors.
Every card stays a block, so search, tags, links, backlinks, the agenda, history and sync see it as one.

- **Turning a page into a canvas**: the page header's *Page actions* menu has a checkable *Canvas* row, on any page but a journal day or a tag.
  Checking it lays the page's top-level blocks out in a grid, each row with room for its tallest card, as one undo step, so `Ctrl+Z` turns the page back.
  Unchecking it keeps where each card sits, so checking it again brings the layout back.
- **Viewing**: a canvas page opens as a canvas on every device.
  The header's *Canvas | Blocks | Page* switch shows its blocks as an outline for the visit, without changing the page; `Ctrl+E` goes between the canvas and the outline, and on a touch phone the *Page actions* menu has the same choices.
  The page's references show under the outline only.
  Opening a card from search, a backlink or a link selects it, with the canvas centred on it; a block nested under a card is not drawn, so the outline goes to it once switched to.
  A canvas opens with all its cards in view, or, on a phone where they would be too small to read, at the first one; come back to before the app closes, it is where you left it, with the same cards selected.
  *Open in Blocks view* in a selected card's `⋯` menu goes the other way: the outline for the visit, with that block open for editing.
- **Moving around**: the wheel, a middle-button drag, or Space and a drag pans, and `Shift` turns the wheel sideways; `Ctrl`+wheel, a step a notch, or a pinch zooms, and so do the zoom buttons, `+`, `-`, `0` (100 %) and `1` (fit).
  The 100 % button shows how far in you are.
  The keys work as soon as the canvas has opened.
  Zoomed far out, a card shows only its first line, and a task's checkbox beside it.
- **Cards**: a double-click on empty canvas, *Add card* or `N` adds a card and opens it for typing; a new card left blank is removed.
  `Enter`, `F2` or a double-click edits a card's text, with formatting and the `[[`, `#` and `((` pickers; `Enter` inside a card breaks the line, and `Esc` or a click outside saves it.
  The canvas follows the card, or the caret in a tall one, as you type or move the caret.
  A click or tap on a link, block reference or tag in a card follows it, whether the card is being edited or not: another page opens there, and a card of the same canvas is selected and centred.
  A middle click or `Ctrl+click` opens a link's page in a background tab and `Shift+click` in the side pane, the canvas staying, as in a block.
  A click selects a card, `Shift`- or `Ctrl`-click adds one, a drag on empty canvas selects the cards it touches, `Ctrl+A` selects them all, and `Escape` clears the selection.
  From the keyboard, `Tab` and `Shift+Tab` select the next or previous card in reading order, and `Alt+F10` or `F6` moves to the toolbar over the selection; a screen reader announces each card and each change.
  A drag or the arrow keys move the selection on a grid (`Shift` for a bigger step); a drag held at the edge moves the canvas on, and so does the wheel under it.
  A single selected card resizes from its eight handles or with `Alt+Shift` and an arrow key, and `Delete` or `Backspace` sends the selection to the Trash, with any blocks nested under the cards.
  The toolbar over the selection sets its shape (rectangle, ellipse or diamond) and colour, and its `⋯` menu (a right-click on a card, which opens it there, or `Shift+F10`) edits the card, inserts an emoji in it, connects it, lists its connections, opens the Blocks view at it, copies a link to it or deletes it.
  A selected card shows over the ones it overlaps.
  Each move, resize or restyle is one undo step, and the message of an undo names it.
  Markdown pasted into a card is lines of its text, without the signs of headings, lists and quotes; numbers, the boxes of tasks, fenced code, `$$` formulas and the dashes of a list with an amount in it (`- 20 EUR`) stay as they are.
- **Tasks on cards**: a card shows its block's checkbox, a done or cancelled one struck through, with its priority and dates under the text.
  They are there to read: tick a task or change its date in the Blocks view.
- **Connectors**: dragging one of a card's side dots onto another card joins them with a curved arrow, at most one in each direction between two cards, and selects it, so `Delete` takes it away again.
  A click on a side dot, or `Alt` and an arrow key with one card selected, adds a card on that side, open for typing, joined from it and with its shape, colour and size; dragging a dot onto empty canvas adds one there.
  From the keyboard, *Connect to…* in a selected card's `⋯` menu searches the page's other cards by name and joins the card to the one chosen, the connector selected; a card it already runs to is marked, and choosing it selects that connector.
  The mouse over a connector shows a hand and a thicker line; a click, or a right-click, selects it, and its toolbar sets its line, ends and colour, or deletes it.
  *Connections* in the card's `⋯` menu lists its connectors, to and from it, and selects the one chosen, so `F6` reaches its toolbar.
  A double-click on a connector, or *Label* in its toolbar, opens a field for its label: `Enter` or a click outside saves it, `Esc` cancels, and an empty label removes it.
  The label shows in a chip at the middle of the connector, two lines at most with all of it on hover, and hides when zoomed far out.
  A connector whose card is deleted disappears, and comes back if the card is restored.
- **Touch**: on a tablet a tap selects a card or a connector, a drag moves a card, resizes it from a handle or connects it from a side dot, and a drag on empty canvas pans, a flick gliding on; two fingers zoom.
  Hold a card and let go for its menu, hold empty canvas and then drag to select the cards the drag touches, and tap a card twice to edit it; it stays in sight as the keyboard comes up.
  Two taps on empty canvas add a card there, and on a connector open its label.
  *Select more* in the card's menu makes each tap on a card add it to the selection, or take it off, until none is selected.
  Android's Back ends the selection before it leaves the page.
  On a phone the canvas is for viewing: a finger pans, zooms, follows links and selects a card, whose toolbar holds *Edit in Blocks view*, the outline with that block open for editing.
- **Nested blocks**: a nested block is not drawn on the canvas.
  *+2 nested* in a card's corner says how many blocks lie under it, at any depth; a click or tap on it opens the Blocks view at that block.
  Deleting such a card says how many blocks went to the Trash with it, with an *Undo*.
- **Elsewhere**: the outline, the Markdown export and the mirror show the cards as a plain outline, without their layout.

## File attachments

- **Attach files with `/attach`**, or *Attach file…* in the toolbar's *More* menu, which on a phone also takes photos; you can pick several at once.
- **Drop or paste a file on a block** to attach it; an image also goes in at the cursor while the block is being edited.
  A drop needs no click first: the block under the pointer shows a ring and takes the file, on its text, on a query or an embed, or on its chips and files.
  Beside the text it goes to the nearest line, and below the last one to that line; the ring shows which.
  Files copied or dragged in a Linux file manager attach the same way, and so does a copied picture (a screenshot, or a web browser's *Copy image*); a page's title takes none, nor does what is listed under the page.
  A `.webm` file is taken when it holds sound alone, as a voice note does; one with a picture is a video, which is refused.
  Images, audio, text, PDF, JSON, ZIP and tar files of up to 50 MB attach; anything else is refused with a toast that says why, and a large file shows its progress.
- **An image in the text** is drawn there only, inside the column; the block's paperclip still counts it.
  The button on its corner, shown on hover and always on touch, opens it in the full-screen viewer; a very small image, or one that is a link, has no button.
- **The full-screen viewer** shows the image alone, as large as the window takes, on black, with its caption above the foot.
  The mouse wheel or two fingers zoom into what they are on, `+`, `-` and `0` zoom about the middle, and a drag or the arrow keys move a zoomed image.
  On touch, a double tap zooms in where it lands and back out, there and on a diagram, and a stroke to the side turns to the block's next or previous attached image.
  *Download* saves an attached image, and a drawing in dark lines on a clear ground gets a white one.
  `Escape`, the X or a click beside the image closes it.
- **A picture or file link moved or copied into another block** stays when the block it was first attached to is deleted for good: the block that still shows it takes the file over. A picture moved to another block of the page is drawn there alone.
- **Any inline image folds** to a labelled chip, and stays folded everywhere it shows, on this device.
- **Drag the corner handle** of an image to resize it, or, with the handle focused, use the arrow keys; `Home` or a double-click on the handle restores the natural size.
  The width is stored as Obsidian's `![alt|300](url)`, so images from an imported vault render at their size.
- **Select** an image in the text (click it, or arrow onto it) for its bubble: *Edit alt text*, *Open image … in full screen* and *Remove image*.
- **An image taken out of the text** (*Remove image*, `Backspace`, a removed highlight, undoing its paste, or an *Edit as Markdown* save without it) is deleted with its file when you leave the block, or the page in page mode, and undo brings both back.
  The file stays where another block still names the image, also one in the Trash, where the block has a size, an alignment or a caption for it, and while it is what you last copied or cut.
- **An attached image** (shown under the block, not written in its text) opens full screen on a click, and has a size bar, *Small*, *Medium*, *Large* or *Full* width (dragging its edge snaps to one), left, centre or right alignment, and a caption; all three are saved on the block.
  The bar shows inside the image, or above a narrow one, while the mouse is on either; on touch, the button with the two arrows opens and closes it.
  `Escape` gives up a drag of its edge, or a caption being typed.
  The app's shortcuts, `Ctrl+Q` too, work from the caption, and one that leaves the page saves it first.
  Alignment and caption belong to attached images: one in the text has neither.
  A block that already has a size, an alignment or a caption shows the attached copy under the text too.
  Once seen on this device, an attached image keeps its place while its file is read, and one that cannot be shown leaves its file to download.
- **A text or Markdown attachment** shows a rendered preview that folds and downloads from its header; any other file shows as a chip that downloads when clicked.
- **PDF attachments** open in the PDF reader, whose *Highlight* and *Comment* annotate the PDF and *Save* stores the annotated copy in its place: the block's links to the PDF move to the copy, and the original is deleted.
  It opens at the page where you left it on this device, and `Space` and the up and down arrows scroll it at once.
  *Highlight* marks what is selected already, or else what you select next.
  The buttons under the pages, `Ctrl+=`, `Ctrl+-` and `Ctrl+0`, `Ctrl` and the mouse wheel, or two fingers make the pages larger, smaller and as wide as the reader again.
  `Ctrl+F`, or the magnifier, finds words in the PDF, and *Download* saves it, also when the reader cannot show it.
  In a dark theme, *Dark pages* turns every PDF's pages dark on this device; marks change colour with them.
  *Save* is available as soon as there is a highlight or a comment has text.
  `Escape` first ends the tool in use, keeping the comment being typed; closing the reader with highlights or comments that are not saved asks whether to save or discard them, and until then the app's shortcuts do not leave the page.
  A link to it copied into another block still names the original; a copy of the whole block has a PDF of its own.
- **A PDF highlight or comment becomes a block**.
  *Save* adds a child of the block that owns the PDF for each new highlight and each new pinned comment: its text is the highlighted passage or the comment, and its source chip (`report.pdf · p. 12`) opens the reader on that page.
  It is a normal block, so search finds it and it can be tagged, linked or made a task; deleting it leaves the PDF alone, and Undo right after the save takes it back.
  Each later *Save* moves every such block to the newer copy.
- **A link to an attachment** in a block's text, `[label](attachment:<id>)`, as an import writes a linked file, shows with a paperclip; clicking it (`Ctrl`/`Cmd`+click while editing) downloads the file.
- **Audio attachments** play inline, one at a time, and play on when their line scrolls out of sight.
  `/voice` records a voice note from the microphone and attaches it to the block; recording stops on its own just before the 50 MB limit.
  The bar under the clock shows how loud the microphone hears you.
  Closing the recorder with its X saves the note too; only *Cancel* throws it away. The screen stays on while it records.
  The note is saved as WebM, MP4 or Ogg, whichever the platform records; `/voice` is not offered where it cannot record.
- **`/meeting`** opens the *New meeting* dialog: a title (*Meeting* when blank), a date (the journal day the block is on, else today; [typed words](journal-and-agenda.md#inline-date-editing) work), and a template of the space; *Add a recording* adds its audio, transcript and summary, each optional, the summary written as page content or attached as a `.summary.md`.
  It makes the page `<title> <YYYY-MM-DD>`, tagged `#meeting` with the `meeting_date` property, puts the files on its recording block and links the page at the end of the block the command ran in; the toast's Undo takes the whole meeting back.
  When the space has a page of that name already, the title says so and offers to open it.
  It is not offered in page mode.
  *New meeting* in the command palette opens the same dialog, dated today, links the meeting from that day's journal, and opens the meeting's page with the caret in its first empty line, or in its first line; the toast's Undo leaves the page too.
  The dialog opens on the template the last meeting in the space was made from on this device.
  A template's block reading `<% recording %>` becomes the meeting's recording block; `/template` leaves that block out and keeps its children.
  Without one, the recording block comes first on the page; a meeting made from a template gets it only when there is a recording or a summary.
- **A recording** is a block's audio with its `<name>.transcript.md` and `<name>.summary.md` attachments.
  It shows as one card: a player (seek, speed, download), the summary open and the transcript folded, each folding and downloading from its header.
  A block with several audio files pairs them by name (`rec.ogg` with `rec.transcript.md`); an audio the webview cannot play shows as its file chip, so it can still be downloaded.
- **A transcript seeks its recording.**
  A transcript paragraph starting `[mm:ss]` or `[h:mm:ss]` (e.g. `[00:12] **Bob:** Hi.`) gets a timestamp button that seeks the player, and the segment playing is marked.

## Drafts (autosave)

While you type in a block, its text is also kept locally every few seconds; if the app crashes or is closed mid-edit, that text is restored on the next start.
Closing the window, *Quit* in the tray, *Quit Agaric*, `Ctrl+Q` and, on Linux and macOS, a `SIGTERM` to the app alone wait for the saves on their way, at most ten seconds; quitting a second time does not wait.
On macOS so do `Cmd+Q`, *Quit* in the app menu and in the Dock's menu, logging out and shutting down.
A restart from inside Agaric and the installation of an update wait for them too.
On Windows, logging out, shutting down and restarting ask for those saves first and wait for them: for less than the five seconds Windows gives an app, and for less than one when the shutdown is forced.
On Linux they do where the desktop's portal says that the session is about to end.
GNOME says so before it asks whether to log out, and waits a second for the saves.
Cinnamon and MATE have the same portal code.
Plasma says only that the session is ending, from 6.9 on, and waits for nothing.
Agaric saves and does not end itself at any of these, so a log-out that is cancelled before the system ends Agaric leaves it running.
Nothing waits on a Linux desktop whose portal says neither (Xfce, an older Plasma, a bare window manager), after `systemctl poweroff`, or when an installer closes the running app on Windows: a change made in the last moment can be lost there, except for text the autosave above already keeps.
A restored draft is merged with an edit another device made to the block meanwhile, as a save is.
In a block another device made, a start that had to rebuild Agaric's state from its last save point shows the restored text before sync can read it: the next sync puts that device's text back in the block, and the start after it writes your words again, beside what the other device wrote meanwhile.
If you edit that block before the sync, or put the cursor in it between the sync and that start, the restored words are not written again, and an edit made before the sync is lost with them.

### Text that could not be saved

When a block's save fails, the text you typed stays in the block, marked *Not saved*, and a notice says so and offers *Copy my text*.
It is saved again with your next edit of that block and when you leave the page, and until then it is kept as a draft from the moment the save failed, whichever way you leave the block or the page, so the next start restores it if the app closes first.
Page mode keeps the text of a failed save the same way; a new block whose save failed has no draft, and the notice then says to copy the text when you leave the page.
A change that is not your typing (*Turn into*, replace all, a query built in its dialog, a broken link removed) is undone when its save fails.

## Read aloud

On macOS, Windows and Android the OS voice reads a block with its descendants, from the block menu's *Read aloud*; on a block selection, *Read selected blocks aloud* reads them.
*Read page aloud* in the command palette reads the open page from its title.
*Read selection aloud* in the block menu reads the text selected in the block being edited.
It speaks what the block shows: links and tags by their titles, code, formulas, diagrams, embeds and queries named, and properties skipped.
The block being spoken is highlighted, and stays in view unless you scroll away from it.
A toast offers Stop, and closing the toast stops too; *Stop reading aloud* in the palette, navigating away or closing the page also ends it.
Voice and rate are the OS's; on macOS and Windows, with no voice installed, a toast points to the OS speech settings.
On Android *Read aloud* shows once the system's text-to-speech engine has a voice installed.
*Read aloud* is hidden on Linux, which has no engine.

## Saving and loading

### Typing commits while you type

Typing is saved after a short pause, not only when you leave the block, so edits to the same block from two devices merge character by character instead of one overwriting the other; those saves undo as one `Ctrl+Z`.
An edit, a slash command or *Turn into* in a block whose remote change you have not seen yet keeps that change, unless both touched the same text.
The code block, and a quote or callout of several lines rewrite the block from its first line to its last, so they replace it.

### Instant block edits

Structural block edits (create, remove, reorder, indent and outdent, move) apply instantly and roll back if the save fails.

### A page that cannot be read

When its blocks fail to load, a page, a journal day, a canvas or the side pane says so where they would be, with *Retry*, and nothing can be added to it until they are read.
A reload that fails keeps the blocks on screen and says so in a message at the bottom, with the same *Retry*.

### Empty blocks tidy away

A block left blank and carrying nothing (no children, no task state or dates, no properties, tags or attachments, and unreferenced) is removed when you leave it, and never the last block of a page.
Blocks already stored that way go to the Trash at startup, so they are recoverable.
Neither delete takes a slot on the undo stack: `Ctrl+Z` stays yours.
A line you made in this session takes the step that made it along, so the next `Ctrl+Z` undoes the change before it.

### Page-open prefetch

Hovering or focusing a page link, or a Pages-list row scrolling into reach, loads that page ahead of the click, so it opens without waiting.

## Code, diagrams and math

Code blocks highlight the common languages.
Pick the language in the toolbar's *Turn into* › *Code*, or type it right after the opening backticks; a language not on the list can still be named, and then shows unhighlighted.
An imported fence keeps its language.
A line longer than the column wraps, `Enter` keeps the indent of the line, and `Tab` puts in two spaces ([keyboard.md](keyboard.md#editor--block-operations)).
*Copy code* is at its top right in blocks, while the pointer is over the code and always on touch; page mode has it in the bar under the code the cursor is in.

Fence a code block as `mermaid` and it shows as a diagram.
While you edit the block, moving the cursor into the diagram shows its source; *Show diagram* and *Edit source* switch between the two.
Where its source has a mistake, a message names the line, with what the diagram language says about it.

An equation shows its LaTeX to edit on a click, or on `Enter` or `F2` once the cursor has selected it.
A display equation's can have several lines: `Shift+Enter` starts one, and `Enter` or `Escape` goes back to the equation; the next `Enter` then starts a new block.
One with a mistake shows in red what could not be read, and a display equation says what is wrong under it.

Diagrams and display math scroll rather than shrink past legibility, and diagrams take their colours from the theme.
Both open in a full-screen viewer that zooms into what the pointer (`Ctrl` and the mouse wheel) or two fingers are on, with *Copy source*, and diagrams also with *Download SVG*.

## Inline references and queries

See [pickers-and-slash.md](pickers-and-slash.md) for the trigger characters and [tags-and-links.md](tags-and-links.md) for links, tags, embeds and [inline query blocks](tags-and-links.md#inline-query-blocks).

## Pitfalls to know

- **Block shortcuts work only at the start of a block.**
  `#`, `-` or `>` and a space, or a code fence, turn the block into a heading, list, quote or code at its start; typed mid-paragraph they stay text (a `#` there opens the tag picker instead).
- **`Ctrl+Z` undoes typing first, then the page.**
  In a block it takes back typing while there is any, then the page's previous operation (create, delete, move, a change of block kind with the list style or task state it took off), with the caret put where the text changed, else kept in place.
  A redo ends at the words you had: one `Ctrl+Z` too many costs none.
  A pick from a popup and a pasted line are undone alone, without the words typed before them; what you typed to call the popup is left for the next `Ctrl+Z`.
  A slash command that sets a task state, a priority, a property or the kind of block (`/todo`, `/p1`, `/effort`, `/h2`) is taken back alone too, and in the block editor the typed command does not come back.
  A line you emptied and left comes back, with its text, in one press.
- **Outside the text, `Ctrl+Z` takes back the last thing you did since this screen came up**, whichever page it was written on.
  That includes a task ticked in a list, a property changed from its chip, a side sheet, a table or on several pages, a bookmark, a replace across pages, a quick capture, *Link it*, a deleted page, a meeting, an attached file, and a picture's size or caption.
  A move to another space, a change to a property's definition or options, and what you do in Tags, Spaces, Templates, Trash, an import or a restore in History are not undone this way. `Ctrl+Z` does not take what you did before them in their place and says there is nothing to undo; where their message offers *Undo*, use that.
  With no such change it undoes the open page's last operation, or in the journal that of the day you last worked in.
  It never reaches back to what you did on an earlier screen.
  `Ctrl+Y` / `Ctrl+Shift+Z` redo, in the order you undid.
  When nothing of what an undo or redo changed is on the screen, the page scrolls to it.
  Over a dialog that covers the page, such as the PDF reader, the page behind stays as it is.
- **Undo keeps to this visit.**
  On a page it takes back what changed since the page came on screen, never older work; with nothing left it says so and offers *Open history*, where any older change can be reverted.
  The message names what was undone, as in *Undid delete: “Second idea”* or *Undid date change: “Call Ana”*, or counts the changes when one step held several, and offers *Redo*; after a redo it offers *Undo*, and after the undo of a page's delete, *Open*.
  A message that offered *Undo* for a change goes as soon as the change is undone.
  A visit ends when the page leaves the screen: another page, tab, view or space, a restart, a journal day scrolled far away.
  Editing as blocks, page, canvas or Markdown, zooming in, a dialog, or the app in the background keep it.
  Sync from your own devices keeps the undo history; an agent's write or a Markdown file read back into the page while it is open clears it, and the next `Ctrl+Z` takes back that write.
- **A paste keeps what it is**: a list, a heading, a table or a web page's structure pastes as blocks, nested as it was, and one line of text pastes into the text.
  Text is read as the *Edit as Markdown* buffer reads it (`-`/`*` bulleted, `1.` numbered, `+` plain, `- [ ]` a task), with the bullet signs of other apps (`•`, `◦`, `▪`, `‣`) as bulleted too; HTML by its elements, those of Notion, Google Docs, Word, Logseq and Obsidian included.
  Lines with no blank line between them are one block, with its line breaks; so is text indented as code is, with its indentation.
  Lines pasted into an empty task or list block are one task or list block each.
  Pictures inside a copied page or document are attached where the pasted text ends; Word gives its own only as files on the disk, which cannot be read, and a message says they were left out.
  Code copied from VS Code, a JetBrains editor or Slack pastes as one code block with its line breaks and indentation, one line of it from either editor as words, a single spreadsheet cell as its text, an emoji from Gmail or Slack as the character, and a Windows path with its backslashes.
  A line break at the end of a copied line is left out.
  A long paste shows *Pasting…* until its blocks are in.
  On Android, lines tapped in the keyboard's own clipboard paste as *Paste* in the system's menu does; the keyboard keeps only the text of what was copied before the last copy, so a web page's list from there is its lines.
- **Text, a link or a part of a web page dragged into a page** from another program or window is pasted where you let go, in the line you are writing in or any other.
  Words dragged from the line you are writing in move there, as one undo step; hold `Ctrl` (`Option` on a Mac) to copy them.
- **A middle click on Linux** pastes the text selected last, in any program, where you click, in the line you are writing in or any other.
- **Where pasted blocks go** follows the cursor: at the end of a line or inside it they go below that block, at the start of a line above it, and an empty block is replaced; the line stays as it is.
  Plain paragraphs pasted inside a line split it there.
  With blocks selected they go below the selection, and with nothing selected and no line open, at the end of the page.
  The cursor is then at the end of what was pasted, or the pasted blocks are the selection, so pasting again goes on after them.
  One `Ctrl+Z`, or the toast's *Undo*, takes a paste back and leaves the cursor in the line it was made in, and *Paste as text* (or `Ctrl+Shift+V`) pastes the lines as they are.
- **Cut and paste moves blocks**: blocks cut and pasted, on the page, on another page or in another space, are the same blocks, with their links, history, properties, dates and attachments.
  Pasting them a second time makes copies.
  Until they are pasted they are in the Trash, and after a restart of the app a paste makes copies.
- **One pasted line reads its Markdown**; a page link in Logseq's, Obsidian's or Agaric's form links (or creates) that page, and other apps' highlight and math syntax becomes Agaric's ([import-export.md](import-export.md#import-settings--data)).
- **A block stored with several paragraphs stays one block**, showing them half a line apart, unless an edit adds paragraphs to it; then the extra paragraphs become blocks of their own when you leave it.
