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
- #7568: `closeSavedProp` is a `useCallback` because a dependency list holds it; `closeSavedKey` is in none. `SuggestionList`'s `resetKey: items` is harmless, and the query of the shown items is not at hand there.
- #7578: the two reads happen on a CANCELLED write alone, and passing the state down through every caller is longer.
- #7621: the sort is stable and changes nothing in a list without categories.
- #7628: the walk for inline images takes the edited block alone, and only one with attachments. Skipping it needs a second copy of what `attachment-ref` knows.
- #7631: the mount and the store write are in one tick, and nothing reads the store between them.
- #7666: the `agaric_engine::reverse` path edit is merged, and its file uses both forms.
- #7703, #7726: `priorityLabel` has three users in its file, and `split` needs a fallback the regex does not.
- #7722: one `set_deleted_at` over both lists is six lines where the two calls are two.
- #7727: the redo half is tested, by `property_key_proptest.rs`. #7633: #7664 fixed the empty Mermaid boxes.
- #7527: "dead" is in the PR's text and a merged log, not in the code. #7559: the long line of the `reproject_dense_tail` doc is gone already.
- #7485, `M6:` of #7503, "(decision 19)" of #7510 and "Part B" of #7508 are fixed on `claude/pending-notes`.

**Red first:** `just falsify <file> <old> <new> -- <test>`, one break at a time.

| Broken | Red |
| --- | --- |
| `EditableBlock.tsx`: the blur is handled without a wrapper | keeps the block in edit mode through the unmount StrictMode checks with |
| `useUndoShortcuts.ts`: no `onAutoClose`; no `onDismiss` | stops watching the store when the message goes by itself |
| `vitest-stall-reporter.mjs`: the catch throws again | still names the files where `ps` cannot run |
| `BootGate.tsx`: no `whitespace-pre-line` | shows the advice the failure brings instead of the general one |
| `WelcomeModal.tsx`: any block's editor | puts the focus in an editor that opened behind the welcome and never got it |
| `BlockTree.tsx`: no cleanup once the tree is gone | is deleted when the palette opened another page, which unmounts this one first |
| `recovery/boot.rs`: the peer's ops are not flagged; `loro_apply.rs`: the edit skips the engine | `the_engine_holds_a_peers_block_from_before_0099_only_from_a_snapshot` |
| `blocks_table.rs`: `||` for `&&`; `!=` for either `==` | `a_lost_blocks_table_nothing_can_rebuild_is_refused_7457` and its neighbours |

**Edited assertions**

- `a_lost_blocks_table_nothing_can_rebuild_is_refused_7457` lost its half on a vault below 0089, which no longer reaches that code.
- The `WelcomeModal` test's row carries `data-block-id`, as the real one does, and another block's editor stands before it.
