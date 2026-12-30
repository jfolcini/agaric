//! The [`LoroEngine`]s by the document each holds.
//!
//! One document holds the vault ([`crate::loro::doc_key`]), so production
//! registers one engine. It is built once, at boot or on the first
//! [`for_doc`](LoroEngineRegistry::for_doc), and outlives the ops applied to
//! it.
//!
//! ## Concurrency
//!
//! * an **outer map mutex** — `Mutex<HashMap<DocKey,
//!   Arc<Mutex<LoroEngine>>>>` — guards only the map structure
//!   (lookup / lazy-insert / replace / clear). It is held for
//!   O(1)-per-entry map work only, NEVER while an engine lock is being
//!   acquired or held, and NEVER across CRDT work;
//! * one **inner engine mutex per document** — held for the duration of a
//!   single engine operation, including the CPU-bound export/import
//!   passes running under `block_in_place`.
//!
//! ### Lock discipline
//!
//! No path in this module ever holds two locks at once: every method
//! clones the per-document `Arc` out of the map, **drops the outer
//! guard**, and only then locks the engine. No path locks two engines
//! simultaneously either. Preserve both properties when extending this
//! module — together they make lock-order cycles structurally
//! impossible. (If a future path genuinely must hold two engine locks,
//! acquire them in `DocKey` order and document it here.)
//!
//! ### Detached engines (clear / install_engine races)
//!
//! Callers hold an owned, `Arc`-backed engine guard ([`EngineGuard`]),
//! so an engine can outlive its map entry: a
//! `clear` (test-only) or an
//! [`install_engine`](LoroEngineRegistry::install_engine) replacement
//! racing an in-flight engine operation detaches that engine from the
//! map. The in-flight operation completes against the detached engine,
//! whose state drops with the last `Arc` clone. The outcome is
//! identical to the op having completed immediately BEFORE the
//! clear/replace under a whole-map mutex — its engine state is
//! discarded either way — and a detached engine is not
//! re-inserted: [`for_doc`](LoroEngineRegistry::for_doc) only ever
//! lazy-creates FRESH engines via a get-or-insert performed atomically
//! under the outer lock.
//!
//! ### Poisoning
//!
//! `parking_lot` mutexes (no poisoning) replace the previous
//! `std::sync::Mutex` + `PoisonError::into_inner` recovery. Behaviour
//! is identical: this module always continued straight through poison,
//! which is exactly what a non-poisoning mutex does.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};

use loro::{ExportMode, LoroDoc};
use parking_lot::lock_api::ArcMutexGuard;
use parking_lot::{Mutex, RawMutex};

use crate::loro::doc_key::{DocKey, doc_of};
use crate::loro::engine::{LoroEngine, PropertyValue};
use agaric_core::error::AppError;
use agaric_store::space::SpaceId;

/// An engine slot: the map stores `Arc<Mutex<LoroEngine>>` so
/// the (long) engine critical section is taken WITHOUT the map lock —
/// see the module-level Concurrency section.
///
/// `pub(crate)` so the rollback [`RevertLog`](crate::loro::revert::RevertLog)
/// can hold the same `Arc` a mutation was applied through and rewind it if the
/// caller's SQL tx aborts — reverting the exact engine, even if the registry
/// entry is later replaced/removed ("detached engines").
pub(crate) type SharedEngine = Arc<Mutex<LoroEngine>>;

/// The documents with a mutation not yet persisted, each under the stamp
/// of its most recent mark.
///
/// The saver captures a document's stamp when it collects the export, then
/// clears the flag after a successful persist ONLY if the stamp is
/// unchanged. Stamps come from one ever-increasing counter, never reset (not
/// even by `clear`), so a re-mark (even one that races a `clear` and a
/// re-insert of the same document) always produces a STRICTLY GREATER stamp than
/// any the saver captured, and the conditional clear never wipes the dirty
/// signal of a mutation whose new state wasn't the one persisted. The lock is
/// a short O(1) critical section, NEVER nested with the map lock or an engine
/// lock (module lock discipline).
///
/// Shared, so that a transaction's rollback can mark the engines it rewinds
/// without the registry.
#[derive(Default)]
pub(crate) struct DirtySpaces {
    stamps: Mutex<HashMap<DocKey, u64>>,
    mark_seq: AtomicU64,
    /// Rollback checkpoints recorded and not yet dropped: each is an engine
    /// that may hold a write whose transaction has neither committed nor been
    /// rewound. See [`LoroEngineRegistry::no_rewind_since`].
    open_checkpoints: AtomicUsize,
    /// Engines rewound so far.
    rewinds: AtomicU64,
    /// A rewind dropped ops a sync import had added to its engine. See
    /// [`LoroEngineRegistry::take_rewound_past_an_import`].
    rewound_past_an_import: AtomicBool,
}

impl DirtySpaces {
    /// Mark `doc_key` dirty under a fresh stamp.
    pub(crate) fn mark(&self, doc_key: &DocKey) {
        let stamp = self
            .mark_seq
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_add(1);
        self.stamps.lock().insert(doc_key.clone(), stamp);
    }

    pub(crate) fn checkpoint_opened(&self) {
        self.open_checkpoints.fetch_add(1, Ordering::AcqRel);
    }

    pub(crate) fn checkpoint_dropped(&self) {
        self.open_checkpoints.fetch_sub(1, Ordering::AcqRel);
    }

    pub(crate) fn engine_rewound(&self, past_an_import: bool) {
        self.rewinds.fetch_add(1, Ordering::AcqRel);
        if past_an_import {
            self.rewound_past_an_import.store(true, Ordering::Release);
        }
    }
}

/// [`LoroEngineRegistry::hold_exports`]' guard.
pub struct ExportHold(Arc<DirtySpaces>);

impl Drop for ExportHold {
    fn drop(&mut self) {
        self.0.checkpoint_dropped();
    }
}

/// How long [`LoroEngineRegistry::no_rewind_since`] waits for a transaction
/// that has released the write lock to drop its checkpoints. That takes no
/// lock and no I/O, so the wait ends in the time the task needs to be polled.
const CHECKPOINT_SETTLE: std::time::Duration = std::time::Duration::from_millis(100);

/// Lazily-instantiated map of `DocKey -> LoroEngine`.
///
/// Lookup-or-insert is `for_doc`; production callers pass the
/// device's UUID-v4 `device_id` so the engine's Loro `peer_id` is
/// stable across the process lifetime.
///
/// PER-DOCUMENT dirty tracking: a snapshot pass re-encodes ONLY the
/// documents mutated since their last successful persist, instead of every
/// registered document.
///
/// Every [`for_doc`](Self::for_doc) guard marks its document dirty when it
/// is dropped, whether or not it wrote: the extra per-document snapshot of a
/// read is idempotent, and the bias is toward marking, never toward missing
/// a real mutation. The mark follows the write, so a pass that exported the
/// engine before the write holds an older stamp and leaves the document dirty.
/// [`with_engine`](Self::with_engine) marks only when its closure moved the
/// op log, so the sync paths, which read every document and mostly import
/// nothing new, leave clean documents clean. A document stays dirty
/// until [`save_all_engines`] SUCCESSFULLY persists it, at which point its
/// flag is cleared — but only if it was not re-marked in the meantime
/// (see [`clear_dirty_if_unchanged`](Self::clear_dirty_if_unchanged)), so a
/// mutation racing a persist is never dropped and a failed persist retries
/// next tick.
///
/// [`save_all_engines`]: crate::loro::snapshot::save_all_engines
pub struct LoroEngineRegistry {
    /// Outer map lock. Guards ONLY the `DocKey -> Arc` map;
    /// engine work happens under the per-document inner mutex with this
    /// lock released. See the module-level lock discipline.
    inner: Mutex<HashMap<DocKey, SharedEngine>>,
    dirty: Arc<DirtySpaces>,
    /// The Loro peer-id epoch every lazily-created engine derives
    /// its `PeerID` from (see [`crate::loro::engine::peer_id_for_epoch`]).
    ///
    /// `0` (the constructor default and the lifetime value for any vault
    /// that never went through a snapshot RESET) reproduces the legacy
    /// `peer_id_from_device_id` mapping exactly. Loaded from
    /// `app_settings` at boot (`crate::loro::peer_epoch::load_peer_epoch`),
    /// so a vault a RESET bumped keeps minting ops under a FRESH peer id
    /// instead of forking the `(peer, counter)` space against this device's
    /// pre-reset ops still held by peers.
    peer_epoch: AtomicU64,
    /// How many times [`Self::owe_full_pass`] was called.
    full_passes_owed: AtomicU64,
    /// The `full_passes_owed` reading the last full pass to commit started
    /// from.
    full_passes_run: AtomicU64,
    /// See [`Self::take_marker_cleared`].
    marker_cleared: AtomicBool,
    /// See [`Self::boot_left_ops_out`].
    boot_left_ops_out: AtomicBool,
    /// Engine locks handed out, read by [`Self::guard_acquisitions`].
    #[cfg(any(test, feature = "test-util"))]
    acquisitions: AtomicU64,
    /// What test fixtures wrote through [`Self::seed`], by document.
    #[cfg(any(test, feature = "test-util"))]
    seeded: Mutex<Vec<(DocKey, Vec<u8>)>>,
}

impl LoroEngineRegistry {
    /// Construct an empty registry.  Engines are created lazily on
    /// first [`for_doc`](Self::for_doc) call.
    pub fn new() -> Self {
        Self {
            inner: Mutex::default(),
            dirty: Arc::default(),
            peer_epoch: AtomicU64::new(0),
            full_passes_owed: AtomicU64::new(0),
            full_passes_run: AtomicU64::new(0),
            marker_cleared: AtomicBool::new(false),
            boot_left_ops_out: AtomicBool::new(false),
            #[cfg(any(test, feature = "test-util"))]
            acquisitions: AtomicU64::new(0),
            #[cfg(any(test, feature = "test-util"))]
            seeded: Mutex::new(Vec::new()),
        }
    }

