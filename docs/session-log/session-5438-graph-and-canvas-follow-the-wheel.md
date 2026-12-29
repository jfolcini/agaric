# Session 5438 — Graph and canvas follow the wheel, the finger and the keys

Issue #8028: thirteen faults of the graph and the canvas, found by using them with a wheel, a trackpad, a finger and the keyboard. All thirteen are fixed.

## Graph

- **Names.** A node, and the page named on an agenda or query row, shows the page's own name; an import's long path cut every one at the same letters.
- **Zoom.** d3-zoom takes Ctrl+wheel for a pinch and multiplies it by ten, so one notch zoomed fourfold. A wheel event now zooms by a fifth at most, on a canvas too; a pinch sends small steps and keeps them.
- **A finger pans and pinches**, also where it lands on a node, and nodes cover most of a phone's screen. The mouse still moves nodes. A click or tap on empty canvas clears the selection.
- **Window size.** The layout's centre moves with the view. A graph still as fitted is fitted again; a zoomed one keeps its zoom and its middle.

## Canvas

- A new connector is selected, not its card, so `Delete` takes the line and not the card.
- A link in a card opens in a background tab or the side pane as in a block (`useOpenLinkInNewTab`).
- The canvas takes the focus as it opens and after a pointer press on a zoom button. Its frame shows only when keys brought the focus and nothing is selected.
- The card being edited, or its caret where the card is taller than the room, stays above a tablet's keyboard.
- Cards show their task (checkbox, done style, priority, dates), read only, and *+N nested*, which opens the Blocks view there. Deleting such cards says how many nested blocks went, with an Undo.
- A row of the grid starts below the tallest card of the row before, guessed from the text, the headings, the task's marks and the nested count (`guessedHeight`): the places are written before any card is drawn. The guess is rather too tall than too short: it takes 20 letters a line, which the largest text size holds, where most text fits 24. Several lines of long German compounds at the largest size can still reach the next row.

## Traps

- `focus({ focusVisible: false })` is for good in Chromium: the frame never came back after a key. The canvas marks itself `data-just-opened` instead and drops that at the first key.
- Muted text is too faint on some card tints (Light's rose, slate and violet; One Dark Pro's six), so a done task's text is muted only on a card without a colour.
- d3 swallows the click that ends a drag until the next task, so a test that clicks straight after a pan clicks nothing.
- d3-zoom swallows the `click` a drag ends in, but not a middle button's `auxclick`: a pan that began on a link opened it.
- The canvas spends a navigation's target while it is shown, so *+N nested* pressed while a card is being edited sets the target only once the canvas goes (`leave`'s `then`), after the save.
- The canvas is at least 320 px high, so two small window heights give no second resize: a test of the keyboard has to start tall.

## Tests

Each fault had a test red before its fix, most of them Playwright tests run on a build of `main`: the graph's in `graph-view` and `graph-happy-paths`, the canvas's in `canvas-keyboard`, `canvas-touch`, `canvas-open-at-card`, `canvas-render` and `canvas-launch`. The new unit tests were each turned red with `just falsify` (the nested count's toast and its Undo, the done style, the chip's press, the row height). The fitted graph's resize is tested with 93 pages. No changed module is on the mutation list.

Every canvas and graph spec passed on the mock or, where it is listed, on the real commands; the canvas, graph, breadcrumb and catalog unit tests too. The full suites are CI's.

## Review

An independent review reproduced three faults on the real commands, all fixed here with a test red first: the pan that opened a link, *+N nested* pressed while a card is edited opening the outline at no block, and rows too low for headings, task marks and the nested count, which the first guess left out. It also found that the tablet tests passed without the formatting bar's height; at 520 px they fail without it. Its fifth note needed no change: on the mock alone, a second canvas opened from the palette does not get the focus; on the real commands it did every time.

## A print reaches an editor still opening

CI on this branch went red once in `Page: Print… waits for an embed further down` (#8061), which nothing here touches. The trace showed why: *Print…* asks everything on the page to fill in with one event, `PRINT_FILL`, and page mode's editor, a chunk of its own, opened after it. Its controls gate then waited for a scroll that a print never makes, so embeds, query results, checkboxes and chips further down were missing on paper.

`ControlsGate.watch` now asks `isPrintFilling()`, as `useEnteredViewport` already did. `useViewportObserver`, block mode's rows, had the same gap and starts out printing when it mounts during the wait. The new e2e test holds the editor's chunk back until the print waits; it and two unit tests were red on `main` (no "Weekly standup notes" on paper, no task marker, a row still off-screen).
