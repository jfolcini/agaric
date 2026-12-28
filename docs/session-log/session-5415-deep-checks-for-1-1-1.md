# Session 5415 — What the complete deep checks found for 1.1.1

Run 52295821209, every lane on `c85502747e`.

- `bench-perf-gates`: the timing test of deletes was wrong in two ways since the vault became one document (#7961). It deleted one page and expected every block gone, and it used an engine that records nothing, so no delta was saved. It deletes every page now, through the recording engine.
- `e2e-coverage-map`: `attachment-outlives-trash`, `copy-blocks` and `paste-lands` were in no map, so no change picked them before a push. The committed map is the one the run built.
- `stale-pins`: `just` 1.60.0, in #7983.
- `mutants`: nothing in `agaric-sync` pinned `take_page_ids_off`. When one import brings a block moved to another page and the purge of the page it left, the block's row still names the purged page, and the foreign key stops the import at its commit. The new test fails so without the function.
  Nothing told either that an import reads every tag edge only when it brings a tag block (`brings_new_block_rows`), which is a matter of cost; `a_tag_and_a_ref_appear_once_their_target_arrives` does now.
  Nor did the engine crate's own tests pin that a page created under another page is in that page's space (`apply_create_block_via_loro`); `a_page_created_in_a_page_is_in_its_space` does now.
  Two tests were too weak. The one on inherited tags after a replayed delete replayed the restore with it, which wrote the tags again; it looks after each op now. The one on a page that enters the doc with its blocks did not look at their attachments.
  Nothing pinned that the repair of lost blocks leaves out a peer's block, which a sync brings; `a_repair_leaves_out_a_peers_block_and_ours_below_it` does now.
  The engine crate's tests compared `loro_vv` with itself, so `None` on both sides passed; `loro_vv_reads_a_registered_engine_and_creates_none` compares it with the engine's own version.
  No test of the engine crate called `property_def_slots`, `own_op_count` or `hold_exports`, which `agaric-sync` uses. Three do now.

`src/__tests__/AGENTS.md` says where the ids of an accepted mutant come from, now that #7979 removed the parent issue it named. The maintainer approved the wording.
