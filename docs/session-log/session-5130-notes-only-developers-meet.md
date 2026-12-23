# Session 5130 — The review notes only developers meet

An audit of the PRs merged since 2026-12-16 listed notes of their reviewers that nobody acted on. This is the part a user never sees: comments, small duplications, test helpers, the dev server. Each was read in its PR and checked against `main` first. The two logs that #7696 and #7709 merged without are sessions 5132 and 5133.

**What the notes hid**

- **The caret loss that only the dev server shows (#7691).** With a phone's user agent TipTap focuses the editor inside `EditableBlock`'s mount effect, on a desktop a frame later. StrictMode then unmounts the new block once as a check, which takes the focused editor out of the page, and the blur cleared the focused block. In a real unmount React drops that blur, so a build never lost the caret. The block now ignores a blur once its wrapper is gone.
- **What the engines hold for a block a peer created before migration 0099 (#7576).** The replay walks past the peer's `create_block`, so the engine holds the block only when a snapshot saved it. Without one, this device's edits of it reach SQL alone. The new test pins both.
- **The refusal for a lost `blocks` table (#7576)** had an arm for a vault below migration 0089, and named 1.0.10 there. `init_pools` refuses such a vault before that and names 0.5.0, so the arm is gone rather than reworded.
- **The leave on unmount (#7460)** stood twice, each a ref that a second layout effect kept current. `useEffectEvent` makes each a few lines, so nothing is shared.
- **The leaked-empty cleanup after an unmount (#7572)** is wanted: a page opened from the palette unmounts the tree first. A comment and a test say so.
- **The stall reporter (#7707)** ran `ps` in a timer, where a throw ends the run it reports on. It prints the failure instead.

**Left as they are**

- #7480: `params.valueText` is optional, `prop.value` is always the typed text.
- #7568: `closeSavedProp` is a `useCallback` because a dependency list holds it; `closeSavedKey` is in none.
- #7578, #7621, #7628 (the image walk), #7631: the cost is a read on a CANCELLED write, a stable sort that changes nothing, a walk of one block's few attachments, and two writes in one tick. Each fix is longer than what it saves.
- #7703, #7726: `priorityLabel` has three users in its file, and `split` needs a fallback the regex does not.
- #7722: one `set_deleted_at` over both lists is six lines where the two calls are two.
- #7727: the redo half is tested, by `property_key_proptest.rs`. #7633: #7680 fixed the empty Mermaid boxes.
- #7527 and the `reproject_dense_tail` doc of #7559 are no longer in the code.
