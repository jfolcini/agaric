# Session 5161 — A checkbox typed in a new line is kept

Found while a red CI run of #7743 was traced: Enter twice, then `[ ] `, lost the task when the backend was slow to answer. The brackets went, an error showed, and the line stayed plain. `- ` and `1. ` lost the list the same way.

The second Enter's create waits for the first one's answer, and the marker's write did not wait for either: the backend refused it, as it held no such block yet. A guard dropped the marker of the next line too, while the write of the one before was unanswered.

Both hooks now write through the page store's `optimisticWrite`, which sends after the creates shown before it and queues per block, so the guard is gone. `/todo` and the date pickers save the line's draft first, and that save already waits for the create.

#7742 merged while the last PR of #7587 was in review. Of its 28 mutants in the lane's files three lived. `agaric-sync` had no test of its own that an import marks a block tagged before its purge arrived, and the engine none that a tag or a file added while the purge waits marks the block and that a replay does not. The first now has a test, and the other two are cases of the tests that hold the same for an edit.
