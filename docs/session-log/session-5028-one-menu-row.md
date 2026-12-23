# Session 5028 — one menu row, in the toolbar's menus too

PR 6 of the design-system sweep (#7602): every row of every menu is `menuRowVariants`.

- It takes `tone="destructive"` and `checked`; `PopoverMenuItem` draws the check at the row's end. The red class string goes from the day's menu, the block menu, Trash and the table menu. Two of the four had no red tint on a press.
- The toolbar's menus (what does not fit on the bar, *Turn into*, the pickers for a code language and a callout, the table menu, the Markdown source bar) were ghost buttons with a class of their own and 12 px or more between icon and label. They are `PopoverMenuItem`s, 8 px apart as in every other menu, and `toolbarMenuRowClass` is gone.
- A toggle that is on ends in a check there, and *Turn into* in the Markdown source bar marks the current type with a check, as it does in the editor; both had a fill, which is what the pointer draws. The rows of *Turn into* that open a picker have the arrow the block menu has.
- The line between two groups is a `Separator`: the block menu, the space switcher, saved views, the toolbar's menu and the suggestion list drew an `<hr>` each.
- `FormattingToolbar.test.tsx` no longer mocks `Separator`; it renders in the test DOM.

Not done here: the page's ⋮ menu (its red box round *Delete*, its `<hr>`, *Redo* with two shortcuts), whose file belongs to #7609 and #7617 for now.

Shown red on the old code: two tests of `PopoverMenuItem`, one of `TurnIntoMenu`, two of the rows that hold a toggle, and one each of six menus: the Markdown source bar, the Agenda's *Group and sort*, the journal's modes, the task states, the space sheet and saved views.

The review found two menus drawing a check of their own beside a fill. Every `active` row meant the choice in force, so the five are `checked` rows and `PopoverMenuItem` has no `active`.
