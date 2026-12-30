# Session 5548 — the journal: Month, what a week finished, and the views' small parts

Asked: the entries of #8048 for the journal, second half.

## What changed

- **Month on a phone** used its upper half and showed a day as dots and a number. Now a tap on a day lists its first words and its tasks under the grid, at first those of the day you come from; a second tap opens the day. A finger that slides over the grid turns the month.
- **Month in a window** writes as many tasks in a cell as the row has room for, two at least, where two tasks and "16 more" stood over an empty cell. Pointing at a cut task shows all of its words, and a mouse that slips selects nothing.
- **The columns of a past week** have *Completed* under their tasks, with a count that opens onto what was finished that day.
- **A day whose only line is empty is not written on**, unless the day itself has a property or a tag, in Month, in the date picker and for *Hide empty days*: pressing + and changing one's mind marked the day for good.
- **Today** first goes to the week or month that holds today, if that is elsewhere or out of sight, and opens today from there. It had no effect in Week and Month when today was in sight.
- A dragged task that waits on ‹ or › turns the week or the month. The sheet a hold opens is headed by its task. The days' headings in Week and Stream are the dates, on one level. *Today* is a word from 640 px on with a mouse, and the date keeps its side of the bar.
- The calendar's week numbers take a whole fingertip.

## Left out, or gone before

- C2-20, a field in the journal's calendar to type a day into: *Go to…* takes a date.
- S8-22 needs a look at a real phone first.
- S5-14, the picture of the day while the app starts, is large and stays open.
- J1-04 went with #8084, W3-17 with #8088.

## Traps

- "Nothing written on it" cannot be read from the first line alone: a line without words can hold a file, a tag or a date, so the last question is the one the clean-up of blank lines asks (`carriesNothing`).
- The swipe is not on Day and Week: there a sideways slide belongs to the row under the finger.
- A held task that is let go is let go before React hears the end of the touch: `data-lifted` is gone by then, so a swipe has to be told on the way. A test that puts `data-lifted` there by hand and leaves it cannot show this; the browser test on a tablet does.
- With `PW_PORT` on a port that is not served, Playwright builds `dist` itself, also while a file is broken on purpose.

## Reds

`node scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test>`, each red at the assertion named for it: the swipe of a held task, the hold on the rows of *Completed*, a first line that is a task, the day listed at first, a property and a tag on the day itself. The swipe was red in the browser too.
