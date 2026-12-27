//! Rollback-safe engine-apply staging primitives for [`LoroEngine`].
//!
//! ## The invariant this exists to serve
//!
//! In the command write path, op_log + SQL `blocks` commit atomically in one
//! `BEGIN IMMEDIATE` transaction, but the in-memory Loro engine is mutated
//! OUTSIDE that transaction (`materializer/handlers/loro_apply.rs`). A COMMIT
//! failure (or crash) between the engine apply and SQL COMMIT leaves the engine
//! AHEAD of committed SQL.
//!
//! A per-op full `fork` is `O(doc-size)` (`benches/engine_checkpoint_bench.rs`)
//! and thus infeasible on the interactive path, so the mechanism is
//! **apply-in-place + rewind on abort**: capture a cheap `O(1)` checkpoint
//! ([`Self::checkpoint_frontiers`]) before the apply, apply in place, and —
//! only if the caller's SQL tx ABORTS — rewind the engine to the checkpoint
//! ([`Self::revert_to_frontier`], `O(n)` but off the hot path since aborts are
//! exceptional). On COMMIT the op simply stays. [`Self::fork_staging`] is the
//! full-fork correctness oracle / rare whole-doc checkpoint.
//!
//! ## Peer-identity contract (why [`Self::fork_staging`] re-pins the peer id)
//!
//! `LoroDoc::fork` "duplicates the document with a DIFFERENT PeerID". Left as-is
//! that is a correctness landmine for a promote-by-delta scheme: an op applied
//! to a foreign-peer fork would be credited to a throwaway peer, and importing
//! its delta into the canonical doc would inject an op under a peer id that is
//! NOT this device's — breaking the `device_id → peer_id` stability contract
//! ([`peer_id_from_device_id`]) that sync accounting, `export_update_since`, and
//! the own-peer fork guards all rest on. [`Self::fork_staging`] therefore re-pins the
//! staging doc's peer id to the source engine's peer id, so a staged op lands at
//! `(own_peer, next_counter)` — byte-for-byte what a direct apply would mint —
//! and its delta imports back into the canonical doc as a contiguous
//! continuation of this device's own history.

use super::*;
use loro::Frontiers;

impl LoroEngine {
    /// Fork this engine into an independent **staging** engine that a
    /// speculative op can be applied to without touching the canonical
    /// in-memory state.
    ///
    /// The returned engine:
    /// - shares NO mutable state with `self` — Loro's `fork` performs an
    ///   `O(n)`-time / `O(n)`-space copy of the document (see the `LoroDoc::fork`
    ///   contract), so a mutation on the fork does not affect `self` and vice
    ///   versa;
    /// - is re-pinned to `self`'s peer id (see the module docs' peer-identity
    ///   contract) so a staged op mints at `(own_peer, next_counter)`, identical
    ///   to a direct apply, and promotes back as a contiguous own-history delta;
    /// - has its `block_id → TreeID` index rebuilt from the forked tree, so the
    ///   read-back surface (`read_block`, `children_ordered_block_ids`, …) the
    ///   SQL projection depends on works against the staged state.
    ///
    /// ## Promote / discard
    ///
    /// After staging an op, capture the promotable delta with
    /// [`Self::version_vector`] taken on `self` BEFORE the fork and
    /// [`Self::export_update_since`] on the staging engine AFTER the apply; feed
    /// that delta to `self`'s [`Self::import`] to PROMOTE it once SQL COMMIT
    /// succeeds. To DISCARD, simply drop the staging engine — `self` was never
    /// mutated.
    ///
    /// ## Cost
    ///
    /// The `O(n)` fork is the dominant cost
    /// (`benches/engine_checkpoint_bench.rs`), which is why the write path
    /// uses [`Self::checkpoint_frontiers`] instead; this primitive is the
    /// full-fork upper bound.
    pub fn fork_staging(&self) -> Result<LoroEngine, AppError> {
        let doc = self.doc.fork();
        // Re-pin the peer id to this device's peer so a staged op lands at
        // `(own_peer, next_counter)` — see the module-level peer-identity
        // contract. `fork` gives the doc a fresh random peer; re-pinning is what
        // makes the promote-by-delta path preserve device identity.
        doc.set_peer_id(self.doc.peer_id()).map_err(|e| {
            AppError::validation(format!("loro: fork_staging: re-pin peer id: {e}"))
        })?;
        Ok(self.over(doc))
    }

    /// An engine over `doc`, a copy of this one's document.
    fn over(&self, doc: LoroDoc) -> LoroEngine {
        let mut engine = LoroEngine {
            doc,
            index: HashMap::new(),
            // The copy has the tree but not this in-memory reconciliation
            // intent; `rebuild_index` below reconciles it against the copied
            // tree, so start empty rather than cloning stale intent.
            pending_parent: HashMap::new(),
            one_space: self.one_space,
            converted_spaces: HashMap::new(),
            gone: std::collections::HashSet::new(),
            gone_ids: std::collections::HashMap::new(),
        };
        engine.rebuild_index();
        engine
    }

