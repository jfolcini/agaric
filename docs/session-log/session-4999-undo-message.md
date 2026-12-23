# Session 4999 — The undo message names what it took back

Second half of #7599: *Undid delete: “Second idea”* or *Undid 5 changes*, with *Redo*, for five seconds; a redo answers in the same way with *Undo*. The next press replaces the message.

**How it works.** `UndoResult` carries the `block_id` of the reverse op. `runStep` in `useUndoShortcuts.ts` reads the block's first line from the page's store after the reload, and from before the undo for a block that is gone by then or left empty.

**Traps**

- A redo's `reversed_op_type` names the undo's op, so redoing a delete said "Redid restore". The kind now comes from the op the redo wrote; a created block comes back with a `restore_block`, which reads as its create.
- Typing saves a block several times in one step. Several changes of one kind on one block count as one, so a sentence is *Undid edit: “…”* and not "Undid 14 changes".
- *Undo* on the redo's message would take a later edit if one was made meanwhile. The message goes as soon as its button would do anything else, which leaving the page is one case of. That is not enough for text typed and not saved yet: the press on the button is what saves it, and the click still lands. So the button asks again whether its step is the latest (`latestUndoEntry`), and says so when it is not.
- Each message is a toast of its own that dismisses the last one. Updating one in place kept its spot behind newer toasts, kept what a hover had left of its time, and lost the new message when the old one was on its way out.
- *Nothing left* goes as soon as there is something to undo. The UI tour showed it staying in front of a later change.
- The mock named an undone redo's op after the original change; the backend names the redo's own, a `restore_block` for a created block. `undo_of_a_redone_create.json` pins it.

**Shown red**

- Each case of `page-undo-message.test.tsx`, with `just falsify` on `useUndoShortcuts.ts` or `undo.ts`: the text read only before or only after the step, the first raw line instead of the first shown one, ops counted instead of changes, a redone create read as a restore, the last message not dismissed, a message that never goes, a first press that reloads slower than the second, a button that does not ask again.
- *the message’s Undo leaves text typed since alone* (`undo-redo-blocks.spec.ts`, bridge), with the button not asking again.
- Stryker over the changed lines of `useUndoShortcuts.ts`. What survives is another id no block has, which cannot change behaviour.
