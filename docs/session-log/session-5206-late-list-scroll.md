# Session 5206 — A list that comes in late no longer throws the page to its top

`main` went red on the merge of #7786: in Day a held task did not lift (`drag-task-dates.spec.ts`, "in the Agenda and in Day …"). Measured with every read of the page delayed at random, where 2 of 5 runs failed; two causes, and CI's log cannot say which one it was.

- **The app.** A virtual list scrolls its scroller to its start offset when it attaches, 0 by default, and the journal's lists stand in the page's own scroller. A list that came in after the page had been scrolled threw it back to the top. `useVirtualizedGroupedRows` now starts from where the scroller is, and stays off until it knows the scroller, as `TranscriptAttachment` does. Day, its *Completed* and Agenda share it. A task held at that moment was lost too: with *Completed* let in while the finger is on *No date*, the page went from 336 to 0 and the drop changed no date, which is how the same test failed on #7790. With the fix it lands.
- **The test.** Day draws the day's own rows first and puts the other open tasks above them once they are read. The test measured the row in between. That was so before #7786, whose second read widened the gap. It waits for the tabs' counts now. A row that moves under a finger already holding it still lifts, so a person does not lose the hold.
- The same gap in two tests of Week: Monday's task came in above the notes they had measured. They wait for it.

**Reds.** `journal-panels.spec.ts` on the real backend, "a list that comes in late leaves the page where it was scrolled to": 0 for 100, also with either half of the fix taken out. The holds, with the open tasks held back: Day 6 of 6 failed, Week one of the two at 600 ms and the other at 1 s.

**After.** The Day test 60 of 60 with the random delays.
