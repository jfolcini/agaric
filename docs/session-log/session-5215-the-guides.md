# Session 5215 — The guides

Refs #7792: seven guides in `docs/guides/` with their index, a *Guides* row in Settings › About, and a line in the README. The guide about agents came in #7801.

**The list** is the issue's. Read against "Where Agaric is the better tool" in both comparisons and their matrices: the journal, tasks, properties, the canvas, PDF highlights, spaces and sync are all there, and each has its guide. Search and replace, page mode and rename safety are strong too, but are features inside these ways of working, not a wish of their own. Nothing was swapped or dropped.

**Every step was done in the app**, on the real commands, with a mouse and keyboard at desktop size and by touch at phone size, once to learn the steps and once to follow the finished text in an empty vault. The second pass changed the text where it was wrong: *Create template* does not open the template, *Create meeting* does not open the meeting, *Save* closes the PDF reader by itself and stays off while a comment is being typed, only today shows the template in grey, *Projected* reaches seven days, and a phone keeps the link and tag buttons under *More*.

**Not walked:** the keys on macOS, a real phone, pairing and sync between two devices (the text follows `docs/features/sync.md` and the dialogs, which were opened), Quick capture from outside the app, sharing into it, and real notifications.

Faults found on the way are in session 5213.

**Reds.** `HelpTab.test.tsx`: no button *Open Guides*. `e2e/settings.spec.ts`, "tutorial" finds the guides: with the entry taken out of the settings index, no option *Guides*.

**A newcomer's review**, of six guides on the real commands: 17 findings, all in the texts, all fixed and walked again. The ones that would have stopped a reader:

- *Journal* opens on the day last looked at, not on today; the guide says to press *Today*, and names *Open on startup*.
- `/due`, `/schedule` and `/repeat` need a space before them.
- On a phone the button at the top left is *Back* on an open page; the guides send the reader to *Journal* first.
- *Projected* does not reach the next weekly repeat, and a repeat needs a date.
- A new PDF shows under its line only after the line is left.
