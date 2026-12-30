# Session 5581 — long pages, errors, large vaults, Linux and one word for one thing (#8058)

The third and last pull request of #8058. It was four, put together to leave the test machines to the older ones.

## Built

### The page and its scrolling

- **S2-04**: a row that was never drawn takes the room its text is likely to need (`estimatedLines`), not that of one line. On a page of 200 mixed blocks End arrived at the third press, on a desktop and on a phone's width; now it arrives at the first on a desktop and at the second on a phone's. The page was 5,800 px long before it had been read and is 10,500 now, of 10,400.
- **N7-07**: the header of Pages takes its short form when its own pane is under 800 px, not only in a window under 768. The sidebar stays as the reader left it.
- **A link to a heading** follows its heading while the rows above it are drawn, as the outline does: with rows sometimes taken for taller than they are, it landed under the pane's edge.
- **R2-05**: the viewport observer skips a row that is laid out as nothing. In WebKit every row is for a moment, as KaTeX's stylesheet arrives with the first formula after a start.

### What went wrong, in words, and large vaults

- **Errors**: a refused pattern in Search loses its internal prefix (N3-20); a stream of days shows the error card with *Retry* where it stood on a message over empty days (S6-14; Tasks and the agents got theirs in #8175); the crash panels no longer print the exception (S7-03); a tag that could not be taken off says "remove", not "delete" (S6-15).
- **V1-13**: Pages reads 100 rows a call, not 50. With 5,000 pages and 8 ms a call on the mock, the last page of the list stood there 3.48 to 3.60 s after the last key before (10 runs), 1.92 to 1.98 s now (10 runs, same machine, by turns). *Create page* went under the results in #8126.
- **E11-40**: a paste that takes longer than 300 ms says *Pasting…*. The number of blocks is not known before the backend has split the text.
- **S7-08**: the query builder no longer says that every block matches beside a text that is set, and the Markdown reference teaches `{{query tag:#project}}`. The heads of queries in the older form stay as they are.
- **J2-28 a**: the days of Week drop the year, unless the week crosses into the next one.

### A Linux desktop

- **R1-07, R2-02**: a time is a text field of our own on a computer (`TimeInput`), in the reminder, in a property with date and time, and where values are converted. It reads `830`, `0830`, `9:15`, `9.15`, `17h45`, `9:15p` and `21:15`, on Enter or on leaving, once. WebKit's own field starts the hour anew at the third figure, and the reminder saved each step. A phone keeps the system's field with its wheel or clock.
- **R1-17**: *Quit Agaric* in the palette on a computer, and `Ctrl+Q` on Linux. Both take the tray's way out, which waits for the saves. The key does nothing over a voice note or PDF marks that are not saved yet: nothing on the way out could keep them.
- **R1-11, R1-13**: `window-start.json` beside the vault keeps the theme's background and the window's size in the page's own pixels. The web view is painted in that colour before the page exists, and a window that comes back on a screen of another scale has the size it was left at.
- The end of the app leaves a field that is being typed in first, so a time or a property that saves on leaving is saved, and waits for the reminder's save too.

### One word for one thing, and one hover for a row

- **J1-11, N4-34**: a page's menu says *Move to Trash*, as the question after it does, and the message after that says where the page went. A page made a template is *Now a template*, and *No longer a template* after.
- **S7-09**: *Outdent* and *incoming links* everywhere, as the glossary in `docs/TRANSLATING.md` has them. *dedent* still finds the shortcut in Settings.
- **V6-25, V9-18, V1-31, J5-33**: History, Trash, Sync and Templates speak of changes and devices, not of operations and peers. A tag renamed in the list needs no message (a name that was searched for gives way to the new one, so the row stays in view), and the tip about Shift and click is not shown on a touch screen.
- **C3-20, S7-12, S4-23**: *Imported 1 block from 1 file*, and a search tip without raw backticks.
- **S1-10**: a row in Due, Done, a day’s tasks and the references has the tint of a row in Pages and Trash under the pointer, and a darker one while pressed. The tint in Due was hard to see.

## Decided

- A failed stream keeps the days it had read. The toast stays for a failed refetch, where nothing on screen changes.
- Refusals of dates and numbers keep their text: a field for one takes nothing else, so only a query or an agent can cause them.
- S7-03's other half, a refused property name, was gone since #8078: every field for one checks it while it is typed.
- **`Ctrl+Q` on Linux alone.** `⌘Q` is macOS's own, and Windows closes with `Alt+F4`. A key can be set on both.
- **The size is kept, not a least size of 900 × 600** as the issue proposed: a window made narrow on purpose would have been widened at every start.
- **Quit is not among the recent commands**: it would lead them at the next start, where `Enter` or a digit runs the first.
- **What a time field cannot read** puts the last value back. A list of what was meant would be more than the slip is worth.
- **Nothing here for the two settings of the start.** #8118 named them *View at startup* and *Space at startup* first.
- **Straight and curly marks stay as they are.** No rule says which one the English has, and each change would touch five catalogs for a difference nobody reported.
- **An agent's session is still *reverted***: the button that does it says *Revert*.

## Left

- **S2-16**, a callout's title in place of its style's name: the app itself writes a callout's first line behind its marker, so every callout of one line would turn into a bold title. Telling the two apart needs a change to the notes' format.
- **R1-12**, Page Down under the toolbar in Page mode: gone since #8082, whose caret margin leaves the line 48 px clear of the bar in Chromium with and without tabs.
- **R1-16**, `F11` for full screen: `F11` is focus mode on purpose.
- **R2-10**, a lane that runs the browser tests on WebKit: a job of its own for every pull request, for faults that a single `it` on the real binary shows as well.

## Traps

- WebKit lays rows out in full when a script asks for their size while a stylesheet is on its way, and every wait of WebDriver asks. The first test of R2-05 passed without the fix for that reason; the one that stands runs in one script that asks at the end.
- `list_pages_with_metadata` refuses more than 100 rows a call. The 200 that #8058 asks for was refused at the second call, and a unit test with a mock of its own passed; the measurement showed it.
- The rows of a call must not depend on what the reader is doing: a refetch asks again for as many calls as it has, so calls of 100 read again as 50 shorten the list under the reader. A review found it.
- On Linux tao reports no change of scale, so a scale kept beside the window-state plugin's physical size goes stale while the app runs, and the next start halves or doubles a window that was right. A review found it; the size itself in logical pixels needs no scale.
- What the plugin has restored is already held to the window's least height, so it cannot be scaled back.
- *Quit* destroys the window without closing it, so nothing hears of a close: what the next start needs has to be kept before the window hides (`tray::quit`).
- The driver kills the app at the end of its session. A test of what is kept at a close has to close the window itself.

## Verified

- After each merge of the parts the tests of all touched folders were run again: a test asked for *the* text field of a date and got the time, which is one now.
- The changed unit tests on the code before (`npx vitest run <the changed test files>` in a checkout of `main`): 31 red, each at the text, code or card it asks for.
