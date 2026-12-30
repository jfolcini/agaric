# Session 5480 — a new meeting's Undo waits for what was typed in it

#8084 opens a meeting made from the palette with the caret in it, and its toast's *Undo* takes the page back. Repeating that PR's browser tests 20 times with the processor busy failed one run of 360, in "New meeting from the palette opens the meeting to write in, and Undo leaves it".

The cause was the app. *Undo* pressed while the typed line was still being saved deleted the page first; the save then found no line and an error said the text could not be saved. `undoMeeting` now saves what is being typed (`flushActiveDraft`) and waits for the answers (`writesSettled`) before it takes the meeting back. The other toasts with an *Undo* do not put the caret in what they delete, so `takeBack` itself is unchanged.

Reds:

- `just falsify src/components/attachments/MeetingDialog.tsx` on "takes the meeting back only once what was typed in it is saved": without the flush, only `undone` happens; without the wait, `undone` comes before `saved`.
- On the bridge, with each `edit_block` message held for 400 ms by `page.routeWebSocket`: 6 of 6 failed before with "Not found: block", 12 of 12 passed after. That delay is not in the spec, since the unit test pins the order.

Also run: that browser test 60 times with the processor busy, the vitest files of `src/components/attachments`, `hand-stub-ratchet.test.ts`, typecheck and oxlint.
