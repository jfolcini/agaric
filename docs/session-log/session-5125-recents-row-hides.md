# Session 5125 — The row of recent pages hides while you read

Second of the three PRs of #7610, built after its PR 3 (the tab and sidebar states) and before PR 1 (the title).

The row slides under the top bar on the way down and comes back on the way up, and the text does not move. The page just left is in it, and a page opened in a background tab is once its tab is seen.

## Decisions

- **The scroller is cut off, not covered.** The issue proposed an opaque header over the scroller. The journal day's picture hangs from the header and shows under the notes, and an opaque header would hide it. The scroller's pane ends where the header does and cuts by its `overflow`. A `clip-path` did the same at first, and also cut what is `fixed` inside: the toolbar at a touch tablet's foot beside the side pane, and the template picker's backdrop.
- **A list that scrolls in itself does not move the row.** In Pages the list keeps its height, so hiding the row would only open an empty band above it. The view's own scrolling hides it there too.
- **A key counts as the reader's scroll only if it scrolls.** Enter in *Find in page* read as one, for the phone's bottom bar as well.
- **Seeing a tab because the one over it closed counts as opening its page**, like switching to it.
- **The day's tasks and the week's overdue list stand a row lower in the scroller**, whether the row shows or not, so they do not move either.
- **One value slides, `--recents-shift`, and the rest is computed from it.** With a transition on each part, a row that came with its view slid the text as well: the scroller's margin went from none to a row's height over 200 ms, and a click in that time landed on the next page's row. CI's `pages-list-controls` showed it.
- **The bars of the text stand below the row while it shows.** At the top of a page both are there, and a few pixels of scrolling took the formatting bar under the row.
- **A dragged block scrolls the page from the text's visible edge**, not from the scroller's own, which lies behind the row.
- **A tab shown because the one before it was deleted, or because it was reopened, counts as opening its page** too.

With it, after #7609 (decided by the maintainer): the number on a phone's *Filters* button counts only the filters the user set, so *Exclude journal pages* never counts on Pages and Graph.

## Verification

Each rule was broken once and seen red. In the CSS: the overlap, the room at the top, the cut and its slide in step with the header, the scroll padding, where the bars stand, the keyboard's hold, each of the two bars, `visibility`. In `useScrollPast`: the slop, the row's own height, the app's scrolls, Enter, a mouse's Back button, an inner list. In the tabs store: switching, going back, closing, deleting, reopening, each while another view shows, the top of the stack. The drag, the picker and the tablet's toolbar were red on the first version of the branch, and the row that comes with a view on the second. In the strip: the page just left. The mock lane ran whole.

`graph-restore` opens a page first now: the first page left brings the row, the graph gets a row's height less room, and it centres anew as on any resize.
