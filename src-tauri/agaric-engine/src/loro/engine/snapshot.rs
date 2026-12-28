//! Snapshot import/export I/O for [`LoroEngine`].
//!
//! `export_snapshot` / `import` / `import_with_changed_blocks`, the cheap
//! `doc_handle` clone, and the legacy-v1 (flat-map) rejection.

use super::*;

use loro::Counter;

/// What one captured import yields: the diff the subscription recorded, and the
/// `(peer, from, to)` spans the payload left pending or the import's error.
/// Named because the tuple is past `clippy::type_complexity`'s threshold inline.
type CapturedImport = (
    DiffCapture,
    Result<Vec<(PeerID, Counter, Counter)>, AppError>,
);

/// How a sync-pull import's error opens when Loro refused the payload with
/// [`LoroError::UsedOpID`]: it reuses op ids this doc holds with other content,
/// so it comes from a history that forked from the one this doc holds.
const USED_OP_ID: &str = "loro: import refused, op ids reused with other content";

/// Whether `error` is a sync-pull import Loro refused with
/// [`LoroError::UsedOpID`], which a retry of the same payload meets again.
pub fn is_used_op_id(error: &AppError) -> bool {
    matches!(error, AppError::Validation { message, .. } if message.starts_with(USED_OP_ID))
}

/// What [`LoroEngine::import_saved_rows`] found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SavedRowsImport {
    /// The import appended ops, so the index is stale until
    /// [`LoroEngine::rebuild_index_after_import`] runs.
    pub needs_index: bool,
    /// No change is left pending. `false` when a row depends on ops no row
    /// holds: the engine then lacks them and every later write of their peer.
    pub complete: bool,
}

