# Session 5657 — the last small findings before 1.2.0

Two open lines of #7338, the surviving Rust mutant of #7986, the mutants in the Rust changed since the last complete mutation run (`8b773468`), and the dead lines of `mutation-accepted.tsv`.

**The app's keys in a caption, a popover or a menu of a row.** The handlers that keep Enter and Space from the row stopped every key, so `Ctrl+Q` typed in an image's caption did nothing. `stopRowKeys`, next to the list navigation whose keys it stops, lets the chords and the function keys through. It still stops Enter, Space, the arrows, Home, End and the page keys with a modifier: a row takes `Ctrl+Space`, and a query's list takes `Ctrl+End`. Eleven places stopped every key and use it now: the six #7338 names, and `NewTabTarget`, `TaskMarkerButton`, `TableHandles`, `TrashRowItem` and `HistoryListItem`, which had the same handler.

Two stops stay whole: a formula's source field (`MathNodeView.tsx`) stops keys in the capture phase, ahead of the keys of the block it is in, which would take the chords; and an image's resize handle (`ImageResizeHandle.tsx`) keeps its keys from the page's undo on purpose.

Two things came into reach with it:

- A caption is saved on blur, and the keys that leave the page take the field away before a blur. The caption has `data-unsaved` while it differs, as the other fields have, so `leaveUnsavedField` saves it first.
- `Ctrl+C` in the caption of a ticked block copied the blocks and not the marked text. The copy of ticked blocks now leaves a field alone, as select-all, cut and paste do.

**`fillLightness`** in `e2e/small-edges.spec.ts` waits with `atRest` before it reads the fill.

**Mutants.** `just mutants-diff --range 8b773468..HEAD` found 22. One got away: `take_page_ids_off` in `agaric-store` with nothing done, unseen by that crate's own tests; `take_page_ids_off_gives_moved_blocks_the_page_they_are_on` kills it. The 8 in `agaric-sync` are caught, and the 13 in `agaric` do not compile (`WithOps<_>` and `PurgeSubtreeCounts` have no such constructor), which the recipe reports as a failure, exit 2.

**`mutation-accepted.tsv`** had 53 frontend entries and no Rust one whose line is gone from its file. They are deleted, with the comments that described only them.

Red before, green after:

- `npx vitest run` over the changed test files with the old sources: Ctrl+Q does not reach the window in any of the eleven places, and `Ctrl+C` in a field is taken (`expected false to be true` in both).
- `just falsify src-tauri/agaric-engine/src/apply/loro_apply.rs` on the `if !replay {` above `keep_until_block_arrives`, to `if replay {` and to `if true {`: `only_an_edit_that_is_no_replay_is_kept_for_the_block_to_arrive` has `BLOCKA` alone, then both, where it wants `BLOCKB`.
- `just falsify src-tauri/agaric-store/src/cache/page_id.rs` with an early `return Ok(())` in `take_page_ids_off`: `CHILD1` and `PARENT` stay on `PURGED`.
- `just falsify src/components/attachments/AttachmentRenderer.tsx 'data-unsaved={captionDraft !== imageCaption || undefined}' ''`: the caption is not saved when a key leaves the page.
- `e2e/inline-image-1434.spec.ts` on the bridge, "the keys of the app work in a caption", with `stopRowKeys(e)` back to `e.stopPropagation()`: `Ctrl+,` opens nothing and the caption field is still there.

Ran: the whole vitest suite, `just clippy`, the changed Rust tests, `inline-image-1434.spec.ts` on the bridge, and on the mock `small-edges.spec.ts` and most of the specs on queries, tasks, menus and shortcuts. `just e2e-related` picks nearly every spec, because most views import the list navigation; CI runs those.

With a row's menu open, `Ctrl+O` and `Ctrl+K` open their palette and the menu goes, seen once in the browser. `Ctrl+Q` in the desktop app itself needs a Linux machine (#7715).