    /// This engine as it was with the history `vv` alone.
    pub(super) fn as_of(&self, vv: &VersionVector) -> Result<LoroEngine, AppError> {
        let doc = self.doc_as_of(&self.doc.vv_to_frontiers(vv))?;
        Ok(self.over(doc))
    }

    /// Capture a cheap `O(1)` checkpoint of the engine's current op-log position.
    /// Returned to the caller BEFORE a speculative in-place apply so the
    /// engine can be rewound to exactly here if the caller's SQL tx aborts.
    ///
    /// This is the common-path cost of the rollback-safe apply: a plain
    /// `oplog_frontiers()` read, no doc copy. The expensive rewind
    /// ([`Self::revert_to_frontier`]) is paid ONLY on the rare abort path.
    pub fn checkpoint_frontiers(&self) -> Frontiers {
        self.doc.oplog_frontiers()
    }

    /// Rewind the engine to a checkpoint captured by [`Self::checkpoint_frontiers`],
    /// discarding every op applied since (the abort path of the
    /// rollback-safe engine apply: apply in place, then on SQL-tx abort rewind the
    /// one op so the engine never gets ahead of committed SQL).
    ///
    /// The cost is `O(n)` (`doc_as_of`), but aborts (crash / constraint
    /// violation / COMMIT failure) are exceptional; the common commit path pays
    /// only the `O(1)` [`Self::checkpoint_frontiers`] capture.
    ///
    /// ## Peer identity
    ///
    /// The new doc has a fresh random PeerID; we re-pin it to the
    /// engine's own peer so ops applied AFTER the rewind continue this device's
    /// identity at the right counter (the same `device_id → peer_id` contract
    /// [`Self::fork_staging`] preserves). Rewinding to a checkpoint taken at
    /// `(own_peer, k)` and re-pinning means the next local op mints
    /// `(own_peer, k+1)` again — the counters the aborted op had used are freed,
    /// exactly as if it never happened.
    pub fn revert_to_frontier(&mut self, frontier: &Frontiers) -> Result<(), AppError> {
        let own_peer = self.doc.peer_id();
        let rewound = self.doc_as_of(frontier)?;
        rewound.set_peer_id(own_peer).map_err(|e| {
            AppError::validation(format!("loro: revert_to_frontier: re-pin peer id: {e}"))
        })?;
        self.doc = rewound;
        // The rewound doc dropped the reverted op(s); rebuild the index from its
        // live tree and drop now-stale pending-parent intent.
        self.rebuild_index();
        Ok(())
    }

    /// A copy of the doc with the history up to `frontier` alone. Loro's
    /// `fork_at` makes the same doc several times slower
    /// (`benches/engine_checkpoint_bench.rs`).
    pub(super) fn doc_as_of(&self, frontier: &Frontiers) -> Result<LoroDoc, AppError> {
        let read = |e: &dyn std::fmt::Display| {
            AppError::validation(format!("loro: read the doc as of {frontier:?}: {e}"))
        };
        let history = self
            .doc
            .export(ExportMode::snapshot_at(frontier))
            .map_err(|e| read(&e))?;
        let doc = LoroDoc::new();
        doc.import(&history).map_err(|e| read(&e))?;
        Ok(doc)
    }
}

#[cfg(test)]
mod tests {
    use super::LoroEngine;

    /// A staged apply on the fork must NOT be visible on the source engine
    /// (discard-by-drop is the whole point): the source is untouched until an
    /// explicit promote.
    #[test]
    fn fork_staging_isolates_the_source_until_promote() {
        let mut source = LoroEngine::with_peer_id("DEV-A").expect("source");
        source
            .apply_create_block("BASE", "content", "base", None, 0)
            .expect("seed base");

        // Capture the promote checkpoint on the SOURCE before forking.
        let checkpoint = source.version_vector();

        // Stage a create on the fork.
        let mut staging = source.fork_staging().expect("fork_staging");
        staging
            .apply_create_block("STAGED", "content", "staged", Some("BASE"), 0)
            .expect("stage create");

        // The staged block is visible on the fork…
        assert!(
            staging.read_block("STAGED").expect("read staged").is_some(),
            "staged block must exist on the fork"
        );
        // …but NOT on the source (no promote yet).
        assert!(
            source.read_block("STAGED").expect("read source").is_none(),
            "discard-by-drop: the source must be untouched until an explicit promote"
        );

        // Promote: import the fork's delta-since-checkpoint into the source.
        let delta = staging
            .export_update_since(&checkpoint)
            .expect("export delta");
        source.import(&delta).expect("promote delta");

        // Now the source converges on the staged block, under this device's
        // OWN peer id (peer-identity contract) — a contiguous own-history op.
        let promoted = source
            .read_block("STAGED")
            .expect("read promoted")
            .expect("source holds the staged block after promote");
        assert_eq!(promoted.content, "staged");
        assert_eq!(
            promoted.parent_id.as_deref(),
            Some("BASE"),
            "promoted block keeps its parent linkage"
        );
    }

