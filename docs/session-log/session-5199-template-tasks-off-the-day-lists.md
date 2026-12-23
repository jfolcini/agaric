# Session 5199 — The journal's day lists leave out a template's tasks

Refs #7651. From the review of #7779, asked on #7338. The maintainer decided: hide them.

- `agenda_cache` leaves out template pages; the open tasks that Day, Week and Month list (`useOpenTasks`) did not. A template's dated TODO was listed as a real task, and Month took it off a count it was never in, so a dated line that is no task lost its dot.
- `useOpenTasks` reads the template pages (`loadTemplatePages`) and drops their tasks. That holds for undated ones too, under *All* and *No date*.
- Not done as a filter of `query_by_property`: one caller needs it, and a field there goes through every call site, the bindings and the mock. `loadTemplatePages` reads at most 100 templates of a space, as every other place that lists them does.

**Reds.** `journal-month-words.spec.ts` on the real backend: "12Pack the bagsRenew the visa" for "121Renew the visa". `useOpenTasks.test.ts`: T1, T2 for T2; also with the filter taken out and with the wrong field read.

The three test files that queue the answers of `query_by_property` (`useOpenTasks`, `useDuePanelData`, `DuePanel`) stub the template read; no assertion changed.

**Independent review.** Two findings; it reproduced both reds, and saw Month follow a page marked and unmarked as a template while it was open.

| Finding | Disposition |
|---|---|
| The feature doc said a template's tasks are in none of the journal's lists; *Completed* has the one ticked that day | the sentence is about open tasks now. The panel stays: the task was finished that day |
| A page with `template` set to something else than `true` (a front matter imported with `template: Daily`) is out of the agenda and still in the lists | stays: nothing else in the app takes such a page for a template |