impl LoroEngine {
    /// A reference-clone of the engine's underlying `LoroDoc`.
    ///
    /// Loro's `LoroDoc::clone` is a *handle* clone — the cloned doc shares
    /// the same underlying document (see the loro 1.12 `impl Clone for
    /// LoroDoc` doc-comment), so this is O(1) and does NOT deep-copy the
    /// document state. The periodic-snapshot
    /// scheduler uses this to collect a cheap handle under the
    /// engine mutex, drop the lock, then run the (comparatively slow)
    /// snapshot [`export`](loro::LoroDoc::export) outside the lock — so
    /// the engine mutex is held only for the O(1) handle clone, not for
    /// the serialization.
    pub fn doc_handle(&self) -> LoroDoc {
        self.doc.clone()
    }
    /// Export the doc as a self-contained snapshot byte string.
    ///
    /// Stamps the current [`ENGINE_FORMAT_VERSION`] into
    /// `ENGINE_META_ROOT` before serializing so a later [`Self::import`] can
    /// positively assert the doc's shape instead of trusting arbitrary bytes.
    pub fn export_snapshot(&self) -> Result<Vec<u8>, AppError> {
        self.stamp_format_version();
        self.doc
            .export(ExportMode::Snapshot)
            .map_err(|e| AppError::validation(format!("loro: export snapshot: {e}")))
    }
    /// [`Self::export_snapshot`] stamped as engine format `version`: the blob
    /// another build would have saved, for tests.
    #[cfg(any(test, feature = "test-util"))]
    pub fn export_snapshot_as_format(&self, version: i64) -> Result<Vec<u8>, AppError> {
        self.doc
            .get_map(ENGINE_META_ROOT)
            .insert(FIELD_FORMAT_VERSION, LoroValue::from(version))
            .map_err(|e| AppError::validation(format!("loro: stamp format version: {e}")))?;
        self.doc.commit();
        self.doc
            .export(ExportMode::Snapshot)
            .map_err(|e| AppError::validation(format!("loro: export snapshot: {e}")))
    }
    /// Stamp the current [`ENGINE_FORMAT_VERSION`] into [`ENGINE_META_ROOT`]
    /// under [`FIELD_FORMAT_VERSION`].
    ///
    /// Idempotent: only writes when the recorded version differs, so it adds at
    /// most one op per doc (mirrors [`Self::mark_sibling_order_current`]). The
    /// constant is a `u32` but Loro scalars are `i64`, so it is stored widened.
    pub(super) fn stamp_format_version(&self) {
        let meta: LoroMap = self.doc.get_map(ENGINE_META_ROOT);
        if Self::read_format_version(&meta) == Some(i64::from(ENGINE_FORMAT_VERSION)) {
            return;
        }
        if let Err(e) = meta.insert(
            FIELD_FORMAT_VERSION,
            LoroValue::from(i64::from(ENGINE_FORMAT_VERSION)),
        ) {
            tracing::warn!(error = %e, "failed to stamp engine format_version marker");
        }
    }
    /// Read the raw stamped [`FIELD_FORMAT_VERSION`] from an [`ENGINE_META_ROOT`]
    /// map. Tri-state:
    ///
    /// * field absent → `None` (an unstamped export).
    /// * field present and a valid `I64` → `Some(n)` (the stamped version).
    /// * field present but **not** an `I64` → `Some(i64::MIN)`, a negative
    ///   sentinel. (`i64::MIN` is `< 0`, so the caller's gate
    ///   ([`Self::reject_unknown_format_version`]) rejects it via its `v < 0`
    ///   corrupt/unknown branch.)
    ///
    /// `None` distinguishes *absent* (accept as legacy-unstamped) from a
    /// *present* value so the import gate can treat the two differently.
    fn read_format_version(meta: &LoroMap) -> Option<i64> {
        match meta.get(FIELD_FORMAT_VERSION)?.into_value() {
            Ok(LoroValue::I64(n)) => Some(n),
            _ => Some(i64::MIN), // present but unparseable → sentinel the gate rejects
        }
    }
    /// The engine format version stamped into this doc: `None` when it carries
    /// no stamp, a negative sentinel when the stamp is not an integer.
    pub fn format_version_stamp(&self) -> Option<i64> {
        Self::read_format_version(&self.doc.get_map(ENGINE_META_ROOT))
    }
    /// Reject an import whose stamped engine format version is newer than this
    /// build supports, or present but not a valid integer.
    ///
    /// Backward-compat reasoning for the **absent** case: an export from a
    /// build that predates the stamp carries NO `format_version`, yet those are perfectly
    /// valid v2 docs, and peers running an older build still produce unstamped
    /// snapshots we must round-trip with. So a *missing* stamp must NOT reject —
    /// it is treated as "legacy-unstamped, accept". The genuinely-old v1 case is
    /// already caught by [`Self::reject_legacy_v1_snapshot`]; this gate adds the
    /// forward guard (a future/unknown stamp) that the v1 check cannot express.
    ///
    /// * stamp == [`ENGINE_FORMAT_VERSION`] → ok.
    /// * stamp absent → ok (legacy-unstamped; see above).
    /// * stamp > [`ENGINE_FORMAT_VERSION`] → reject (newer than supported).
    /// * stamp present but not a valid `i64`, or `< 0` → reject (corrupt/unknown).
    pub(super) fn reject_unknown_format_version(&self) -> Result<(), AppError> {
        let meta: LoroMap = self.doc.get_map(ENGINE_META_ROOT);
        let Some(v) = Self::read_format_version(&meta) else {
            return Ok(()); // absent ⇒ legacy-unstamped, accept
        };
        let supported = i64::from(ENGINE_FORMAT_VERSION);
        if v < 0 {
            return Err(AppError::validation(format!(
                "loro: import: engine `{FIELD_FORMAT_VERSION}` stamp is present but not a valid \
                 version integer (corrupt or unknown snapshot); refusing to trust these bytes.",
            )));
        }
        if v > supported {
            return Err(AppError::validation(format!(
                "loro: import: engine format version {v} is newer than this build supports \
                 (max {supported}); upgrade to a build that understands this snapshot.",
            )));
        }
        // v == supported is this build's format. v in [0, supported) is an
        // older-but-stamped one: v == 1 is the retired flat-map model, which
        // `reject_legacy_v1_snapshot` already catches by structure. A v2 or v3
        // doc is a v4 doc without the page alias or attachment roots, and a v4
        // doc is a v5 doc, so each is accepted as is.
        Ok(())
    }
    /// Import bytes previously produced by `export_snapshot` (or any
    /// other Loro export mode) into this doc.
    ///
    /// After importing, rejects any legacy v1 (flat-map) snapshot
    /// and rebuilds the `block_id → TreeID` index — the imported bytes
    /// may have created tree nodes the incremental index never saw.
    pub fn import(&mut self, bytes: &[u8]) -> Result<(), AppError> {
        if self.import_deferring_index(bytes)? {
            self.rebuild_index_after_import();
        }
        Ok(())
    }
    /// The first half of [`Self::import`]: the doc import and its format gates.
    /// Returns whether the import appended ops, in which case the index is
    /// stale until [`Self::rebuild_index_after_import`] runs. Boot rehydrate
    /// runs the halves as separate passes so each is its own boot milestone;
    /// nothing may read the engine between them.
    pub fn import_deferring_index(&mut self, bytes: &[u8]) -> Result<bool, AppError> {
        // Capture pre-import oplog frontiers for the no-op short-circuit
        // below.
        let before_frontiers = self.doc.oplog_frontiers();
        self.doc
            .import(bytes)
            .map(|_status| ())
            .map_err(|e| AppError::validation(format!("loro: import: {e}")))?;
        self.reject_legacy_v1_snapshot()?;
        // Positively gate the stamped engine format version before any
        // index work — a newer-than-supported (or corrupt) stamp is rejected up
        // front instead of trusting the bytes and failing later on projection.
        self.reject_unknown_format_version()?;
        // No-op short-circuit — if the import appended zero ops (the doc
        // already had everything in `bytes`), the materialised state is
        // unchanged and `self.index` is still current, so the O(N_live)
        // `rebuild_index` + one-time sibling-order migration scan are pure
        // waste. Frontiers compare equal iff nothing was appended to the oplog.
        Ok(self.doc.oplog_frontiers() != before_frontiers)
    }
    /// [`Self::import_deferring_index`] for a boot from saved rows:
    /// the space's `snapshot`, if it has one, then its `loro_doc_delta` rows.
    pub fn import_saved_rows(
        &mut self,
        snapshot: Option<&[u8]>,
        deltas: &[Vec<u8>],
    ) -> Result<SavedRowsImport, AppError> {
        let before_frontiers = self.doc.oplog_frontiers();
        let import_failed = |e| AppError::validation(format!("loro: import: {e}"));
        if let Some(snapshot) = snapshot {
            // A snapshot holds its whole history, so none of it is pending.
            self.doc.import(snapshot).map_err(import_failed)?;
        }
        // One batch: a row can depend on a later one (a sync import's delta
        // commits after a local write made on top of it), and the batch
        // reports what is pending once all of them are in.
        let pending = self
            .doc
            .import_batch(deltas)
            .map_err(import_failed)?
            .pending
            .is_some();
        self.reject_legacy_v1_snapshot()?;
        self.reject_unknown_format_version()?;
        Ok(SavedRowsImport {
            needs_index: self.doc.oplog_frontiers() != before_frontiers,
            complete: !pending,
        })
    }
    /// The second half of [`Self::import`]: rebuild the index and run the
    /// one-time sibling-order migration. Loro decodes container state lazily,
    /// so this walk also pays the decode of every live node's meta.
    pub fn rebuild_index_after_import(&mut self) {
        self.rebuild_index();
        // A position-scheme snapshot carries sibling order only in the `position`
        // meta; migrate it onto the fractional index exactly once (the version
        // marker gates it).
        //
        // Best-effort: a migration failure must NOT fail import. Propagating it
        // would stop boot (`rehydrate_registry`) over a doc that
        // imported fine. Log loudly and install the doc UNMIGRATED (tree
        // fractional / creation order); the next successful create/move
        // reprojects the affected sibling group.
        self.migrate_legacy_sibling_order_best_effort();
    }
    /// Import `bytes` into the doc and return the block_ids whose
    /// projected state it changed, in parent-before-child order so the
    /// caller's FK-ordered SQL projection succeeds.
    ///
    /// Sync-pull projection driver. The receiver's caller passes each
    /// returned block_id to
    /// [`crate::loro::projection::project_block_full_to_sql`] so the
    /// SQL `blocks` row mirrors the engine's post-import state.
    ///
    /// For recognised incremental delta shapes the set is
    /// resolved from a scoped root-level diff subscription active for the
    /// import's duration and is bounded by the delta, NOT the vault; a
    /// snapshot import or an unrecognised diff shape falls back to the
    /// historical full live-tree enumeration. See
    /// [`Self::import_with_changed_purged_tagscope`] (the shared body)
    /// for the resolution rules.
    ///
    /// ## Edge cases
    ///
    /// * Soft-deleted blocks (those whose `deleted_at` slot is set)
    ///   ARE included in the returned vector — the projection helper
    ///   refreshes their core columns (content/parent/position) without
    ///   touching the SQL `deleted_at`, so the block stays soft-deleted.
    /// * If the import added zero new ops (peer was up-to-date), the
    ///   walk is skipped entirely and an empty `(changed, purged)` pair
    ///   is returned (no-op short-circuit, keyed off the oplog
    ///   frontiers being unchanged across `doc.import`) — a redelivered
    ///   update costs no reproject.
    pub fn import_with_changed_blocks(
        &mut self,
        bytes: &[u8],
    ) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
        // Thin wrapper over the changed+purged variant — discard the purged
        // delta so existing callers keep their `Vec<BlockId>` contract. The
        // shared body lives in `import_with_changed_and_purged_blocks` so the
        // import/rebuild/DFS logic is not duplicated.
        self.import_with_changed_and_purged_blocks(bytes)
            .map(|(changed, _purged)| changed)
    }

    /// Like [`Self::import_with_changed_blocks`] but ALSO returns the set of
    /// block_ids hard-purged (`PurgeBlock`) by THIS import.
    ///
    /// ## Why a separate purged delta
    ///
    /// `import_with_changed_blocks` enumerates only the LIVE tree, so what a
    /// remote `PurgeBlock` takes out of it is INVISIBLE to the
    /// returned changed-blocks vector. The inbound projection loop therefore
    /// never hard-deletes the purged rows from SQL, leaving the block row and
    /// every descendant + derived-cache row behind → silent divergence.
    ///
    /// The purged set is computed as a pure index delta:
    /// `(block ids in `self.index` BEFORE `doc.import`) − (block ids AFTER the
    /// rebuild)`, for `rebuild_index()` only re-adds what is in the tree.
    /// A block that merely moved/changed but stayed live is present in both
    /// snapshots and so is NOT in the delta. The caller projects the changed
    /// (live) set with the A/B/C passes and the purged set with a final
    /// hard-delete pass.
    pub fn import_with_changed_and_purged_blocks(
        &mut self,
        bytes: &[u8],
    ) -> Result<
        (
            Vec<agaric_core::ulid::BlockId>,
            Vec<agaric_core::ulid::BlockId>,
        ),
        AppError,
    > {
        // Thin compatibility wrapper — discard the tag-inheritance scope and
        // the rank-only hint (dropping the hint just means these callers
        // fully reproject every changed block).
        // The shared body lives in `import_with_changed_purged_tagscope`.
        self.import_with_changed_purged_tagscope(bytes)
            .map(|delta| (delta.changed, delta.purged))
    }

    /// Sync-pull import driver returning the changed (live) blocks to reproject,
    /// the hard-purged blocks, AND the [`TagScope`] telling the caller how to
    /// refresh the derived `block_tag_inherited` cache.
    ///
    /// ## Incremental fast path vs brute-force fallback
    ///
    /// `doc.import` is subscribed for the duration of the import so the
    /// resulting [`loro::event::DiffEvent`] reveals exactly which containers
    /// changed. Each changed container is mapped back to the block(s) whose
    /// projected SQL state it affects:
    ///
    /// * a node meta-map / content `LoroText` change → that node's block
    ///   (`Index::Node(TreeID)` carried in the diff `path`);
    /// * a `block_properties` / `block_tags` sub-map change → its `block_id`
    ///   (the `Index::Key` in the diff `path`, or the updated keys of a
    ///   root-level map diff);
    /// * a `blocks_tree` structural change (create / move / delete) → the
    ///   moved node PLUS the siblings at the affected parent(s) whose dense
    ///   `position` rank actually shifted, i.e. those from the lowest index the
    ///   diff touched in that parent onwards (`TreeDiffItem.action` carries
    ///   `parent` / `old_parent` and the corresponding `index` / `old_index`;
    ///   see `DiffCapture::affected_parents`). Those siblings are reported
    ///   separately in [`ImportDelta::rank_only`] so the caller can refresh
    ///   just their core columns.
    ///
    /// Soft-delete / restore need NO special handling: they are meta-map
    /// changes (the seed only), and Pass C of the caller re-derives the SQL
    /// cascade to descendants from the seed. Hard-purge is captured by the
    /// index delta below (and the caller's Pass D removes its derived rows).
    ///
    /// If ANY diff is shaped in a way the resolver does not recognise (an
    /// unknown root/container, an `is_unknown` diff, or — defensively — the
    /// one-time legacy sibling-order migration appending ops after import),
    /// the method FALLS BACK to the brute-force enumeration of the
    /// whole live tree and a [`TagScope::Global`] rebuild. Correctness is thus
    /// never worse than a full reprojection; only the recognised (and
    /// overwhelmingly common) shapes take the O(changed) fast path.
    pub fn import_with_changed_purged_tagscope(
        &mut self,
        bytes: &[u8],
    ) -> Result<ImportDelta, AppError> {
        self.import_payload_with_changed_purged_tagscope(ImportPayload::Single(bytes))
    }

    /// Batched sibling of [`Self::import_with_changed_purged_tagscope`]:
    /// import MANY blobs and return the ONE [`ImportDelta`] describing their
    /// combined effect.
    ///
    /// ## Why this collapses the projection, not just the decode
    ///
    /// `LoroDoc::import_batch` (loro-internal's `import_blobs_as_batch`)
    /// force-detaches the doc for the whole batch (`set_detached(true)` while
    /// holding the txn mutex), imports each blob — which appends to the
    /// `OpLog` ONLY, since a detached doc does not update `DocState` — and
    /// then re-attaches exactly once in
    /// `BatchImportGuard::finish`. The diff this method subscribes to is
    /// therefore emitted **for the whole batch**, not once per blob, and the
    /// caller projects a single union set. (A snapshot that leads a batch into
    /// an empty doc initialises its state and queues an event of its own,
    /// delivered with the re-attach's; the subscriber adds up every event. The
    /// `bytes.len() == 1` early return delegates straight to `import`, so a
    /// one-blob batch is bit-identical to the single path.)
    ///
    /// ## A blob that fails
    ///
    /// `import_batch` is NOT atomic: a per-blob failure is *remembered* and
    /// returned after the re-attach, so blobs that decoded fine have already
    /// landed in the oplog and the state. The delta then describes what they
    /// imported and carries the error in [`ImportDelta::failed`]. (A failure
    /// of the closing re-attach rolls the whole batch back, and is an `Err`.)
    ///
    /// `import_batch` also SORTS the blobs (by export mode, then descending
    /// change count). That is safe: every blob is
    /// appended to the oplog before the single re-attach, and loro buffers a
    /// blob whose deps have not arrived yet in `pending_changes`, so the final
    /// oplog (and hence the union diff) does not depend on the input order.
    pub fn import_batch_with_changed_purged_tagscope(
        &mut self,
        blobs: &[Vec<u8>],
    ) -> Result<ImportDelta, AppError> {
        self.import_payload_with_changed_purged_tagscope(ImportPayload::Batch(blobs))
    }

    /// Shared body of the single- and batch-import drivers. Everything after
    /// the `doc.import*` call is payload-agnostic: the diff capture, the
    /// no-op short-circuit, the legacy-migration fallback and the changed /
    /// purged / tag-scope resolution all read post-import engine state.
    fn import_payload_with_changed_purged_tagscope(
        &mut self,
        payload: ImportPayload<'_>,
    ) -> Result<ImportDelta, AppError> {
        let mut delta = self.import_payload_resolved(payload)?;
        let touched = delta.changed.iter().chain(&delta.purged);
        if self.bring_back_spaces(touched.map(agaric_core::ulid::BlockId::as_str))? {
            // The restore is in no diff, so everything is projected, as after
            // any op the import wrote itself.
            delta.purged.retain(|id| !self.contains_block(id.as_str()));
            delta.changed = self.enumerate_live_preorder();
            delta.rank_only = Vec::new();
            delta.tag_scope = TagScope::Global;
        }
        // A space that is back was kept from nothing, whichever device took
        // it out.
        let is_live = |id: &str| self.read_deleted_at(id).is_ok_and(|at| at.is_none());
        let is_back = |id: &str| self.space_of(id).as_deref() == Some(id) && is_live(id);
        delta.kept.retain(|kept| !is_back(kept.page_id.as_str()));
        Ok(delta)
    }

    /// [`Self::import_payload_with_changed_purged_tagscope`] before a space
    /// comes back.
    fn import_payload_resolved(
        &mut self,
        payload: ImportPayload<'_>,
    ) -> Result<ImportDelta, AppError> {
        // Capture pre-import oplog frontiers for the no-op short-circuit.
        let before_frontiers = self.doc.oplog_frontiers();

        let had = self.doc.oplog_vv();
        let (mut cap, status) = self.import_payload_capturing_diff(payload);
        let (pending, failed) = match status {
            Ok(pending) => (pending, None),
            // A failed import keeps what it did import, a batch what its other
            // blobs did, and no retry imports that part again: it is resolved
            // here like any import, purges and kept blocks included.
            Err(error) if self.doc.oplog_frontiers() != before_frontiers => {
                (Vec::new(), Some(error))
            }
            Err(error) => return Err(error),
        };
        // An error from these two would leave what landed unresolved, but none
        // is met here: only sync deliveries and their inbox replay import
        // through this body, and the handshake turns away a peer on another
        // engine format before anything is imported (`on_head_exchange`).
        self.reject_legacy_v1_snapshot()?;
        // Same forward-version gate as `import` on the sync-pull path.
        self.reject_unknown_format_version()?;

        // No-op short-circuit — zero ops appended ⇒ state unchanged ⇒
        // nothing to reproject, purge, or re-inherit.
        if self.doc.oplog_frontiers() == before_frontiers {
            return Ok(ImportDelta::nothing(pending));
        }
        let after_import_frontiers = self.doc.oplog_frontiers();

        // One-time legacy sibling-order migration. It operates on the doc
        // tree (not `self.index`), so it is order-independent w.r.t. the rebuild
        // below. If it appended reorder ops, those sibling shifts are NOT in the
        // captured import diff — force the brute-force fallback so they are not
        // missed.
        self.migrate_legacy_sibling_order_best_effort();
        let migrated = self.doc.oplog_frontiers() != after_import_frontiers;

        // `rebuild_index` (an O(N_live) tree meta-walk) and the
        // two index-key clones for the purged delta are needed ONLY when the
        // import changed the tree STRUCTURE (a node created / moved / deleted), or
        // when we are falling back. A content / property / tag edit touches no
        // tree node, so `self.index` is already current and nothing was purged —
        // take the truly-O(changed) fast path and skip all of it.
        if !cap.has_tree_diff
            && !cap.fallback
            && !migrated
            && !self.purges_fall_otherwise(&had, &cap.purges)
        {
            // No tree diff ⇒ `affected_parents` is empty ⇒ `rank_only` is too.
            let (changed, rank_only) = self.resolve_changed_blocks(&cap);
            let tag_scope = TagScope::Subtrees(self.resolve_tag_scope(&cap));
            return Ok(ImportDelta {
                changed,
                rank_only,
                purged: Vec::new(),
                had,
                tag_scope,
                def_keys: sorted(cap.def_keys),
                pending,
                kept: self.kept_for_local_text(&cap.purges),
                failed,
            });
        }

        let gone_before = self.gone.clone();
        // Structural / fallback path. The merged twins are moved by ops this
        // import's diff does not hold, so they take the brute-force path below,
        // as `migrated` does.
        let (purged, mut kept, merged) = self.reindex_and_purged(&had, &cap.cleared)?;
        self.note_purges(&gone_before, &mut cap);
        kept.extend(self.kept_for_local_text(&cap.purges));

        if cap.fallback || migrated || merged {
            // Brute-force: reproject the whole live tree + globally rebuild the
            // inherited-tag cache. No
            // rank-only hint here — the fallback exists precisely because we
            // could not resolve WHAT changed, so every block gets the full
            // projection. The definitions root is a map of plain values, so
            // its keys are classified even here.
            return Ok(ImportDelta {
                changed: self.enumerate_live_preorder(),
                rank_only: Vec::new(),
                purged,
                had,
                tag_scope: TagScope::Global,
                def_keys: sorted(cap.def_keys),
                pending,
                kept,
                failed,
            });
        }

        // Recognised structural change (create / move / delete): resolve the
        // precise changed set (incl. the siblings whose rank actually shifted)
        // + scoped tag inheritance.
        let (changed, rank_only) = self.resolve_changed_blocks(&cap);
        let tag_scope = TagScope::Subtrees(self.resolve_tag_scope(&cap));
        Ok(ImportDelta {
            changed,
            rank_only,
            purged,
            had,
            tag_scope,
            def_keys: sorted(cap.def_keys),
            pending,
            kept,
            failed,
        })
    }

    /// Rebuilds the index after a structural import. Returns the blocks the
    /// import purged (ids live before it and gone after the rebuild), what it
    /// would have removed and this device had written on, and whether anything
    /// was moved here for its sake.
    fn reindex_and_purged(
        &mut self,
        had: &VersionVector,
        cleared: &std::collections::HashSet<String>,
    ) -> Result<ReindexedAfterImport, AppError> {
        let before = self.index.clone();
        let mut moved = !self.merge_twins()?.is_empty();
        let mut kept = Vec::new();
        if let Some(back) = self.take_out_of_removals(&before, had, cleared)? {
            moved = true;
            kept = back;
            // What comes back can be, or have below it, a copy of a page that
            // has another one.
            let copies = self.merge_twins()?;
            self.carry_from_copies(copies)?;
        }
        let came = self.index.iter().filter(|(id, node)| {
            filed::converted_from(node.peer).is_some() && !before.contains_key(*id)
        });
        let came: Vec<String> = came.map(|(id, _)| id.clone()).collect();
        if !came.is_empty() {
            self.carry_own_purges(&came.iter().map(String::as_str).collect())?;
        }
        let kept = self
            .index
            .iter()
            .filter(|(_, node)| kept.contains(node))
            .filter_map(|(id, node)| self.kept_text(*node, id))
            .collect();
        let purged = before
            .keys()
            .filter(|id| !self.index.contains_key(*id))
            .map(|s| agaric_core::ulid::BlockId::from_trusted(s))
            .collect();
        Ok((purged, kept, moved))
    }

    /// Imports `payload` and returns the two things the caller needs from it:
    /// the classified diff of the ops it appended, and the changes loro
    /// buffered as `pending` because this payload did not carry their
    /// dependencies. A failed import returns its error with the diff of what
    /// it appended before it failed.
    ///
    /// The subscription is dropped before the capture is taken, so the returned
    /// `DiffCapture` is final: ops appended afterwards (the sibling-order
    /// migration) cannot add to it, which is why that migration has to force the
    /// brute-force fallback itself.
    fn import_payload_capturing_diff(&mut self, payload: ImportPayload<'_>) -> CapturedImport {
        // Subscribe to the root so the import's diff is captured. The callback
        // only records owned diff metadata (container ids, paths, tree items);
        // block-id resolution happens after the import, against post-import
        // engine state.
        let capture = std::sync::Arc::new(std::sync::Mutex::new(DiffCapture::default()));
        let subscription = {
            let capture = std::sync::Arc::clone(&capture);
            self.doc
                .subscribe_root(std::sync::Arc::new(move |ev: loro::event::DiffEvent| {
                    let mut cap = capture.lock().expect("diff capture mutex poisoned");
                    for cd in &ev.events {
                        classify_import_diff(cd, &mut cap);
                    }
                }))
        };

        let import_result = match payload {
            ImportPayload::Single(bytes) => self.doc.import(bytes),
            // One detached append per blob, ONE re-attach ⇒ ONE diff
            // event for the whole batch (see the fn docs for the citation).
            ImportPayload::Batch(blobs) => self.doc.import_batch(blobs),
        };
        // Flush so the import diff is delivered to the subscriber, then
        // unsubscribe before any local migration ops below.
        self.doc.commit();
        drop(subscription);
        let cap = std::mem::take(&mut *capture.lock().expect("diff capture mutex poisoned"));
        let status = match import_result {
            Ok(status) => status,
            Err(e) => {
                let context = match e {
                    LoroError::UsedOpID { .. } => USED_OP_ID,
                    _ => "loro: import_with_changed_blocks",
                };
                return (cap, Err(AppError::validation(format!("{context}: {e}"))));
            }
        };
        // Loro reports changes it could not apply (missing deps) in
        // `ImportStatus::pending` and returns `Ok` regardless. This wrapper used
        // to discard the status, so a caller could not tell a fully-committed
        // import from one whose payload is still buffered outside the op-log.
        // Returned alongside the capture so the caller can carry it.
        let pending: Vec<(PeerID, Counter, Counter)> = status
            .pending
            .as_ref()
            .map(|range| {
                range
                    .iter()
                    .map(|(peer, (start, end))| (*peer, *start, *end))
                    .collect()
            })
            .unwrap_or_default();
        if !pending.is_empty() {
            tracing::warn!(
                pending = ?pending,
                "loro: import left changes buffered in pending_changes (deps not \
                 satisfied by this payload); they are NOT in the op-log and were \
                 NOT projected (#3194)"
            );
        }
        (cap, Ok(pending))
    }

    /// Full live-tree enumeration in parent-before-child pre-order, exposed
    /// for the recovery-replay projection fallback: when
    /// a write-ahead inbox slot's bytes are re-imported into a doc that
    /// ALREADY holds every op (`loro_doc_state` was persisted ahead of the
    /// crashed SQL projection), the import diff is empty and says nothing
    /// about SQL state — the caller reprojects this full set instead of
    /// trusting the no-op.
    pub fn live_blocks_preorder(&self) -> Vec<agaric_core::ulid::BlockId> {
        self.enumerate_live_preorder()
    }

    /// Brute-force enumeration of every live block_id in parent-before-child
    /// pre-order (the incremental resolver's fallback). The FK-ordered caller
    /// relies on a parent's row
    /// being projected before any child's.
    fn enumerate_live_preorder(&self) -> Vec<agaric_core::ulid::BlockId> {
        let tree = self.tree();
        let mut out: Vec<agaric_core::ulid::BlockId> = Vec::with_capacity(self.index.len());
        let mut stack = self.children_of(TreeParentId::Root).unwrap_or_default();
        stack.reverse();
        while let Some(node) = stack.pop() {
            if let Ok(meta) = tree.get_meta(node)
                && let Ok(bid) = read_string(&meta, FIELD_BLOCK_ID)
            {
                out.push(agaric_core::ulid::BlockId::from_trusted(&bid));
            }
            if let Some(mut children) = self.children_of(TreeParentId::Node(node)) {
                children.reverse();
                stack.extend(children);
            }
        }
        out
    }

    /// Resolve a [`DiffCapture`] into the precise set of LIVE blocks to
    /// reproject, ordered parent-before-child (by tree depth, so a created
    /// parent is projected before its created child — the caller's `parent_id`
    /// self-FK demands it). Purged ids are excluded (handled by the purged
    /// delta + caller Pass D).
    ///
    /// Returns `(changed, rank_only)`. `rank_only` is a strict SUBSET of
    /// `changed` listing the blocks that are in the set ONLY because a sibling
    /// rank shift moved their dense `position` — nothing else about them
    /// changed in this import. See [`ImportDelta`] for the contract.
    fn resolve_changed_blocks(
        &self,
        cap: &DiffCapture,
    ) -> (
        Vec<agaric_core::ulid::BlockId>,
        Vec<agaric_core::ulid::BlockId>,
    ) {
        let tree = self.tree();
        let mut set: std::collections::HashSet<String> = cap.block_id_keys.clone();
        for tid in &cap.node_ids {
            if let Ok(meta) = tree.get_meta(*tid)
                && let Ok(bid) = read_string(&meta, FIELD_BLOCK_ID)
            {
                set.insert(bid);
            }
        }
        // Blocks this import touched for a reason OTHER than a sibling rank
        // shift: a property / tag / content / meta edit (gathered above) or a
        // structural create / move / delete (`struct_roots`, the diff items'
        // own targets). These ALWAYS need the full projection and must never be
        // demoted to the rank-only path. Adding `struct_roots` to `set` too is
        // belt-and-braces: a created / moved node is always a child of its
        // affected parent at an index >= that parent's minimum, so the sibling
        // walk below would reach it anyway — but relying on that is a needless
        // load-bearing subtlety in the one place where a miss means silent
        // CRDT-vs-SQL divergence.
        let mut full: std::collections::HashSet<String> = set.clone();
        for tid in &cap.struct_roots {
            if let Ok(meta) = tree.get_meta(*tid)
                && let Ok(bid) = read_string(&meta, FIELD_BLOCK_ID)
            {
                full.insert(bid.clone());
                set.insert(bid);
            }
        }
        // Sibling rank shifts: ONLY the children from the lowest index
        // this import touched in that parent onwards can have a different dense
        // rank — see `DiffCapture::affected_parents` for the proof. An append
        // (the common inbound shape) starts at the end and touches none.
        let mut rank_only: std::collections::HashSet<String> = std::collections::HashSet::new();
        for (parent, lowest) in &cap.affected_parents {
            let Some(children) = tree.children(*parent) else {
                continue;
            };
            for c in children.iter().skip(*lowest) {
                if let Ok(meta) = tree.get_meta(*c)
                    && let Ok(bid) = read_string(&meta, FIELD_BLOCK_ID)
                {
                    if !full.contains(&bid) {
                        rank_only.insert(bid.clone());
                    }
                    set.insert(bid);
                }
            }
        }
        // Live blocks only (a purged/deleted-from-tree id that surfaced via a
        // root-map key removal is dropped here; the purged delta covers it).
        set.retain(|b| self.index.contains_key(b));
        rank_only.retain(|b| self.index.contains_key(b));

        let mut ranked: Vec<(usize, String)> = set
            .into_iter()
            .map(|b| (self.tree_depth_of(&b, &tree), b))
            .collect();
        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let changed = ranked
            .into_iter()
            .map(|(_, b)| agaric_core::ulid::BlockId::from_trusted(&b))
            .collect();

        let mut rank_only: Vec<String> = rank_only.into_iter().collect();
        rank_only.sort_unstable();
        let rank_only = rank_only
            .iter()
            .map(|b| agaric_core::ulid::BlockId::from_trusted(b))
            .collect();
        (changed, rank_only)
    }

    /// Resolve the subtree roots whose inherited-tag rows may have shifted:
    /// blocks whose direct tags changed, and structurally created/moved nodes
    /// (their subtree re-inherits a new ancestor chain). Deduplicated to the
    /// TOP-MOST roots so a snapshot-shaped import recomputes each tree once
    /// rather than once per node.
    fn resolve_tag_scope(&self, cap: &DiffCapture) -> Vec<agaric_core::ulid::BlockId> {
        let tree = self.tree();
        let mut set: std::collections::HashSet<String> = std::collections::HashSet::new();
        for b in &cap.tag_changed {
            if self.index.contains_key(b) {
                set.insert(b.clone());
            }
        }
        for tid in &cap.struct_roots {
            if let Ok(meta) = tree.get_meta(*tid)
                && let Ok(bid) = read_string(&meta, FIELD_BLOCK_ID)
                && self.index.contains_key(&bid)
            {
                set.insert(bid);
            }
        }
        // Drop any root that is a descendant of another root in the set — its
        // subtree recompute is already covered by the ancestor's.
        let owned: Vec<String> = set.iter().cloned().collect();
        owned
            .into_iter()
            .filter(|b| !self.has_ancestor_in(b, &set, &tree))
            .map(|b| agaric_core::ulid::BlockId::from_trusted(&b))
            .collect()
    }

    /// The strict ancestors of `block_ids` that are NOT themselves in
    /// `block_ids`, deduplicated and ordered root-first.
    ///
    /// The inbound projection writes `blocks.parent_id`, a self-FK to
    /// `blocks(id)`. `resolve_changed_blocks` hands the caller only the
    /// blocks an import actually touched, depth-sorted so a changed parent is
    /// projected before its changed child — but an ancestor the import did NOT
    /// touch is simply assumed to already have a SQL row. When it does not (a
    /// previous rolled-back apply, a `project_block_full_to_sql` warn-and-skip,
    /// a purge), the child's upsert has a dangling `parent_id` and SQLite aborts
    /// the whole transaction with `FOREIGN KEY constraint failed`. The engine
    /// still holds those ancestors, so it can name them: the caller checks which
    /// ones SQL is missing and projects those first.
    ///
    /// Ordering: each block's chain is emitted root-first, and a chain stops as
    /// soon as it reaches an ancestor an earlier chain already walked (whose own
    /// ancestors were therefore already emitted, ahead of it). So every returned
    /// id appears after its own *returned* ancestors.
    ///
    /// That is NOT the same as a global parent-before-child order over
    /// `returned ++ block_ids`, and callers must not assume it is: an ancestor
    /// that is itself in `block_ids` is skipped (not returned) while the walk
    /// keeps climbing past it, so a returned id whose parent is an INPUT id
    /// precedes that parent in the concatenated sequence. On `AA→BB→CC→DD`,
    /// `ancestors_outside(&["BB", "DD"])` is `["AA", "CC"]` — and `CC`'s parent
    /// `BB` is projected after `CC` (see
    /// `ancestors_outside_is_not_globally_depth_ordered_vs_the_input`). The
    /// inbound projection tolerates this only because it runs the whole tx under
    /// `PRAGMA defer_foreign_keys = ON`; that pragma is load-bearing for this
    /// shape, not defence in depth. The `visited` set
    /// also bounds the total work at O(inputs + distinct ancestors), so the
    /// whole-tree changed set a snapshot import produces costs one parent hop
    /// per block and returns nothing (every ancestor is in the input set).
    ///
    /// Ids absent from the live index are skipped: an input that is not live has
    /// no chain to walk, and a non-live ancestor cannot be reached because the
    /// walk climbs the live tree itself.
    pub fn ancestors_outside(&self, block_ids: &[&str]) -> Vec<agaric_core::ulid::BlockId> {
        let tree = self.tree();
        let input: std::collections::HashSet<&str> = block_ids.iter().copied().collect();
        let mut visited: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut out: Vec<agaric_core::ulid::BlockId> = Vec::new();
        for block_id in block_ids {
            let Some(&node) = self.index.get(*block_id) else {
                continue;
            };
            let mut chain: Vec<agaric_core::ulid::BlockId> = Vec::new();
            let mut cur = node;
            while let Some(TreeParentId::Node(p)) = tree.parent(cur) {
                let parent_block_id = match tree
                    .get_meta(p)
                    .map_err(|e| e.to_string())
                    .and_then(|meta| read_string(&meta, FIELD_BLOCK_ID).map_err(|e| e.to_string()))
                {
                    Ok(id) => id,
                    // A corrupt/unreadable node truncates this chain —
                    // and because `visited` is SHARED across input chains, every
                    // LATER chain that reaches this boundary stops at the last
                    // id this one managed to record, so the ancestors above it
                    // are never named for ANY input. The observable result is a
                    // bare 787 with nothing explaining why the walk stopped
                    // short, which is exactly the diagnosis this report exists
                    // to make possible. Say so.
                    Err(err) => {
                        tracing::warn!(
                            from_block = *block_id,
                            emitted_before_truncation = chain.len(),
                            error = %err,
                            "#4111: ancestor walk truncated — a parent node's \
                             block_id could not be read, so this chain and every \
                             later chain that reaches the same boundary stop \
                             short; ancestors above it will not be backfilled \
                             (#4083) and a dangling parent_id may still abort \
                             the inbound projection with a 787"
                        );
                        break;
                    }
                };
                // Already walked by an earlier chain ⇒ so were all of ITS
                // ancestors, and both are already in `out` ahead of us. THIS is
                // what makes the walk terminate: a cyclic `A→B→A` stops on the
                // second insert, so this walk needs no depth cap of its own.
                if !visited.insert(parent_block_id.clone()) {
                    break;
                }
                if !input.contains(parent_block_id.as_str()) {
                    chain.push(agaric_core::ulid::BlockId::from_trusted(&parent_block_id));
                }
                cur = p;
            }
            chain.reverse();
            out.extend(chain);
        }
        out
    }

    /// Number of `Node` ancestors of `block_id` (root depth = 0).
    fn tree_depth_of(&self, block_id: &str, tree: &LoroTree) -> usize {
        let Some(&node) = self.index.get(block_id) else {
            return 0;
        };
        let mut depth = 0usize;
        let mut cur = node;
        // Terminates without a hop cap: Loro's tree state is acyclic (a
        // cycle-forming move is rejected locally and resolved on merge).
        while let Some(TreeParentId::Node(p)) = tree.parent(cur) {
            depth += 1;
            cur = p;
        }
        depth
    }

    /// Whether any strict ancestor of `block_id` is present in `set`.
    fn has_ancestor_in(
        &self,
        block_id: &str,
        set: &std::collections::HashSet<String>,
        tree: &LoroTree,
    ) -> bool {
        let Some(&node) = self.index.get(block_id) else {
            return false;
        };
        let mut cur = node;
        // Terminates for the same reason as `tree_depth_of`: the tree is acyclic.
        while let Some(TreeParentId::Node(p)) = tree.parent(cur) {
            if let Ok(meta) = tree.get_meta(p)
                && let Ok(pb) = read_string(&meta, FIELD_BLOCK_ID)
                && set.contains(&pb)
            {
                return true;
            }
            cur = p;
        }
        false
    }
    /// Reject a legacy v1 (flat-map) snapshot loudly.
    ///
    /// Format 1 held the block hierarchy in a flat [`LEGACY_BLOCKS_ROOT`]
    /// `LoroMap`; format 2 holds it in the [`BLOCKS_TREE_ROOT`] [`LoroTree`],
    /// and no build migrates format 1 any more. A v2 doc never carries a
    /// non-empty legacy `blocks` map, so a non-empty one means a stray v1
    /// snapshot — fail loudly with a clear error rather than silently
    /// producing an empty tree.
    pub(super) fn reject_legacy_v1_snapshot(&self) -> Result<(), AppError> {
        let legacy: LoroMap = self.doc.get_map(LEGACY_BLOCKS_ROOT);
        if !legacy.is_empty() {
            return Err(AppError::validation(format!(
                "loro: import: legacy v1 (flat-map) snapshot detected ({} block(s) under \
                 the deprecated `{}` root). The v1->v2 migration was removed in #332; open \
                 this data with a pre-#332 build first to migrate it forward.",
                legacy.len(),
                LEGACY_BLOCKS_ROOT,
            )));
        }
        Ok(())
    }
}

