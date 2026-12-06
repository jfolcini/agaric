<!-- markdownlint-disable MD060 -->
# Journal & Agenda

The **Journal** is the default landing view and the only one mounted eagerly.
It is your daily writing surface and the home of the agenda.
Reach it from the sidebar's calendar icon.

The Journal renders one of five **modes**.
Daily, Weekly, and Monthly use the active date cursor to scope their content; Stream and Agenda do not, so they hide the previous/next stepper and date display while keeping the calendar picker available:

| Mode | What you see | Picker / hotkey |
| --- | --- | --- |
| **Daily** | One day's blocks plus a Due Panel and a Done Panel for that day. | Default. Click the day in the date picker. |
| **Weekly** | Monday–Sunday sections, each a mini Daily view. | Toggle in the Journal header. |
| **Monthly** | Calendar grid with coloured dots on days that have content. | Toggle in the Journal header. |
| **Stream** | One continuous column, today pinned at the top and older days loading in as you scroll down. | Toggle in the Journal header. |
| **Agenda** | Flat task list across a date range, with filters and grouping. | Toggle in the Journal header. |

The Daily view's title row works like a page's: the date, the *Blocks | Page* switch, the bookmark and the *Page actions* menu, which holds *Properties…* (the day page's properties, in a dialog; a sheet on a phone) and *Delete page*, asking first; the formatting toolbar sits beneath it.
On a touch phone the top bar shows the date, and a row of the bookmark and that menu, which also holds *Edit as page* / *Edit as blocks*, sits above the day.
The Daily view opens its day as a page opens: in page mode with Settings › Editor › *Edit pages as* set to Page, and the switch (or its menu row), or `Ctrl+E`, changes it for the day on screen (see [editor.md](editor.md#page-mode)).
In page mode the day is one document, so it has no *Add block* button: Enter adds a block, and an empty day takes typing at once, as a new day made from the journal template does on its first block.
The Weekly and Stream views edit in blocks whatever the setting says.

Per-space: every space has its own date cursor and mode.
Switching spaces restores wherever you left off.

A new day is born with the space's journal template (picked, created or opened in Settings › General › *Journal template*), whichever way it is created — the journal, Quick Capture, a date link or picker, or an agent (see [spaces.md](spaces.md)).
An existing day is never filled in after the fact.

## Navigation

| Action | Trigger |
| --- | --- |
| Previous day / week / month | `Alt+←` |
| Next day / week / month | `Alt+→` |
| Jump to today | `Alt+T` (or *Today* button in the Journal header) |
| Pick a date | Calendar icon → date picker |
| Open Agenda mode | *Agenda* tab in the Journal header (its view menu on narrow screens, whose button names the mode: *Day ▾*), or the sidebar's *Agenda* row |

The date picker shows **coloured dots** on days that already have content: one dot per source type (page / due / scheduled / property).
Hovering reveals the count.
Empty days are unmarked.

In every calendar (the date picker, a block's date picker, *Reschedule*) the month name and the year at the top are buttons.
The month name opens a grid of the twelve months, the year a list of the 50 years either side of this one, and a pick shows that month.
On a touch screen, swiping left over the days shows the next month and swiping right the previous one.

## Due Panel (Daily mode)

The Due Panel, headed *Tasks*, lists a day's open tasks (#7155).
A day with none shows no panel, not even while the tasks load.

- **Tabs**: on today's page and every later one, *All · Overdue · Today · This week · Later · No date*, each with its count, counted from that page's date; the header carries none.
  A task goes under the tab its earlier date (due or scheduled) names: *Overdue* before the page's date, *Today* on it, *This week* through the end of that week (Settings › *Week starts on*), *Later* after it, and *No date* with neither.
  *Today* also lists the day's other dated blocks (a date property) and its projected occurrences.
  *All* shows each tab's tasks under its name.
  On a phone the tabs scroll sideways.
- **A past day**: no tabs, just the open tasks dated that day.
- **One list, or by page**: each list is sorted by date, then priority.
  The panel's *Group* button (None / Page, kept per device like the Agenda's grouping) puts each page's tasks under its heading, the pages in the order of their earliest task, then that task's priority.
- **Overdue label**: a task past its due date shows *(Xd overdue)*, one past its scheduled date *(Xd ago)*, counted from the real today on every page.
  Clicking jumps to the task in its source page.
- **Task checkbox**: each task row carries the block's own checkbox, which steps the task's state as a click in the block does.
- **One task row**: the panel lists the same row the Agenda does: the checkbox, the task's text, then its priority, its due date (a flag) and scheduled date (a calendar with a clock) as chips, and its source page.
  On a narrow screen the chips sit under the text, lined up with it.

## Done Panel (Daily mode)

The Done Panel lists what you completed today, grouped by source page.
Useful for end-of-day review and for finding the page you just closed something out from.
Like the Due Panel, it shows only once it has something to list.

## Agenda mode

Flat task list across a date range with filtering, sorting, and grouping.
It is called *Agenda* in its tab, its title and the sidebar row that opens it.
The filters are chips; one *View ▾* button beside them opens *Group by* and *Sort by* (a bottom sheet on a phone).

- **Default state filter** opens with TODO and DOING only — DONE / CANCELLED are hidden until you clear the filter.
  This keeps "what's in flight" the first thing you see.
- **Default grouping**: by page.
  Tasks without a page collect into a muted "No page" group at the end.
- **Default sort**: by state (DOING → TODO → DONE → CANCELLED).
  Within a state, by date.
- **Task checkbox**: a task's row carries the block's own checkbox, which steps its state as a click in the block does (TODO → DOING → DONE → CANCELLED → no state).

### Filter dimensions

You can stack any combination of:

- **Status** (TODO / DOING / DONE / CANCELLED)
- **Priority** (P1 / P2 / P3 plus none)
- **Due date** preset (today, this week, this month, overdue, next 7 / 14 / 30 days)
- **Scheduled date** preset (same shape as due-date)
- **Completed date** preset
- **Created date** preset
- **Tag** (single or boolean expression)
- **Property** (`key:value`)

The *Clear all filters* button resets to defaults.
Sort / group preferences persist per device.

### Projected (future-occurrence) entries

For repeating tasks, Agenda mode lists the future occurrences, from today on, in a *Projected* list below the committed tasks, as the Due Panel does for its day.
Each row is dashed, carries a *"Projected"* label and shows its date; the list keeps its date order whatever the sort and grouping, has its own *Load more*, and stays out of the result count.
A row opens its task's page; it has no task actions, since it is not a block of its own.
The arrow keys reach the rows after the committed tasks.

With no due-date or scheduled-date filter, the range is the next 7 days: today and the six days after.
Otherwise it is the span of those filters from today on (an occurrence projected from the due date is judged by the due-date filter, one from the scheduled date by the scheduled-date filter).
The status and priority filters apply to the task the occurrence repeats.
Under a tag, property, completed-date or created-date filter, or an *Overdue*-only date filter, no occurrence is listed: nothing about an occurrence can answer those.
An occurrence on its task's own date is left out, since the task itself is listed.

The projection respects all three end-conditions:

- **`repeat-until`** — stop at a date.
- **`repeat-count`** — stop after N occurrences total.
- **Repeat mode**:
  - **`+`** (default) — shift from the original date by the interval (e.g. `+1w` weekly).
  - **`.+`** (dot-plus / completion-based) — every occurrence anchors to *today*, not to the previous date.
    Use when "every week starting from when I completed the last one" matters more than the calendar.
  - **`++`** (plus-plus / skip-past-today) — like default, but advances past today first so stale occurrences don't pile up after a long absence.

Projected entries deduplicate against the cached projection — the agenda you see is the same whether the cache is warm or cold.

## Date chips

A due or a scheduled date is one chip with its own glyph wherever it shows: on a block, in a task row, and in the Weekly view's day headers, where a day's count of due or scheduled entries is that date's chip.
The due date's glyph is a flag and the scheduled date's a calendar with a clock (see [properties.md](properties.md#inline-display)).

## Inline date editing

Date chips on a task row (due, scheduled), in the Agenda and the Due Panel, are clickable.
Click opens an inline date editor with a text input that accepts natural-language strings (`today`, `tomorrow`, `+3d`, `next monday`, `Apr 15`) plus a calendar widget.
Press Enter to apply, Escape to cancel.

## Repeating tasks

Repeating tasks are configured via properties (see [properties.md](properties.md) → Repeat properties).
Marking a repeating task DONE auto-rolls it to the next occurrence according to the rule; the previous occurrence stays as a completed entry in the Done Panel and the History view.

## Inline tasks in the editor

In the editor (any block can be a task), `Ctrl+Enter` or `Ctrl+L` advances the **task state cycle**: none → TODO → DOING → DONE → CANCELLED → none.
Completing a repeating task creates its next occurrence according to the repeat rule.
`Ctrl+Shift+1` / `Ctrl+Shift+2` / `Ctrl+Shift+3` set P1 / P2 / P3 directly.
Due and scheduled dates are set from the block toolbar; `Ctrl+Shift+D` inserts a plain date at the cursor.