    /// Run `write` on `doc_key`'s engine for a test fixture that seeds state
    /// no production path wrote, and keep the Loro update it added: the
    /// `loro_doc_delta` oracle
    /// ([`crate::loro::delta::saved_engine_divergences`]) counts it as saved,
    /// so a fixture's seed does not read as a production write that saved no
    /// delta.
    #[cfg(any(test, feature = "test-util"))]
    pub fn seed<T>(
        &self,
        doc_key: &DocKey,
        device_id: &str,
        write: impl FnOnce(&mut LoroEngine) -> T,
    ) -> T {
        let shared = self
            .engine_for(doc_key, device_id)
            .expect("the fixture's engine");
        let (out, delta) = shared
            .lock()
            .capturing_delta(write)
            .expect("export the fixture's seed");
        self.mark_dirty(doc_key);
        if let Some(delta) = delta {
            self.seeded.lock().push((doc_key.clone(), delta));
        }
        out
    }

    /// The updates [`Self::seed`] kept.
    #[cfg(any(test, feature = "test-util"))]
    pub(crate) fn seeded(&self) -> Vec<(DocKey, Vec<u8>)> {
        self.seeded.lock().clone()
    }

    /// Current peer-id epoch. See the field docs.
    pub fn peer_epoch(&self) -> u64 {
        self.peer_epoch.load(Ordering::Acquire)
    }

    /// Install the peer-id epoch subsequent engine constructions
    /// derive their `PeerID` from. Called at boot with the `app_settings`
    /// value, before any engine exists. Engines already held by the
    /// registry are NOT re-keyed.
    pub fn set_peer_epoch(&self, epoch: u64) {
        self.peer_epoch.store(epoch, Ordering::Release);
    }

    /// How many engines a rolled-back transaction has rewound. A snapshot pass
    /// reads it before it collects any engine and hands it back to
    /// [`Self::no_rewind_since`].
    pub(crate) fn rewinds(&self) -> u64 {
        self.dirty.rewinds.load(Ordering::Acquire)
    }

    /// Whether a rollback has rewound an engine past ops a sync import added
    /// to it, and clear the answer; `put_back` restores it when the caller's
    /// transaction did not commit.
    ///
    /// An import writes the engine outside the write lock and saves its delta
    /// later. When a transaction that touched the engine first rolls back,
    /// the rewind drops the import's ops with its own, the row is saved all
    /// the same, and the next commits reuse the op ids of whatever this
    /// device's ops in that row were built on. A boot from those rows would
    /// build another engine, so the next commit clears the saved-rows marker.
    pub(crate) fn take_rewound_past_an_import(&self) -> bool {
        self.dirty
            .rewound_past_an_import
            .swap(false, Ordering::AcqRel)
    }

    pub(crate) fn put_back_rewound_past_an_import(&self) {
        self.dirty
            .rewound_past_an_import
            .store(true, Ordering::Release);
    }

    /// The saved rows no longer rebuild the engines: an engine holds a write no
    /// `loro_doc_delta` row holds, or a row holds ops its engine lost to a
    /// rewind. The next compaction check then saves every engine and deletes
    /// every row its pass covers, whatever the rows' size
    /// ([`crate::loro::snapshot::save_all_engines`]).
    pub fn owe_full_pass(&self) {
        self.full_passes_owed.fetch_add(1, Ordering::AcqRel);
    }

    /// The [`Self::owe_full_pass`] count, when no full pass has run since the
    /// last call. A pass reads it before it collects any engine and hands it
    /// to [`Self::full_pass_ran`] once its rows are committed, so a call that
    /// lands during the pass stays owed.
    pub(crate) fn full_pass_owed(&self) -> Option<u64> {
        let owed = self.full_passes_owed.load(Ordering::Acquire);
        (owed > self.full_passes_run.load(Ordering::Acquire)).then_some(owed)
    }

    pub(crate) fn full_pass_ran(&self, owed: u64) {
        self.full_passes_run.fetch_max(owed, Ordering::AcqRel);
    }

    /// A commit of this process deleted the saved-rows marker boot had set
    /// ([`Self::take_rewound_past_an_import`]). Every local op was in an
    /// engine when boot set it, and a running app writes an op's engine half
    /// in the op's transaction, so the full pass that makes the rows rebuild
    /// the engines again may set it again.
    pub(crate) fn marker_cleared(&self) {
        self.marker_cleared.store(true, Ordering::Release);
    }

    /// Boot recovery left a local op in the op log and in no engine: its
    /// replay failed. Until the next boot no snapshot pass records coverage of
    /// the op log (`snapshot::write_pass`), and the op log is not pruned.
    pub fn boot_left_ops_out(&self) {
        self.boot_left_ops_out.store(true, Ordering::Release);
    }

    pub fn did_boot_leave_ops_out(&self) -> bool {
        self.boot_left_ops_out.load(Ordering::Acquire)
    }

    /// Whether [`Self::marker_cleared`] was called, clearing the answer;
    /// `marker_cleared` puts it back when the caller did not set the marker.
    pub(crate) fn take_marker_cleared(&self) -> bool {
        self.marker_cleared.swap(false, Ordering::AcqRel)
    }

    /// Mark every registered document dirty, so the pass that follows exports
    /// each of them.
    pub(crate) fn mark_all_dirty(&self) {
        for doc_key in self.doc_keys() {
            self.mark_dirty(&doc_key);
        }
    }

    /// Whether a transaction holds an engine write it has neither committed nor
    /// rewound. `false` read under the engine lock holds for that document
    /// until the lock is released: a transaction records its checkpoint under
    /// that lock, before its first write.
    pub fn has_open_checkpoint(&self) -> bool {
        self.dirty.open_checkpoints.load(Ordering::Acquire) > 0
    }

    /// Keep every engine from being exported until the guard drops: for a write
    /// made outside a rollback-armed transaction that no saved row holds yet.
    /// Taken under the engine lock the write is made under.
    pub fn hold_exports(&self) -> ExportHold {
        self.dirty.checkpoint_opened();
        ExportHold(Arc::clone(&self.dirty))
    }