/// See [`LoroEngine::reindex_and_purged`].
type ReindexedAfterImport = (
    Vec<agaric_core::ulid::BlockId>,
    Vec<super::KeptLocalText>,
    bool,
);

/// What to feed the shared import driver: one blob, or a batch that
/// must be imported as a single diff-producing unit.
///
/// Exists so the single- and batch-import entry points share one body (and
/// therefore one set of no-op / migration / resolver invariants) instead of
/// forking a second copy of the ~100-line resolution flow.
#[derive(Debug, Clone, Copy)]
pub enum ImportPayload<'a> {
    /// A single inbound blob — the live `apply_remote` shape.
    Single(&'a [u8]),
    /// Many blobs imported via `LoroDoc::import_batch`, yielding ONE diff.
    Batch(&'a [Vec<u8>]),
}

/// What an incremental import changed, as resolved from the Loro import diff.
///
/// `changed` keeps its historical meaning exactly: every LIVE block whose
/// projected SQL state this import may have altered, ordered
/// parent-before-child for the caller's `parent_id` self-FK.
///
/// `rank_only` is a strict SUBSET of `changed` carrying an optimisation HINT:
/// for those blocks the ONLY projected column that can differ is the
/// dense sibling `position` — they are in the set solely because a create /
/// move / delete elsewhere in their sibling group shifted their rank, and the
/// import carried no property, tag, content, structural or soft-delete change
/// for them (the resolver excludes anything it saw through another channel).
/// A consumer may therefore project just their core columns and skip the
/// property / tag / soft-delete passes.
///
/// The hint is safe by construction: it can only ever REMOVE work for blocks
/// already in `changed`, never remove a block from `changed`. A consumer that
/// ignores `rank_only` entirely and fully reprojects everything in `changed`
/// is exactly as correct — which is what
/// [`LoroEngine::import_with_changed_and_purged_blocks`] does.
#[derive(Debug)]
pub struct ImportDelta {
    /// Live blocks to reproject, parent-before-child. Superset of `rank_only`.
    pub changed: Vec<agaric_core::ulid::BlockId>,
    /// Subset of `changed` whose only altered projected column is `position`.
    pub rank_only: Vec<agaric_core::ulid::BlockId>,
    /// Blocks hard-purged by this import (caller's Pass D).
    pub purged: Vec<agaric_core::ulid::BlockId>,
    /// What the doc held before this import.
    pub had: VersionVector,
    /// How to refresh the derived inherited-tag cache.
    pub tag_scope: TagScope,
    /// Keys whose definition this import created, changed or deleted in the
    /// `property_definitions` root, sorted.
    pub def_keys: Vec<String>,
    /// Changes loro could NOT apply and parked in `pending_changes`
    /// because their dependencies are missing, as `(peer, start, end)` counter
    /// ranges (`ImportStatus::pending`).
    ///
    /// Empty on the overwhelmingly common fully-applied import. A non-empty
    /// value means `import` / `import_batch` returned `Ok` while part of the
    /// payload is buffered and NOT in the op-log — so it was not diffed, not
    /// resolved into `changed`, and not projected. Surfaced so a caller does
    /// not read `Ok` as "the whole payload committed" and delete the durable
    /// record that was its only copy.
    pub pending: Vec<(PeerID, Counter, Counter)>,
    /// The purged blocks that stay in the Trash for what this device wrote on
    /// them. They are in `changed`, not in `purged`.
    pub kept: Vec<super::KeptLocalText>,
    /// The import failed after part of it landed, and the rest of the delta
    /// describes that part. The caller projects it and reports this error.
    pub failed: Option<AppError>,
}

impl ImportDelta {
    /// Of an import that added no op.
    fn nothing(pending: Vec<(PeerID, Counter, Counter)>) -> Self {
        Self {
            changed: Vec::new(),
            rank_only: Vec::new(),
            purged: Vec::new(),
            had: VersionVector::default(),
            tag_scope: TagScope::Subtrees(Vec::new()),
            def_keys: Vec::new(),
            pending,
            kept: Vec::new(),
            failed: None,
        }
    }
}

/// How the caller must refresh the derived `block_tag_inherited` cache after an
/// import.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TagScope {
    /// Recompute inherited-tag rows only for these subtree roots' subtrees
    /// (top-most roots; deduped). An empty vector means nothing to recompute.
    Subtrees(Vec<agaric_core::ulid::BlockId>),
    /// The import could not be resolved incrementally — rebuild the whole
    /// inherited-tag cache.
    Global,
}

