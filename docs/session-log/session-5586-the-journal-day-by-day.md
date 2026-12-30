# Session 5586 — the journal, day by day

Asked: the entries of #8048 for the journal, first half. The rule over all of them: no key typed in the journal is lost, and no day moves while somebody writes in it.

## What changed

- **Typing starts an empty day.** On a day without a page the first letter is its first word, where only `n` and Enter did something and `n` was swallowed. What is typed while the page is made goes into its line (`startTypeAhead`, now with the letter that started it), and becomes the day's last line when the user leaves before the caret is there. *Today* puts the caret in a today left blank.
- **A blank line goes when its page is left** through the sidebar too: the tree that unmounts hears of no focus change, so it cleans up itself, under the page's flush. A double click on a task starts no line on the page the first click opened.
- **The arrow keys go on into the next day** in the week's list and in Stream (`day-edges.ts`). A day not drawn yet is scrolled to and takes the caret once it is read, unless a key or a press came first: that one is for the line it was made in.
- **A line dropped on another day moves there.** The grip decides: on a task the date changes, on a line that is no task the line moves, with what is selected. One Ctrl+Z brings it back.
- **A day that could not be read says so**, with *Try again*, and no line is started in it. The days beside the one on screen are read ahead.
- Month: the keys cross into the next month, Page Up and Page Down turn it, a checkbox ticks, a right click opens the task's menu. Week: the seven heads are one Tab stop. In all of them a middle click or Ctrl+click opens a day in a background tab.
- The week has columns from 1312 px of pane, a 1366 px laptop with the sidebar folded. A written day's date is bold in Week and Stream, without the year in this year.
- A narrow bar shows the whole date: the gaps give way first, then Forward.
- The calendar's lists of months and years have arrow keys, and Escape in them goes back to the days.

## Left out, or gone before

- S5-08, the week's days that come in one by one: about 100 ms, and the fix would hold the week back behind its slowest day.
- J2-14 went with #8097, J2-29 with #8113, and the calendar part of S4-06 with #8085.

## Traps

- dnd-kit swallows every click for 50 ms after a drop, so a unit test that clicks after a drag waits that out.
- `@real-backend` specs do not run on the mock; Playwright then says "No tests found".
- The mock build holds a lock: two Playwright runs that both build cannot start together.

## Checks

- Every new unit test was red with the line it covers taken out. Four guards had none: two got a test, the other two (a key pressed on a task inside a month cell, a stopped Escape in the calendar) did nothing and are gone.
- The reviewer lost text on a new today while its page was still being read, and after a click that started an empty day; found one Ctrl+Z too early right after a drop, and *Today* taking the caret from the template's `{{cursor}}`. Every start of a day now shares one listener and one creation (`useJournalAutoCreate`), a click in Week and Stream keeps what is typed too, and each fault has a test. Typing right away was then tried on the real commands with 0, 40, 80 and 150 ms added to each, after a click with 0, 60 and 150 ms of pause, with and without a template, and on a day already written: all of it stored, and nothing on the written day. A double click on *+* lost the first letters too, as its second press ended the wait. Leaving at once can leave a blank line above the text.
- A second press below a line, soon after the first, was taken for a double click and started none; only one whose first press opened the page is ignored now.
- The journal, calendar, drag and shortcut specs on both lanes: 257 on the mock, 147 on the real commands. Each new or changed browser test 20 times with the processor busy.
- The narrow bar was measured in English, German and Portuguese at 320, 360, 412, 768 and 820 px. With a mouse, a week over two months is still cut in Portuguese at 360 and 412 px, less than before.