    /// Whether no engine was rewound since `rewinds` was read, once every
    /// transaction that wrote an engine has either committed or rewound it.
    /// `false` when one has not within [`CHECKPOINT_SETTLE`].
    ///
    /// The caller holds the SQL write lock, so no transaction is between its
    /// first engine write and the end of its commit or rollback. One can still
    /// be past a commit that failed, or a dropped transaction, and short of
    /// its rewind: its checkpoints are open until that rewind is done, and
    /// the rewind is counted before they close.
    pub(crate) async fn no_rewind_since(&self, rewinds: u64) -> bool {
        let deadline = tokio::time::Instant::now() + CHECKPOINT_SETTLE;
        while self.has_open_checkpoint() {
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
        self.rewinds() == rewinds
    }

    /// Number of documents currently dirty (mutated since their last
    /// successful persist).
    pub fn dirty_count(&self) -> usize {
        self.dirty.stamps.lock().len()
    }

    /// Test instrument: how many engine locks this registry has handed
    /// out since it was created, through [`Self::for_doc`],
    /// [`Self::for_doc_recording`] and [`Self::with_engine`] (all of them
    /// take the engine from [`Self::engine_for`], which counts). So the delta
    /// across an operation is exactly that operation's acquisition count —
    /// which is otherwise unobservable from outside the registry.
    ///
    /// Test-only: production code must not branch on an acquisition count.
    #[cfg(any(test, feature = "test-util"))]
    pub fn guard_acquisitions(&self) -> u64 {
        self.acquisitions.load(Ordering::Relaxed)
    }

    /// Mark `doc_key` dirty ([`DirtySpaces::mark`]). Called with no
    /// map or engine lock held.
    pub(crate) fn mark_dirty(&self, doc_key: &DocKey) {
        self.dirty.mark(doc_key);
    }

    /// Clear `doc_key`'s dirty flag, but ONLY if it still carries
    /// exactly `stamp` (the value the saver captured when it collected the
    /// export it just persisted). A `for_doc` that re-marked the document
    /// after the capture overwrote the stamp with a strictly greater value,
    /// so the flag is retained and the document is re-persisted next tick —
    /// this is what makes a mutation racing the persist non-droppable
    /// (invariant: no dirty flag is cleared without the persisted bytes
    /// reflecting that document's current mark). Called by
    /// [`crate::loro::snapshot::save_all_engines`] once its rows are
    /// committed.
    pub fn clear_dirty_if_unchanged(&self, doc_key: &DocKey, stamp: u64) {
        let mut dirty = self.dirty.stamps.lock();
        if dirty.get(doc_key) == Some(&stamp) {
            dirty.remove(doc_key);
        }
    }

    /// Get-or-lazily-create the engine for `doc_key` and lock it,
    /// returning an owned RAII guard ([`EngineGuard`]) the caller can
    /// mutate the engine through.
    ///
    /// The outer map mutex is held only for the get-or-insert
    /// (performed atomically, so racing callers can never install two
    /// engines for one document) and is dropped BEFORE this method blocks
    /// on the engine mutex. Engine work on other documents —
    /// including CPU-bound export/import under `block_in_place`
    /// — is therefore never blocked by this call; only same-space
    /// operations serialize, on the engine's own lock.
    ///
    /// The caller-supplied `device_id` becomes the engine's stable
    /// peer id via [`LoroEngine::with_peer_id`].  If two callers race
    /// on the same document, the first wins; subsequent callers see the
    /// engine the first installed (the `device_id` they passed is
    /// ignored, which is fine because the production
    /// `device_id` is process-stable).
    ///
    /// # Errors
    ///
    /// Returns `AppError::Validation` if [`LoroEngine::with_peer_id`]
    /// rejects the `device_id` — see that function's docs for the
    /// (extremely unlikely) Loro-internal failure mode.
    pub fn for_doc(&self, doc_key: &DocKey, device_id: &str) -> Result<EngineGuard, AppError> {
        // Block on the PER-DOCUMENT lock only. `lock_arc` returns an
        // owned guard that keeps the engine alive even if the map entry is
        // concurrently removed (`clear`) or replaced (`install_engine`) —
        // see "Detached engines" in the module docs.
        let guard = self.engine_for(doc_key, device_id)?.lock_arc();
        Ok(self.guarding(doc_key, guard))
    }

    /// Like [`for_doc`](Self::for_doc), but ALSO records a rollback
    /// checkpoint into `revert` before returning the guard.
    ///
    /// This is the mutation-path variant the materializer's `apply_*_via_loro`
    /// handlers use so a speculative in-place engine apply can be rewound if the
    /// caller's SQL tx aborts. When `revert` is ARMED (an `apply_op` is in
    /// flight), the FIRST touch of a document captures its
    /// [`checkpoint_frontiers`](crate::loro::engine::LoroEngine::checkpoint_frontiers)
    /// together with the very `Arc<Mutex<LoroEngine>>` this call locks, so the
    /// abort path rewinds the exact engine the op is about to mutate. When the
    /// log is not armed (the LOCAL command path, boot replay, cache rebuilds)
    /// this is byte-for-byte a `for_doc` call plus one cheap armed-check — the
    /// checkpoint capture is skipped entirely.
    ///
    /// The capture happens under the engine lock, BEFORE the caller
    /// applies its op, so the recorded frontier is the pre-op position; because
    /// engine mutations are serialised by the caller's `BEGIN IMMEDIATE` write
    /// lock, no other writer can advance the frontier between capture and apply.
    pub fn for_doc_recording(
        &self,
        doc_key: &DocKey,
        device_id: &str,
        revert: &crate::loro::revert::RevertLog,
    ) -> Result<EngineGuard, AppError> {
        let shared = self.engine_for(doc_key, device_id)?;
        let guard = shared.lock_arc();
        // Only pay the `oplog_frontiers()` capture when a rollback scope is
        // armed AND this is the first time this tx touches this document (a later
        // op in the same tx must NOT overwrite the pre-tx frontier — the rewind
        // discards ALL ops since the first).
        revert.record_first_touch(doc_key, &shared, &self.dirty, || {
            crate::loro::revert::Checkpoint {
                frontier: guard.checkpoint_frontiers(),
                since: guard.version_vector(),
            }
        });
        Ok(self.guarding(doc_key, guard))
    }

    /// An [`EngineGuard`] over `guard` that marks `doc_key` dirty when it is
    /// dropped.
    fn guarding(
        &self,
        doc_key: &DocKey,
        guard: ArcMutexGuard<RawMutex, LoroEngine>,
    ) -> EngineGuard {
        EngineGuard {
            guard,
            _mark: MarkDirtyOnDrop {
                dirty: Arc::clone(&self.dirty),
                doc_key: doc_key.clone(),
            },
        }
    }

    /// Run `f` on `doc_key`'s engine under its lock, and mark the document dirty
    /// only if `f` moved its op log. An unknown document gets a fresh
    /// empty engine, as [`Self::for_doc`] gives it.
    ///
    /// A sync session reads every document and imports into most of them without
    /// changing anything; marking each one would re-encode and rewrite the
    /// whole vault's snapshot at every pass. A write through `f` is still
    /// saved: every engine write commits to the op log, and the mark comes
    /// after it, so a pass that captured an older stamp keeps the document dirty.
    pub fn with_engine<T>(
        &self,
        doc_key: &DocKey,
        device_id: &str,
        f: impl FnOnce(&mut LoroEngine) -> T,
    ) -> Result<T, AppError> {
        let shared = self.engine_for(doc_key, device_id)?;
        let (out, moved) = {
            let mut engine = shared.lock();
            let before = engine.checkpoint_frontiers();
            let out = f(&mut engine);
            (out, engine.checkpoint_frontiers() != before)
        };
        if moved {
            self.mark_dirty(doc_key);
        }
        Ok(out)
    }

    /// Lookup-or-lazily-create the engine `Arc`, returned with the
    /// outer map lock already released, so the caller takes only the
    /// engine lock.
    fn engine_for(&self, doc_key: &DocKey, device_id: &str) -> Result<SharedEngine, AppError> {
        #[cfg(any(test, feature = "test-util"))]
        self.acquisitions.fetch_add(1, Ordering::Relaxed);
        let shared: SharedEngine = {
            let mut map = self.inner.lock();
            if let Some(existing) = map.get(doc_key) {
                Arc::clone(existing)
            } else {
                // Salt the deterministic peer id with the registry's
                // current epoch so an engine lazily created after a snapshot
                // RESET never reuses the pre-reset PeerID (epoch 0 == the
                // legacy mapping, unchanged for never-reset vaults).
                //
                // Construction is O(1) (an empty LoroDoc), so doing it
                // under the map lock is cheap and keeps check+insert
                // atomic — no two racing callers can each install an
                // engine for the same document.
                let engine = LoroEngine::with_peer_id_epoch(device_id, self.peer_epoch())?;
                let shared: SharedEngine = Arc::new(Mutex::new(engine));
                map.insert(doc_key.clone(), Arc::clone(&shared));
                shared
            }
            // Outer map guard drops HERE — before the caller's engine lock.
        };
        Ok(shared)
    }

    /// Read-only per-document Loro version vector, **without** marking the
    /// document dirty.
    ///
    /// Incremental sync (#87 §10.5) advertises these vvs in `HeadExchange`
    /// on every initiated session. Routing that read through
    /// [`Self::for_doc`] would mark the document dirty (it is the mutation
    /// chokepoint and over-marks read-only calls) and arm a spurious
    /// **disk** re-encode of that document on each otherwise-quiescent session
    /// — directly counterproductive for a path whose purpose is to *cut*
    /// snapshot churn. This accessor never lazily creates an engine: an
    /// unregistered document returns `None`, and the sender falls back to a
    /// full snapshot for it. The read takes the engine
    /// lock (with the map lock already released), so it waits only on
    /// in-flight work for THIS document, never on other documents'.
    pub fn loro_vv(&self, doc_key: &DocKey) -> Option<Vec<u8>> {
        let shared = { self.inner.lock().get(doc_key).map(Arc::clone) }?;
        Some(shared.lock().version_vector())
    }

    /// `key`'s holders in `space`
    /// ([`LoroEngine::read_property_holders`]), none for a doc with no
    /// engine, read as [`Self::loro_vv`] reads: without creating an engine or
    /// marking the document dirty. The caller must hold no engine guard.
    pub fn property_holders(
        &self,
        space: &str,
        key: &str,
    ) -> Result<Vec<(String, PropertyValue)>, AppError> {
        let doc_key = doc_of(&SpaceId::from_trusted(space));
        let shared = { self.inner.lock().get(&doc_key).map(Arc::clone) };
        shared.map_or_else(
            || Ok(Vec::new()),
            |shared| shared.lock().read_property_holders(space, key),
        )
    }

    /// Whether this device created `block_id` in `doc_key`'s engine
    /// ([`LoroEngine::created_here`]), `false` for a document with no engine,
    /// read as [`Self::loro_vv`] reads: without creating an engine or marking
    /// the document dirty. The caller must hold no engine guard.
    pub fn created_here(&self, doc_key: &DocKey, block_id: &str) -> bool {
        let shared = { self.inner.lock().get(doc_key).map(Arc::clone) };
        shared.is_some_and(|shared| shared.lock().created_here(block_id))
    }

    /// `parent`'s children in `doc_key`'s engine, in sibling order
    /// ([`LoroEngine::children_ordered_block_ids`]), none for a document with no
    /// engine, read as [`Self::loro_vv`] reads: without creating an engine or
    /// marking the document dirty. The caller must hold no engine guard.
    pub fn children_ordered_block_ids(
        &self,
        doc_key: &DocKey,
        parent: Option<&str>,
    ) -> Result<Vec<String>, AppError> {
        let shared = { self.inner.lock().get(doc_key).map(Arc::clone) };
        shared.map_or_else(
            || Ok(Vec::new()),
            |shared| shared.lock().children_ordered_block_ids(parent),
        )
    }

    /// Whether `doc_key` has an engine and it holds every op of `blob`
    /// ([`LoroEngine::holds_ops_of`]), read as [`Self::loro_vv`] reads. The
    /// caller must hold no engine guard.
    pub(crate) fn holds_ops_of(&self, doc_key: &DocKey, blob: &[u8]) -> bool {
        let shared = { self.inner.lock().get(doc_key).map(Arc::clone) };
        shared.is_some_and(|shared| shared.lock().holds_ops_of(blob))
    }

    /// All [`DocKey`]s currently registered, in arbitrary order.
    ///
    /// Used by the sync orchestrator to enumerate which documents to
    /// push when entering `StreamingOps`. The returned `Vec` is a
    /// snapshot (cloned under the map lock); the caller may iterate
    /// without holding any registry lock. Concurrent `for_doc`
    /// calls that lazy-create new engines after this snapshot are
    /// simply not visible to the current sync round — they will be
    /// picked up by the next `HeadExchange`.
    pub fn doc_keys(&self) -> Vec<DocKey> {
        self.inner.lock().keys().cloned().collect()
    }

    /// Whether an engine holds `block_id`, tombstoned or not. The caller must
    /// hold no engine guard.
    pub fn holds_block(&self, block_id: &str) -> bool {
        !self
            .probe_engines(|engine| engine.contains_block(block_id).then_some(()))
            .is_empty()
    }

    /// The registered document and block whose engine holds an entry for
    /// `attachment_id`, for an attachment op whose row is gone. The
    /// caller must hold no engine guard.
    pub fn find_attachment_block(&self, attachment_id: &str) -> Option<(DocKey, String)> {
        self.probe_engines(|engine| engine.attachment_block(attachment_id))
            .into_iter()
            .next()
    }

    /// Every registered engine's alias claims (see
    /// [`LoroEngine::page_alias_claims`]), sorted by page id, then alias. Every
    /// engine, because an alias is unique across spaces. The caller must hold
    /// no engine guard.
    pub fn page_alias_claims(&self) -> Vec<(String, String)> {
        let mut claims: Vec<(String, String)> = self
            .probe_engines(|engine| Some(engine.page_alias_claims()))
            .into_iter()
            .flat_map(|(_, claims)| claims)
            .collect();
        claims.sort_unstable();
        claims
    }

    /// Every registered engine's tag edges ([`LoroEngine::read_tag_edges`]):
    /// every engine, since a holder's doc is not the doc that brought its tag.
    /// Creates no engine and marks no document dirty. The caller must hold
    /// no engine guard.
    pub fn tag_edges(&self) -> Result<Vec<(String, String)>, AppError> {
        self.probe_engines(|engine| Some(engine.read_tag_edges()))
            .into_iter()
            .map(|(_, edges)| edges)
            .collect::<Result<Vec<_>, _>>()
            .map(|per_space| per_space.into_iter().flatten().collect())
    }

    /// Every registered engine's document, for the `loro_doc_delta` test
    /// oracle ([`crate::loro::delta::saved_engine_divergences`]).
    #[cfg(any(test, feature = "test-util"))]
    pub(crate) fn doc_handles(&self) -> Vec<(DocKey, LoroDoc)> {
        self.probe_engines(|engine| Some(engine.doc_handle()))
    }

    /// `probe`'s answer from every registered engine that has one, locking
    /// each engine in turn with the map lock already released.
    fn probe_engines<T>(&self, probe: impl Fn(&LoroEngine) -> Option<T>) -> Vec<(DocKey, T)> {
        let engines: Vec<(DocKey, SharedEngine)> = self
            .inner
            .lock()
            .iter()
            .map(|(doc_key, engine)| (doc_key.clone(), Arc::clone(engine)))
            .collect();
        engines
            .into_iter()
            .filter_map(|(doc_key, engine)| probe(&engine.lock()).map(|t| (doc_key, t)))
            .collect()
    }

    /// Number of engines currently held.  Used by tests to assert
    /// per-document isolation.
    pub fn len(&self) -> usize {
        self.inner.lock().len()
    }

    /// Returns true iff the registry holds zero engines.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Install a pre-built [`LoroEngine`] under `doc_key`, replacing
    /// any existing entry. Used by the boot rehydration pass
    /// ([`crate::loro::snapshot::rehydrate_registry`]) to seed the
    /// registry with engines whose `LoroDoc` has already been imported
    /// from a persisted snapshot, so a subsequent
    /// [`for_doc`](Self::for_doc) call observes a doc that is not
    /// empty. Keeping `for_doc` synchronous and pre-populating the
    /// registry on app boot avoids both the
    /// `for_doc`-becomes-async ripple and the `block_in_place` /
    /// `block_on` hack.
    ///
    /// An in-flight engine operation holding the REPLACED
    /// entry's guard completes against the detached engine (whose state
    /// then drops), exactly as if it had finished before this call under
    /// a whole-map mutex. See "Detached engines" in the module docs.
    pub fn install_engine(&self, doc_key: DocKey, engine: LoroEngine) {
        self.inner
            .lock()
            .insert(doc_key, Arc::new(Mutex::new(engine)));
    }

    /// Drop every registered engine, for a test that starts from empty ones:
    /// [`for_doc`](Self::for_doc) creates fresh engines, as a first boot does.
    #[cfg(any(test, feature = "test-util"))]
    pub fn clear(&self) {
        self.inner.lock().clear();
        self.dirty.stamps.lock().clear();
    }

    /// Snapshot every registered engine via `LoroDoc::export` and
    /// return the resulting `(doc_key, Result<bytes, AppError>)`
    /// pairs.  Per-engine errors are returned in the inner `Result` so
    /// the caller can decide whether to log + continue (the periodic
    /// scheduler) or abort (a debug "snapshot now" command).
    ///
    /// ## exports run with NO registry lock held
    ///
    /// 1. collect the `(DocKey, Arc<Mutex<LoroEngine>>)` pairs under
    ///    the map lock (O(documents) pointer clones) and drop it — the
    ///    document SET is an atomic cut of the map;
    /// 2. per document, take THAT engine's lock only for the O(1)
    ///    [`LoroEngine::doc_handle`] reference-clone (waiting, at most,
    ///    for an in-flight operation on that one document) and release it;
    /// 3. run the (comparatively slow) snapshot export on each handle
    ///    with no lock held at all, so concurrent applies — even to the
    ///    document being exported — are never blocked.
    ///
    /// ## Consistency contract
    ///
    /// Each returned snapshot is **internally consistent** for its
    /// document and at-least-as-fresh-as the collect instant: a `LoroDoc`
    /// handle shares the underlying document, so an apply that lands
    /// after its engine-lock release but before its export is simply
    /// included — a strictly fresher point-in-time export. The sole
    /// production caller, [`crate::loro::snapshot::save_all_engines`],
    /// tolerates it: its `applied_through_seq` watermark is a lower bound
    /// read BEFORE the collect.
    pub fn snapshot_all_engines(&self) -> Vec<(DocKey, Result<Vec<u8>, AppError>)> {
        // clone the Arc handles under the map lock, then release it
        // (no engine lock is taken while the map lock is held — see the
        // module-level lock discipline).
        let engines: Vec<(DocKey, SharedEngine)> = {
            let map = self.inner.lock();
            map.iter()
                .map(|(doc_key, shared)| (doc_key.clone(), Arc::clone(shared)))
                .collect()
        };

        // per document, lock the engine ONLY for the O(1) doc-handle
        // clone, then export with no locks held.
        engines
            .into_iter()
            .map(|(doc_key, shared)| {
                let doc: LoroDoc = shared.lock().doc_handle();
                let bytes = doc
                    .export(ExportMode::Snapshot)
                    .map_err(|e| AppError::validation(format!("loro: export snapshot: {e}")));
                (doc_key, bytes)
            })
            .collect()
    }

    /// Like [`snapshot_all_engines`](Self::snapshot_all_engines) but
    /// exports ONLY the documents currently marked dirty (mutated since their
    /// last successful persist). Each tuple is `(doc_key, mark_stamp,
    /// Result<bytes>)`; the caller persists each and then calls
    /// [`clear_dirty_if_unchanged`](Self::clear_dirty_if_unchanged) with the
    /// returned `mark_stamp` so the flag is cleared only when the persisted
    /// bytes reflect the document's captured mark.
    ///
    /// Lock discipline (same as `snapshot_all_engines`, three UN-nested
    /// phases):
    ///
    /// 1. snapshot the dirty `(doc_key, stamp)` set under the DIRTY lock,
    ///    release it — this is the atomic cut of what to persist this pass;
    /// 2. resolve each dirty document's engine `Arc` under the MAP lock, release
    ///    it (a dirty document no longer in the map — e.g. cleared — is dropped
    ///    from this pass and its stale flag left for `clear` /
    ///    a future re-mark to reconcile; it is never persisted);
    /// 3. per document, take THAT engine's lock only for the O(1)
    ///    [`LoroEngine::doc_handle`] clone, then export with no lock held.
    ///
    /// The stamp captured in phase 1 is the value carried through to the
    /// caller's conditional clear: a `for_doc` re-mark between here and the
    /// clear overwrites it with a strictly greater stamp, keeping the document
    /// dirty. The cross-space consistency contract is identical to
    /// `snapshot_all_engines`.
    pub fn snapshot_dirty_engines(&self) -> Vec<(DocKey, u64, Result<Vec<u8>, AppError>)> {
        // atomic cut of the dirty set (document -> captured stamp).
        let dirty: Vec<(DocKey, u64)> = {
            let d = self.dirty.stamps.lock();
            d.iter().map(|(s, stamp)| (s.clone(), *stamp)).collect()
        };
        if dirty.is_empty() {
            return Vec::new();
        }

        // resolve engine handles under the map lock (distinct lock,
        // taken after the dirty lock was released — never nested). Dirty
        // documents absent from the map are skipped (not persisted, flag left).
        let handles: Vec<(DocKey, u64, SharedEngine)> = {
            let map = self.inner.lock();
            dirty
                .into_iter()
                .filter_map(|(doc_key, stamp)| {
                    map.get(&doc_key)
                        .map(|shared| (doc_key, stamp, Arc::clone(shared)))
                })
                .collect()
        };

        // per document, lock the engine ONLY for the O(1) doc-handle
        // clone, then export with no locks held.
        handles
            .into_iter()
            .map(|(doc_key, stamp, shared)| {
                let doc: LoroDoc = shared.lock().doc_handle();
                let bytes = doc
                    .export(ExportMode::Snapshot)
                    .map_err(|e| AppError::validation(format!("loro: export snapshot: {e}")));
                (doc_key, stamp, bytes)
            })
            .collect()
    }
}

impl Default for LoroEngineRegistry {
    fn default() -> Self {
        Self::new()
    }
}

/// Owned RAII guard returned by [`LoroEngineRegistry::for_doc`].
///
/// Holds the **engine mutex** (NOT the registry map
/// mutex, which was already released) until dropped; `engine_mut`
/// yields the engine. Holding one lock across the whole
/// lookup-and-mutate span avoids the "lookup, drop lock, re-acquire"
/// pattern that would let another thread mutate the engine between
/// read and write — same-space callers serialize on this guard.
///
/// The guard is `Arc`-backed ([`ArcMutexGuard`]), so it keeps its
/// engine alive even if the registry entry is concurrently removed or
/// replaced — see "Detached engines" in the module docs. Like the
/// `std::sync::MutexGuard` it replaced, it is `!Send`: it cannot be
/// held across an `.await`, which callers rely on to keep engine
/// critical sections synchronous.
pub struct EngineGuard {
    guard: ArcMutexGuard<RawMutex, LoroEngine>,
    /// Declared after `guard`, so it drops once the engine lock is released.
    _mark: MarkDirtyOnDrop,
}

/// Marks a document dirty when its [`EngineGuard`] is dropped, after the guard's
/// write: a snapshot pass that exported the engine before the write captured
/// an older stamp, so it cannot clear this one.
struct MarkDirtyOnDrop {
    dirty: Arc<DirtySpaces>,
    doc_key: DocKey,
}

impl Drop for MarkDirtyOnDrop {
    fn drop(&mut self) {
        self.dirty.mark(&self.doc_key);
    }
}

impl EngineGuard {
    /// Mutable access to the engine.
    pub fn engine_mut(&mut self) -> &mut LoroEngine {
        &mut self.guard
    }
}

// Compile-time tripwire: `EngineGuard` must stay `!Send`. Callers rely on
// it to keep engine critical sections synchronous — the guard can never be
// held across an `.await` (reactor stalls), which is what lets the
// CPU-bound export/import passes hold it inside `block_in_place` safely.
// `ArcMutexGuard` silently becomes `Send` if parking_lot's `send_guard`
// feature is ever enabled anywhere in the workspace (cargo feature
// unification), so pin the property here: if `EngineGuard: Send` ever
// holds, the `<EngineGuard as AmbiguousIfSend<_>>` lookup below matches
// two impls and this stops compiling. (Inlined expansion of
// `static_assertions::assert_not_impl_any!(EngineGuard: Send)` — no new
// dependency.)
const _: fn() = || {
    trait AmbiguousIfSend<A> {
        fn some_item() {}
    }
    impl<T: ?Sized> AmbiguousIfSend<()> for T {}
    struct Invalid;
    impl<T: ?Sized + Send> AmbiguousIfSend<Invalid> for T {}
    let _ = <EngineGuard as AmbiguousIfSend<_>>::some_item;
};

#[cfg(test)]
mod tests {
    use super::*;