/// Owned, post-import-resolvable summary of a Loro import diff, accumulated by
/// [`classify_import_diff`] inside the `subscribe_root` callback.
#[derive(Default)]
pub(super) struct DiffCapture {
    /// Any diff whose shape the resolver does not recognise sets this, forcing
    /// the brute-force fallback.
    fallback: bool,
    /// Tree nodes whose meta-map / content changed (from `Index::Node` in the
    /// diff path) — resolved to block_ids after import.
    pub(super) node_ids: std::collections::HashSet<TreeID>,
    /// Block ids touched via the `block_properties` / `block_tags` / `page_aliases` roots.
    pub(super) block_id_keys: std::collections::HashSet<String>,
    /// Subset of `block_id_keys` whose `block_tags` changed (drives tag scope).
    tag_changed: std::collections::HashSet<String>,
    /// Keys the `property_definitions` root's diff touched.
    def_keys: std::collections::HashSet<String>,
    /// Created, moved and restored nodes (drive tag-inheritance subtree
    /// roots).
    pub(super) struct_roots: std::collections::HashSet<TreeID>,
    /// Parents whose child sibling-group ranks shifted (create/move/delete),
    /// each mapped to the LOWEST child index this import touched in that
    /// parent.
    ///
    /// Loro emits the tree diff as an ORDERED sequence of items, each carrying
    /// the index it acts at *in the state at the moment that item is applied*
    /// (`TreeExternalDiff::Create`/`Move` carry the post-op `index`;
    /// `Move`/`Delete` carry the pre-op `old_index`). An insertion at index `i`
    /// shifts only the children at index >= `i`; a removal at index `i` shifts
    /// only the children after `i`. Neither touches the prefix `[0, i)`.
    ///
    /// So with `m` = the minimum recorded index for a parent, EVERY item for
    /// that parent acts at an index >= `m`, and the prefix `[0, m)` of that
    /// parent's children is element-for-element identical before and after the
    /// import — those siblings' dense ranks provably did not move. Only
    /// `children[m..]` need reprojecting.
    ///
    /// Expanding a parent to EVERY child would make an inbound create/move at
    /// `TreeParentId::Root` reproject the entire root sibling group —
    /// O(root children) per import, O(n^2) over a replay walk. An append (the
    /// common inbound shape) touches no siblings at all.
    affected_parents: std::collections::HashMap<TreeParentId, usize>,
    /// Whether the import carried any `blocks_tree` structural (`Diff::Tree`)
    /// change — i.e. a node was created, moved, or deleted. When false, the
    /// `block_id → TreeID` index is unchanged (content/property/tag edits touch
    /// no tree nodes), so the O(N_live) `rebuild_index` + purged-delta clones can
    /// be skipped entirely.
    has_tree_diff: bool,
    /// The blocks a per-block root holds nothing for any more.
    cleared: std::collections::HashSet<String>,
    /// The blocks whose purges changed.
    pub(super) purges: std::collections::HashSet<String>,
}

/// Classify a single [`loro::event::ContainerDiff`] from an import into
/// [`DiffCapture`]. Sets `fallback` on anything unrecognised so the caller
/// reprojects the whole tree (correctness is never worse than brute force).
fn classify_import_diff(cd: &loro::event::ContainerDiff, cap: &mut DiffCapture) {
    if cd.is_unknown {
        cap.fallback = true;
        return;
    }
    // The diff path starts at the root container; root-targeted diffs (purge of
    // a root key) have a single-element path whose container is the root.
    let root = cd.path.first().map_or(cd.target, |(c, _)| c);
    let loro::ContainerID::Root { name, .. } = root else {
        cap.fallback = true;
        return;
    };
    note_cleared(cd, name, cap);
    match filed::root_base(name) {
        // Engine metadata (format-version stamp, sibling-order marker) is not a
        // block — ignore.
        ENGINE_META_ROOT => {}
        BLOCKS_TREE_ROOT => {
            if let loro::event::Diff::Tree(td) = &cd.diff {
                cap.has_tree_diff = true;
                for item in &td.diff {
                    cap.struct_roots.insert(item.target);
                    match &item.action {
                        // Record the index each item acts at, not just
                        // the parent — see `DiffCapture::affected_parents`.
                        loro::TreeExternalDiff::Create { parent, index, .. } => {
                            note_sibling_shift(cap, *parent, *index);
                        }
                        loro::TreeExternalDiff::Move {
                            parent,
                            index,
                            old_parent,
                            old_index,
                            ..
                        } => {
                            // A cross-parent move shifts BOTH groups: the new
                            // parent from the insertion slot, the old parent
                            // from the vacated slot. A same-parent reorder
                            // folds into one entry at min(index, old_index).
                            note_sibling_shift(cap, *parent, *index);
                            note_sibling_shift(cap, *old_parent, *old_index);
                        }
                        loro::TreeExternalDiff::Delete {
                            old_parent,
                            old_index,
                            ..
                        } => {
                            note_sibling_shift(cap, *old_parent, *old_index);
                        }
                    }
                }
            } else if let Some(tid) = cd.path.iter().find_map(|(_, idx)| match idx {
                loro::Index::Node(t) => Some(*t),
                _ => None,
            }) {
                // Meta-map or content `LoroText` change on a node.
                cap.node_ids.insert(tid);
                // What was put under a block in the Trash inherits its tags
                // once it is out.
                if clears_deleted_at(&cd.diff) {
                    cap.struct_roots.insert(tid);
                }
            } else {
                cap.fallback = true;
            }
        }
        BLOCK_PROPERTIES_ROOT | PAGE_ALIASES_ROOT | BLOCK_ATTACHMENTS_ROOT => {
            collect_block_id_keys(cd, &mut cap.block_id_keys, &mut cap.fallback);
        }
        PROPERTY_DEFINITIONS_ROOT => {
            collect_block_id_keys(cd, &mut cap.def_keys, &mut cap.fallback);
        }
        BLOCK_TAGS_ROOT => {
            let mut ids = std::collections::HashSet::new();
            collect_block_id_keys(cd, &mut ids, &mut cap.fallback);
            for id in ids {
                cap.tag_changed.insert(id.clone());
                cap.block_id_keys.insert(id);
            }
        }
        purged::PURGED_ROOT => classify_purges(cd, cap),
        // LEGACY_BLOCKS_ROOT (rejected upstream) or any unknown root.
        _ => cap.fallback = true,
    }
}

/// A key of the purge marks starts with the block.
fn classify_purges(cd: &loro::event::ContainerDiff, cap: &mut DiffCapture) {
    let mut keys = std::collections::HashSet::new();
    collect_block_id_keys(cd, &mut keys, &mut cap.fallback);
    let blocks = keys.iter().filter_map(|key| key.split_once('/'));
    cap.purges.extend(blocks.map(|(block, _)| block.to_owned()));
}

fn clears_deleted_at(diff: &loro::event::Diff<'_>) -> bool {
    let loro::event::Diff::Map(map) = diff else {
        return false;
    };
    map.updated.get(FIELD_DELETED_AT).is_some_and(|at| {
        at.as_ref()
            .is_none_or(|at| at.as_value().is_some_and(LoroValue::is_null))
    })
}

/// `keys` in order, so the caller projects them deterministically.
fn sorted(keys: std::collections::HashSet<String>) -> Vec<String> {
    let mut keys: Vec<String> = keys.into_iter().collect();
    keys.sort_unstable();
    keys
}

/// Record that `parent`'s sibling group was disturbed at `index`, keeping the
/// LOWEST index seen for that parent. See
/// [`DiffCapture::affected_parents`] for why the minimum is the correct — and
/// safe — summary of a whole ordered diff sequence.
pub(super) fn note_sibling_shift(cap: &mut DiffCapture, parent: TreeParentId, index: usize) {
    cap.affected_parents
        .entry(parent)
        .and_modify(|lowest| *lowest = (*lowest).min(index))
        .or_insert(index);
}

/// Note the blocks whose slot in the per-block root `name` went.
fn note_cleared(cd: &loro::event::ContainerDiff, name: &str, cap: &mut DiffCapture) {
    if let loro::event::Diff::Map(slots) = &cd.diff
        && cd.path.len() == 1
        && PER_BLOCK_ROOTS.contains(&filed::root_base(name))
    {
        let gone = slots.updated.iter().filter(|(_, slot)| slot.is_none());
        cap.cleared.extend(gone.map(|(id, _)| id.to_string()));
    }
}

