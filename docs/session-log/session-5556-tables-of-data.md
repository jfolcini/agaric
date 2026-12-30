# Session 5556 — A table of data you can tidy where it stands

The first half of *Tables of data, queries, boards* in #8050: the entries about the table itself. The arrow keys in a table (V2-09, N5-21) stay open, as a change of their own.

What was decided where the issue left a choice:

- **Numbers stand at the right of their column, heading too** (V2-30, A). Looked at beside text and dates in both sizes; it holds. A list of numbers stays at the left, for it wraps as text does.
- **A row's menu has *Remove #tag* and *Delete*** (V2-24, B). With *Include nested tags* on there is only *Delete*: a page listed for `book/novel` may not have `book`.
- **The total and no sticky heading** (V2-18, A). `run_advanced_query` counts with the first page, so *Load more* has the number for free. The older `query_by_*` answers have none, and show none.
- **A click still edits a cell; `Ctrl` + click and a middle click follow it** (V2-22, A), with the handlers every link has.
- **A column hidden and shown again still goes to the end** (V2-16). Keeping its place needs a memory of hidden columns, which the issue leaves.

Traps for whoever comes next:

- A filter's chip is keyed by what it asks, so a changed filter is a new chip. The table remembers which one it was and gives it the focus.
- The value takes the focus in a filter's form only without touch, where the keyboard would cover the form.
