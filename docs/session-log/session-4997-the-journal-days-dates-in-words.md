# Session 4997 — the journal day's dates in words

PR 3 of #7590, the last of its four, on top of #7633.

## What changed

- A date chip says how near its day is: "9d ago", "Yesterday", "Today", "Tomorrow", a weekday, then "Dec 2". The full date is in its tooltip and its name. The "(9d overdue)" and "(9d ago)" notes are gone.
- On today's journal page a block's chip for today shows only while the block is edited, or while the keyboard is in its row. A row or a projected repeat under *Today* has none, and its calendar button changes the date it leaves out. Before, it moved the due date of a task that is scheduled today and due later.
- A short date follows the app's language: German reads "2. Dez.", where it read "Dez. 2". This holds everywhere the short date shows.
- The arrow before a page's name in a task row is gone.

## Decisions

- The chip's name opens with the words on it, then the full date, since voice control presses what it reads. A date that already holds its word ("Due Friday, …") is not said twice.
- A closed task's past date stays a date: how late it is no longer matters.
- `RestingDayContext` carries the day to a block, wherever the day's page is drawn: Day, Week and Stream. A block embedded there from another page keeps its date.
- Grouped by page, a row with no chip takes one line. Its second line held only the calendar button, hidden until pointed at.

## Traps

- A tooltip opens on focus, and a closing popover hands the focus back: the chip's tooltip then stayed over the task's title. The chip now ignores that one focus.
- A chip that shows only on focus is not there to press at rest: a spec or a user reaches it by focusing the block first.
- The mock lane does not run the specs on `REAL_BACKEND_SPECS`, and those date from the real clock. Thirteen of them read "Oct 20" off a chip that now says "64d ago"; they read its `datetime` instead, which holds on any day.