/// Extract the block_id(s) a per-block root's diff touches: the
/// `Index::Key(block_id)` of a per-block sub-map diff at any depth (an
/// attachment entry sits one level below its block's map), or the updated
/// keys of a root-level map diff (first-time insert / purge removal).
fn collect_block_id_keys(
    cd: &loro::event::ContainerDiff,
    out: &mut std::collections::HashSet<String>,
    fallback: &mut bool,
) {
    if cd.path.len() >= 2 {
        if let loro::Index::Key(k) = &cd.path[1].1 {
            out.insert(k.to_string());
        } else {
            *fallback = true;
        }
        return;
    }
    if let loro::event::Diff::Map(delta) = &cd.diff {
        for k in delta.updated.keys() {
            out.insert(k.to_string());
        }
        return;
    }
    *fallback = true;
}

#[cfg(test)]
mod format_version_tests {
    use super::*;

    /// (a) Round-trip: export stamps the current format version and import of
    /// that snapshot succeeds, with the stamp present in the receiving doc.
    #[test]
    fn export_stamps_and_import_round_trips() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("x", "content", "X", None, 0).unwrap();
        let bytes = a.export_snapshot().unwrap();

        // The exporting doc itself now carries the stamp.
        let meta_a: LoroMap = a.doc.get_map(ENGINE_META_ROOT);
        assert_eq!(
            LoroEngine::read_format_version(&meta_a),
            Some(i64::from(ENGINE_FORMAT_VERSION)),
            "export must stamp the current format version",
        );

        let mut b = LoroEngine::new();
        b.import(&bytes).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 1);
        let meta_b: LoroMap = b.doc.get_map(ENGINE_META_ROOT);
        assert_eq!(
            LoroEngine::read_format_version(&meta_b),
            Some(i64::from(ENGINE_FORMAT_VERSION)),
            "imported doc must carry the round-tripped stamp",
        );
    }

    /// (b) A doc stamped with a version GREATER than the supported one is
    /// rejected with a clear "newer than this build supports" error, and the
    /// refusing engine still reads that stamp, which the boot dialog names.
    #[test]
    fn import_rejects_newer_format_version() {
        let newer = i64::from(ENGINE_FORMAT_VERSION) + 1;
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("x", "content", "X", None, 0).unwrap();
        let bytes = a.export_snapshot_as_format(newer).unwrap();

        let mut b = LoroEngine::new();
        assert_eq!(
            b.format_version_stamp(),
            None,
            "a fresh doc carries no stamp"
        );
        match b.import(&bytes).unwrap_err() {
            AppError::Validation { message: m, .. } => assert!(
                m.contains("newer than this build supports"),
                "expected a newer-version rejection, got: {m}",
            ),
            other => panic!("expected Validation error, got {other:?}"),
        }
        assert_eq!(b.format_version_stamp(), Some(newer));
    }

    /// (b') A present-but-non-integer stamp is rejected as corrupt/unknown.
    #[test]
    fn import_rejects_non_integer_format_version() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("x", "content", "X", None, 0).unwrap();
        let meta: LoroMap = a.doc.get_map(ENGINE_META_ROOT);
        meta.insert(FIELD_FORMAT_VERSION, LoroValue::from("not-a-version"))
            .unwrap();
        a.doc.commit();
        let bytes = a.doc.export(ExportMode::Snapshot).unwrap();

        let mut b = LoroEngine::new();
        match b.import(&bytes).unwrap_err() {
            AppError::Validation { message: m, .. } => assert!(
                m.contains("not a valid version integer"),
                "expected a corrupt-stamp rejection, got: {m}",
            ),
            other => panic!("expected Validation error, got {other:?}"),
        }
    }

    /// (c) Backward-compat: a doc with NO stamp (simulating an unstamped export)
    /// still imports successfully — a missing stamp must never reject a valid v2
    /// snapshot produced by an older build / peer.
    #[test]
    fn import_accepts_unstamped_legacy_snapshot() {
        // Build a real v2 doc, then delete the stamp before exporting so the
        // bytes look exactly like an unstamped export.
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("x", "content", "X", None, 0).unwrap();
        // export_snapshot stamps; clear it afterwards on the same doc and
        // re-export raw to drop the marker.
        let _ = a.export_snapshot().unwrap();
        let meta: LoroMap = a.doc.get_map(ENGINE_META_ROOT);
        meta.delete(FIELD_FORMAT_VERSION).unwrap();
        a.doc.commit();
        let bytes = a.doc.export(ExportMode::Snapshot).unwrap();

        // Sanity: these bytes carry no stamp.
        let probe = LoroDoc::new();
        probe.import(&bytes).unwrap();
        let probe_meta: LoroMap = probe.get_map(ENGINE_META_ROOT);
        assert_eq!(
            LoroEngine::read_format_version(&probe_meta),
            None,
            "test fixture must be unstamped to exercise the legacy path",
        );

        let mut b = LoroEngine::new();
        b.import(&bytes).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 1);
    }

    /// The two edges of the corrupt/unknown branch: a stamp of `0` is
    /// sub-current and accepted; `-1` is below any version and refused.
    #[test]
    fn import_accepts_zero_stamp_and_rejects_negative_stamp() {
        let stamped = |v: i64| {
            let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
            a.apply_create_block("x", "content", "X", None, 0).unwrap();
            let meta: LoroMap = a.doc.get_map(ENGINE_META_ROOT);
            meta.insert(FIELD_FORMAT_VERSION, LoroValue::from(v))
                .unwrap();
            a.doc.commit();
            a.doc.export(ExportMode::Snapshot).unwrap()
        };

        let mut b = LoroEngine::new();
        b.import(&stamped(0))
            .expect("a stamp in [0, supported) is accepted, not treated as corrupt");
        assert_eq!(b.count_alive_blocks().unwrap(), 1);

        let mut c = LoroEngine::new();
        match c.import(&stamped(-1)).unwrap_err() {
            AppError::Validation { message: m, .. } => assert!(
                m.contains("not a valid version integer"),
                "a negative stamp is corrupt, got: {m}",
            ),
            other => panic!("expected Validation error, got {other:?}"),
        }
    }
}

#[cfg(test)]
mod noop_short_circuit_tests {
    //! A no-op import (one that appends zero ops to the oplog — a
    //! duplicate/redelivered snapshot or update) must short-circuit to an empty
    //! changed/purged set without reprojecting the whole space.
    use super::*;

    /// Re-importing the SAME snapshot bytes a second time appends no ops, so the
    /// second call returns an empty changed+purged pair (no reproject), while the
    /// first call still reports the imported block.
    #[test]
    fn import_with_changed_blocks_empty_on_duplicate_snapshot() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("AA", "content", "ca", None, 0)
            .unwrap();
        let bytes = a.export_snapshot().unwrap();

        let mut b = LoroEngine::new();
        let (changed1, purged1) = b.import_with_changed_and_purged_blocks(&bytes).unwrap();
        assert!(
            changed1.iter().any(|bid| bid.as_str() == "AA"),
            "first import must report the new block, got {changed1:?}",
        );
        assert!(purged1.is_empty(), "first import purged nothing");
        assert_eq!(b.count_alive_blocks().unwrap(), 1);

        // Second import of identical bytes — zero new ops → short-circuit.
        let (changed2, purged2) = b.import_with_changed_and_purged_blocks(&bytes).unwrap();
        assert!(
            changed2.is_empty() && purged2.is_empty(),
            "duplicate import must short-circuit to empty, got changed={changed2:?} purged={purged2:?}",
        );
        assert_eq!(
            b.count_alive_blocks().unwrap(),
            1,
            "duplicate import must not alter state",
        );
    }

    /// Realistic sync flow: snapshot then incremental update. A genuinely new
    /// update reports a non-empty changed set; re-applying the same update is a
    /// no-op and returns empty.
    #[test]
    fn import_with_changed_blocks_empty_on_duplicate_update() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("AA", "content", "ca", None, 0)
            .unwrap();

        // Seed b from a's snapshot.
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 1);

        // a adds a second block; export only the ops b is missing.
        a.apply_create_block("BB", "content", "cb", None, 1)
            .unwrap();
        let update = a.export_update_since(&b.version_vector()).unwrap();

        // First application: real ops → non-empty, includes the new block.
        let (changed1, _purged1) = b.import_with_changed_and_purged_blocks(&update).unwrap();
        assert!(
            changed1.iter().any(|bid| bid.as_str() == "BB"),
            "real update must report the new block, got {changed1:?}",
        );
        assert_eq!(b.count_alive_blocks().unwrap(), 2);

        // Re-applying the identical update appends nothing → short-circuit.
        let (changed2, purged2) = b.import_with_changed_and_purged_blocks(&update).unwrap();
        assert!(
            changed2.is_empty() && purged2.is_empty(),
            "duplicate update must short-circuit to empty, got changed={changed2:?} purged={purged2:?}",
        );
        assert_eq!(b.count_alive_blocks().unwrap(), 2);
    }

    /// `import` (snapshot/boot path) is idempotent across a duplicate import and
    /// the no-op short-circuit leaves the materialised state intact.
    #[test]
    fn import_idempotent_on_duplicate() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("x", "content", "X", None, 0).unwrap();
        let bytes = a.export_snapshot().unwrap();

        let mut b = LoroEngine::new();
        b.import(&bytes).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 1);
        // Duplicate import hits the no-op short-circuit; state unchanged.
        b.import(&bytes).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 1);
    }
}

#[cfg(test)]
mod incremental_detection_tests {
    //! The import diff resolver must return the PRECISE set of
    //! changed (live) blocks, the purged set, and a correctly-scoped
    //! [`TagScope`] for each block-mutation type.
    use super::*;

