# Session 5133 — The app's own words for the engine's, and a Trash without empty blocks

The log of #7709, which merged without one. It is written afterwards from that PR's text and diff. #7604, its fourth part.

The texts no longer say *block*, *sync*, *hash*, *peer* or *op* where the rest of the app has a word of its own, in all five languages. Search help opens with three examples. App health opens with one sentence and the check, with the counters in a closed *Details for a bug report*. The Trash lists no empty block.

**Decisions and traps**

- An empty block has no text, children, files, properties, tags, task state, priority or dates. The condition stands twice, in `pagination::list_trash` and `count_trash_inner`, and must stay the same in both.
- *Empty Trash* and the 90-day limit still remove the hidden ones, so `list_trash` takes `include_empty` and *Empty Trash* asks with it. Every caller passes the argument, the agents' `list_trash` tool and the conformance fuzz included.
- A tag alone keeps a block in the Trash. A draft of the condition left tags out, and such a block could not be brought back.
- The toast after *Empty Trash* gives no number: the backend's count takes in the hidden blocks and would not match the dialog's.
- App health says "may not reach your other devices" beside an error too, since no alert says it.
- Two items of the issue were already so: a page's title is a heading, and no line says that a deleted page is "from" itself.

**Tests**

- `plain-words.test.ts` fails on an English text with one of the engine's words. `query_trash_leaves_out_empty_blocks.json` pins the list and the count for the mock and the backend, and a bridge spec empties a Trash with a hidden block in it.
- Edited: tests that spelled out the old words.
- Before its CI run: 81 Trash, History, mirror and canvas tests on the bridge, 918 related Rust tests, the changed Playwright specs and the related vitest tests.
- Open when it merged: `scripts/android-e2e-reminders.mjs` finds the task's checkbox by its new name, and no device had run that. The dispatched `android-launch-smoke.yml` stopped before it, in `android-e2e-safe-area.mjs`.
