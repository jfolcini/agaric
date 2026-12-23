# Session 5095a — The Agenda by date, and lists that scroll with the page

#7603, its third part. The Agenda opens grouped by date and sorted by priority. The *Tasks* and *Completed* panels and the desktop's Agenda scroll with the page: a box inside it trapped the wheel and hid half the list. A finished task is struck through and muted in all three, and a row under its page's heading does not name the page again.

**Decisions and traps**

- Each device stored the old default pair on its first visit, so a stored pair of exactly *Page* and *State* reads as no choice. That is looked at once (`agaric:agenda:oldDefaultDropped`): someone who picks the pair again keeps it.
- *Sort by* did nothing in a group: each grouping sorted its tasks again by keys of its own, so a P2 stood over a P1 with the new default. The groups now keep the order they are given. The before and after pictures showed it.
- `useListScroller` finds the scroller from the list itself, the nearest `ScrollArea` around it, so one path serves the page, the side pane and the task column beside the notes. The column keeps its own scroller (`ColumnScrollArea`): it is as tall as the pane (#7590).
- A list's cursor starts on the first row, and the virtual list scrolled to it on every load. In its own box that did nothing; with the page as the scroller it pulled the day down to *Completed*. Only the keyboard on a row moves the page now.
- For the same reason the row that holds the focus is looked for in the list, not in its scroller, which both panels share.
- *View* and *Group* were 44 px on touch beside 36 px neighbours. The primitive's hit area already reaches 44 px.
- The row says with the hand cursor that a click opens it. #7616 took the lifting away where nothing can take the row.

**Edited assertions**

- `useAgendaPreferences`, `AgendaView`: the defaults. The load-more test groups by page, which it now has to choose.
- `agenda-sort`: the cases that pinned each grouping's own order are gone with it; one case holds that a group keeps the order it is given.
- `AgendaResults`, `DonePanel`: a page's name is found once, in the heading.
- `BlockListItem`: the plain-text page name is gone with its only user, *Completed*; its cursor is the hand.
- `agenda-sort-group`: it starts from the new default in place of choosing *Date*.
- `agenda-advanced`: *groups by page by default* is gone. It asked only for a heading, and `agenda-sort-group` holds the default.
- `strip-scrollbars`: the tab stop before the first row is *Move to today* now, which the default grouping shows.
- `agenda-virtualization`, `due-panel`, `phone-view-headers`, `phone-bottom-sheets`: what scrolls the list is asked of the list (`scrollerOf`). An absent class would hold for any list.

**Red first:** `just falsify <file> <old> <new> -- <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `useAgendaPreferences.ts`: looked every time; never; one half of the pair enough | gives way to the new one, once…; leaves page and date, a choice, alone… |
| `useVirtualizedGroupedRows.ts`: the guard gone; a button in a row counts; any list's row counts; any list's focused row kept | under the notes the page scrolls both lists… (e2e); leaves the page where it is…; adds nothing for a focused row in another list… |
| `ColumnScrollArea.tsx`: always its own scroller; never | under the notes the page scrolls both lists…; a long task list scrolls under its tabs… |
| `DuePanel.tsx`: the list's place in the page not taken off | under the notes the page scrolls both lists… |
| `AgendaResults.tsx`, `DonePanel.tsx`: the page named on each row | the case of each |
| `BlockListItem.tsx`: no line through | strikes the text of a DONE task through… |
| `DonePanel.tsx`: the list's place in the page not taken off | under the notes the page scrolls both lists… |
| `AgendaResults.tsx`: each grouping given the tasks unsorted | sorts within a group by what is chosen (the grouping's own case) |

**StrykerJS** on the changed lines. What survives in `useListScroller` and `useVirtualizedGroupedRows` is where a list stands and what scrolls it: jsdom lays nothing out, and the specs above hold it in a browser. The rest are log texts, the new preference's key and scope, its `parse` (a value only this app writes), and the default of a context whose one provider always sets it.

The accepted mutant of `groupByDate`'s *Overdue* key is killed now, and its waiver deleted: its reason was a pass in date order, which the user's sort replaced.

#7725 merged first, and git could not see one clash: its `DropDayBoxes` in the task panel had no place in the page to take off, and under the notes the page now scrolls that list, so a day's box lay far below its rows. The panel gives its `offset` now, which is no longer optional. Red with `offset={0}`: *under the notes a task is dropped on the rows of a day*, on the real commands.