    fn ids(v: &[agaric_core::ulid::BlockId]) -> Vec<String> {
        let mut s: Vec<String> = v.iter().map(|b| b.as_str().to_string()).collect();
        s.sort();
        s
    }
    fn scope(s: &TagScope) -> Option<Vec<String>> {
        match s {
            TagScope::Global => None,
            TagScope::Subtrees(v) => {
                let mut x: Vec<String> = v.iter().map(|b| b.as_str().to_string()).collect();
                x.sort();
                Some(x)
            }
        }
    }
    /// `a` = source device with AA (root) and BB (child of AA); `b` = receiver
    /// seeded from a's snapshot.
    fn seed() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("AA", "content", "a", None, 0).unwrap();
        a.apply_create_block("BB", "content", "b", Some("AA"), 0)
            .unwrap();
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        (a, b)
    }
    fn push(a: &LoroEngine, b: &mut LoroEngine) -> (Vec<String>, Vec<String>, Option<Vec<String>>) {
        let d = push_delta(a, b);
        (ids(&d.changed), ids(&d.purged), scope(&d.tag_scope))
    }
    /// Like [`push`] but hands back the whole [`ImportDelta`] so the
    /// rank-only tests can assert on `rank_only` too.
    fn push_delta(a: &LoroEngine, b: &mut LoroEngine) -> ImportDelta {
        let upd = a.export_update_since(&b.version_vector()).unwrap();
        b.import_with_changed_purged_tagscope(&upd).unwrap()
    }

    #[test]
    fn content_edit_changes_only_that_block() {
        let (mut a, mut b) = seed();
        a.apply_edit_content("BB", 0, 0, "X").unwrap();
        let (changed, purged, sc) = push(&a, &mut b);
        assert_eq!(changed, vec!["BB"], "only the edited block reprojects");
        assert!(purged.is_empty());
        assert_eq!(
            sc,
            Some(vec![]),
            "content edit does not touch tag inheritance"
        );
    }

    /// A definition change is classified, not a fallback: it names its
    /// key and reprojects no block.
    #[test]
    fn definition_change_names_its_key_and_changes_no_block() {
        let (mut a, mut b) = seed();
        let def = agaric_store::op::PropertyDefState {
            value_type: "date".into(),
            options: None,
            multiple: false,
            description: None,
        };
        a.apply_set_property_def("S", "due2", Some(&def)).unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(d.def_keys, vec!["S/due2"], "the slot the import wrote");
        assert!(ids(&d.changed).is_empty(), "no block reprojects");
        assert_eq!(
            d.tag_scope,
            TagScope::Subtrees(vec![]),
            "no whole-tree fallback"
        );
        assert_eq!(b.read_property_def("S", "due2").unwrap(), Some(def));
    }

    #[test]
    fn property_set_changes_only_that_block() {
        let (mut a, mut b) = seed();
        a.apply_set_property("BB", "k", Some("v")).unwrap();
        let (changed, purged, sc) = push(&a, &mut b);
        assert_eq!(changed, vec!["BB"]);
        assert!(purged.is_empty());
        assert_eq!(sc, Some(vec![]));
    }

    #[test]
    fn tag_add_changes_block_and_scopes_its_subtree() {
        let (mut a, mut b) = seed();
        a.apply_add_tag("AA", "T1").unwrap();
        let (changed, purged, sc) = push(&a, &mut b);
        assert_eq!(changed, vec!["AA"]);
        assert!(purged.is_empty());
        assert_eq!(
            sc,
            Some(vec!["AA".to_string()]),
            "AA's subtree re-inherits the new tag"
        );
    }

    #[test]
    fn create_child_appended_reprojects_only_the_new_block() {
        let (mut a, mut b) = seed();
        // AA's children are [BB]; CC is APPENDED at index 1, so BB (index 0)
        // keeps its dense rank, so BB must not be reprojected.
        a.apply_create_block("CC", "content", "c", Some("AA"), 1)
            .unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.changed),
            vec!["CC"],
            "an append shifts no sibling rank; only the new child reprojects (#3162)",
        );
        assert!(
            d.rank_only.is_empty(),
            "no sibling shifted, so nothing is rank-only",
        );
        assert!(d.purged.is_empty());
        assert_eq!(
            scope(&d.tag_scope),
            Some(vec!["CC".to_string()]),
            "new node re-inherits ancestor tags"
        );
    }

    #[test]
    fn restoring_a_block_scopes_its_subtree_7775() {
        let (mut a, mut b) = seed();
        a.apply_delete_block("AA", "5").unwrap();
        push(&a, &mut b);
        a.apply_restore_block("AA").unwrap();
        let (_, _, sc) = push(&a, &mut b);
        assert_eq!(sc, Some(vec!["AA".to_string()]));
    }

    /// Inserting into the MIDDLE of a sibling group reprojects the new
    /// block plus exactly the siblings at or after the insertion slot — never
    /// the ones before it, whose dense rank provably did not move.
    #[test]
    fn create_child_in_middle_reprojects_only_shifted_siblings_3162() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("P", "content", "p", None, 0).unwrap();
        for (i, id) in ["C0", "C1", "C2", "C3"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "c", Some("P"), i)
                .unwrap();
        }
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();

        // Insert NEW at index 2 → C0/C1 keep ranks 0/1; C2/C3 shift to 3/4.
        a.apply_create_block_at("NEW", "content", "n", Some("P"), 2)
            .unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.changed),
            vec!["C2", "C3", "NEW"],
            "only the siblings at/after the insertion slot shift rank (#3162)",
        );
        assert_eq!(
            ids(&d.rank_only),
            vec!["C2", "C3"],
            "the shifted siblings need only their `position` refreshed; the \
             newly created block always needs the full projection",
        );
    }

    /// The O(n^2) case: a create at `TreeParentId::Root` must not reproject
    /// EVERY root-level block in the space. An append must touch exactly one.
    #[test]
    fn root_append_does_not_reproject_the_root_sibling_group_3162() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        for i in 0..12 {
            a.apply_create_block_at(&format!("R{i:02}"), "content", "r", None, i)
                .unwrap();
        }
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();

        a.apply_create_block_at("R99", "content", "r", None, 12)
            .unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.changed),
            vec!["R99"],
            "an inbound root-level append must not scale with the root sibling \
             group (#3162)",
        );
        assert!(d.rank_only.is_empty());
    }

    /// Moves affect TWO sibling groups, each from its own slot: the OLD
    /// parent from the vacated index, the NEW parent from the insertion index.
    /// Siblings before either slot must be left alone.
    #[test]
    fn cross_parent_move_narrows_both_sibling_groups_3162() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("P", "content", "p", None, 0).unwrap();
        a.apply_create_block("Q", "content", "q", None, 1).unwrap();
        for (i, id) in ["P0", "P1", "P2"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "c", Some("P"), i)
                .unwrap();
        }
        for (i, id) in ["Q0", "Q1", "Q2"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "c", Some("Q"), i)
                .unwrap();
        }
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();

        // P1 (old index 1 under P) moves to index 1 under Q.
        // Old group: P2 shifts down (P0 does not). New group: Q1, Q2 shift up
        // (Q0 does not).
        a.apply_move_block_to("P1", Some("Q"), 1).unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.changed),
            vec!["P1", "P2", "Q1", "Q2"],
            "both groups narrow to the siblings after their own slot; P0 and Q0 \
             keep their ranks (#3162)",
        );
        assert_eq!(
            ids(&d.rank_only),
            vec!["P2", "Q1", "Q2"],
            "the moved block itself is structural and always fully reprojected",
        );
    }

    /// A delete shifts only the siblings AFTER the vacated slot.
    #[test]
    fn delete_narrows_old_sibling_group_3162() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("P", "content", "p", None, 0).unwrap();
        for (i, id) in ["C0", "C1", "C2", "C3"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "c", Some("P"), i)
                .unwrap();
        }
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();

        a.apply_purge_block("C1").unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.purged),
            vec!["C1"],
            "the hard-purged block is reported through the purged delta",
        );
        assert_eq!(
            ids(&d.changed),
            vec!["C2", "C3"],
            "only the siblings after the vacated slot shift rank (#3162)",
        );
        assert_eq!(ids(&d.rank_only), vec!["C2", "C3"]);
    }

    /// The rank-only hint must never swallow a block that ALSO changed
    /// for another reason in the same import: the consumer skips the property /
    /// tag / soft-delete passes for rank-only members, so a mis-classification
    /// there is silent CRDT-vs-SQL divergence.
    #[test]
    fn rank_only_excludes_siblings_with_a_real_change_3162() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("P", "content", "p", None, 0).unwrap();
        for (i, id) in ["C0", "C1", "C2"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "c", Some("P"), i)
                .unwrap();
        }
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();

        // One update carrying BOTH a rank shift (insert at 0) and a property
        // edit on one of the shifted siblings.
        a.apply_create_block_at("NEW", "content", "n", Some("P"), 0)
            .unwrap();
        a.apply_set_property("C1", "k", Some("v")).unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.changed),
            vec!["C0", "C1", "C2", "NEW"],
            "insertion at index 0 shifts the whole group",
        );
        assert_eq!(
            ids(&d.rank_only),
            vec!["C0", "C2"],
            "C1 also had a property change, so it must keep the FULL projection",
        );
    }

    #[test]
    fn move_block_reprojects_moved_node_and_shifted_new_siblings() {
        let (mut a, mut b) = seed();
        a.apply_create_block("CC", "content", "c", None, 1).unwrap();
        let _ = push(&a, &mut b); // sync the create
        // Root is [AA, CC]; BB (AA's only child) moves to root and lands
        // BETWEEN them, giving [AA, BB, CC].
        a.apply_move_block("BB", None, 0).unwrap(); // BB: child of AA -> root
        let d = push_delta(&a, &mut b);
        let changed = ids(&d.changed);
        assert!(changed.contains(&"BB".to_string()), "moved node reprojects");
        assert!(
            changed.contains(&"CC".to_string()),
            "CC sits after the insertion slot, so its dense rank shifts 1 -> 2, \
             got {changed:?}",
        );
        // AA is BEFORE the insertion slot in the new-parent group, so
        // its rank stays 0 — reprojecting it was pure waste. AA is also the
        // OLD parent, whose remaining sibling group is now empty, so nothing
        // shifts there either.
        assert!(
            !changed.contains(&"AA".to_string()),
            "AA's rank did not move; it must not be reprojected (#3162), got {changed:?}",
        );
        assert_eq!(
            ids(&d.rank_only),
            vec!["CC"],
            "CC only needs its `position` refreshed; BB moved, so it is \
             structural and fully reprojected",
        );
        assert!(d.purged.is_empty());
        assert_eq!(
            scope(&d.tag_scope),
            Some(vec!["BB".to_string()]),
            "moved subtree re-inherits new ancestors"
        );
    }

    #[test]
    fn soft_delete_changes_seed_only() {
        let (mut a, mut b) = seed();
        a.apply_delete_block("BB", "2026-01-01T00:00:00Z").unwrap();
        let (changed, purged, sc) = push(&a, &mut b);
        assert_eq!(changed, vec!["BB"], "Pass C cascades from the seed in SQL");
        assert!(purged.is_empty());
        assert_eq!(sc, Some(vec![]));
    }

    #[test]
    fn purge_reports_purged_excludes_from_changed() {
        let (mut a, mut b) = seed();
        a.apply_purge_block("BB").unwrap(); // BB is a leaf child of AA
        let (changed, purged, sc) = push(&a, &mut b);
        assert_eq!(purged, vec!["BB"]);
        assert!(
            !changed.contains(&"BB".to_string()),
            "purged block is not in the live changed set, got {changed:?}",
        );
        assert_eq!(
            sc,
            Some(vec![]),
            "purged subtree handled by Pass D, not a tag recompute",
        );
    }

    #[test]
    fn duplicate_update_short_circuits() {
        let (mut a, mut b) = seed();
        a.apply_edit_content("BB", 0, 0, "X").unwrap();
        let _ = push(&a, &mut b);
        let upd = a.export_update_since(&b.version_vector()).unwrap();
        let d = b.import_with_changed_purged_tagscope(&upd).unwrap();
        assert!(d.changed.is_empty() && d.purged.is_empty() && d.rank_only.is_empty());
        assert_eq!(d.tag_scope, TagScope::Subtrees(vec![]));
    }

    /// a non-structural edit takes the `rebuild_index`-skipping
    /// fast path, yet `self.index` stays correct across it — proven by sandwiching
    /// the skipped-rebuild content edit between two STRUCTURAL ops on the same
    /// block. If the edit had left the index stale, resolving / moving `CC`
    /// afterwards would break.
    #[test]
    fn fast_path_edit_preserves_index_across_structural_ops() {
        let (mut a, mut b) = seed(); // AA(root), BB(child of AA)

        // Structural: create CC under AA (takes the rebuild path → CC indexed).
        a.apply_create_block("CC", "content", "c", Some("AA"), 1)
            .unwrap();
        let _ = push(&a, &mut b);
        assert_eq!(b.count_alive_blocks().unwrap(), 3);

        // Non-structural: edit CC's content (no Tree diff → skips rebuild_index).
        a.apply_edit_content("CC", 0, 0, "x").unwrap();
        let (changed, purged, _) = push(&a, &mut b);
        assert_eq!(changed, vec!["CC"]);
        assert!(purged.is_empty());

        // Structural again: move CC to the root. CC must still be in the index
        // after the rebuild-skipped edit, or this resolves/moves the wrong node.
        a.apply_move_block("CC", None, 0).unwrap();
        let (changed2, _purged2, _) = push(&a, &mut b);
        assert!(
            changed2.contains(&"CC".to_string()),
            "moved CC must resolve after a rebuild-skipped edit, got {changed2:?}",
        );
        assert_eq!(b.count_alive_blocks().unwrap(), 3);
    }

    // -----------------------------------------------------------------------
    // The `rank_only` contract checked against
    // ENGINE STATE, not against the resolver's own bookkeeping.
    //
    // The consumer (`import_and_project`) skips the property / tag /
    // soft-delete passes for every `rank_only` member, so a block that is
    // classified rank-only while some OTHER projected column also changed is
    // silent CRDT-vs-SQL divergence — no test goes red, the data is just
    // wrong. These tests take a full before/after snapshot of every live
    // block's projected state on the receiver and assert the contract
    // directly.
    // -----------------------------------------------------------------------

    /// Everything the SQL projection derives from the engine for one block:
    /// the four core columns (Pass A), the typed properties (Pass A-props),
    /// the direct tags (Pass B) and the soft-delete seed (Pass C).
    type ProjectedState = (
        Option<(String, String, Option<String>, i64)>,
        Vec<(String, PropertyValue)>,
        Vec<String>,
        Option<String>,
    );

    /// Snapshot the projected state of every live block in `e`.
    fn projected_state(e: &LoroEngine) -> std::collections::BTreeMap<String, ProjectedState> {
        let mut out = std::collections::BTreeMap::new();
        for bid in e.enumerate_live_preorder() {
            let id = bid.as_str().to_string();
            let core = e.read_block(&id).unwrap().map(|s| {
                (
                    s.block_type.clone(),
                    s.content.clone(),
                    s.parent_id.clone(),
                    s.position,
                )
            });
            let mut props = e.read_all_properties_typed(&id).unwrap();
            props.sort_by(|x, y| x.0.cmp(&y.0));
            let mut tags = e.read_tags(&id).unwrap();
            tags.sort();
            let del = e.read_deleted_at(&id).unwrap();
            out.insert(id, (core, props, tags, del));
        }
        out
    }

    /// Assert the two load-bearing invariants of the rank-only narrowing:
    ///
    /// 1. every live block whose projected state changed AT ALL is in
    ///    `changed` (the narrowing must not drop a genuinely-changed block);
    /// 2. every block in `rank_only` had ONLY its dense `position` change.
    fn assert_rank_only_contract(
        before: &std::collections::BTreeMap<String, ProjectedState>,
        after: &std::collections::BTreeMap<String, ProjectedState>,
        d: &ImportDelta,
        label: &str,
    ) {
        let changed: std::collections::HashSet<String> = ids(&d.changed).into_iter().collect();
        let rank_only: std::collections::HashSet<String> = ids(&d.rank_only).into_iter().collect();
        assert!(
            rank_only.is_subset(&changed),
            "{label}: `rank_only` must be a subset of `changed`; \
             rank_only={rank_only:?} changed={changed:?}",
        );
        for (id, aft) in after {
            let Some(bef) = before.get(id) else {
                // Newly live block: must be in `changed`, never rank-only.
                assert!(
                    changed.contains(id),
                    "{label}: new block {id} not in changed"
                );
                assert!(
                    !rank_only.contains(id),
                    "{label}: new block {id} is rank-only"
                );
                continue;
            };
            if bef != aft {
                assert!(
                    changed.contains(id),
                    "{label}: {id} changed projected state but is NOT in `changed`\n\
                     before={bef:?}\nafter={aft:?}",
                );
            }
            if rank_only.contains(id) {
                let (bc, bp, bt, bd) = bef;
                let (ac, ap, at, ad) = aft;
                assert_eq!(
                    bp, ap,
                    "{label}: {id} is rank-only but its PROPERTIES changed \
                     (Pass A-props is skipped for it ⇒ silent divergence)",
                );
                assert_eq!(
                    bt, at,
                    "{label}: {id} is rank-only but its TAGS changed \
                     (Pass B is skipped for it ⇒ silent divergence)",
                );
                assert_eq!(
                    bd, ad,
                    "{label}: {id} is rank-only but its deleted_at seed changed \
                     (Pass C is skipped for it ⇒ silent divergence)",
                );
                // Core columns: only `position` may differ.
                let (bt_, bcont, bpar, _) = bc.clone().expect("live before");
                let (at_, acont, apar, _) = ac.clone().expect("live after");
                assert_eq!(bt_, at_, "{label}: {id} rank-only but block_type changed");
                assert_eq!(bcont, acont, "{label}: {id} rank-only but content changed");
                assert_eq!(bpar, apar, "{label}: {id} rank-only but parent_id changed");
            }
        }
    }

    /// Build a receiver seeded from `a`'s snapshot.
    fn receiver(a: &LoroEngine) -> LoroEngine {
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        b
    }

    /// A parent `P` with children C0..C5 plus a second parent `Q` with Q0..Q2,
    /// both at root, all carrying a property and a tag so a mis-classification
    /// has something to lose.
    fn adversarial_seed() -> LoroEngine {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block_at("P", "content", "p", None, 0)
            .unwrap();
        a.apply_create_block_at("Q", "content", "q", None, 1)
            .unwrap();
        for (i, id) in ["C0", "C1", "C2", "C3", "C4", "C5"].iter().enumerate() {
            a.apply_create_block_at(id, "content", id, Some("P"), i)
                .unwrap();
            a.apply_set_property(id, "k", Some(id)).unwrap();
            a.apply_add_tag(id, &format!("T{i}")).unwrap();
        }
        for (i, id) in ["Q0", "Q1", "Q2"].iter().enumerate() {
            a.apply_create_block_at(id, "content", id, Some("Q"), i)
                .unwrap();
        }
        a
    }

    /// Backwards same-parent reorder: C4 (index 4) moves to index 1. The
    /// travelled span is [1, 4]; `min(index, old_index)` must cover all of it,
    /// and C0 (before the span) must be left alone.
    #[test]
    fn adversarial_same_parent_backward_move_covers_travelled_span_3162() {
        let mut a = adversarial_seed();
        let mut b = receiver(&a);
        let before = projected_state(&b);

        a.apply_move_block_to("C4", Some("P"), 1).unwrap();
        let d = push_delta(&a, &mut b);
        let after = projected_state(&b);
        assert_rank_only_contract(&before, &after, &d, "backward same-parent move");

        // `apply_move_block_to` uses `LoroTree::mov_to` semantics — the index
        // is the slot among the OTHER children — so C4 lands at 1 and the
        // group becomes [C0, C4, C1, C2, C3, C5]. min(index=1, old_index=4)=1,
        // so the walk starts at 1 and covers the whole travelled span. C5 is
        // swept in as well even though its rank is unchanged: the minimum is a
        // safe over-approximation, never an under-one. That costs one no-op
        // `position` upsert, which is the point of the rank-only path.
        assert_eq!(
            ids(&d.changed),
            vec!["C1", "C2", "C3", "C4", "C5"],
            "the travelled span [1,4] reprojects (plus a conservative tail); \
             C0, before the span, is left alone",
        );
        assert_eq!(
            ids(&d.rank_only),
            vec!["C1", "C2", "C3", "C5"],
            "the moved node itself is structural",
        );
        // C0 is before the span: independently confirm its rank did not move.
        assert_eq!(before["C0"].0, after["C0"].0);
        assert_eq!(before["C5"].0, after["C5"].0, "C5 was a no-op reprojection");
    }

    /// Cross-parent move whose DESTINATION index is lower than the source
    /// index: C5 (index 5 under P) → index 0 under Q. The old group narrows
    /// from 5 (nothing after it), the new group from 0 (everything).
    #[test]
    fn adversarial_cross_parent_move_to_lower_index_3162() {
        let mut a = adversarial_seed();
        let mut b = receiver(&a);
        let before = projected_state(&b);

        a.apply_move_block_to("C5", Some("Q"), 0).unwrap();
        let d = push_delta(&a, &mut b);
        let after = projected_state(&b);
        assert_rank_only_contract(&before, &after, &d, "cross-parent move to lower index");

        assert_eq!(
            ids(&d.changed),
            vec!["C5", "Q0", "Q1", "Q2"],
            "old group had nothing after the vacated tail slot; new group \
             shifts entirely",
        );
        assert_eq!(ids(&d.rank_only), vec!["Q0", "Q1", "Q2"]);
        for c in ["C0", "C1", "C2", "C3", "C4"] {
            assert_eq!(
                before[c].0, after[c].0,
                "{c} is before the vacated slot; its rank must not move",
            );
        }

        // Same shape, but with live siblings AFTER the vacated slot too: C1
        // (index 1 under P) → index 0 under Q. Destination index (0) is lower
        // than the source index (1), and BOTH groups have members that shift.
        let mut a = adversarial_seed();
        let mut b = receiver(&a);
        let before = projected_state(&b);
        a.apply_move_block_to("C1", Some("Q"), 0).unwrap();
        let d = push_delta(&a, &mut b);
        let after = projected_state(&b);
        assert_rank_only_contract(&before, &after, &d, "cross-parent move, both groups shift");
        assert_eq!(
            ids(&d.changed),
            vec!["C1", "C2", "C3", "C4", "C5", "Q0", "Q1", "Q2"],
            "old group narrows from the vacated slot 1, new group from 0",
        );
        assert_eq!(
            ids(&d.rank_only),
            vec!["C2", "C3", "C4", "C5", "Q0", "Q1", "Q2"],
        );
        assert_eq!(
            before["C0"].0, after["C0"].0,
            "C0 precedes the vacated slot and must be untouched",
        );
    }

    /// The silent-divergence shape the review was hunting: a rank shift and a
    /// REAL change to the same block, arriving in ONE import. One case per
    /// channel the resolver claims to exclude — content, tag, soft-delete.
    #[test]
    fn adversarial_rank_shift_plus_real_change_same_import_3162() {
        // (a) content edit on a shifted sibling.
        {
            let mut a = adversarial_seed();
            let mut b = receiver(&a);
            let before = projected_state(&b);
            a.apply_create_block_at("NEW", "content", "n", Some("P"), 0)
                .unwrap();
            a.apply_edit_content("C3", 0, 0, "Z").unwrap();
            let d = push_delta(&a, &mut b);
            let after = projected_state(&b);
            assert_rank_only_contract(&before, &after, &d, "rank shift + content edit");
            assert!(
                !ids(&d.rank_only).contains(&"C3".to_string()),
                "C3's content changed; it must not be demoted to rank-only",
            );
        }
        // (b) tag add on a shifted sibling.
        {
            let mut a = adversarial_seed();
            let mut b = receiver(&a);
            let before = projected_state(&b);
            a.apply_create_block_at("NEW", "content", "n", Some("P"), 0)
                .unwrap();
            a.apply_add_tag("C3", "TX").unwrap();
            let d = push_delta(&a, &mut b);
            let after = projected_state(&b);
            assert_rank_only_contract(&before, &after, &d, "rank shift + tag add");
            assert!(
                !ids(&d.rank_only).contains(&"C3".to_string()),
                "C3's tags changed; Pass B is skipped for rank-only members",
            );
        }
        // (c) soft-delete of a shifted sibling (a live tree node, so it still
        //     takes part in the sibling group).
        {
            let mut a = adversarial_seed();
            let mut b = receiver(&a);
            let before = projected_state(&b);
            a.apply_create_block_at("NEW", "content", "n", Some("P"), 0)
                .unwrap();
            a.apply_delete_block("C3", "1767225600000").unwrap();
            let d = push_delta(&a, &mut b);
            let after = projected_state(&b);
            assert_rank_only_contract(&before, &after, &d, "rank shift + soft delete");
            assert!(
                !ids(&d.rank_only).contains(&"C3".to_string()),
                "C3's deleted_at seed changed; Pass C is skipped for rank-only \
                 members",
            );
        }
        // (d) property delete on a shifted sibling.
        {
            let mut a = adversarial_seed();
            let mut b = receiver(&a);
            let before = projected_state(&b);
            a.apply_create_block_at("NEW", "content", "n", Some("P"), 0)
                .unwrap();
            a.apply_delete_property("C3", "k").unwrap();
            let d = push_delta(&a, &mut b);
            let after = projected_state(&b);
            assert_rank_only_contract(&before, &after, &d, "rank shift + property delete");
            assert!(!ids(&d.rank_only).contains(&"C3".to_string()));
        }
    }

    /// Many structural items in ONE import, deliberately ordered so the diff
    /// sequence touches high indices before low ones. This is the case where
    /// a "min index" summary would break if Loro's indices were against the
    /// ORIGINAL state rather than the incrementally-mutated one.
    #[test]
    fn adversarial_mixed_batch_single_import_3162() {
        let mut a = adversarial_seed();
        let mut b = receiver(&a);
        let before = projected_state(&b);

        // High index first, then progressively lower ones, mixed kinds.
        a.apply_purge_block("C5").unwrap(); // remove at 5
        a.apply_move_block_to("C4", Some("Q"), 2).unwrap(); // move out at 4, in at 2
        a.apply_create_block_at("N3", "content", "n3", Some("P"), 3)
            .unwrap(); // insert at 3
        a.apply_move_block_to("C0", Some("P"), 2).unwrap(); // same-parent 0 -> 2
        a.apply_set_property("C2", "k", Some("v2")).unwrap();
        a.apply_add_tag("Q0", "TQ").unwrap();
        a.apply_delete_block("Q2", "1767225600000").unwrap();

        let d = push_delta(&a, &mut b);
        let after = projected_state(&b);
        assert_rank_only_contract(&before, &after, &d, "mixed batch, one import");
        assert_eq!(ids(&d.purged), vec!["C5"]);
    }

    /// The narrowing lemma stated as a direct property: for EVERY live block
    /// the receiver did not put in `changed`, the block's projected state is
    /// byte-identical before and after. Driven over a deterministic pseudo
    /// random walk of structural + content ops so the diff sequences are not
    /// hand-picked.
    #[test]
    fn adversarial_narrowing_lemma_property_walk_3162() {
        let mut a = adversarial_seed();
        let mut b = receiver(&a);
        // xorshift so the walk is reproducible without a dev-dependency.
        let mut s: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = move || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            s
        };
        // Uniform-enough index pick without any lossy cast.
        fn pick(r: u64, n: usize) -> usize {
            usize::try_from(r % u64::try_from(n).expect("n fits u64")).expect("fits usize")
        }
        let parents = ["P", "Q"];
        let mut created = 0usize;
        for round in 0..40 {
            let before = projected_state(&b);
            // 1-3 ops per import so single diffs carry several items.
            let ops = 1 + pick(next(), 3);
            for _ in 0..ops {
                let live: Vec<String> = a
                    .enumerate_live_preorder()
                    .iter()
                    .map(|x| x.as_str().to_string())
                    .filter(|x| x != "P" && x != "Q")
                    .collect();
                if live.is_empty() {
                    break;
                }
                let victim = live[pick(next(), live.len())].clone();
                let parent = parents[pick(next(), 2)];
                let slots = a.enumerate_live_preorder().len();
                match next() % 6 {
                    0 => {
                        created += 1;
                        let id = format!("X{created:03}");
                        let idx = pick(next(), slots.max(1));
                        let _ = a.apply_create_block_at(&id, "content", &id, Some(parent), idx);
                    }
                    1 => {
                        let idx = pick(next(), slots.max(1));
                        let _ = a.apply_move_block_to(&victim, Some(parent), idx);
                    }
                    2 => {
                        let _ = a.apply_purge_block(&victim);
                    }
                    3 => {
                        let _ = a.apply_set_property(&victim, "k", Some(&format!("r{round}")));
                    }
                    4 => {
                        let _ = a.apply_add_tag(&victim, &format!("TT{round}"));
                    }
                    _ => {
                        let _ = a.apply_edit_content(&victim, 0, 0, "z");
                    }
                }
            }
            let d = push_delta(&a, &mut b);
            let after = projected_state(&b);
            assert_rank_only_contract(&before, &after, &d, &format!("property walk round {round}"));
        }
    }

    /// The `Vec<BlockId>` wrapper hands back the same changed set as the full
    /// delta — parent first — and really imports.
    #[test]
    fn import_with_changed_blocks_returns_the_changed_set_parent_first() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("AA", "content", "a", None, 0).unwrap();
        a.apply_create_block("BB", "content", "b", Some("AA"), 0)
            .unwrap();
        let mut b = LoroEngine::new();
        let changed = b
            .import_with_changed_blocks(&a.export_snapshot().unwrap())
            .unwrap();
        let changed: Vec<String> = changed.iter().map(|x| x.as_str().to_string()).collect();
        assert_eq!(changed, vec!["AA", "BB"]);
        assert_eq!(
            b.count_alive_blocks().unwrap(),
            2,
            "the wrapper imports, not just reports"
        );
    }

    /// `changed` is ordered by tree depth FIRST, block id second — a plain id
    /// sort would put this leaf before its grandparent and break the caller's
    /// `parent_id` self-FK.
    #[test]
    fn changed_set_is_ordered_by_depth_before_id() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("ZZ", "content", "root", None, 0)
            .unwrap();
        a.apply_create_block("MM", "content", "mid", Some("ZZ"), 0)
            .unwrap();
        a.apply_create_block("AA", "content", "leaf", Some("MM"), 0)
            .unwrap();
        let mut b = LoroEngine::new();
        let upd = a.export_update_since(&b.version_vector()).unwrap();
        let d = b.import_with_changed_purged_tagscope(&upd).unwrap();
        let order: Vec<String> = d.changed.iter().map(|x| x.as_str().to_string()).collect();
        assert_eq!(
            order,
            vec!["ZZ", "MM", "AA"],
            "depths 0, 1, 2 — parent before child, whatever the ids sort to"
        );
    }

    /// Tag-scope roots are deduplicated against EVERY ancestor, not just the
    /// direct parent: `CC` is two hops below the other root `AA`.
    #[test]
    fn tag_scope_drops_a_root_whose_grandparent_is_also_a_root() {
        let (mut a, mut b) = seed(); // AA → BB
        a.apply_create_block("CC", "content", "c", Some("BB"), 0)
            .unwrap();
        a.apply_add_tag("AA", "T1").unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(ids(&d.changed), vec!["AA", "CC"]);
        assert_eq!(
            scope(&d.tag_scope),
            Some(vec!["AA".to_string()]),
            "CC's subtree lies inside AA's, two hops up — AA's recompute covers it"
        );
    }

    /// A diff on a root container this resolver does not know (a peer on a
    /// newer build) is the fallback shape: every live block reprojects and the
    /// inherited-tag cache is rebuilt globally, even though no tree node
    /// changed.
    #[test]
    fn unknown_root_container_forces_the_global_fallback() {
        let (a, mut b) = seed();
        a.doc
            .get_map("future_root")
            .insert("k", LoroValue::from(1_i64))
            .unwrap();
        a.doc.commit();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            ids(&d.changed),
            vec!["AA", "BB"],
            "unrecognised diff ⇒ brute-force reproject of the whole live tree"
        );
        assert_eq!(d.tag_scope, TagScope::Global);
        assert!(d.purged.is_empty());
    }

    /// Engine metadata (the format-version stamp) is not a block: a delta that
    /// carries it alongside a content edit still resolves to just that block.
    #[test]
    fn engine_meta_stamp_in_an_update_does_not_force_the_fallback() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("AA", "content", "a", None, 0).unwrap();
        a.apply_create_block("BB", "content", "b", Some("AA"), 0)
            .unwrap();
        // Seed from an UPDATE, so no format-version stamp has crossed yet.
        let mut b = LoroEngine::new();
        b.import(&a.export_update_since(&b.version_vector()).unwrap())
            .unwrap();
        assert_eq!(
            LoroEngine::read_format_version(&b.doc.get_map(ENGINE_META_ROOT)),
            None,
            "precondition: b is unstamped"
        );

        // One content edit plus the stamp `export_snapshot` writes into
        // `engine_meta`, in the same delta.
        a.apply_edit_content("BB", 0, 0, "X").unwrap();
        let _ = a.export_snapshot().unwrap();
        let d = push_delta(&a, &mut b);
        assert_eq!(
            LoroEngine::read_format_version(&b.doc.get_map(ENGINE_META_ROOT)),
            Some(i64::from(ENGINE_FORMAT_VERSION)),
            "precondition: the delta carried the stamp"
        );
        assert_eq!(
            ids(&d.changed),
            vec!["BB"],
            "engine metadata is not a block: only the edited block reprojects"
        );
        assert_eq!(d.tag_scope, TagScope::Subtrees(vec![]));
    }

    /// A non-structural delta landing on a position-scheme doc triggers the one-time
    /// sibling-order migration, whose reorders are NOT in the captured diff.
    /// The resolver must then fall back to the whole live tree — the fast path
    /// would project only the edited block and leave the migrated ranks stale.
    #[test]
    fn legacy_migration_on_a_non_structural_import_falls_back_globally() {
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        b.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            b.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        b.force_legacy_scheme_for_test(&[("A", 3), ("B", 2), ("C", 1)]);
        // A content-only delta from a staging fork: no tree diff, no unknown
        // container.
        let mut staged = b.fork_staging().unwrap();
        staged.apply_edit_content("B", 0, 0, "X").unwrap();
        let blob = staged.export_update_since(&b.version_vector()).unwrap();

        let d = b.import_with_changed_purged_tagscope(&blob).unwrap();
        assert_eq!(
            b.list_children_walk("P").unwrap(),
            vec!["C", "B", "A"],
            "the import ran the migration"
        );
        let order: Vec<String> = d.changed.iter().map(|x| x.as_str().to_string()).collect();
        assert_eq!(
            order,
            vec!["P", "C", "B", "A"],
            "migration reordered siblings outside the diff ⇒ every live block, pre-order"
        );
        assert_eq!(d.tag_scope, TagScope::Global);
    }

    /// `blob` with a byte of its header checksum flipped: loro's batch metadata
    /// still decodes it, and the import of its body fails.
    fn broken_checksum(blob: &[u8]) -> Vec<u8> {
        let mut poison = blob.to_vec();
        poison[18] ^= 0xFF;
        poison
    }

    /// From `seed`: a purge of BB, then an edit of AA, as two update blobs.
    fn purge_then_edit(a: &mut LoroEngine, b: &LoroEngine) -> (Vec<u8>, Vec<u8>) {
        let since = b.version_vector();
        a.apply_purge_block("BB").unwrap();
        let purge = a.export_update_since(&since).unwrap();
        let after_purge = a.version_vector();
        a.apply_edit_content("AA", 0, 0, "X").unwrap();
        (purge, a.export_update_since(&after_purge).unwrap())
    }

    fn is_import_error(error: &AppError) -> bool {
        matches!(error, AppError::Validation { message, .. }
            if message.starts_with("loro: import_with_changed_blocks"))
    }

    /// A batch that fails after one blob landed still resolves that
    /// blob's purge, and carries the error in `failed`.
    #[test]
    fn failed_batch_resolves_the_blob_that_landed_7075() {
        let (mut a, mut b) = seed();
        let (purge, edit) = purge_then_edit(&mut a, &b);

        let d = b
            .import_batch_with_changed_purged_tagscope(&[purge, broken_checksum(&edit)])
            .expect("a batch that landed a blob resolves it");

        assert_eq!(ids(&d.purged), vec!["BB"], "the landed purge");
        assert_eq!(ids(&d.changed), Vec::<String>::new());
        assert!(
            d.failed.as_ref().is_some_and(is_import_error),
            "the broken blob's error, got {:?}",
            d.failed
        );
        assert_eq!(b.read_block("BB").unwrap(), None);
        assert_eq!(b.read_block("AA").unwrap().unwrap().content, "a");
    }

    /// A batch in which no blob lands is an `Err`, not an empty delta.
    #[test]
    fn failed_batch_that_landed_nothing_is_an_error() {
        let (mut a, mut b) = seed();
        let (purge, edit) = purge_then_edit(&mut a, &b);
        let before = b.doc.oplog_frontiers();

        let result = b.import_batch_with_changed_purged_tagscope(&[
            broken_checksum(&purge),
            broken_checksum(&edit),
        ]);

        assert!(
            result.as_ref().is_err_and(is_import_error),
            "got {result:?}"
        );
        assert_eq!(
            b.doc.oplog_frontiers(),
            before,
            "precondition: nothing landed"
        );
    }
}

