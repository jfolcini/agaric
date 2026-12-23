# Session 5175 — A checkbox typed in a new line is kept

Found while a red CI run of #7743 was traced: Enter twice, then `[ ] `, lost the task when the backend was slow to answer. The brackets went, an error showed, and the line stayed plain. `- ` and `1. ` lost the list the same way.

The second Enter's create waits for the first one's answer, and the marker's write did not wait for either: the backend refused it, as it held no such block yet. A guard dropped the marker of the next line too, while the write of the one before was unanswered.

Both hooks now write through the page store's `optimisticWrite`, which queues per block, so the guard is gone, and which now waits for its block's create to be answered, not only sent. That covers every other write on it, a move or a priority step. The priority keys (`Ctrl+Shift+1` to `3`) wrote on their own and failed the same way, so they are on it too.

`/todo` lost its task the same way on a line with no other text. A slash command saves the line's draft first, and that save waited for the create, but an empty line has nothing to save. The flush (`flushActiveDraft`) now waits for the create either way, for every command that starts with it.

A `[ ] ` typed right after `- ` on a task, before the list was written, left a task with a bullet: the list's write let the next one go before it had cleared the task. It waits now.

Not covered: a due date, a scheduled date or an *until* picked in the date picker, which write without waiting. Picking a date usually takes longer than a create.

#7742 merged while the last PR of #7587 was in review. Of its 28 mutants in the lane's files three lived. `agaric-sync` had no test of its own that an import marks a block tagged before its purge arrived, and the engine none that a tag or a file added while the purge waits marks the block and that a replay does not. The first now has a test, and the other two are cases of the tests that hold the same for an edit.
