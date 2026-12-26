# Session 5353 — a pick waits for its results

Found by running every end-to-end spec in full passes before 1.1.0, at different times of day.

- **`outgoing-links.spec.ts`, "a second link updates the open section’s count and rows"**, failed once on the real commands: the block stayed in the editor with `[[Projects` as text. The spec waited for any suggestion, pressed `Enter`, and pressed `Escape` at once. A suggestion can still be an earlier letter's. The picker then keeps the `Enter` until the last letter's results are in, and the `Escape` closed the picker before that, which is what `Escape` is for. The spec now waits for the picker to be gone, as `block-ref-peek.spec.ts` already did.
- Four more specs left the picker right after a pick and could lose it the same way: `background-tabs`, `block-ref-peek-keyboard`, `linked-references-revisit` and `link-headings-and-copied-refs`. A fifth, `embed-edit-in-place`, is fixed in #7918.

Shown red: with the page search answering a second late, the old spec failed on the same assertion and the new one passed.