    /// Two valid ULIDs for use as space ids.
    const SPACE_A: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const SPACE_B: &str = "01BX5ZZKBKACTAV9WEVGEMMVRZ";

    #[test]
    fn empty_registry_starts_with_zero_engines() {
        let r = LoroEngineRegistry::new();
        assert!(r.is_empty());
        assert_eq!(r.len(), 0);
    }

    /// `dirty_count` counts DISTINCT
    /// dirty spaces (not raw `for_doc` calls): marking the same space
    /// twice keeps the count at 1, a second space bumps it to 2, and a
    /// conditional clear with the captured stamp drops it.
    #[test]
    fn dirty_count_tracks_distinct_spaces_and_conditional_clear_2201() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);

        assert_eq!(
            r.dirty_count(),
            0,
            "fresh registry must report dirty_count == 0"
        );

        let _ = r.for_doc(&a, "device-AAAA").expect("for_doc must succeed");
        assert_eq!(r.dirty_count(), 1, "first space marks dirty_count 0 -> 1");

        // Re-marking the SAME space does not raise the distinct-space count.
        let _ = r.for_doc(&a, "device-AAAA").expect("for_doc must succeed");
        assert_eq!(
            r.dirty_count(),
            1,
            "re-marking the same space keeps dirty_count at 1 (distinct spaces)"
        );

