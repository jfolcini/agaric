# Session 5026 — one chip that can be taken away

First half of PR 5 of the design-system sweep (#7602): a chip with a × is a `FilterPill`, and *Clear all* is drawn by the bar.

- `FilterPill` takes an `onClick` for its text. Its other props then go to that button, so a popover's trigger can wrap the pill. The Agenda's filters use it; they were a copy with two buttons.
- A page's tags, its aliases while they are edited, and the values of a list are `FilterPill`s too. Their × was 16 px with a mouse, and an alias's painted a 44 px box on touch; every × is 24 px now.
- `FilterBar` takes `onClearAll`. Agenda, Pages, References and Search drew their own button with their own strings, one of them an underlined link; one button and one string, *Clear all*, stay. It is the name a screen reader hears too.
- A filter keeps a control's corner; a tag or an alias keeps the corner its chip has in the text.
- The × answers the pointer: its hover was the pill's own grey.
- The properties drawer finds a list's "add" field by skipping the pills; it looked for badges.

Not done here: the priority, date and repeat chips, whose files other branches are editing; Graph's *Clear all* (#7609); and the property chips of a tag's page (#7660).

From the review: a long list value on a 360 px phone pushed its × off the screen, as it did before. The pill is never wider than its row, and the row's value side can shrink.
