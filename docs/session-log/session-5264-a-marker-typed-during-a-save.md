# Session 5264 — a marker typed while page mode saves

More soak after #7842, on the bridge beside a loaded machine.

- **A `[ ]`, `key:: value` or `#name` could stay text in page mode.** A save takes the document, and once written, commits the markers of the blocks changed and left. A block typed in and left while the save ran was among them, but its saved text was still the old one: no marker was found, and the block was taken off the list, so the next save did not look either. `commitTyped` now leaves a block for the next save until what is saved is what the document shows. `page-mode-paste` "a task line pasted into an empty block" failed 4 of 40 before and 0 of 73 after, on the bridge under the same load; `PageModeEditor.test.tsx` holds the first save's answer and fails every time without the fix.