#[cfg(test)]
mod parent_id_ancestor_tests {
    //! `ancestors_outside` names the untouched ancestors of a changed
    //! set so the inbound SQL projection can fill the `blocks.parent_id` self-FK
    //! holes an incremental diff leaves behind.
    use super::*;

    fn ids(v: &[agaric_core::ulid::BlockId]) -> Vec<String> {
        v.iter().map(|b| b.as_str().to_string()).collect()
    }

    /// AA (root) → BB → { CC, DD }.
    fn chain() -> LoroEngine {
        let mut e = LoroEngine::with_peer_id("DEV-A").unwrap();
        e.apply_create_block("AA", "content", "root", None, 0)
            .unwrap();
        e.apply_create_block("BB", "content", "mid", Some("AA"), 0)
            .unwrap();
        e.apply_create_block("CC", "content", "leaf", Some("BB"), 0)
            .unwrap();
        e.apply_create_block("DD", "content", "leaf-2", Some("BB"), 1)
            .unwrap();
        e
    }

    /// A one-block changed set (the shape an incremental inbound update
    /// produces) yields its WHOLE chain, root-first — the order the projection
    /// needs for the `parent_id` self-FK.
    #[test]
    fn ancestors_outside_returns_the_whole_chain_root_first() {
        let e = chain();
        assert_eq!(ids(&e.ancestors_outside(&["CC"])), vec!["AA", "BB"]);
    }

