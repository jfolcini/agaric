# Session 5212 — The guides

Refs #7792: seven guides in `docs/guides/` with their index, a *Guides* row in Settings › About, and a line in the README. The guide about agents is its own PR.

**The list** is the issue's. Read against "Where Agaric is the better tool" in both comparisons and their matrices: the journal, tasks, properties, the canvas, PDF highlights, spaces and sync are all there, and each has its guide. Search and replace, page mode and rename safety are strong too, but are features inside these ways of working, not a wish of their own. Nothing was swapped or dropped.

**Every step was done in the app**, on the real commands, with a mouse and keyboard at desktop size and by touch at phone size, once to learn the steps and once to follow the finished text in an empty vault. The second pass changed the text where it was wrong: *Create template* does not open the template, *Create meeting* does not open the meeting, *Save* closes the PDF reader by itself and stays off while a comment is being typed, only today shows the template in grey, *Projected* reaches seven days, and a phone keeps the link and tag buttons under *More*.

**Not walked:** the keys on macOS, a real phone, pairing and sync between two devices (the text follows `docs/features/sync.md` and the dialogs, which were opened), Quick capture from outside the app, sharing into it, and real notifications.

Faults found on the way are in session 5210.

**Reds.** `HelpTab.test.tsx`: no button *Open Guides*. `e2e/settings.spec.ts`, "tutorial" finds the guides: with the entry taken out of the settings index, no option *Guides*.
