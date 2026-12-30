# Session 5559 — *Next week* and *next friday* are one day, and a repeat you can click and type

Asked: issue #8049, the second half of its first heading (agenda and task lists) and the first half of its second (dates, repeats, priority). Built as two parts and joined into one pull request.

## What changed in the lists and their menus

- **"Next week" is the first day of the next week**, by the *Week starts on* setting, wherever it is picked or typed: the row's menu, *Move to today*'s arrow, the date editor and `next week`. It was seven days from now, which on a Thursday is a Thursday. One function has it, `nextWeekDay`; `end of week` follows the setting now too.
- **The row's menu says which day each choice is**, has *No date* on a task with a date (it takes both dates), and on a phone the task's text stands over the choices.
- **On *All*, a repeating task that falls on the shown day stands right under that day's own tasks**, and not after every other group. The day keeps its heading when it has only projected ones. The keyboard walks them in that order: the virtualized list learned that a header row can draw rows of its own (`rowsInHeader`).
- **The *Group by* sheet of a phone** says its title once.
- The task checkbox, the priority chip, `Checkbox` and `Switch` show a hover.

## What changed in the words

- **`next friday` is the Friday of the next week**, by the *Week starts on* setting, wherever a date is typed. It was the first Friday after today, which on a Thursday is tomorrow. `fri` and `this friday` stay the coming one.
- **More words are read**: `next fri`, `in a week`, `dec 1st`, `1st dec`, `sept 3` everywhere; `tmr`, `tmrw` and `a week` in a date field; `no date` or `none` in a field that offers *Clear*.
- **`due:tomorrow`, `due:fri`, `due:next-friday` work in the search box and in queries**, a `-` for each space, read on the day the search runs. A date that cannot be read no longer shows `InvalidDateFilter:` before its reason.
- **The repeat chip is a button**: it opens the block's properties on the rule, in block mode and page mode. Where nothing can be changed it is plain text. It was an `<output>`, and an empty list a named region, so a screen reader announced both for nothing.
- **A repeat is taken in words**: *every 2 weeks*, or what the chip says in the app's language, in the properties and on a `repeat::` line. Every count of one reads as *daily*, *weekly*, *monthly*, *yearly*. A refused rule is not sent again each time the field is left.
- **A date kept as text says how to write it**, with the day its words meant when they name one.
- The *Block properties* text no longer names the state and the priority, which are not in it.

## Already gone

- Effort as a free text field (#8071), and the keyboard over the date editor on a phone (#8074).

## Left as it is

- The four task states, one key: the issue says to keep them.
- No assignee in the rows, no swipe on a row, no count in the sidebar: each costs a place or a read in every list for a few tasks.
- No `weekend` and no numbers in words (`two weeks`): the issue says to leave them out.
- After a comparison the search box takes `YYYY-MM-DD` only.

## Checks

- Each new test was red with its part of the change taken out.
- The review found three faults, now fixed: a list left open past midnight wrote yesterday from the row's menu; on *All* the projected rows stood 12 px left of the others; and with more of them than fit the window the arrow keys moved the focused one out of view.
- The review found that *Edit query* opened `due:tomorrow` in the form and saved it as that day's date. The form now leaves such a word to the text, as it does `due:today`.
- A run of every journal, menu and phone browser test before the push found one more to correct: the switch's colour was read under the pointer, where it has a hover now.
