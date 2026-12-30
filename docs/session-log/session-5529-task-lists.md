# Session 5529 — task lists: late tasks to another day, what a toast says, and the smaller ones

Asked: issue #8049, the first half of its first heading (agenda and task lists).

## What changed

- **Late tasks go to another day too.** An arrow beside *Move to today* offers *Tomorrow*, *Next week* and *Pick a date…*. Repeating tasks move with the rest now: one move, one Undo.
- **A ticked repeating task says when it is next.** `set_todo_state` answers with `next_date`, the first of the next occurrence's two days, which is the day the lists have it under. The rows themselves show no repeat mark: they are full, and it would cost each list one more read.
- **Undo names a date, a state and a priority.** `UndoResult` has the `property_key` now. "Undid date change" rather than the issue's "Undid the new date": the key does not say whether the date was new, moved or cleared, nor whether a state was a tick.
- **Enter and Space on *Load more*** load more, and no longer open the row the cursor is on. The four task lists use `pressesFocusedControl`, which the page lists already did, so *Move to today* needs no key handling of its own.
- **A filter without values** filters nothing, and its chip goes when its choices close.
- The priority filter says P1, P2, P3. There is no *None* in it, so the docs no longer promise one.
- `Ctrl+click`, `Shift+click` and a middle click work on the whole row, and the background tab opens on the task.
- *Home* scrolls to the heading over the first task.
- The checkbox, chips and page name of a task of several lines stand beside its first.
- Four texts: the empty agenda, the button that brings its open tasks back, the empty *Tasks* of a day, and the toolbar's task button.

## Trap

The mock logs `set_due_date`, `set_scheduled_date` and `set_priority` as ops of their own, where the backend logs a `set_property`. `payloadPropertyKey` in the mock maps them.

## Checks

- Every new test was red with its part of the change taken out. The fixtures are what holds `next_date` and `property_key` on the Rust side: 24 of them name one.
- The new and changed browser tests of the mock lane ran 20 times each with four workers on four cores: 80 of 80. Those on the real backend are in `task-rows-undo`, `undo-redo-blocks` and `agenda-filter-builder`; the new ones ran 20 times each there, 100 of 100.
- The review found that a Ctrl+click or Shift+click in a row's date popover counted as one on the row (React hands a portal's clicks to the row), and that undoing one tick of a repeating task counted five changes. Both are fixed and have a test.
