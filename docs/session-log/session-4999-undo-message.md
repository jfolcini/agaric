# Session 4999 — The undo message names what it took back

Second half of #7599: *Undid delete: “Second idea”* or *Undid 5 changes*, with *Redo*, for five seconds; a redo answers in the same way with *Undo*. The next press replaces the message.

**How it works.** `UndoResult` carries the `block_id` of the reverse op. `runStep` in `useUndoShortcuts.ts` reads the block's first line from the page's store after the reload, and from before the undo for a block that is gone by then or left empty.

**Traps**

- A redo's `reversed_op_type` names the undo's op, so redoing a delete said "Redid restore". The kind now comes from the op the redo wrote; a created block comes back with a `restore_block`, which reads as its create.
- Typing saves a block several times in one step. Several changes of one kind on one block count as one, so a sentence is *Undid edit: “…”* and not "Undid 14 changes".
- *Undo* on the redo's message would take a later edit if one was made meanwhile. The message goes as soon as its button would do anything else, which leaving the page is one case of.
- Sonner removes a clicked toast by id 200 ms later, and with it a new one of the same id. A click or a dismissal moves on to the next id; presses in between keep the id, so the message changes in place.
- An update in place keeps the toast's place in the stack. With *Nothing left* still up, deleting a block and undoing it put *Undid delete* behind *Block deleted*; the UI tour showed it. *Nothing left* now goes as soon as there is something to undo.
- The mock named an undone redo's op after the original change; the backend names the redo's own, a `restore_block` for a created block. `undo_of_a_redone_create.json` pins it.

**Shown red**

- Each case of `page-undo-message.test.tsx`, with `just falsify` on `useUndoShortcuts.ts` or `undo.ts`: the text read only before or only after the step, the whole text instead of its first line, ops counted instead of changes, a redone create read as a restore, the id kept on a click or a dismissal, a first press that reloads slower than the second.
- Stryker over the changed lines of `useUndoShortcuts.ts`. What survives cannot change behaviour: ids counted down instead of up, another id no block has, and the optional read of a page that an earlier line has already returned for.
