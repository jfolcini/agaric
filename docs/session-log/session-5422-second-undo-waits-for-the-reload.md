# Session 5422 — a spec's second Ctrl+Z waits for the first one's reload

`copy-blocks.spec.ts` "a few hundred blocks cut and pasted at once" failed once in the coverage-map lane (run 52439267493), on the real commands: after the second `Ctrl+Z` the page kept its three blocks for 30 seconds.

A press in a focused block runs the page's undo through `runBlockPageHistory`, which drops a press that lands while one runs, so that a held key does not undo on and on. The paste leaves the caret in its last block. The spec pressed again once the backend held three blocks, while the app was still reloading the page, so on a slow runner the second press was dropped. It now waits for the message the undo ends with, as `reload-keeps-editor.spec.ts` does. Its comment said the paste leaves blocks selected; it leaves a caret.

Red: with `load_page_subtree` and `get_block` answering two seconds late the old spec fails the same way, and the new one passes. The other specs that press twice with only a backend read between start with no block focused, where presses queue, or undo in the editor's own history.
