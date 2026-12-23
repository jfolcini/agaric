# Session 5097 — A ticked task draws its check mark

#7606, second part. The box of a task ticked by click, by key on the checkbox or from its state menu fills while its check mark is drawn.

**Decisions.**

- The button sets a class when it ticks and drops it when the drawing ends. An animation on the *done* state itself would run for every row that scrolls into view, on *Undo* and for a change from another device.
- With *Animations* off, or the system's reduced motion, the class is never set: no animation would end to drop it.

**Not changed.** Cycling a block's state with Ctrl+Enter in the editor shows the mark at once.

**Tests.** `e2e/task-tick.spec.ts`: it is drawn once by a click, not by *Undo* or *Redo*, not on opening a page that has a done task, and not with *Animations* off.