    /// Two siblings share a chain: each ancestor is returned once, still
    /// parent-before-child, and the second walk stops at the first already-
    /// visited ancestor rather than re-climbing.
    #[test]
    fn ancestors_outside_dedupes_a_shared_chain() {
        let e = chain();
        assert_eq!(ids(&e.ancestors_outside(&["DD", "CC"])), vec!["AA", "BB"]);
    }

    /// Ancestors the import already changed are excluded (the caller projects
    /// them anyway) — but the walk keeps climbing PAST them, or a changed
    /// parent's own missing parent would still dangle.
    #[test]
    fn ancestors_outside_climbs_past_ancestors_in_the_changed_set() {
        let e = chain();
        assert_eq!(ids(&e.ancestors_outside(&["CC", "BB"])), vec!["AA"]);
        assert!(
            e.ancestors_outside(&["AA", "BB", "CC"]).is_empty(),
            "a whole-tree changed set (snapshot import) needs no backfill"
        );
    }

    /// The output is ordered parent-before-child among the ids it RETURNS, but
    /// not relative to the input set: climbing past an in-input ancestor emits
    /// that ancestor's descendants ahead of it. `AA→BB→CC→DD` with the changed
    /// set `[BB, DD]` returns `["AA", "CC"]`, so the caller's `returned ++
    /// changed` sequence is `[AA, CC, BB, DD]` — `CC` before its parent `BB`.
    ///
    /// Pinned deliberately: the inbound projection relies on `PRAGMA
    /// defer_foreign_keys = ON` for exactly this shape, and a future reader who
    /// believes the merged order is FK-safe would be entitled to delete the
    /// pragma.
    #[test]
    fn ancestors_outside_is_not_globally_depth_ordered_vs_the_input() {
        let mut e = LoroEngine::with_peer_id("DEV-A").unwrap();
        e.apply_create_block("AA", "content", "root", None, 0)
            .unwrap();
        e.apply_create_block("BB", "content", "mid", Some("AA"), 0)
            .unwrap();
        e.apply_create_block("CC", "content", "deep", Some("BB"), 0)
            .unwrap();
        e.apply_create_block("DD", "content", "deepest", Some("CC"), 0)
            .unwrap();
        assert_eq!(
            ids(&e.ancestors_outside(&["BB", "DD"])),
            vec!["AA", "CC"],
            "CC is returned even though its parent BB is only in the input set"
        );
    }

    /// A parent whose `block_id` cannot be read truncates the walk, and
    /// that truncation is now REPORTED instead of vanishing.
    ///
    /// Corrupt-document condition, but it degrades exactly what the report provides:
    /// the ancestors above the bad node are never named, so the inbound
    /// projection is back to a dangling `parent_id` and a bare `(code: 787)`
    /// with nothing in the log saying the walk stopped short.
    ///
    /// The fixture also pins the POISONING the issue describes, which is what
    /// makes the silence expensive. `visited` is shared across input chains, so
    /// once `CC`'s walk records `BB` and then dies on `AA`, `DD`'s walk stops at
    /// `BB` on the ordinary already-visited break — a break that is only correct
    /// under the assumption "everything above `BB` was already emitted", which
    /// the truncation falsified. `AA` is therefore missing for BOTH inputs.
    #[test]
    fn ancestors_outside_reports_a_walk_truncated_by_an_unreadable_parent_4111() {
        let capture = |e: &LoroEngine, inputs: &[&str]| -> (Vec<String>, String) {
            crate::loro::engine::test_log_capture::capture_logs(
                || ids(&e.ancestors_outside(inputs)),
            )
        };

        // Control: an intact chain walks to the root and says nothing.
        let healthy = chain();
        let (got, logs) = capture(&healthy, &["DD", "CC"]);
        assert_eq!(got, vec!["AA", "BB"]);
        assert!(
            !logs.contains("WARN"),
            "an intact walk must stay quiet, captured: {logs:?}"
        );

        // Corrupt the ROOT's meta so its `block_id` is unreadable. `CC`'s walk
        // records `BB`, then dies climbing to `AA`.
        let corrupt = chain();
        let aa = *corrupt.index.get("AA").expect("AA is indexed");
        corrupt
            .tree()
            .get_meta(aa)
            .expect("AA meta")
            .delete(FIELD_BLOCK_ID)
            .expect("drop AA's block_id");

        let (got, logs) = capture(&corrupt, &["CC", "DD"]);
        assert_eq!(
            got,
            vec!["BB"],
            "the walk stops below the unreadable root, so AA is named for \
             neither input — the shared `visited` set makes DD's chain stop at \
             BB too"
        );
        assert!(
            logs.contains("WARN") && logs.contains("#4111"),
            "a truncated walk must be reported, not silently short; captured: {logs:?}"
        );
        assert!(
            logs.contains("ancestor walk truncated") && logs.contains("from_block=\"CC\""),
            "the report must name the input chain that died so it is diagnosable; \
             captured: {logs:?}"
        );
    }

    /// A root block has no ancestors, and an id the engine does not hold is
    /// skipped rather than erroring — the caller's set can legitimately contain
    /// neither-live nor-known ids.
    #[test]
    fn ancestors_outside_handles_roots_and_unknown_ids() {
        let e = chain();
        assert!(e.ancestors_outside(&["AA"]).is_empty());
        assert!(e.ancestors_outside(&["NOPE"]).is_empty());
        assert_eq!(ids(&e.ancestors_outside(&["NOPE", "CC"])), vec!["AA", "BB"]);
    }
}

#[cfg(test)]
mod live_blocks_preorder_tests {
    //! Contract pins for the recovery-replay full enumeration
    //! (`db/recovery/engine.rs`), whose only coverage lived in the app crate.
    use super::LoroEngine;

    fn ids(e: &LoroEngine) -> Vec<String> {
        e.live_blocks_preorder()
            .iter()
            .map(|b| b.as_str().to_string())
            .collect()
    }

    /// Reddens if the enumeration stops being parent-before-child pre-order in
    /// sibling order (roots included), drops a soft-deleted block, or keeps a
    /// purged subtree.
    #[test]
    fn live_blocks_preorder_enumerates_every_unpurged_block_in_preorder_3443() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("A", "page", "a", None, 0).unwrap();
        e.apply_create_block_at("B", "leaf", "b", Some("A"), 0)
            .unwrap();
        e.apply_create_block_at("C", "leaf", "c", Some("A"), 1)
            .unwrap();
        e.apply_create_block_at("D", "leaf", "d", Some("B"), 0)
            .unwrap();
        e.apply_create_block_at("E", "page", "e", None, 1).unwrap();
        assert_eq!(ids(&e), vec!["A", "B", "D", "C", "E"]);

        e.apply_delete_block("C", "2026-01-01T00:00:00Z").unwrap();
        assert_eq!(ids(&e), vec!["A", "B", "D", "C", "E"]);

        e.apply_purge_block("B").unwrap();
        assert_eq!(ids(&e), vec!["A", "C", "E"]);
    }
}
