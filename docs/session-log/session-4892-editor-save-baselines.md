# Session 4892 — Editor save baselines: saves behind the editor, peers' changes in page mode

Set out from a brief with no issue: three findings and four leads about the editor's save baselines, none reproduced. Each was shown red first, then fixed. All seven were real.

**Page mode deleted a block a peer had just added.** After an undo, `reread` (`page-save.ts`) took the whole read into `state.tree`, peers' blocks included, but not into `saved`; the remote patch then skipped the block as known and `planDeletes` deleted it. The brief suggested deciding "known" by `save.saved`. That leaves a peer's move absorbed by the reread and moved back by the same save (shown red), so `reread` now takes only what the restore brought back: the blocks page mode deleted and the unknown ancestors. Everything else waits for the remote patch, and `remote-patch.ts` is unchanged. Not fixed, and as before: an ancestor a peer created (not one deleted elsewhere) that the restored block now sits under is treated like a deleted one and deleted again once the block moves out; it needs a peer's move under a new block to beat the reload.

The property test's peer change can now arrive late (one in four): the editor saves before it is brought in and after. Against the old `reread` it fails on the committed example (a join, then an undo with a late create).

**Text written twice after a window switch with a picker open.** `useEditorBlur` step 3 writes a new block's text early; the stored baseline stayed `''`, so the debounced commit sent `baseText: ''` and `rebase_edit` kept both insertions (`call #worcall #[ULID]`). The early write now moves the stored baseline once it lands, and `readAsTyped` keeps the block reading as typed. It reuses the write of the same document on the leave, which the moved baseline would otherwise send again.

**The hidden-window `flushAllDrafts` in `useSyncTrigger` is deleted.** It wrote the focused block's draft behind the editor, and the next commit replayed the typing over it. What survives a background kill is the draft row `useDraftAutosave` writes as the window hides, which the next start writes; page mode saves itself on hidden. Two unit tests that pinned the flush are replaced by one that pins its absence, and `e2e/pages-reopen.spec.ts` waited on the flush as its sign that the window came back: it waits on the resume's `list_peer_refs` now.

**Leads.**
- `useDraftAutosave`'s `persistLatest` wrote a row for a block holding its stored text; it follows the debounce tick's rule now.
- `keepHidden` (`page-collapse.ts`) ran on the remote patch: with the caret in a collapsed block, a peer's move of a hidden block under a later block was undone, and one before the collapsed block copied two blocks. It skips `REMOTE_PATCH` transactions.
- A store reload that landed between page mode's snapshot of the rows and its subscription was never shown; the editor effect brings the store in when its rows are not the ones it opened on.
- A reload from elsewhere overtaken by page mode's own read lands unheard (`reading`). Two reads brought nothing in: the one after a restore and the one for an embed of the page's own block. Both now bring in a fresh read.

**Trap.** On the bridge the hide's `save_draft` and the flush can land in either order, so the spec types one more character after the window returns; the duplication is then the same either way.

**Ran.** vitest for `src/hooks`, `src/editor/page-mode` and `src/stores`; the property test 25 times on fresh seeds; `npm run typecheck`; `npm run lint`; `e2e/editor-lifecycle.spec.ts`, `e2e/pages-reopen.spec.ts` and `e2e/draft-autosave.spec.ts` on the bridge. Each new test was seen red on its predicted assertion, and each new condition falsified with `just falsify`.