        // A second space bumps to 2.
        let _ = r.for_doc(&b, "device-BBBB").expect("for_doc must succeed");
        assert_eq!(r.dirty_count(), 2, "a second dirty space -> dirty_count 2");

        // Capture A's current stamp via a dirty-export pass, then a
        // stamp-matched clear drops A only.
        let stamp_a = r
            .snapshot_dirty_engines()
            .into_iter()
            .find(|(s, _, _)| *s == a)
            .map(|(_, stamp, _)| stamp)
            .expect("space A must be in the dirty export set");
        r.clear_dirty_if_unchanged(&a, stamp_a);
        assert_eq!(
            r.dirty_count(),
            1,
            "conditional clear drops exactly space A"
        );

        // A stale stamp must NOT clear B (defends the racing-mutation guard).
        r.clear_dirty_if_unchanged(&b, stamp_a.wrapping_sub(1));
        assert_eq!(
            r.dirty_count(),
            1,
            "a non-matching stamp must not clear a dirty space"
        );
    }

    #[test]
    fn for_space_lazily_creates_engine() {
        let r = LoroEngineRegistry::new();
        let space = DocKey::from_stored(SPACE_A);
        let _guard = r.for_doc(&space, "device-1").expect("create engine");
        drop(_guard);
        assert_eq!(r.len(), 1);
        assert!(!r.is_empty());
    }

    /// The doc and the block of an attachment whose SQL row is gone, which is
    /// all a replayed delete or rename of it has to find them by.
    #[test]
    fn find_attachment_block_names_the_doc_and_block_that_hold_it() {
        let r = LoroEngineRegistry::new();
        let b = DocKey::from_stored(SPACE_B);
        for (space, attachment) in [(&DocKey::from_stored(SPACE_A), "A1"), (&b, "A2")] {
            r.with_engine(space, "device-1", |engine| {
                engine
                    .apply_create_block("BLOCK", "content", "text", None, 0)
                    .unwrap();
                engine
                    .apply_add_attachment(
                        "BLOCK",
                        attachment,
                        &crate::loro::engine::AttachmentFields {
                            filename: "f".into(),
                            mime_type: "text/plain".into(),
                            fs_path: "f".into(),
                            size_bytes: 1,
                            created_at: 1,
                            content_hash: None,
                        },
                    )
                    .unwrap();
            })
            .unwrap();
        }

        assert_eq!(r.find_attachment_block("A2"), Some((b, "BLOCK".into())));
        assert_eq!(r.find_attachment_block("NOWHERE"), None);
    }

    /// A snapshot pass that meets a transaction about to settle waits for it
    /// and then saves, instead of putting the save off to the next pass.
    #[tokio::test]
    async fn no_rewind_since_waits_for_an_open_checkpoint_to_close() {
        let r = LoroEngineRegistry::new();
        let hold = r.hold_exports();

        let (no_rewind, ()) = tokio::join!(r.no_rewind_since(r.rewinds()), async {
            drop(hold);
        });

        assert!(no_rewind);
    }

    /// A registered engine's version, and none for a doc with no engine. The
    /// read creates no engine and marks none dirty.
    #[test]
    fn loro_vv_reads_a_registered_engine_and_creates_none() {
        let r = LoroEngineRegistry::new();
        let vault = DocKey::vault();
        assert_eq!(r.loro_vv(&vault), None);
        assert!(r.is_empty());

        let mut engine = LoroEngine::new();
        engine
            .apply_create_block("BLOCK", "content", "b", None, 0)
            .expect("create");
        let version = engine.version_vector();
        r.install_engine(vault.clone(), engine);

        assert_eq!(r.loro_vv(&vault), Some(version));
        assert_eq!(r.dirty_count(), 0);
    }

    /// A registered engine's holders of the key, and none for a space
    /// with no engine, which the read does not create.
    #[test]
    fn property_holders_reads_a_registered_engine_and_creates_none_6236() {
        let r = LoroEngineRegistry::new();
        assert_eq!(
            r.property_holders(SPACE_A, "link").expect("read"),
            Vec::new(),
            "no engine holds nothing"
        );
        assert!(r.is_empty(), "the read creates no engine");
        {
            let mut g = r.for_doc(&DocKey::vault(), "device-1").expect("engine");
            let engine = g.engine_mut();
            engine
                .apply_create_block("HOLDER", "content", "h", None, 0)
                .expect("create");
            engine.place_in_space("HOLDER", SPACE_A, 1).expect("place");
            engine
                .apply_set_property("HOLDER", "link", Some(SPACE_B))
                .expect("set link");
        }

        assert_eq!(
            r.property_holders(SPACE_A, "link").expect("read A"),
            vec![("HOLDER".to_owned(), PropertyValue::Str(SPACE_B.to_owned()))],
            "a block of A holds the link"
        );
        assert_eq!(
            r.property_holders(SPACE_B, "link").expect("read B"),
            Vec::new(),
            "none of B does"
        );
    }

    /// Every registered engine's tag edges, and none from a registry
    /// with no engine, which the read does not create.
    #[test]
    fn tag_edges_reads_every_registered_engine_and_creates_none_6236() {
        let r = LoroEngineRegistry::new();
        assert_eq!(
            r.tag_edges().expect("read no engine"),
            Vec::new(),
            "a registry with no engine holds no edge"
        );
        assert_eq!(r.len(), 0, "the read creates no engine");
        for (space, holder, tag) in [
            (SPACE_A, "HOLDER-A", "TAG-1"),
            (SPACE_B, "HOLDER-B", "TAG-2"),
        ] {
            let mut g = r
                .for_doc(&DocKey::from_stored(space), "device-1")
                .expect("space");
            let engine = g.engine_mut();
            engine
                .apply_create_block(holder, "content", "h", None, 0)
                .expect("create");
            engine.apply_add_tag(holder, tag).expect("tag");
        }

        let mut edges = r.tag_edges().expect("read both engines");
        edges.sort_unstable();
        assert_eq!(
            edges,
            vec![
                ("HOLDER-A".to_owned(), "TAG-1".to_owned()),
                ("HOLDER-B".to_owned(), "TAG-2".to_owned()),
            ],
            "the edges of both engines"
        );
        assert_eq!(r.len(), 2, "the read creates no engine");
    }

    /// The engine that minted a block's node created it, and one that
    /// only imported it did not; a space with no engine has no creator here,
    /// and the read creates none.
    #[test]
    fn created_here_is_the_engine_that_minted_the_node_and_creates_none_6278() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        let mut elsewhere = LoroEngine::with_peer_id("device-2").expect("peer");
        elsewhere
            .apply_create_block("THEIRS", "content", "t", None, 0)
            .expect("create");
        let snapshot = elsewhere.export_snapshot().expect("export");
        {
            let mut g = r.for_doc(&a, "device-1").expect("space A");
            let engine = g.engine_mut();
            engine
                .apply_create_block("MINE", "content", "m", None, 0)
                .expect("create");
            engine.import(&snapshot).expect("import");
        }

        assert!(r.created_here(&a, "MINE"), "this device minted the node");
        assert!(
            !r.created_here(&a, "THEIRS"),
            "the other device minted it; this one only imported it"
        );
        assert!(!r.created_here(&a, "ABSENT"), "no node, no creator");
        assert!(
            !r.created_here(&DocKey::from_stored(SPACE_B), "MINE"),
            "a space with no engine has no creator"
        );
        assert_eq!(r.len(), 1, "the read creates no engine");
    }

    #[test]
    fn for_space_returns_same_engine_on_subsequent_calls() {
        let r = LoroEngineRegistry::new();
        let space = DocKey::from_stored(SPACE_A);

        // First call creates the engine and writes a block.
        {
            let mut g = r.for_doc(&space, "device-1").expect("first");
            g.engine_mut()
                .apply_create_block("BLOCK1", "content", "hello", None, 0)
                .expect("create");
        }

        // Second call must observe the same engine — block is still there.
        {
            let mut g = r.for_doc(&space, "device-1").expect("second");
            let snap = g
                .engine_mut()
                .read_block("BLOCK1")
                .expect("read")
                .expect("present");
            assert_eq!(snap.content, "hello");
        }

        assert_eq!(r.len(), 1);
        assert_eq!(r.guard_acquisitions(), 2);
    }

    #[test]
    fn install_engine_seeds_registry_so_for_space_returns_pre_built_engine() {
        // The boot rehydration pass uses `install_engine` to inject
        // engines whose docs were imported from a persisted snapshot.
        // A subsequent `for_doc` call must observe the pre-built
        // engine (NOT lazy-instantiate a fresh empty one).
        let r = LoroEngineRegistry::new();
        let space = DocKey::from_stored(SPACE_A);

        let mut prebuilt = LoroEngine::with_peer_id("device-1").expect("prebuilt");
        prebuilt
            .apply_create_block("BLOCK1", "content", "from-snapshot", None, 0)
            .expect("create");
        r.install_engine(space.clone(), prebuilt);
        assert_eq!(r.len(), 1, "install_engine must register the engine");

        // for_doc returns the pre-built engine — block is visible.
        let mut g = r.for_doc(&space, "device-1").expect("for_doc");
        let snap = g
            .engine_mut()
            .read_block("BLOCK1")
            .expect("read")
            .expect("present");
        assert_eq!(
            snap.content, "from-snapshot",
            "for_doc must return the installed engine, not a fresh one"
        );
    }

    #[test]
    fn install_engine_replaces_an_existing_engine() {
        // Idempotency contract: a second `install_engine` for the same
        // space replaces the first.  This is what the boot pass relies
        // on if it ever re-runs (e.g. test harness re-init).
        let r = LoroEngineRegistry::new();
        let space = DocKey::from_stored(SPACE_A);

        let mut first = LoroEngine::with_peer_id("device-1").expect("first");
        first
            .apply_create_block("BLOCK1", "content", "first", None, 0)
            .expect("create");
        r.install_engine(space.clone(), first);

        let mut second = LoroEngine::with_peer_id("device-1").expect("second");
        second
            .apply_create_block("BLOCK2", "content", "second", None, 0)
            .expect("create");
        r.install_engine(space.clone(), second);

        assert_eq!(r.len(), 1, "still one entry after replace");

        // Only the second engine's blocks are visible.
        let mut g = r.for_doc(&space, "device-1").expect("for_doc");
        assert!(g.engine_mut().read_block("BLOCK1").unwrap().is_none());
        assert!(g.engine_mut().read_block("BLOCK2").unwrap().is_some());
    }

    /// `clear` drops every engine; a subsequent `for_doc`
    /// lazy-creates a FRESH empty engine (no pre-clear content leaks).
    #[test]
    fn clear_drops_all_engines_and_for_space_recreates_fresh_607() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);
        {
            let mut g = r.for_doc(&a, "device-1").expect("a");
            g.engine_mut()
                .apply_create_block("BLOCK_A", "content", "pre-reset", None, 0)
                .expect("create");
        }
        {
            let _ = r.for_doc(&b, "device-1").expect("b");
        }
        assert_eq!(r.len(), 2);

        r.clear();
        assert_eq!(r.len(), 0, "clear must drop every engine");
        assert!(r.is_empty());

        // Lazy re-creation yields a fresh engine without the old block.
        let mut g = r.for_doc(&a, "device-1").expect("a again");
        assert!(
            g.engine_mut().read_block("BLOCK_A").unwrap().is_none(),
            "post-clear engine must NOT contain pre-clear content"
        );
    }

    /// Engines lazily created by `for_doc` derive their PeerID
    /// from the registry's peer-id epoch: epoch 0 (the default) is the
    /// legacy mapping; a bumped epoch yields a fresh peer id so a
    /// post-snapshot-RESET engine never forks the (peer, counter) space.
    #[test]
    fn for_space_derives_peer_id_from_registry_epoch_792() {
        use crate::loro::engine::{peer_id_for_epoch, peer_id_from_device_id};

        let r = LoroEngineRegistry::new();
        assert_eq!(r.peer_epoch(), 0, "fresh registry defaults to epoch 0");

        // Epoch 0: byte-for-byte the legacy mapping.
        let a = DocKey::from_stored(SPACE_A);
        {
            let mut g = r.for_doc(&a, "device-792").expect("a");
            assert_eq!(
                g.engine_mut().peer_id(),
                peer_id_from_device_id("device-792"),
                "epoch 0 must keep the legacy peer id (existing vaults)"
            );
        }

        // Bumped epoch (a RESET happened): the next lazily-created
        // engine mints under the fresh, salted peer id.
        r.set_peer_epoch(3);
        r.clear(); // the RESET path clears in the same breath
        {
            let mut g = r.for_doc(&a, "device-792").expect("a again");
            let got = g.engine_mut().peer_id();
            assert_eq!(got, peer_id_for_epoch("device-792", 3));
            assert_ne!(
                got,
                peer_id_from_device_id("device-792"),
                "the pre-reset peer id must be retired"
            );
        }
    }

    #[test]
    fn snapshot_all_engines_returns_one_pair_per_space() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);
        {
            let mut g = r.for_doc(&a, "device-1").expect("a");
            g.engine_mut()
                .apply_create_block("BLOCK_A", "content", "in A", None, 0)
                .expect("create");
        }
        {
            let mut g = r.for_doc(&b, "device-1").expect("b");
            g.engine_mut()
                .apply_create_block("BLOCK_B", "content", "in B", None, 0)
                .expect("create");
        }

        let pairs = r.snapshot_all_engines();
        assert_eq!(pairs.len(), 2, "two spaces, two snapshot pairs");
        for (_space_id, result) in pairs {
            let bytes = result.expect("export ok");
            assert!(!bytes.is_empty(), "exported snapshot must be non-empty");
        }
    }

    /// the snapshot exported with the registry lock released
    /// must round-trip to the engine's exact state. Imports each exported
    /// snapshot into a fresh engine and asserts the block created before
    /// the snapshot is present, proving the post-lock export sees real
    /// document state (not an empty/aliased doc).
    #[test]
    fn snapshot_all_engines_export_round_trips() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        {
            let mut g = r.for_doc(&a, "device-1").expect("a");
            g.engine_mut()
                .apply_create_block("BLOCK_A", "content", "round-trip", None, 0)
                .expect("create");
        }

        let pairs = r.snapshot_all_engines();
        assert_eq!(pairs.len(), 1);
        let (_space_id, bytes) = pairs.into_iter().next().expect("one pair");
        let bytes = bytes.expect("export ok");

        let mut fresh = LoroEngine::new();
        fresh.import(&bytes).expect("import snapshot");
        assert!(
            fresh.read_block("BLOCK_A").expect("read").is_some(),
            "snapshot exported outside the lock must contain pre-snapshot state",
        );
    }

    /// no registry lock may be held while a
    /// snapshot export runs. `snapshot_all_engines` collects Arc handles
    /// under the map lock, locks each engine only for the O(1) doc-handle
    /// clone, then exports lock-free. This drives a real export pass on a
    /// worker thread while the main thread concurrently hammers
    /// `for_doc`/`space_ids` (which take the engine and map locks); if
    /// the export still held either lock for its duration this would
    /// serialise, but the assertion is simply that every operation
    /// completes — i.e. no deadlock and no panic from a poisoned/aliased
    /// guard.
    #[test]
    fn snapshot_export_does_not_hold_registry_lock() {
        use std::thread;

        let r = Arc::new(LoroEngineRegistry::new());
        let a = DocKey::from_stored(SPACE_A);
        {
            let mut g = r.for_doc(&a, "device-1").expect("a");
            g.engine_mut()
                .apply_create_block("BLOCK_A", "content", "concurrent", None, 0)
                .expect("create");
        }

        let snapshotter = {
            let r = Arc::clone(&r);
            thread::spawn(move || {
                for _ in 0..50 {
                    let pairs = r.snapshot_all_engines();
                    assert_eq!(pairs.len(), 1);
                    assert!(pairs[0].1.is_ok(), "export must succeed");
                }
            })
        };

        // Concurrently take the registry locks via for_doc + space_ids.
        for _ in 0..50 {
            let _ = r.doc_keys();
            let mut g = r.for_doc(&a, "device-1").expect("for_doc");
            assert!(g.engine_mut().read_block("BLOCK_A").unwrap().is_some());
        }

        snapshotter.join().expect("snapshot thread finished");
    }

    #[test]
    fn distinct_spaces_get_distinct_engines() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);

        {
            let mut g = r.for_doc(&a, "device-1").expect("a");
            g.engine_mut()
                .apply_create_block("BLOCK_A", "content", "in A", None, 0)
                .expect("create");
        }
        {
            let mut g = r.for_doc(&b, "device-1").expect("b");
            g.engine_mut()
                .apply_create_block("BLOCK_B", "content", "in B", None, 0)
                .expect("create");
        }

        // Engine A must NOT have BLOCK_B and vice versa.
        {
            let mut g = r.for_doc(&a, "device-1").expect("a again");
            assert!(g.engine_mut().read_block("BLOCK_B").unwrap().is_none());
            assert!(g.engine_mut().read_block("BLOCK_A").unwrap().is_some());
        }
        {
            let mut g = r.for_doc(&b, "device-1").expect("b again");
            assert!(g.engine_mut().read_block("BLOCK_A").unwrap().is_none());
            assert!(g.engine_mut().read_block("BLOCK_B").unwrap().is_some());
        }

        assert_eq!(r.len(), 2);
    }

    // -----------------------------------------------------------------
    // Lock sharding by document
    // -----------------------------------------------------------------

    /// Engine work on one space must NOT block engine access to
    /// a DIFFERENT space. Deterministic pin: the main thread acquires
    /// and HOLDS space A's engine guard; a worker thread then completes
    /// a full `for_doc` + create + read on space B while A's guard is
    /// still held. Under a whole-map mutex the worker's
    /// `for_doc` would block until A's guard dropped and the
    /// `recv_timeout` below would fail.
    #[test]
    fn engine_guard_on_one_space_does_not_block_another_space_2205() {
        use std::sync::mpsc;
        use std::thread;
        use std::time::Duration;

        let r = Arc::new(LoroEngineRegistry::new());
        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);

        // Hold space A's engine guard for the whole test body.
        let mut guard_a = r.for_doc(&a, "device-1").expect("hold A");
        guard_a
            .engine_mut()
            .apply_create_block("BLOCK_A", "content", "held", None, 0)
            .expect("create A");

        let (tx, rx) = mpsc::channel();
        let worker = {
            let r = Arc::clone(&r);
            let b = b.clone();
            thread::spawn(move || {
                // Full lazy-create + apply + read on space B — must
                // complete while space A's guard is held elsewhere.
                let mut g = r.for_doc(&b, "device-1").expect("b in worker");
                g.engine_mut()
                    .apply_create_block("BLOCK_B", "content", "concurrent", None, 0)
                    .expect("create B");
                let snap = g
                    .engine_mut()
                    .read_block("BLOCK_B")
                    .expect("read")
                    .expect("present");
                tx.send(snap.content).expect("send");
            })
        };

        let content = rx.recv_timeout(Duration::from_secs(30)).expect(
            "space-B engine op must complete while space-A's guard is held — \
             a timeout means engine access is still serialized across spaces \
             (#2205 regression)",
        );
        assert_eq!(content, "concurrent");

        // Space A's guard was valid throughout.
        assert!(
            guard_a
                .engine_mut()
                .read_block("BLOCK_A")
                .unwrap()
                .is_some()
        );
        drop(guard_a);
        worker.join().expect("worker");
        assert_eq!(r.len(), 2);
    }

    /// Sustained concurrent import/export traffic on two
    /// DIFFERENT spaces (real `LoroEngine` ops on a multi-thread tokio
    /// runtime, mirroring the production sync daemon shape): both tasks
    /// make progress, every exported snapshot round-trips, and neither
    /// space's engine ends up with the other's blocks.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_import_export_on_two_spaces_2205() {
        const ROUNDS: usize = 20;

        let r = Arc::new(LoroEngineRegistry::new());

        let spawn_traffic = |space: DocKey, prefix: &'static str| {
            let r = Arc::clone(&r);
            tokio::task::spawn_blocking(move || {
                for i in 0..ROUNDS {
                    let id = format!("{prefix}{i:03}");
                    // Apply + export under ONE guard (the
                    // production export path holds the engine lock across
                    // the encode).
                    let bytes = {
                        let mut g = r.for_doc(&space, "device-1").expect("for_doc");
                        let engine = g.engine_mut();
                        engine
                            .apply_create_block(&id, "content", &id, None, 0)
                            .expect("create");
                        engine.export_snapshot().expect("export")
                    };
                    // Import round-trip into a fresh engine — pins that the
                    // concurrently-produced export is internally consistent.
                    let mut probe = LoroEngine::new();
                    probe.import(&bytes).expect("import");
                    assert!(
                        probe.read_block(&id).expect("read").is_some(),
                        "exported snapshot must contain the block just created"
                    );
                }
            })
        };

        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);
        let task_a = spawn_traffic(a.clone(), "A");
        let task_b = spawn_traffic(b.clone(), "B");
        task_a.await.expect("space-A traffic task");
        task_b.await.expect("space-B traffic task");

        // Every block landed in ITS OWN space's engine and nowhere else.
        let mut g = r.for_doc(&a, "device-1").expect("a final");
        for i in 0..ROUNDS {
            assert!(
                g.engine_mut()
                    .read_block(&format!("A{i:03}"))
                    .unwrap()
                    .is_some()
            );
            assert!(
                g.engine_mut()
                    .read_block(&format!("B{i:03}"))
                    .unwrap()
                    .is_none()
            );
        }
        drop(g);
        let mut g = r.for_doc(&b, "device-1").expect("b final");
        for i in 0..ROUNDS {
            assert!(
                g.engine_mut()
                    .read_block(&format!("B{i:03}"))
                    .unwrap()
                    .is_some()
            );
            assert!(
                g.engine_mut()
                    .read_block(&format!("A{i:03}"))
                    .unwrap()
                    .is_none()
            );
        }
    }

    /// Sharding must NOT weaken same-space exclusion: two
    /// threads hammer ONE space, each performing a multi-step
    /// apply + read-back sequence under a single guard. Any
    /// interleaving inside the critical section would break the
    /// `before + 1` live-count invariant; afterwards the engine holds
    /// every block from both threads (no torn/lost writes).
    #[test]
    fn same_space_ops_stay_serialized_2205() {
        use std::thread;

        const PER_THREAD: usize = 25;

        let r = Arc::new(LoroEngineRegistry::new());
        let space = DocKey::from_stored(SPACE_A);

        let workers: Vec<_> = (0..2)
            .map(|t| {
                let r = Arc::clone(&r);
                let space = space.clone();
                thread::spawn(move || {
                    for i in 0..PER_THREAD {
                        let id = format!("T{t}B{i:02}");
                        let mut g = r.for_doc(&space, "device-1").expect("for_doc");
                        let engine = g.engine_mut();
                        let before = engine.live_block_ids().expect("live").len();
                        engine
                            .apply_create_block(&id, "content", &id, None, 0)
                            .expect("create");
                        // Still under the guard: exactly ONE block was
                        // added, and it is ours — an interleaved writer
                        // inside the critical section would break this.
                        let after = engine.live_block_ids().expect("live").len();
                        assert_eq!(
                            after,
                            before + 1,
                            "same-space critical section must be exclusive"
                        );
                        let snap = engine
                            .read_block(&id)
                            .expect("read")
                            .expect("own write visible under the same guard");
                        assert_eq!(snap.content, id);
                    }
                })
            })
            .collect();
        for w in workers {
            w.join().expect("worker");
        }

        let mut g = r.for_doc(&space, "device-1").expect("final");
        assert_eq!(
            g.engine_mut().live_block_ids().expect("live").len(),
            2 * PER_THREAD,
            "every block from both threads must land (no lost updates)"
        );
        assert_eq!(r.len(), 1, "still exactly one engine for the space");
    }

    /// `snapshot_all_engines` racing concurrent writers on two
    /// spaces: every pass completes (no deadlock), returns BOTH spaces
    /// (the space set is an atomic cut of the map), and every exported
    /// snapshot is internally consistent — it imports cleanly into a
    /// fresh engine and contains its space's seed block.
    fn snapshot_all_engines_during_concurrent_writes_2205(part: agaric_store::test_support::Part) {
        use std::sync::Barrier;
        use std::thread;

        const WRITTEN_BEFORE_THE_PASS: usize = 50;

        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);

        // New documents each pass: one set, written to through all the passes,
        // outgrows the exports on an idle box and the test never ends.
        for _ in part.of(0..20) {
            let r = LoroEngineRegistry::new();
            for (space, seed) in [(&a, "SEED_A"), (&b, "SEED_B")] {
                let mut g = r.for_doc(space, "device-1").expect("seed");
                g.engine_mut()
                    .apply_create_block(seed, "content", seed, None, 0)
                    .expect("create seed");
            }

            let under_way = Barrier::new(3);
            let stop = AtomicBool::new(false);
            let pairs = thread::scope(|scope| {
                for space in [&a, &b] {
                    let (r, under_way, stop) = (&r, &under_way, &stop);
                    scope.spawn(move || {
                        let mut i = 0;
                        while !stop.load(Ordering::Relaxed) {
                            if i == WRITTEN_BEFORE_THE_PASS {
                                under_way.wait();
                            }
                            let id = format!("W{i:04}");
                            let mut g = r.for_doc(space, "device-1").expect("for_doc");
                            g.engine_mut()
                                .apply_create_block(&id, "content", &id, None, 0)
                                .expect("create");
                            i += 1;
                        }
                    });
                }
                under_way.wait();
                let pairs = r.snapshot_all_engines();
                stop.store(true, Ordering::Relaxed);
                pairs
            });
            assert_eq!(
                pairs.len(),
                2,
                "snapshot pass must contain every registered space"
            );
            let mut seen = Vec::new();
            for (doc_key, bytes) in pairs {
                let bytes = bytes.expect("export must succeed mid-write");
                let mut probe = LoroEngine::new();
                probe
                    .import(&bytes)
                    .expect("snapshot taken during concurrent writes must import cleanly");
                let seed = if doc_key.as_str() == SPACE_A {
                    "SEED_A"
                } else {
                    "SEED_B"
                };
                assert!(
                    probe.read_block(seed).expect("read").is_some(),
                    "snapshot must contain its space's pre-existing seed block"
                );
                seen.push(doc_key.as_str().to_string());
            }
            seen.sort();
            assert_eq!(seen, vec![SPACE_A.to_string(), SPACE_B.to_string()]);
        }
    }
    agaric_store::in_parts! {
        snapshot_all_engines_during_concurrent_writes_2205:
            part_0 part_1 part_2 part_3
    }

    /// `clear` during an in-flight `for_doc` operation:
    /// `clear` must not block on the held ENGINE guard (it needs only
    /// the MAP lock — under a whole-map mutex this exact
    /// schedule deadlocked), the in-flight op completes against the
    /// detached engine without panicking, the map is empty immediately
    /// after the clear, and the detached engine never reappears.
    #[test]
    fn clear_races_inflight_for_space_op_2205() {
        use std::sync::mpsc;
        use std::thread;
        use std::time::Duration;

        let r = Arc::new(LoroEngineRegistry::new());
        let a = DocKey::from_stored(SPACE_A);

        let (held_tx, held_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let worker = {
            let r = Arc::clone(&r);
            let a = a.clone();
            thread::spawn(move || {
                let mut g = r.for_doc(&a, "device-1").expect("for_doc");
                g.engine_mut()
                    .apply_create_block("BLOCK_PRE", "content", "pre-clear", None, 0)
                    .expect("create pre-clear");
                held_tx.send(()).expect("signal guard held");
                release_rx.recv().expect("wait for clear to finish");
                // `clear()` has run: this engine is now detached from the
                // map. The in-flight op must still complete cleanly.
                g.engine_mut()
                    .apply_create_block("BLOCK_POST", "content", "post-clear", None, 0)
                    .expect("create on detached engine");
                let snap = g
                    .engine_mut()
                    .read_block("BLOCK_POST")
                    .expect("read")
                    .expect("present on detached engine");
                assert_eq!(snap.content, "post-clear");
            })
        };

        held_rx
            .recv_timeout(Duration::from_secs(30))
            .expect("worker must acquire the engine guard");

        // Run clear() on a helper thread so a regression (clear blocking
        // on the held engine guard) fails the recv_timeout instead of
        // hanging the test.
        let (cleared_tx, cleared_rx) = mpsc::channel();
        {
            let r = Arc::clone(&r);
            thread::spawn(move || {
                r.clear();
                cleared_tx.send(()).expect("signal cleared");
            });
        }
        cleared_rx.recv_timeout(Duration::from_secs(30)).expect(
            "clear must not block on an in-flight engine guard (#2205) — \
             a timeout means clear waits for engine operations again",
        );
        assert_eq!(r.len(), 0, "map is empty immediately after clear");

        // Let the in-flight op finish against the detached engine.
        release_tx.send(()).expect("release worker");
        worker.join().expect("in-flight op completes without panic");

        // The detached engine must NOT have been re-inserted, and a fresh
        // for_doc lazy-creates an empty post-clear engine.
        assert_eq!(r.len(), 0, "detached engine must not reappear after its op");
        let mut g = r.for_doc(&a, "device-1").expect("fresh post-clear");
        assert!(
            g.engine_mut().read_block("BLOCK_PRE").unwrap().is_none(),
            "post-clear engine must not contain pre-clear content"
        );
        assert!(
            g.engine_mut().read_block("BLOCK_POST").unwrap().is_none(),
            "detached-engine writes must not leak into the fresh engine"
        );
    }

    // -----------------------------------------------------------------
    // Snapshot dirty tracking
    // -----------------------------------------------------------------

    /// `snapshot_dirty_engines` returns ONLY the spaces marked
    /// dirty since their last conditional clear, never the clean ones.
    #[test]
    fn snapshot_dirty_engines_returns_only_dirty_spaces_2201() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);
        let b = DocKey::from_stored(SPACE_B);

        // Register + mutate both spaces (both dirty).
        for (space, id) in [(&a, "BLOCK_A"), (&b, "BLOCK_B")] {
            let mut g = r.for_doc(space, "device-1").expect("for_doc");
            g.engine_mut()
                .apply_create_block(id, "content", id, None, 0)
                .expect("create");
        }
        assert_eq!(r.dirty_count(), 2, "both spaces dirty after mutation");

        // Simulate a successful persist of BOTH: capture stamps, clear each.
        for (space, stamp, bytes) in r.snapshot_dirty_engines() {
            bytes.expect("export ok");
            r.clear_dirty_if_unchanged(&space, stamp);
        }
        assert_eq!(r.dirty_count(), 0, "both cleared after persist");
        assert!(
            r.snapshot_dirty_engines().is_empty(),
            "no dirty spaces => empty dirty export set"
        );

        // Mutate ONLY space A again.
        {
            let mut g = r.for_doc(&a, "device-1").expect("for_doc a");
            g.engine_mut()
                .apply_create_block("BLOCK_A2", "content", "again", None, 1)
                .expect("create");
        }

        let dirty = r.snapshot_dirty_engines();
        assert_eq!(dirty.len(), 1, "only the re-mutated space must be dirty");
        assert_eq!(
            dirty[0].0, a,
            "the single dirty space must be A (the one mutated), never B"
        );
    }

    /// A snapshot pass that exports an engine while a `for_doc`
    /// caller has not yet written cannot clear that write's dirty flag: the
    /// guard marks when it is dropped, so the pass holds an older stamp.
    #[test]
    fn a_pass_that_collected_before_the_write_leaves_the_space_dirty_6521() {
        let r = LoroEngineRegistry::new();
        let space = DocKey::from_stored(SPACE_A);
        let mut guard = r.for_doc(&space, "device-1").expect("for_doc");
        // The pass's atomic cut, taken before the write below.
        let collected: Vec<(DocKey, u64)> = r
            .dirty
            .stamps
            .lock()
            .iter()
            .map(|(space, stamp)| (space.clone(), *stamp))
            .collect();
        guard
            .engine_mut()
            .apply_create_block("BLOCK_1", "content", "late", None, 0)
            .expect("create");
        drop(guard);
        for (space, stamp) in collected {
            r.clear_dirty_if_unchanged(&space, stamp);
        }
        assert_eq!(
            r.dirty_count(),
            1,
            "the write came after the pass's collect, so its space stays dirty"
        );
    }

    /// `with_engine` marks the space dirty only when its closure moved
    /// the op log. A read, the second export of a stamped doc and an import of
    /// what the doc holds leave it clean; the format stamp a first export
    /// writes, an import of new ops and a closure that imports and then fails
    /// each mark it; a space with no engine gets one, unmarked.
    #[test]
    fn with_engine_marks_only_what_moved_the_op_log_6525() {
        let r = LoroEngineRegistry::new();
        let space = DocKey::from_stored(SPACE_A);
        let persist = |r: &LoroEngineRegistry| {
            for (space, stamp, bytes) in r.snapshot_dirty_engines() {
                bytes.expect("export ok");
                r.clear_dirty_if_unchanged(&space, stamp);
            }
        };
        let mut engine = LoroEngine::with_peer_id("device-1").expect("engine");
        engine
            .apply_create_block("BLOCK_1", "content", "held", None, 0)
            .expect("create");
        r.install_engine(space.clone(), engine);
        assert_eq!(r.dirty_count(), 0, "installing an engine marks nothing");

        let live = r
            .with_engine(&space, "device-1", |e| e.live_block_ids())
            .expect("lock")
            .expect("read");
        assert_eq!(live, ["BLOCK_1"], "the closure saw the engine");
        assert_eq!(r.dirty_count(), 0, "a read leaves the space clean");

        let held = r
            .with_engine(&space, "device-1", |e| e.export_snapshot())
            .expect("lock")
            .expect("export");
        assert_eq!(
            r.dirty_count(),
            1,
            "the format stamp the first export writes is an op, so it marks"
        );
        persist(&r);
        r.with_engine(&space, "device-1", |e| e.export_snapshot())
            .expect("lock")
            .expect("export");
        assert_eq!(r.dirty_count(), 0, "a stamped doc exports without writing");

        r.with_engine(&space, "device-1", |e| e.import(&held))
            .expect("lock")
            .expect("import");
        assert_eq!(
            r.dirty_count(),
            0,
            "importing what the doc holds moves nothing"
        );

        let mut peer = LoroEngine::with_peer_id("device-2").expect("peer");
        peer.apply_create_block("BLOCK_2", "content", "new", None, 0)
            .expect("create");
        let theirs = peer.export_snapshot().expect("export");
        let failed = r
            .with_engine(&space, "device-1", |e| {
                e.import(&theirs)?;
                Err::<(), AppError>(AppError::validation("fails after the import".to_owned()))
            })
            .expect("lock");
        assert!(failed.is_err(), "the closure's own error is returned");
        assert_eq!(
            r.dirty_count(),
            1,
            "a closure that moved the op log marks even when it then fails"
        );
        persist(&r);

        let other = DocKey::from_stored(SPACE_B);
        let live = r
            .with_engine(&other, "device-1", |e| e.live_block_ids())
            .expect("lock")
            .expect("read");
        assert!(live.is_empty(), "a space with no engine starts empty");
        assert_eq!(
            (r.len(), r.dirty_count()),
            (2, 0),
            "the new engine is installed, unmarked"
        );
    }

    /// A mutation that RACES an in-flight persist is never dropped:
    /// the saver captured stamp S1, a concurrent `for_doc` re-marks the
    /// space (stamp S2 > S1), so the saver's stamp-matched clear against S1
    /// is a no-op and the space stays dirty for the next tick. Only a clear
    /// against the CURRENT stamp actually clears it.
    #[test]
    fn concurrent_remark_during_persist_keeps_space_dirty_2201() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);

        // Mark A dirty and capture the saver's view (stamp S1).
        let _ = r.for_doc(&a, "device-1").expect("mark");
        let s1 = r
            .snapshot_dirty_engines()
            .into_iter()
            .find(|(s, _, _)| *s == a)
            .map(|(_, stamp, _)| stamp)
            .expect("A dirty");

        // Concurrent mutation lands mid-persist: re-marks A under a fresh,
        // strictly greater stamp.
        let _ = r.for_doc(&a, "device-1").expect("re-mark");

        // The in-flight persist completes and tries to clear against S1 —
        // must be a no-op because A was re-marked.
        r.clear_dirty_if_unchanged(&a, s1);
        assert_eq!(
            r.dirty_count(),
            1,
            "a re-marked space must stay dirty after a stale-stamp clear"
        );

        // A proper persist collecting the CURRENT stamp then clears it.
        let s2 = r
            .snapshot_dirty_engines()
            .into_iter()
            .find(|(s, _, _)| *s == a)
            .map(|(_, stamp, _)| stamp)
            .expect("A still dirty");
        assert!(s2 > s1, "the re-mark stamp must be strictly greater");
        r.clear_dirty_if_unchanged(&a, s2);
        assert_eq!(r.dirty_count(), 0, "current-stamp clear drops the space");
    }

    /// `clear()` (snapshot RESET / eviction) racing an in-flight
    /// persist must NOT let the persist's stamp-matched clear drop the dirty
    /// flag of the space's NEW post-clear state. Because `mark_seq` is never
    /// reset, the post-clear re-mark carries a strictly greater stamp than
    /// the pre-clear one the saver captured, so the conditional clear is a
    /// no-op and the re-created engine stays dirty (its state was never
    /// persisted). This is the stamp-level defense that backs up
    /// `save_all_engines`' generation-guard abort.
    #[test]
    fn clear_race_does_not_drop_unpersisted_dirty_flag_2201() {
        let r = LoroEngineRegistry::new();
        let a = DocKey::from_stored(SPACE_A);

        // Mark A dirty; the saver captures the pre-clear stamp S1.
        let _ = r.for_doc(&a, "device-1").expect("mark pre-clear");
        let s1 = r
            .snapshot_dirty_engines()
            .into_iter()
            .find(|(s, _, _)| *s == a)
            .map(|(_, stamp, _)| stamp)
            .expect("A dirty pre-clear");

        // A snapshot RESET clears the registry (drops engines + dirty flags).
        r.clear();
        assert_eq!(r.dirty_count(), 0, "clear() drops all dirty flags");

        // A fresh op arrives post-clear: lazy-creates a new engine and
        // re-marks A under a strictly greater stamp.
        {
            let mut g = r.for_doc(&a, "device-1").expect("post-clear mark");
            g.engine_mut()
                .apply_create_block("BLOCK_NEW", "content", "post-clear", None, 0)
                .expect("create");
        }
        assert_eq!(
            r.dirty_count(),
            1,
            "post-clear mutation marks A dirty again"
        );

        // The pre-clear persist finally lands its conditional clear with the
        // STALE stamp S1 — must NOT clear A's new (unpersisted) state.
        r.clear_dirty_if_unchanged(&a, s1);
        assert_eq!(
            r.dirty_count(),
            1,
            "a stale pre-clear stamp must not drop the post-clear dirty flag \
             — the new state was never persisted",
        );
    }
}