    /// The staging fork re-pins the peer id to the source's, so a staged op is
    /// credited to this device's peer (NOT the fork's fresh random peer) — the
    /// property the promote-by-delta path relies on to preserve device identity.
    #[test]
    fn fork_staging_repins_peer_id_to_source() {
        let source = LoroEngine::with_peer_id("DEV-A").expect("source");
        let staging = source.fork_staging().expect("fork_staging");
        assert_eq!(
            staging.peer_id(),
            source.peer_id(),
            "the staging fork must continue the source device's peer identity"
        );
    }

    /// Discard is a pure drop: staging a mutation and dropping the fork leaves
    /// the source byte-identical (same live-block count, same content).
    #[test]
    fn fork_staging_discard_leaves_source_unchanged() {
        let mut source = LoroEngine::with_peer_id("DEV-A").expect("source");
        source
            .apply_create_block("KEEP", "content", "keep", None, 0)
            .expect("seed");
        let before = source.count_alive_blocks().expect("count before");

        {
            let mut staging = source.fork_staging().expect("fork_staging");
            staging
                .apply_create_block("DROP-ME", "content", "gone", None, 1)
                .expect("stage");
            // Drop `staging` here — the discard path.
        }

        assert_eq!(
            source.count_alive_blocks().expect("count after"),
            before,
            "dropping the staging fork must not change the source's live-block count"
        );
        assert!(
            source.read_block("DROP-ME").expect("read").is_none(),
            "a discarded staged block must never appear on the source"
        );
    }

    /// The abort path: apply in place, then rewind to a checkpoint taken before
    /// the op. The reverted op vanishes; everything committed before the
    /// checkpoint survives — the engine never stays ahead of committed SQL.
    #[test]
    fn revert_to_frontier_rewinds_to_checkpoint() {
        let mut engine = LoroEngine::with_peer_id("DEV-A").expect("engine");
        // A "committed" op — must survive the rewind.
        engine
            .apply_create_block("KEEP", "content", "keep", None, 0)
            .expect("committed op");

        // Checkpoint AFTER the committed op, BEFORE the speculative one.
        let checkpoint = engine.checkpoint_frontiers();

        // The speculative op we will abort.
        engine
            .apply_create_block("ABORT-ME", "content", "gone", Some("KEEP"), 0)
            .expect("speculative op");
        assert!(
            engine.read_block("ABORT-ME").expect("read").is_some(),
            "the speculative op is applied in place before the abort decision"
        );

        // Abort → rewind to the checkpoint.
        engine
            .revert_to_frontier(&checkpoint)
            .expect("revert_to_frontier");

        assert!(
            engine.read_block("ABORT-ME").expect("read").is_none(),
            "the reverted op must be gone after the rewind"
        );
        let kept = engine
            .read_block("KEEP")
            .expect("read")
            .expect("the pre-checkpoint op must survive the rewind");
        assert_eq!(kept.content, "keep");
    }

    /// After a rewind the engine keeps its own peer id, and a fresh op applies
    /// cleanly (the counters the aborted op used are freed and reused) — the
    /// engine is fully usable, not left detached.
    #[test]
    fn revert_to_frontier_preserves_identity_and_stays_usable() {
        let mut engine = LoroEngine::with_peer_id("DEV-A").expect("engine");
        let peer_before = engine.peer_id();
        engine
            .apply_create_block("KEEP", "content", "keep", None, 0)
            .expect("committed");
        let checkpoint = engine.checkpoint_frontiers();
        engine
            .apply_create_block("ABORT-ME", "content", "gone", None, 1)
            .expect("speculative");

        engine
            .revert_to_frontier(&checkpoint)
            .expect("revert_to_frontier");

        assert_eq!(
            engine.peer_id(),
            peer_before,
            "rewind must preserve this device's peer identity"
        );
        // A NEW op after the rewind must apply cleanly — the doc is attached and
        // usable, not stuck detached at the checkpoint.
        engine
            .apply_create_block("AFTER", "content", "after", Some("KEEP"), 0)
            .expect("engine is usable after a rewind");
        assert!(engine.read_block("AFTER").expect("read").is_some());
        assert!(
            engine.read_block("ABORT-ME").expect("read").is_none(),
            "the aborted op stays gone even after new ops land"
        );
    }
}
