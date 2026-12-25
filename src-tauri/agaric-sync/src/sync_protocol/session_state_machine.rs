//! # `sync_protocol` orchestrator
//!
//! Pure, per-session state machine that drives a single sync exchange
//! through the lifecycle:
//!
//! ```text
//! Idle
//! → ExchangingHeads (HeadExchange sent / received)
//! → StreamingOps (LoroSync messages, possibly multi-message)
//! → ApplyingOps (Loro engine import on each LoroSync)
//! → Complete (terminal: SyncComplete bookkeeping done)
//!
//! plus terminal side-exits:
//! → ResetRequired (responder's log compacted past our heads)
//! → Failed(reason) (protocol violation or fatal error)
//! ```
//!
//! ## What this module owns
//!
//! * Validating that an incoming [`SyncMessage`] is appropriate for the
//!   current [`SyncState`] (out-of-order messages transition to
//!   [`SyncState::Failed`]).
//! * Computing what to send the remote in response to its
//!   `HeadExchange` — one [`SyncMessage::LoroSync`] per registered
//!   space (built from [`agaric_engine::loro::shared`]'s
//!   [`agaric_engine::loro::registry::LoroEngineRegistry`]).  When the
//!   registry exists but is empty (no spaces touched yet) we
//!   short-circuit straight to `SyncComplete` — no streaming-phase
//!   payload — and the remote's state validation accepts
//!   `SyncComplete` in `ExchangingHeads` to absorb the empty-stream
//!   case.
//! * Importing received [`crate::sync_protocol::loro_sync_types::LoroSyncMessage`]s
//!   via [`crate::sync_protocol::loro_sync::apply_remote`].
//! * Emitting fine-grained progress events through an attached
//!   [`crate::sync_events::SyncEventSink`].
//!
//! ## What this module does **not** own
//!
//! * Peer discovery, scheduling, backoff, per-peer locking, connection
//!   setup, TOFU endpoint-id pinning — see [`crate::sync_daemon::session_supervisor`].
//! * Snapshot catch-up — once the machine reaches
//!   [`SyncState::ResetRequired`], the daemon layer drives the
//!   snapshot sub-flow via [`crate::sync_daemon::snapshot_transfer`].
//! * File transfer — once the machine reaches [`SyncState::Complete`],
//!   the daemon layer hands the connection to
//!   [`crate::sync_files::run_file_transfer_initiator`] /
//!   [`crate::sync_files::run_file_transfer_responder`], which read
//!   the `FileRequest` / `FileOffer` / `FileReceived` /
//!   `FileTransferComplete` messages directly off the wire. These
//!   variants must therefore **never** reach `handle_message`; the
//!   dispatch defends against regressions with a `debug_assert!`.

use sqlx::SqlitePool;
use std::collections::VecDeque;
use std::sync::Arc;

use super::operations::*;
use super::types::*;
use crate::apply_host::ApplyHost;
use agaric_core::error::AppError;
use agaric_store::peer_refs;

/// The refusal a responder sends an initiator on an older engine format.
/// Worded for the device that reads it, so a build that predates the code still
/// shows the right advice when it shows the text as is. Wire text: a dialler that
/// knows the code matches it exactly, so a rewording reaches that dialler uncoded.
const ENGINE_REFUSAL_INITIATOR_OLDER: &str =
    "the other device runs a newer version of Agaric; update Agaric on this device";

/// [`ENGINE_REFUSAL_INITIATOR_OLDER`]'s mirror, for an initiator on the newer format.
const ENGINE_REFUSAL_INITIATOR_NEWER: &str =
    "the other device runs an older version of Agaric; update Agaric on the other device";

/// The refusal frame's text for an initiator on the older format, or the newer.
fn engine_refusal(initiator_is_older: bool) -> &'static str {
    if initiator_is_older {
        ENGINE_REFUSAL_INITIATOR_OLDER
    } else {
        ENGINE_REFUSAL_INITIATOR_NEWER
    }
}

/// Whether the responder that sent `message` runs the older engine format, as
/// the initiator reading it sees it; `None` for any text but the two refusals.
fn peer_is_older_from_engine_refusal(message: &str) -> Option<bool> {
    match message {
        ENGINE_REFUSAL_INITIATOR_OLDER => Some(false),
        ENGINE_REFUSAL_INITIATOR_NEWER => Some(true),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// SyncOrchestrator — message-driven state machine
// ---------------------------------------------------------------------------

/// Drives a single sync session through the head-exchange → op-stream →
/// merge → complete lifecycle.
///
/// # Field invariants
///
/// * **`remote_device_id`** is seeded at construction from
///   `expected_remote_id` whenever the daemon supplied one (see
///   [`SyncOrchestrator::with_expected_remote_id`]), which is
///   every production session. Only an in-memory test session
///   starts it as `None`; there it is filled by the first
///   [`SyncMessage::HeadExchange`] processed, holding the first
///   non-self `device_id` advertised in the remote's heads list — or
///   `Some(String::new())` if the remote only carried our own
///   device's heads (a peer that has never originated its own ops).
///   On `SyncComplete`, a still-empty `remote_device_id` is back-filled
///   from `expected_remote_id`; if neither is available the session
///   transitions to [`SyncState::Failed`] rather than write a bogus
///   `peer_id = ""` row to `peer_refs`.
///
///   `session.remote_device_id` (the `String` every emitted
///   [`SyncEvent`](crate::sync_events::SyncEvent) clones) tracks it, so
///   a production session's events carry a real peer id from the very
///   first `Progress` rather than from completion.
///
/// * **`expected_remote_id`** is set once at construction by the
///   daemon (via [`SyncOrchestrator::with_expected_remote_id`]) and is
///   immutable for the rest of the session. It serves two purposes:
///   (1) reject a `HeadExchange` whose remote `device_id` does not
///   match the peer the daemon connected to, and (2) the
///   `SyncComplete` fallback described above.
///
/// * **`pending_loro_messages`** holds the
///   [`LoroSyncMessage`](crate::sync_protocol::loro_sync_types::LoroSyncMessage)s
///   we owe the remote.  Populated when entering
///   [`SyncState::StreamingOps`] (after processing the remote's
///   `HeadExchange`) and drained one-per-call via
///   [`SyncOrchestrator::next_message`].  The transport layer is
///   expected to call `next_message` in a loop after each call to
///   `handle_message` to drain remaining messages.
///
/// * **`state`** is the source of truth for the state machine.
///   `session.state` is a mirror kept in sync at every transition for
///   external observers (the daemon reads it via `session()` after
///   each step). [`SyncOrchestrator::is_succeeded`] returns `true`
///   only for [`SyncState::Complete`]; [`SyncOrchestrator::is_terminal`]
///   returns `true` for any of `Complete`, `Failed(_)`, or
///   `ResetRequired` — the three states from which no further
///   messages will be processed (the state-validation match rejects
///   anything that arrives in `Complete` / `Failed`, and the daemon
///   exits the message loop on `ResetRequired` to hand off to
///   snapshot catch-up).
pub struct SyncOrchestrator {
    pool: SqlitePool,
    device_id: String,
    /// Drives the read-path derived-cache + FTS rebuild fan-out after an
    /// inbound sync import. The loro-sync receiver path applies engine
    /// state directly via
    /// [`crate::sync_protocol::loro_sync::apply_remote`] (which writes the
    /// per-block SQL projection inside its own tx); `handle_message` then
    /// enqueues `ApplyHost::enqueue_inbound_sync_rebuilds` so the global
    /// derived caches (tags / pages / agenda / page-ids / block-tag-refs /
    /// page-links / FTS) converge to the imported state.
    ///
    /// Held as `Arc<dyn ApplyHost>` (the app-side
    /// `Materializer` impls the trait) so the sync layer depends DOWN on the
    /// abstraction instead of UP on the concrete coordinator.
    host: Arc<dyn ApplyHost>,
    pub state: SyncState,
    session: SyncSession,
    /// Pending [`LoroSyncMessage`]s queued for streaming. Populated
    /// when entering [`SyncState::StreamingOps`] from
    /// [`agaric_engine::loro::shared`] (one message per registered space — a
    /// [`LoroSyncMessage::Update`] delta when the initiator advertised a
    /// version vector for that space in its `HeadExchange`, otherwise a
    /// full [`LoroSyncMessage::Snapshot`]); drained one per call to
    /// [`next_message`](Self::next_message).
    pending_loro_messages: VecDeque<crate::sync_protocol::loro_sync_types::LoroSyncMessage>,
    remote_device_id: Option<String>,
    /// When set, the orchestrator validates that the remote device_id
    /// received in HeadExchange matches this expected peer identity.
    expected_remote_id: Option<String>,
    /// The peer's offers this device refused, carried for the file phase that
    /// follows this machine. Empty until [`Self::with_refused_offers`] hands in
    /// the record the daemon keeps across sessions.
    refused_offers: Arc<crate::sync_files::RefusedOffers>,
    /// The handshake-authenticated endpoint id of a peer whose device
    /// id this session could only take from its **advertised heads** — i.e. a
    /// responder session admitted on the pairing passphrase proof, where the daemon
    /// deliberately leaves [`Self::expected_remote_id`] unset because no
    /// `peer_refs` row binds the caller yet.
    ///
    /// `None` on every other session, and the guard it arms is then inert.
    /// See [`Self::with_unverified_claim_guard`] for the property it buys.
    unverified_claim_endpoint_id: Option<String>,
    /// The `peer_refs.peer_id`s that already existed when
    /// [`Self::with_unverified_claim_guard`] armed.
    ///
    /// Empty on every session that did not arm the guard. Taken as a snapshot
    /// rather than re-read, because by the time the bookkeeping writes run
    /// `persist_peer_loro_vvs`' own `upsert_peer_ref_in_tx` (`INSERT OR
    /// IGNORE`) has already created the row — so "does this row exist now"
    /// answers yes for a row this session manufactured a moment earlier.
    preexisting_peer_ids: std::collections::BTreeSet<String>,
    /// See [`Self::with_paired_peer`].
    peer_paired_at_start: bool,
    /// See [`Self::with_unlisted_peer`].
    peer_unlisted_at_start: bool,
    /// See [`Self::accept_admission`].
    admitted_by_proof: Option<bool>,
    /// `true` once we have streamed our own state to the peer this
    /// session (set in [`Self::head_exchange_outgoing_loro`], the
    /// responder-only path). Gates the post-session `synced_at`
    /// bookkeeping: only the side that actually **pulled** the peer's
    /// state advances `peer_refs.synced_at` (see [`Self::record_pull_in_tx`]).
    /// The streamer must NOT advance it — doing so refreshes the
    /// responder's `synced_at[initiator]` on every inbound session and
    /// starves the reverse direction (`peers_due_for_resync` never finds
    /// the initiator overdue under sustained activity).
    streamed_to_peer: bool,
    /// The peer's per-space Loro version vectors as advertised in this
    /// session's `HeadExchange`, stashed so the streamer can persist them to
    /// `peer_refs.loro_vv_bytes` **on session completion** (not at handshake —
    /// a session that fails mid-stream must not record a frontier the peer
    /// never actually received). Read back on the next session as the
    /// incremental-export floor when the initiator advertises no vv for a
    /// space, retiring the every-tick full-snapshot churn.
    peer_advertised_loro_vvs: Vec<crate::sync_protocol::types::SpaceVersionVector>,
    /// See [`Self::peer_holds_news`].
    peer_holds_news: bool,
    /// the peer's advertised per-device op-log frontiers
    /// (`HeadExchange.heads`), stashed so the streamer can compute which op
    /// records the peer still lacks (`seq > the peer's frontier per device`)
    /// via [`collect_ops_for_peer`] when building the streaming reply.
    peer_advertised_heads: Vec<DeviceHead>,
    /// audit-only op-log batches queued for the peer, drained
    /// after [`pending_loro_messages`] by [`next_message`](Self::next_message)
    /// so op records ride the tail of the same streaming phase as the
    /// `LoroSync` deltas. Each entry becomes one
    /// [`SyncMessage::OpLogBatch`]; the receiver hands every record to
    /// [`crate::sync_protocol::insert_replicated_op`] (audit metadata, never applied to
    /// state). The final drained message overall (last op batch, or last
    /// `LoroSync` when there are none) carries `is_last: true`.
    pending_op_batches: VecDeque<Vec<OpTransfer>>,
    /// audit op records the puller has *received* this session,
    /// buffered until session completion. They are NOT written inline in
    /// `handle_message`: `insert_replicated_op` takes the write lock, and
    /// mid-stream that contends with the materializer's background inbound-sync
    /// cache rebuild triggered by the just-applied `LoroSync` (SQLite is
    /// single-writer — an oversized-block FTS rebuild can hold the lock past
    /// the busy_timeout). Instead they are drained in
    /// [`complete_pull_session`](Self::complete_pull_session), after it fires
    /// that rebuild and flushes the materializer, so the audit write runs
    /// uncontended.
    pending_ingest_records: Vec<OpTransfer>,
    /// This session's claim on the registry's in-flight inbound syncs,
    /// taken before its first import and given up by the sweep that ends it
    /// ([`complete_pull_session`](Self::complete_pull_session)), or by the
    /// snapshot catch-up it hands off to. Pulls from different peers run at
    /// once and share the deferred purges, so a sweep waits for the last of
    /// them.
    inbound: Option<agaric_engine::loro::registry::InboundSync>,
    event_sink: Option<Box<dyn crate::sync_events::SyncEventSink>>,
}

impl SyncOrchestrator {
    /// Takes the already-erased `Arc<dyn ApplyHost>`; the
    /// `Materializer` impl lives in [`crate::apply_host`] and callers wrap it
    /// with `Arc::new` (the orphan rule leaves no `From` to hide that).
    pub fn new(pool: SqlitePool, device_id: String, host: Arc<dyn ApplyHost>) -> Self {
        Self {
            session: SyncSession {
                state: SyncState::Idle,
                local_device_id: device_id.clone(),
                remote_device_id: String::new(),
                ops_received: 0,
                ops_sent: 0,
                changed_page_ids: Vec::new(),
                changed_blocks: 0,
            },
            pool,
            device_id,
            host,
            state: SyncState::Idle,
            pending_loro_messages: VecDeque::new(),
            remote_device_id: None,
            expected_remote_id: None,
            refused_offers: Arc::default(),
            unverified_claim_endpoint_id: None,
            preexisting_peer_ids: std::collections::BTreeSet::new(),
            peer_paired_at_start: false,
            peer_unlisted_at_start: false,
            admitted_by_proof: None,
            streamed_to_peer: false,
            peer_advertised_loro_vvs: Vec::new(),
            peer_holds_news: false,
            peer_advertised_heads: Vec::new(),
            pending_op_batches: VecDeque::new(),
            pending_ingest_records: Vec::new(),
            inbound: None,
            event_sink: None,
        }
    }

    /// Attach an event sink that will be notified on every state transition.
    pub fn with_event_sink(mut self, sink: Box<dyn crate::sync_events::SyncEventSink>) -> Self {
        self.event_sink = Some(sink);
        self
    }

    /// Resolve the Loro engine state for this session: the materializer's
    /// state (the one instance `crate::run` constructed at boot;
    /// no process global). Each device (production or a test's device)
    /// owns its `Arc<LoroState>`, so two devices in one test process use
    /// distinct engines without any override seam. Always present.
    ///
    /// `pub(crate)` for the daemon layer: `run_sync_session` threads this
    /// state into the snapshot catch-up so the post-RESET engine
    /// reload hits the same registry the session syncs against.
    pub(crate) fn loro_state(&self) -> std::sync::Arc<agaric_engine::loro::shared::LoroState> {
        self.host.loro_state()
    }

    /// Incremental sync: collect this device's per-space Loro version
    /// vectors to advertise in `HeadExchange`. The responder uses them to
    /// stream an incremental [`LoroSyncMessage::Update`] (the delta since
    /// our vv) per space instead of a full snapshot. Empty when no Loro
    /// state is initialised (the responder then falls back to snapshots).
    fn collect_local_loro_vvs(&self) -> Vec<crate::sync_protocol::types::SpaceVersionVector> {
        let state = self.loro_state();
        let mut out = Vec::new();
        for sid in state.registry.doc_keys() {
            // Read-only accessor: must NOT bump the registry dirty_count, or
            // every initiated session would arm a spurious full-disk snapshot
            // of all spaces — the opposite of this change's goal. `None` only
            // races a concurrent unregister; the responder then sends a full
            // snapshot for that space, which is safe.
            if let Some(vv) = state.registry.loro_vv(&sid) {
                out.push(crate::sync_protocol::types::SpaceVersionVector { space_id: sid, vv });
            }
        }
        out
    }

    /// Set the authoritative remote device_id for this session.
    ///
    /// When set, this value **wins**: the `HeadExchange` arm takes it verbatim
    /// instead of deriving an id from the peer's advertised heads. It does NOT
    /// reject anything — there is no comparison against the advertised heads
    /// and no error path, because audit replication made the heads an unreliable identity
    /// (a peer advertises the frontier of *every* device it holds, so the
    /// first non-self head belongs to a third device as often as to the peer),
    /// and rejecting on a disagreement would false-fail a legitimate
    /// multi-device peer. The heads are consulted only when this is `None` —
    /// the in-memory test path with no daemon-supplied identity.
    ///
    /// # Why this seeds the session's `remote_device_id` too
    ///
    /// The `HeadExchange` arm is initiator-**sent** / responder-**received**, so on
    /// the initiator `remote_device_id` would otherwise stay empty until the
    /// completion backfill in `Self::resolve_remote_peer_id`, and every
    /// [`SyncEvent`](crate::sync_events::SyncEvent) emitted before that (every
    /// `Progress`, and every `Error` on a session that failed early) would carry
    /// `remote_device_id: ""`, so any UI keyed on that field would mis-attribute or
    /// drop initiator-side progress and failure.
    ///
    /// The daemon already knows who it dialled, and the `HeadExchange` arm already
    /// *prefers* `expected_remote_id` over the advertised heads, so seeding here
    /// changes no resolution outcome; it makes the value available from frame 0.
    pub fn with_expected_remote_id(mut self, peer_id: String) -> Self {
        self.session.remote_device_id = peer_id.clone();
        self.remote_device_id = Some(peer_id.clone());
        self.expected_remote_id = Some(peer_id);
        self
    }

    /// Hand in the record of this peer's refused offers that outlives the
    /// session, so its file phase does not ask for them again.
    pub fn with_refused_offers(mut self, refused: Arc<crate::sync_files::RefusedOffers>) -> Self {
        self.refused_offers = refused;
        self
    }

    /// Mark this session's peer as already paired: its post-session bookkeeping
    /// updates the peer's `peer_refs` row and never creates one. A user who
    /// unpairs the peer while the session runs deletes that row, and the
    /// session then drops its bookkeeping instead of pairing the peer again.
    /// Only a pairing session, which starts with no row, may create it.
    pub fn with_paired_peer(mut self) -> Self {
        self.peer_paired_at_start = true;
        self
    }

    /// Mark this session as a dial to a device this one does not list, made
    /// because a pairing window is open. It goes ahead only for a peer that
    /// admits this device by the pairing passphrase proof
    /// ([`Self::accept_admission`]).
    pub fn with_unlisted_peer(mut self) -> Self {
        self.peer_unlisted_at_start = true;
        self
    }

    /// Mark this session's peer identity as an **unverified claim**, and
    /// arm the post-session bookkeeping guard that follows from that.
    ///
    /// Set by [`crate::sync_daemon::server`] on exactly one branch: a responder
    /// session admitted during a pairing window on the pairing passphrase proof.
    /// There, `get_peer_ref_by_endpoint_id` found no row for the
    /// handshake-authenticated key, so the daemon has nothing authoritative to
    /// pass to [`Self::with_expected_remote_id`] and deliberately leaves it
    /// unset — and [`Self::resolve_remote_peer_id`] therefore keys the session
    /// on the first non-self **advertised head**, which the peer chose.
    ///
    /// # What the guard is for
    ///
    /// The bookkeeping this session writes — `peer_refs.streamed_at` and,
    /// materially, `peer_refs.loro_vv_bytes`, the export floor consulted by the
    /// *next* session — would otherwise land on whatever row that claimed id
    /// names. A device holding the passphrase could therefore name an already
    /// paired peer and poison that peer's row: a bogus frontier makes the next
    /// sync ship an incremental update computed from a baseline the peer never
    /// held.
    ///
    /// The post-session *bind* has always refused part of this — see
    /// `server::peer_is_bound_to_another_key`, which will not re-point a peer
    /// whose row already names a different key — but the writes happen *during*
    /// the session, before that check runs. Arming this covers the writes too.
    ///
    /// The guard is strictly TIGHTER than the bind rather than its
    /// equal: it also refuses a row that merely pre-existed, bound or not,
    /// where the bind still permits an unbound one.
    ///
    /// Either rule is exact only while the claimed row's binding holds still
    /// between the two askings, which is all a second read of a mutable table
    /// can promise. A concurrent session that binds the claimed id *after* this
    /// check and *before* the bind leaves the writes on a row that was genuinely
    /// free when they landed; the deferred-until-bind alternative races the same
    /// window from the other side, writing onto a row that was bound for the
    /// whole session and freed at the end. That is a property of asking a
    /// question about a shared table twice, not a weakness of asking it early —
    /// and both readings are strictly better than the one this replaces, which
    /// asked at neither moment.
    ///
    /// # What it deliberately does not do
    ///
    /// It does not fail the session and it does not reject the claim: a
    /// peer advertises the frontier of *every* device it holds, so a
    /// legitimate joiner that replicated a paired peer's ops advertises that
    /// peer's head first and reaches this branch with no ill intent. Its
    /// session completes exactly as before; only the write onto the other
    /// device's row is skipped — which is the same answer the bind already
    /// gives that joiner.
    ///
    /// `pub(crate)`, not `pub`: it is safe to arm only on a **responder**
    /// session admitted during a pairing window, per the branch documented
    /// above. Armed from outside the crate on an **initiator** session (or
    /// any bound peer), it would deny bookkeeping for peers whose row is
    /// legitimately bound to their own key, silently dropping their
    /// `synced_at` / `last_hash` progress. The one in-crate caller,
    /// [`crate::sync_daemon::server`], already respects that branch; the
    /// visibility just stops a future caller from getting it wrong.
    pub(crate) async fn with_unverified_claim_guard(mut self, endpoint_id: String) -> Self {
        // Snapshot who already exists. See `preexisting_peer_ids` for why
        // this is a snapshot and not a live read, and `may_key_bookkeeping_on`
        // for the rule it feeds.
        //
        // A failed read yields an EMPTY snapshot, which is the permissive
        // direction — the opposite of the deny-on-failure the binding half
        // takes. Deliberate, and the asymmetry is the point: denying here would
        // refuse a legitimate first-contact TOFU pairing outright, turning a
        // transient read error into "this device can never pair", whereas the
        // binding half's denial costs one skipped write the next session redoes.
        // The `peer_is_bound_to_another_key` half still runs and still denies on
        // the same failed read, so a poisoning claim on a BOUND row is refused
        // either way; only the stricter unbound-row rule relaxes.
        self.preexisting_peer_ids = match peer_refs::list_peer_refs(&self.pool).await {
            Ok(rows) => rows.into_iter().map(|p| p.peer_id).collect(),
            Err(e) => {
                tracing::warn!(
                    device_id = %self.device_id,
                    error = %e,
                    "could not snapshot existing peer_refs when arming the \
                     unverified-claim guard; falling back to the #4230 rule alone \
                     (#4251)"
                );
                std::collections::BTreeSet::new()
            }
        };
        self.unverified_claim_endpoint_id = Some(endpoint_id);
        self
    }

    /// May this session key `peer_refs` bookkeeping on `peer_id`?
    ///
    /// `true` for every session whose identity the daemon vouched for
    /// (`unverified_claim_endpoint_id` unset — the guard is inert there, and
    /// costs not even a query). On a pairing-window session two rules run, in
    /// this order:
    ///
    /// 1. Refuse any id that already had a `peer_refs` row when the
    ///    guard armed. Bookkeeping may only touch a row THIS session created.
    /// 2. Refuse an id whose row is bound to some *other* key, the
    ///    [`crate::sync_daemon::server::peer_is_bound_to_another_key`] decision
    ///    asked with this session's authenticated key.
    ///
    /// The first is strictly tighter: that predicate permits an unbound row by
    /// construction (`None.is_some_and(..)` is `false`), which rule 1 closes.
    ///
    /// A failed `list_peer_refs` under rule 2 denies, for the reason that
    /// function documents: the evidence that the row is free is exactly what a
    /// failed read does not have, and the cost of being wrong is one skipped
    /// bookkeeping write that the next session redoes. Rule 1's snapshot is the
    /// other way round — a failed read at arm time is an empty set, i.e.
    /// permissive; [`Self::with_unverified_claim_guard`] says why.
    ///
    /// # Residual: a refusal is keyed on the session, not the write
    ///
    /// [`Self::resolve_remote_peer_id`] resolves one `peer_id` for the whole
    /// session, and every bookkeeping call site — [`Self::record_pull_in_tx`],
    /// [`Self::record_stream_in_tx`], and `persist_peer_loro_vvs` — asks this
    /// guard with that same id. So a joiner whose lowest-sorting
    /// advertised head happens to belong to a peer already bound to another
    /// key gets refused on *every* call site, not just one: its session
    /// writes no bookkeeping at all for itself — neither `synced_at` /
    /// `last_hash` nor the `loro_vv_bytes` export floor.
    ///
    /// There is one caller that is not a write:
    /// `head_exchange_outgoing_loro` asks before READING that same export
    /// floor back, because a floor read off a row this session may not key on
    /// is a floor belonging to some other device. A refusal there is not a
    /// skipped write but an ABSENT floor, which means a full stream — see
    /// there for why that is the cheap outcome rather than the expensive one.
    ///
    /// None of this is a regression: the post-session bind already refused the
    /// same joiner the same way.
    async fn may_key_bookkeeping_on(&self, peer_id: &str) -> bool {
        let Some(endpoint_id) = self.unverified_claim_endpoint_id.as_deref() else {
            return true;
        };
        // The stricter half. A row that already existed when this session
        // armed belongs to somebody else by construction — this session did not
        // create it — so bookkeeping may not key on it whether or not it carries
        // a binding. That closes the hole `peer_is_bound_to_another_key` leaves
        // open by construction: `None.is_some_and(..)` is `false`, so an UNBOUND
        // row (and a row that does not exist) passes it.
        //
        // Legitimate TOFU first contact is unaffected: unpairing is a hard
        // `DELETE`, so it leaves no unbound remnant for a genuine re-pair to
        // collide with, and a first-ever pair has no row at all.
        if self.preexisting_peer_ids.contains(peer_id) {
            tracing::warn!(
                device_id = %self.device_id,
                peer_id,
                endpoint_id,
                "refusing to key peer_refs bookkeeping on a device id claimed during a \
                 pairing window whose row this session did not create; the id came from \
                 the peer's advertised heads, which is a claim (#4251)"
            );
            return false;
        }
        let refused = crate::sync_daemon::server::peer_is_bound_to_another_key(
            peer_refs::list_peer_refs(&self.pool).await,
            peer_id,
            endpoint_id,
        );
        if refused {
            tracing::warn!(
                device_id = %self.device_id,
                peer_id,
                endpoint_id,
                "refusing to key peer_refs bookkeeping on a device id claimed during a \
                 pairing window whose row is already bound to another key; the id came \
                 from the peer's advertised heads, which is a claim (#4230)"
            );
        }
        !refused
    }

    /// Emit a [`SyncEvent`](crate::sync_events::SyncEvent) if a sink is
    /// attached.
    fn emit(&self, event: crate::sync_events::SyncEvent) {
        if let Some(sink) = &self.event_sink {
            sink.on_sync_event(event);
        }
    }

    /// Generate the initial `HeadExchange` message to kick off sync.
    pub async fn start(&mut self) -> Result<SyncMessage, AppError> {
        let heads = get_local_heads(&self.pool).await?;
        // Advertise our per-space Loro version vectors so the responder can
        // Ship deltas (Update) instead of full snapshots (#87 §10.5).
        let loro_vvs = self.collect_local_loro_vvs();
        // If we are mid-pairing (our pending-pairing marker holds the
        // expected proof), echo that proof so the responder can verify we know
        // the passphrase before it TOFU-pins us. Both devices stored the same
        // domain-separated blake3 of the passphrase, so echoing our own stored
        // value proves knowledge. `None` on any normal (non-pairing) sync — the
        // responder only consults it on the unpaired-pending-pairing path.
        let pairing_proof = agaric_store::peer_refs::get_pending_pairing_proof(&self.pool).await?;
        // Advertise what this device calls itself so the peer stops
        // rendering us as a truncated UUID. The app writes the OS hostname into
        // `app_settings` at boot (`peer_refs::set_local_device_name`), which is
        // how the value reaches this layer without `agaric-sync` taking a
        // `tauri` dependency for one string. Clamped here as well as on the
        // receiving side — see `clamp_device_name`.
        //
        // A read failure is not worth failing a sync over: the name is a
        // display nicety and the peer keeps whatever it already had, so this
        // degrades to "advertise no name" rather than aborting the session
        // before a single op moves.
        let device_name = match agaric_store::peer_refs::get_local_device_name(&self.pool).await {
            Ok(name) => name.as_deref().and_then(clamp_device_name),
            Err(e) => {
                tracing::warn!(
                    error = %e,
                    "could not read this device's own name; advertising none (#4298)"
                );
                None
            }
        };
        self.state = SyncState::ExchangingHeads;
        self.session.state = SyncState::ExchangingHeads;
        self.emit(crate::sync_events::SyncEvent::Progress {
            state: crate::sync_events::sync_state_label(&self.state).to_string(),
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
        });
        Ok(SyncMessage::HeadExchange {
            heads,
            loro_vvs,
            // Advertise our engine format so a peer on an incompatible format
            // is rejected up front in the responder's HeadExchange arm.
            engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
            // Released builds stream us op-log batches only when they see
            // these (see `SyncMessage::HeadExchange`).
            op_log_replication: true,
            op_log_batch_chunked: true,
            // Passphrase proof, present only while mid-pairing.
            pairing_proof,
            // This device's own name, so the peer can render it.
            device_name,
            // State which device we are, instead of leaving the
            // responder to infer it from the sort order of `heads`. `heads`
            // carries every frontier this device holds, so the lowest
            // -sorting one is our own id only by luck. This is the only place
            // this device's real id is known for certain, and it costs one
            // string on the wire.
            //
            // Not normalised on the way out: it comes from
            // `device::get_or_create_device_id`, which parsed it as a UUID
            // before returning it, and a send-side transform that could alter
            // this device's own identity would be a bug generator with nothing
            // to catch. The receiving side re-checks it, because the sender is
            // untrusted there.
            sender_device_id: Some(self.device_id.clone()).filter(|id| !id.is_empty()),
        })
    }

    /// Fail the session with `msg_str`, tell the peer's user, and hand back the
    /// error the caller returns.
    ///
    /// The four out-of-order arms of [`Self::validate_state_for_message`] differ
    /// only in that string.
    fn fail_session(&mut self, msg_str: &str) -> AppError {
        self.state = SyncState::Failed(msg_str.into());
        self.session.state = self.state.clone();
        self.emit(crate::sync_events::SyncEvent::Error {
            message: msg_str.into(),
            remote_device_id: self.session.remote_device_id.clone(),
            code: None,
            peer_is_older: None,
        });
        AppError::InvalidOperation(msg_str.into())
    }

    /// Reject a message that does not match the current state, failing the session
    /// where the protocol says the peer got the order wrong.
    fn validate_state_for_message(&mut self, msg: &SyncMessage) -> Result<(), AppError> {
        // ── State validation ─────────────────────────────────────────────
        // Reject messages that don't match the current state.
        match (&self.state, msg) {
            // Terminal states reject everything
            (SyncState::Complete | SyncState::Failed(_), _) => {
                return Err(AppError::InvalidOperation(format!(
                    "sync session already in terminal state {:?}, cannot handle {}",
                    self.state,
                    msg.variant_name(),
                )));
            }
            // Error and ResetRequired are always accepted (protocol signals)
            (_, SyncMessage::Error { .. } | SyncMessage::ResetRequired { .. }) => {}
            // HeadExchange only valid in Idle or ExchangingHeads
            (SyncState::Idle | SyncState::ExchangingHeads, SyncMessage::HeadExchange { .. }) => {}
            (_, SyncMessage::HeadExchange { .. }) => {
                return Err(self.fail_session("HeadExchange received in wrong state"));
            }
            // LoroSync valid after HeadExchange (i.e. in
            // `StreamingOps`) or as the responder's first
            // post-HeadExchange message (in `ExchangingHeads`).
            (
                SyncState::StreamingOps | SyncState::ExchangingHeads,
                SyncMessage::LoroSync { .. },
            ) => {}
            (_, SyncMessage::LoroSync { .. }) => {
                return Err(self.fail_session("LoroSync received before HeadExchange"));
            }
            // SyncComplete valid in StreamingOps (Complete is terminal,
            // already caught above) and in ExchangingHeads (the
            // empty-stream short-circuit: when the remote has zero
            // registered spaces, `head_exchange_outgoing_loro` skips
            // the streaming phase entirely and replies with
            // `SyncComplete` directly).
            (
                SyncState::StreamingOps | SyncState::ExchangingHeads,
                SyncMessage::SyncComplete { .. },
            ) => {}
            (_, SyncMessage::SyncComplete { .. }) => {
                return Err(self.fail_session("SyncComplete received in wrong state"));
            }
            // LoroSyncChunked must never reach the orchestrator — the
            // transport turns it back into a LoroSync (see the dispatch match
            // below). This arm only keeps the state match exhaustive; the
            // dispatch match rejects it loudly.
            (_, SyncMessage::LoroSyncChunked { .. }) => {}
            // File-transfer messages must never reach the protocol
            // orchestrator — they are read directly off the wire by
            // `sync_files::run_file_transfer_{initiator,responder}` after
            // the daemon-layer loop exits on `SyncState::Complete`. This
            // arm exists only to keep the match exhaustive; the dispatch
            // match below `debug_assert!`s on the same variants so a
            // future regression fails loudly in tests.
            (
                _,
                SyncMessage::FileRequest { .. }
                | SyncMessage::FileOffer { .. }
                | SyncMessage::FileReceived { .. }
                | SyncMessage::FileTransferComplete,
            ) => {}
            // OpLogBatch rides the tail of the streaming
            // phase: the responder appends it after its LoroSync deltas (or,
            // for a device with no registered spaces, as the sole stream), so
            // it is valid in the same states as LoroSync — `StreamingOps`
            // (after ≥1 LoroSync) or `ExchangingHeads` (pure-audit stream, the
            // responder's first reply). The dispatch match below ingests each
            // record as audit metadata.
            (
                SyncState::StreamingOps | SyncState::ExchangingHeads,
                SyncMessage::OpLogBatch { .. },
            ) => {}
            (_, SyncMessage::OpLogBatch { .. }) => {
                return Err(self.fail_session("OpLogBatch received outside the streaming phase"));
            }
        }
        Ok(())
    }

    /// Handle a `HeadExchange`: gate the engine format, identify the remote device,
    /// stash what it advertised, and either require a reset or start streaming.
    async fn on_head_exchange(
        &mut self,
        heads: Vec<crate::sync_protocol::types::DeviceHead>,
        loro_vvs: Vec<crate::sync_protocol::types::SpaceVersionVector>,
        engine_format_version: u32,
        sender_device_id: Option<String>,
    ) -> Result<Option<SyncMessage>, AppError> {
        // Gate raw-byte Loro merges by engine format before doing any
        // import work. An incompatible peer is refused up front
        // rather than failing mid-session on a raw-byte merge: this side
        // emits a `SyncEvent::Error` coded `EngineFormatMismatch`, and the
        // initiator gets the refusal as a frame worded for it, so both
        // devices say which one to update.
        //
        // `engine_format_version == 0` means a legacy peer predating
        // this field — fall through to the existing import-time
        // v1/unknown-format guards (`reject_legacy_v1_snapshot` /
        // `reject_unknown_format_version`) for those.
        //
        // Only `engine_format_version` is gated here; sibling-order
        // divergence is still resolved by import-time migration, not a
        // hard incompatibility, so it is intentionally not gated.
        let local = agaric_engine::loro::engine::ENGINE_FORMAT_VERSION;
        if engine_format_version != 0 && engine_format_version != local {
            let peer_is_older = engine_format_version < local;
            let msg = format!(
                "peer engine format v{engine_format_version} incompatible with local v{local}"
            );
            self.state = SyncState::Failed(msg.clone());
            self.session.state = self.state.clone();
            self.emit(crate::sync_events::SyncEvent::Error {
                message: msg,
                remote_device_id: self.session.remote_device_id.clone(),
                code: Some(crate::sync_events::SyncErrorCode::EngineFormatMismatch),
                peer_is_older: Some(peer_is_older),
            });
            return Ok(Some(SyncMessage::Error {
                message: engine_refusal(peer_is_older).to_owned(),
            }));
        }

        // Identify the remote device.
        //
        // The peer advertises the frontier of EVERY device it
        // holds (its own plus any foreign device whose ops it
        // replicated as audit metadata), so the first non-self head is
        // NOT reliably the peer's own identity — a multi-device
        // advertisement would mis-attribute the session and, against
        // the daemon-supplied identity, false-fail as a "device_id
        // mismatch". When the daemon set an `expected_remote_id` from
        // the authenticated peer row (authoritative), use it.
        //
        // Otherwise take the id the peer STATED for itself, and
        // only fall back to the first-non-self head for a peer too old
        // to state one. The three sources are ordered by how much they
        // are worth, not by convenience:
        //
        // 1. `expected_remote_id` — resolved from the handshake-
        //    authenticated key against our own store. Not a claim.
        // 2. `sender_device_id` — a claim, but the peer's claim about
        //    ITSELF, which is the thing being asked. The responder's
        //    pairing branch has no (1), and
        //    (3) answers a different question.
        // 3. the first non-self head — the lowest-sorting device id in
        //    the peer's op log. Answers "which device's ops does this
        //    peer hold first, alphabetically", which is only the peer's
        //    own id by coincidence. Kept solely so an older peer
        //    still names its session; the daemon refuses to *bind* on it
        //    when the heads are provably ambiguous (`server.rs`).
        //
        // A peer that has never originated its own ops legitimately
        // yields an empty id at (3), so an empty `remote_id` here is not
        // malformed — it means "declined to identify itself", and the
        // daemon leaves such a session unbound.
        //
        // The `!= self.device_id` filter is unreachable through the
        // daemon — `server.rs` rejects a peer that names US as
        // `Rejection::Self_` before this core ever sees the frame — and
        // is here for the in-process sessions that have no
        // daemon in front of them, where taking the claim verbatim would
        // key the session's bookkeeping on our own row.
        let remote_id = match &self.expected_remote_id {
            Some(expected) => expected.clone(),
            None => sender_device_id
                .as_deref()
                .and_then(crate::sync_protocol::accept_stated_device_id)
                .filter(|id| *id != self.device_id)
                // The fallback takes the same normaliser as the
                // stated id above — it is the same untrusted wire text
                // reaching the same `peer_refs.peer_id`, device list,
                // and log lines. Shared with `server.rs` so the daemon
                // and this interpreter cannot disagree about what a
                // usable id is; `""` still means "declined to identify
                // itself" and leaves the session unbound.
                .unwrap_or_else(|| {
                    crate::sync_protocol::heads_derived_device_id(&heads, &self.device_id)
                }),
        };

        self.remote_device_id = Some(remote_id.clone());
        self.session.remote_device_id = remote_id;

        // Stash the peer's advertised per-space Loro VVs so the
        // streamer can persist them to `peer_refs.loro_vv_bytes` on
        // session completion (churn-cutting export floor next round).
        self.peer_advertised_loro_vvs = loro_vvs.clone();

        // Stash the peer's advertised op-log frontiers so
        // `head_exchange_outgoing_loro` can append the op records the peer
        // lacks after the LoroSync deltas.
        self.peer_advertised_heads = heads.clone();

        // Check whether a reset is required — own-lineage-loss in Loro
        // VV space. Reset iff the peer's advertised VVs claim ops WE
        // authored (our own current-epoch Loro PeerID) that our engine
        // can no longer produce. Remote-frontier staleness (the peer
        // being ahead for OTHER peer ids) is not a reset — the receiver
        // -side `apply_remote` reachability gate (→
        // SnapshotFallbackRequested) handles an unbridgeable delta; both
        // funnel into the same ResetRequired → snapshot-catch-up path.
        let epoch = agaric_engine::loro::peer_epoch::load_peer_epoch(&self.pool).await?;
        let own_peer_id = agaric_engine::loro::engine::peer_id_for_epoch(&self.device_id, epoch);
        let local_loro_vvs = self.collect_local_loro_vvs();
        if check_reset_required(own_peer_id, &local_loro_vvs, &loro_vvs)? {
            const REASON: &str = "local engine missing own-authored ops claimed by remote";
            self.state = SyncState::ResetRequired;
            self.session.state = SyncState::ResetRequired;
            // Deciding a reset is the same side-exit as receiving
            // one, and the snapshot catch-up that follows usually
            // satisfies it. `Error` here toasted THIS device's user on
            // every session — and, emitted straight from the state
            // machine, it bypassed the repeat suppression in
            // `SyncScheduler::record_failure_and_take_report`, so the
            // toast repeated on every attempt. The diagnostic still goes
            // out on the wire and into the log.
            tracing::info!(
                peer_id = %self.session.remote_device_id,
                reason = REASON,
                "requiring a reset; handing off to the snapshot catch-up"
            );
            self.emit(crate::sync_events::SyncEvent::Progress {
                state: crate::sync_events::sync_state_label(&self.state).to_string(),
                remote_device_id: self.session.remote_device_id.clone(),
                ops_received: self.session.ops_received,
                ops_sent: self.session.ops_sent,
            });
            return Ok(Some(SyncMessage::ResetRequired {
                reason: REASON.into(),
            }));
        }

        // A session is a pull, so what the peer holds beyond us reaches
        // us only when we dial it. Note it now, for the daemon to act on once
        // this session has ended.
        // The floor is read only for a peer that is ahead, which is rare.
        if peer_advertises_news(&local_loro_vvs, &loro_vvs, &[])? {
            let answered = self.persisted_peer_loro_floor().await?;
            self.peer_holds_news = peer_advertises_news(&local_loro_vvs, &loro_vvs, &answered)?;
        }

        // Outgoing streaming-phase payload is one
        // [`SyncMessage::LoroSync`] per registered space (built
        // from [`agaric_engine::loro::shared`]). If the registry exists
        // but is empty the head-exchange short-circuits to
        // `SyncMessage::SyncComplete` rather than emitting a
        // zero-byte sentinel `LoroSync`. The initiator's advertised
        // per-space version vectors select an incremental Update
        // (delta since their vv) over a full snapshot where present.
        self.head_exchange_outgoing_loro(&loro_vvs).await
    }

    /// Fold one imported `LoroSync` message into the session's counters and page-id
    /// set, then enqueue the derived-cache fan-out the projection did not do.
    async fn absorb_imported_loro(
        &mut self,
        changed_blocks: &[agaric_core::ulid::BlockId],
        changed_page_ids: Vec<String>,
        changed_property_defs: usize,
    ) {
        // Accumulate the resolved page ids (deduped) across this session's inbound
        // LoroSync messages so the terminal `SyncEvent::Complete` carries the full
        // targeted-invalidation set. A space with many touched pages, or a multi-space
        // session, contributes them all here.
        for pid in changed_page_ids {
            if !self.session.changed_page_ids.contains(&pid) {
                self.session.changed_page_ids.push(pid);
            }
        }
        // This counts inbound LoroSync *messages* (one per space, each a full CRDT
        // snapshot/update), not individual CRDT operations. The UI surfaces it as "Ops
        // Received"; see the i18n tooltip, which is worded as "sync messages" to match
        // this semantics.
        self.session.ops_received = self.session.ops_received.saturating_add(1);
        // And this is the honest count beside it — the blocks the import actually
        // moved. `ops_received` is incremented once per inbound message even when that
        // message's delta was empty, which is the steady state of a converged pair, so it
        // can never answer "did anything change". The blocks the session purges are
        // counted when it sweeps them (`complete_pull_session`). A property definition
        // counts too: the frontend caches them, and reloads nothing on a count of zero.
        self.session.changed_blocks = self
            .session
            .changed_blocks
            .saturating_add(changed_blocks.len())
            .saturating_add(changed_property_defs);
        // #4: `apply_remote` wrote the per-block SQL projection (core columns, properties
        // incl. reserved hot-path columns, direct tag edges) and refreshed
        // `block_tag_inherited` (scoped), but NOT the read-path derived
        // caches / FTS. Enqueue the rebuild fan-out via the materializer (background,
        // deduped). FTS is driven from `changed_blocks` (targeted per-block
        // reindex) instead of a full O(vault) rebuild. The fan-out itself
        // short-circuits when the import changed nothing — see
        // `enqueue_inbound_sync_rebuilds`. Non-fatal: a queue-closed error must not
        // unwind the sync session — the projection already committed — so log + continue
        // (mirrors `Materializer::dispatch_commit`).
        if let Err(e) = self
            .host
            .enqueue_inbound_sync_rebuilds(changed_blocks, &[])
            .await
        {
            tracing::warn!(
                device_id = %self.device_id,
                error = %e,
                "failed to enqueue inbound-sync cache rebuilds"
            );
        }
    }

    /// Turn `apply_remote`'s unreachable-`from_vv` signal into the `ResetRequired`
    /// reply that hands the session to the daemon-level snapshot catch-up.
    fn request_snapshot_fallback(
        &mut self,
        space_id: &agaric_engine::loro::doc_key::DocKey,
        reason: &str,
    ) -> SyncMessage {
        // The import was NOT
        // attempted because the peer's
        // `from_vv` is not reachable from
        // our `oplog_vv()`.  Transition
        // to ResetRequired and let the
        // daemon layer drive snapshot
        // catch-up via
        // `sync_daemon::snapshot_transfer`.
        let full_reason = format!(
            "loro-sync update from_vv unreachable for space {space_id}: \
             {reason}",
            space_id = space_id.as_str(),
        );
        self.state = SyncState::ResetRequired;
        self.session.state = SyncState::ResetRequired;
        // Same side-exit as `on_head_exchange`'s
        // `check_reset_required` branch.
        tracing::info!(
            peer_id = %self.session.remote_device_id,
            reason = %full_reason,
            "requiring a reset; handing off to the \
             snapshot catch-up"
        );
        self.emit(crate::sync_events::SyncEvent::Progress {
            state: crate::sync_events::sync_state_label(&self.state).to_string(),
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
        });
        SyncMessage::ResetRequired {
            reason: full_reason,
        }
    }

    /// Handle one `LoroSync` payload: import it, then either wait for the rest of
    /// the stream or complete the pull.
    async fn on_loro_sync(
        &mut self,
        msg: crate::sync_protocol::loro_sync_types::LoroSyncMessage,
        is_last: bool,
    ) -> Result<Option<SyncMessage>, AppError> {
        use crate::sync_protocol::loro_sync::{self, ApplyOutcome};

        let loro_state = self.loro_state();
        self.state = SyncState::ApplyingOps;
        self.session.state = SyncState::ApplyingOps;
        self.emit(crate::sync_events::SyncEvent::Progress {
            state: crate::sync_events::sync_state_label(&self.state).to_string(),
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
        });
        // A LoroSync payload we cannot import
        // (e.g. an undecodable snapshot) must FAIL the session
        // and surface the error — never fake convergence by
        // proceeding to `SyncComplete` / recording `synced_at`.
        // The registry is always present (there is no
        // process-global `None`), so an
        // unimportable/corrupt payload is the sole failure here.
        self.inbound
            .get_or_insert_with(|| loro_state.registry.begin_inbound_sync());
        let outcome =
            match loro_sync::apply_remote(&self.pool, &loro_state.registry, &self.device_id, msg)
                .await
            {
                Ok(outcome) => outcome,
                Err(e) => {
                    self.state = SyncState::Failed(e.to_string());
                    self.session.state = self.state.clone();
                    return Err(e);
                }
            };
        match outcome {
            ApplyOutcome::Imported {
                changed_blocks,
                changed_page_ids,
                changed_property_defs,
                kept,
                ..
            } => {
                if let Some(report) = loro_sync::local_text_kept_report(&kept) {
                    self.emit(report);
                }
                self.absorb_imported_loro(&changed_blocks, changed_page_ids, changed_property_defs)
                    .await;
            }
            ApplyOutcome::SnapshotFallbackRequested { space_id, reason } => {
                return Ok(Some(self.request_snapshot_fallback(&space_id, &reason)));
            }
        }
        // The old "shared state not initialised" failure arm is gone —
        // engine state is a constructor-threaded `&LoroState` (always present),
        // so an un-importable LoroSync payload is unrepresentable here.

        if !is_last {
            // A streamer with multiple registered spaces ships
            // one `LoroSync` per space (only the last `is_last: true`).
            // We just parked in `ApplyingOps` for the import above; if
            // we return still in `ApplyingOps`, the NEXT space's
            // `LoroSync` hits the state-validation match — which only
            // accepts `LoroSync` in `StreamingOps | ExchangingHeads` —
            // and the wildcard arm rejects it as "LoroSync received
            // before HeadExchange", failing an otherwise valid
            // multi-space session. Restore `StreamingOps` so the
            // streaming phase continues to accept the remaining
            // per-space messages.
            self.state = SyncState::StreamingOps;
            self.session.state = SyncState::StreamingOps;
            return Ok(None); // wait for more LoroSync messages
        }

        // Final LoroSync of the batch and no audit records follow
        // (the responder sets `is_last` on the very last message across
        // both queues). Transition to Complete and send our
        // SyncComplete. Loro's import has already converged the engine
        // state, so no further merge step is needed.
        self.complete_pull_session().await
    }

    /// Handle a `SyncComplete`: record the session against the peer, persist its
    /// advertised frontier, and emit the terminal event.
    async fn on_sync_complete(
        &mut self,
        last_hash: String,
    ) -> Result<Option<SyncMessage>, AppError> {
        // `peer_refs::upsert_peer_ref` + `complete_sync` write
        // rows keyed by `peer_id`. An empty string here silently
        // creates / updates a bogus peer row, permanently corrupting
        // the per-peer sync bookkeeping. If the remote device was
        // never identified during the session (either because the
        // HeadExchange only carried our own device_id or because we
        // reached SyncComplete without a prior HeadExchange — a
        // protocol violation), fall back to the `expected_remote_id`
        // set by the sync daemon from the QUIC/mDNS peer identity.
        // If neither is available, transition to Failed instead of
        // silently proceeding with `peer_id = ""`.
        let Some(peer_id) = self.resolve_remote_peer_id() else {
            let msg = "SyncComplete received before remote device_id \
                       was identified; refusing to record sync with \
                       empty peer_id"
                .to_owned();
            self.state = SyncState::Failed(msg.clone());
            self.session.state = self.state.clone();
            self.emit(crate::sync_events::SyncEvent::Error {
                message: msg.clone(),
                remote_device_id: self.session.remote_device_id.clone(),
                code: None,
                peer_is_older: None,
            });
            return Err(AppError::InvalidOperation(msg));
        };

        // Record `synced_at` ONLY when WE pulled this session.
        // A normal responder reaches this arm having STREAMED its
        // state and received nothing back (`streamed_to_peer`), so it
        // must NOT advance `synced_at[initiator]` — doing so refreshes
        // the responder's clock for the initiator on every inbound
        // session and starves the reverse direction. The empty-registry
        // initiator also reaches this arm (the responder short-circuits
        // straight to SyncComplete); it never streamed, so it records
        // (it has synced with the peer's — empty — state).
        //
        // The streamer is not exempt from bookkeeping, only from
        // `synced_at`. It stamps `streamed_at` instead — the same event,
        // recorded in the column the scheduler does NOT read — so a
        // device that only ever succeeds as responder stops looking
        // like a device that has never synced.
        if self.streamed_to_peer {
            self.record_stream_in_tx(&peer_id).await?;
        } else {
            self.record_pull_in_tx(&peer_id, &last_hash).await?;
        }

        // The streamer persists the peer's advertised per-space
        // VVs now that the session has completed (the initiator acked
        // with this SyncComplete), so the next session can ship an
        // incremental Update from that frontier. No-op for the puller
        // (its stash is empty — it sent, never received, a HeadExchange).
        self.persist_peer_loro_vvs(&peer_id).await?;

        self.state = SyncState::Complete;
        self.session.state = SyncState::Complete;
        self.emit(crate::sync_events::SyncEvent::Complete {
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
            // Deduped page ids accumulated from this session's
            // applied ops (empty when no Imported outcome occurred).
            changed_page_ids: self.session.changed_page_ids.clone(),
            // The honest change count. `Some(0)` here is a
            // converged no-op session and is what keeps the frontend
            // silent; `ops_received` beside it is the per-space
            // message count and is a non-zero constant on exactly
            // that session.
            changed_blocks: Some(self.session.changed_blocks),
        });
        Ok(None)
    }

    /// Handle a peer-sent `ResetRequired`: a side-exit into the snapshot catch-up.
    fn on_reset_required(&mut self, reason: &str) -> Result<Option<SyncMessage>, AppError> {
        self.state = SyncState::ResetRequired;
        self.session.state = SyncState::ResetRequired;
        // A side-exit into the snapshot catch-up, not a failure
        // — the catch-up that follows usually satisfies it, and an
        // `Error` here showed the user a toast for a sync that then
        // succeeded. `reason` is the responder's diagnostic, so it
        // goes to the log rather than into a `Progress` event the
        // frontend would render as a message.
        tracing::info!(
            peer_id = %self.session.remote_device_id,
            %reason,
            "peer requires a reset; handing off to the snapshot catch-up"
        );
        self.emit(crate::sync_events::SyncEvent::Progress {
            state: crate::sync_events::sync_state_label(&self.state).to_string(),
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
        });
        Ok(None)
    }

    /// Handle an `OpLogBatch`: buffer the audit records, then either wait for the
    /// rest of the stream or complete the pull.
    async fn on_op_log_batch(
        &mut self,
        records: Vec<crate::sync_protocol::types::OpTransfer>,
        is_last: bool,
    ) -> Result<Option<SyncMessage>, AppError> {
        // Single-direction guard: only the PULLER ingests op batches.
        // If we streamed this session (`streamed_to_peer`, the
        // responder role), receiving an `OpLogBatch` is a protocol
        // violation — the puller must not stream back. Reject loudly so
        // a misbehaving/Forked peer cannot push audit records into the
        // streamer's log through an unexpected direction (records are
        // hash-verified + audit-only regardless, so this is defence in
        // depth, not a state-integrity fix).
        if self.streamed_to_peer {
            let msg = "OpLogBatch received by the streamer; audit \
                       replication is single-direction (puller ingests)";
            self.state = SyncState::Failed(msg.into());
            self.session.state = self.state.clone();
            self.emit(crate::sync_events::SyncEvent::Error {
                message: msg.into(),
                remote_device_id: self.session.remote_device_id.clone(),
                code: None,
                peer_is_older: None,
            });
            return Err(AppError::InvalidOperation(msg.into()));
        }

        // Buffer the records; they are ingested (once) in
        // `complete_pull_session` after a materializer flush, NOT
        // inline here — an inline `insert_replicated_op` write contends
        // with the materializer's background inbound-sync rebuild from
        // the just-applied `LoroSync` and can lose the SQLite
        // single-writer race. Records arrive in
        // `(device_id, seq)` order and are appended in that order,
        // which the Audit profile's parent-gap relaxation relies on.
        self.pending_ingest_records.extend(records);

        if !is_last {
            // More stream to come (further op batches). Stay in
            // StreamingOps so the next OpLogBatch passes state
            // validation, mirroring the non-final LoroSync arm.
            self.state = SyncState::StreamingOps;
            self.session.state = SyncState::StreamingOps;
            return Ok(None);
        }

        // Final message of the whole stream (state deltas already
        // applied). Ingest the buffered audit records and complete the
        // pull with SyncComplete — same bookkeeping as the
        // final-LoroSync arm (this is the puller side).
        self.complete_pull_session().await
    }

    /// Dispatch a message whose state validation has already passed.
    async fn dispatch_message(
        &mut self,
        msg: SyncMessage,
    ) -> Result<Option<SyncMessage>, AppError> {
        match msg {
            // ---- HeadExchange ------------------------------------------------
            SyncMessage::HeadExchange {
                heads,
                loro_vvs,
                engine_format_version,
                // Retired capabilities: every peer that passes the engine
                // format gate sends both `true`.
                op_log_replication: _,
                op_log_batch_chunked: _,
                // The initiator's pairing proof is consumed by the
                // responder daemon (`sync_daemon::server`) before it TOFU-pins
                // an unpaired device, not by this state-machine core.
                pairing_proof: _,
                // The initiator's own name is likewise consumed by the
                // responder daemon, which persists it as
                // `peer_refs.remote_device_name` at the TOFU bind point — the
                // first place the authoritative peer id is known. This core has
                // no peer row to write it to and nothing to do with it.
                device_name: _,
                // The id the peer states for ITSELF, which is what the
                // heads-derived fallback below is a bad guess at.
                sender_device_id,
            } => {
                self.on_head_exchange(heads, loro_vvs, engine_format_version, sender_device_id)
                    .await
            }

            // ---- LoroSync ----------------------------
            // Dispatch each `LoroSync` payload to `apply_remote`. The
            // sender never emits a zero-byte `Snapshot` for the no-
            // spaces case, so the receiver always has real bytes to
            // import.
            //
            // `apply_remote` may return
            // `ApplyOutcome::SnapshotFallbackRequested` when the
            // peer's `from_vv` is unreachable from our local
            // `oplog_vv()`.  In that case the engine import was NOT
            // attempted; we translate the signal into a
            // `SyncMessage::ResetRequired` reply and hand off to the
            // daemon-level snapshot catch-up sub-flow — identical to
            // the log-compacted-side-exit path.
            SyncMessage::LoroSync { msg, is_last } => self.on_loro_sync(msg, is_last).await,

            // ---- SyncComplete -----------------------------------------------
            SyncMessage::SyncComplete { last_hash } => self.on_sync_complete(last_hash).await,

            // ---- ResetRequired ----------------------------------------------
            SyncMessage::ResetRequired { reason } => self.on_reset_required(&reason),

            // ---- Error ------------------------------------------------------
            SyncMessage::Error { message } => {
                self.state = SyncState::Failed(message.clone());
                self.session.state = SyncState::Failed(message.clone());
                // `Busy`, the answer when both devices dial at once, is
                // no sync failure. Every other refusal still reaches the UI in
                // the responder's own words; an engine-format refusal
                // in the frontend's, coded.
                if !matches!(
                    crate::sync_daemon::Rejection::from_peer_message(&message),
                    Some(crate::sync_daemon::Rejection::Busy)
                ) {
                    let peer_is_older = peer_is_older_from_engine_refusal(&message);
                    self.emit(crate::sync_events::SyncEvent::Error {
                        message,
                        remote_device_id: self.session.remote_device_id.clone(),
                        code: peer_is_older
                            .map(|_| crate::sync_events::SyncErrorCode::EngineFormatMismatch),
                        peer_is_older,
                    });
                }
                Ok(None)
            }

            // ---- LoroSync header ------------------------------------
            // `transport::session::recv_sync_message` reads the raw bytes that
            // follow this header and returns the `LoroSync`, so one here was
            // read without its bytes — fail loudly.
            SyncMessage::LoroSyncChunked { .. } => Err(AppError::InvalidOperation(
                "LoroSyncChunked reached the orchestrator: its Loro bytes were \
                 never read; the transport's recv_sync_message returns a LoroSync"
                    .into(),
            )),

            // ---- OpLogBatch ---------------------------------
            // Audit-only op-log replication: the streamer appends these after
            // its LoroSync deltas (see `head_exchange_outgoing_loro` +
            // `next_message`). Each record is hash-verified and stored as
            // append-only audit metadata (`is_replicated = 1`) via
            // `crate::sync_protocol::insert_replicated_op` — it is NEVER applied to state
            // (state flows exclusively through Loro CRDT sync). Only the puller
            // (initiator) reaches this arm; the streamer sends OpLogBatch and
            // never receives it (single-direction, responder → initiator, in
            // one session — the reverse propagates when roles swap, exactly
            // like state sync).
            SyncMessage::OpLogBatch { records, is_last } => {
                self.on_op_log_batch(records, is_last).await
            }

            // ---- File transfer ---------------------------------------
            // File-transfer messages are read directly off the wire by
            // `sync_files::run_file_transfer_{initiator,responder}` after the
            // daemon-layer loop exits on `SyncState::Complete`. One reaching
            // `handle_message` is a regression in the daemon dispatch path
            // (e.g., a change that forgets to hand the connection off after
            // the orchestrator signals completion) — fail loudly.
            SyncMessage::FileRequest { .. }
            | SyncMessage::FileOffer { .. }
            | SyncMessage::FileReceived { .. }
            | SyncMessage::FileTransferComplete => Err(AppError::InvalidOperation(
                "file-transfer messages must be handled by sync_files after \
                 SyncComplete, not by the orchestrator state machine"
                    .into(),
            )),
        }
    }

    /// Process a received message and optionally produce a response.
    ///
    /// Validates that the incoming message is appropriate for the current
    /// state before dispatching.  Out-of-order messages transition to
    /// [`SyncState::Failed`] and return an error.
    ///
    /// Instrumented with a `sync_msg` span tagged by current state
    /// and incoming message variant name so protocol-level log lines can be
    /// correlated within an outer `sync{peer=ULID}` session span.
    #[tracing::instrument(
        skip_all,
        name = "sync_msg",
        fields(state = ?self.state, msg = msg.variant_name()),
    )]
    pub async fn handle_message(
        &mut self,
        msg: SyncMessage,
    ) -> Result<Option<SyncMessage>, AppError> {
        self.validate_state_for_message(&msg)?;
        self.dispatch_message(msg).await
    }

    /// Resolve the remote peer id for post-session bookkeeping.
    ///
    /// Prefers the `remote_device_id` learned during HeadExchange; falls
    /// back to the daemon-supplied `expected_remote_id` (the QUIC/mDNS peer
    /// identity) and backfills `remote_device_id`/`session.remote_device_id`
    /// so the event sink sees a real id. Returns `None` when neither is
    /// available — the caller must then refuse to write a bogus
    /// Empty-`peer_id` row.
    ///
    /// # Log level
    ///
    /// [`Self::with_expected_remote_id`] seeds both fields, so taking this branch
    /// at all means the id was cleared or was never learned, and the
    /// daemon-supplied identity is doing the job it exists for: that is a DEBUG.
    /// The genuinely surprising case — completing a session with no
    /// identity from *either* source, which the caller turns into a failed
    /// session rather than a bogus `peer_id = ""` row — keeps the WARN.
    fn resolve_remote_peer_id(&mut self) -> Option<String> {
        if let Some(id) = self.remote_device_id.as_deref()
            && !id.is_empty()
        {
            return Some(id.to_owned());
        }
        match self.expected_remote_id.as_deref() {
            Some(id) if !id.is_empty() => {
                tracing::debug!(
                    device_id = %self.device_id,
                    expected_remote_id = id,
                    "remote_device_id was empty at session completion; \
                     falling back to expected_remote_id from the authenticated \
                     peer identity"
                );
                // Backfill so the event sink sees a real peer id.
                self.remote_device_id = Some(id.to_owned());
                self.session.remote_device_id = id.to_owned();
                Some(id.to_owned())
            }
            _ => {
                tracing::warn!(
                    device_id = %self.device_id,
                    "session completed with no remote device_id from either the \
                     HeadExchange or the daemon-supplied peer identity; refusing \
                     to key peer_refs bookkeeping on an empty peer_id"
                );
                None
            }
        }
    }

    /// Record the post-session bookkeeping for a session in which WE
    /// pulled the peer's state — ensure the peer row exists and advance
    /// `peer_refs.synced_at` (+ `last_hash`). **Only the puller calls this.**
    /// The streamer (responder) must not, or it refreshes `synced_at` for a
    /// peer it never pulled from and starves the reverse direction.
    ///
    /// The ensure-row + record pair runs in one `BEGIN IMMEDIATE`
    /// transaction so a crash between the two writes cannot leave a peer row
    /// whose `last_hash` is stale relative to the ops actually applied. The
    /// orchestrator runs serially per peer, so lock contention is bounded;
    /// the tx exists for crash atomicity, not concurrency.
    async fn record_pull_in_tx(&self, peer_id: &str, last_hash: &str) -> Result<(), AppError> {
        // Inert unless this session's identity is an unverified claim.
        //
        // Today only a *responder* session can carry such a claim and only the
        // *puller* reaches here, so this particular pairing is currently
        // unreachable — it is guarded anyway because the property worth having
        // is "no `peer_refs` writer in this file keys a row on a refused claim",
        // which must not depend on today's role/message mapping staying put. The
        // check is one call, and it is free (`None` → `true`) on every session
        // whose identity the daemon vouched for.
        if !self.may_key_bookkeeping_on(peer_id).await {
            return Ok(());
        }
        // No per-peer sent-hash delta is tracked under the loro-vv
        // send path, and the empty string is the sentinel
        // `peer_refs::update_on_sync` documents for exactly that ("we sent
        // nothing trackable this session"). `snapshot_transfer` passes the same
        // literal for the same reason.
        let mut tx =
            agaric_store::db::begin_immediate_logged(&self.pool, "sync_record_pull").await?;
        self.ensure_peer_row_in_tx(&mut tx, peer_id).await?;
        let written = complete_sync_in_tx(&mut tx, peer_id, last_hash, "").await;
        if still_paired(self.peer_paired_at_start, peer_id, written)? {
            tx.commit().await?;
        }
        Ok(())
    }

    /// Record the post-session bookkeeping for a session in which WE
    /// streamed our state to the peer — ensure the peer row exists and stamp
    /// `peer_refs.streamed_at`. **Only the streamer calls this**, and it is
    /// the exact complement of [`Self::record_pull_in_tx`].
    ///
    /// It deliberately does **not** touch `synced_at` / `last_hash`. The
    /// scheduler measures staleness from `synced_at`, so a streamer that
    /// refreshed it would make itself permanently not-overdue toward a peer it
    /// pulled nothing from, starving the reverse direction. Recording the
    /// stream in its own column keeps the scheduler's input untouched while
    /// making the row honest: a responder-only device would otherwise be
    /// indistinguishable from one that had never synced.
    ///
    /// Ensure-row + stamp share one `BEGIN IMMEDIATE` transaction for the same
    /// crash-atomicity reason as the pull path — but that atomicity is scoped
    /// to this function's own two writes, not to the caller. Both callers
    /// immediately follow this with [`Self::persist_peer_loro_vvs`] in a
    /// *second*, independent `BEGIN IMMEDIATE`, so a crash between the two
    /// calls can leave `streamed_at` stamped with no `loro_vv_bytes` written.
    /// The `SyncComplete` arm runs the same two separate transactions
    /// back-to-back, so this matches it — but the pair is
    /// not atomic with each other, only internally consistent on their own.
    ///
    /// Two callers, both the streamer: the `SyncComplete` arm when a stream
    /// actually went out, and [`Self::reply_sync_complete`] when the
    /// empty-stream short-circuit fired — the second is not gated on
    /// `streamed_to_peer`, which that path never sets.
    async fn record_stream_in_tx(&self, peer_id: &str) -> Result<(), AppError> {
        // Inert unless this session's identity is an unverified claim.
        if !self.may_key_bookkeeping_on(peer_id).await {
            return Ok(());
        }
        let mut tx =
            agaric_store::db::begin_immediate_logged(&self.pool, "sync_record_stream").await?;
        self.ensure_peer_row_in_tx(&mut tx, peer_id).await?;
        let written = peer_refs::update_on_stream_in_tx(&mut tx, peer_id).await;
        if still_paired(self.peer_paired_at_start, peer_id, written)? {
            tx.commit().await?;
        }
        Ok(())
    }

    /// Create the peer's row for the bookkeeping that follows, unless the peer
    /// was paired when the session started ([`Self::with_paired_peer`]).
    async fn ensure_peer_row_in_tx(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        peer_id: &str,
    ) -> Result<(), AppError> {
        if !self.peer_paired_at_start {
            peer_refs::upsert_peer_ref_in_tx(tx, peer_id).await?;
        }
        Ok(())
    }

    /// Persist the peer's advertised per-space Loro VVs to
    /// `peer_refs.loro_vv_bytes` on session completion.
    ///
    /// Only the streamer (responder) populates `peer_advertised_loro_vvs` — it
    /// is the side that processed an inbound `HeadExchange`; the initiator sent
    /// one and never received one, so its stash is empty and this is a no-op
    /// for it (early return). The write composes an upsert + column update in a
    /// single `BEGIN IMMEDIATE` tx so the frontier commits atomically.
    async fn persist_peer_loro_vvs(&self, peer_id: &str) -> Result<(), AppError> {
        if self.peer_advertised_loro_vvs.is_empty() {
            return Ok(());
        }
        // Inert unless this session's identity is an unverified claim.
        // This is the write the guard exists for — `loro_vv_bytes` is the next
        // session's export floor, so a poisoned one is a data-correctness
        // problem, not a stale timestamp.
        if !self.may_key_bookkeeping_on(peer_id).await {
            return Ok(());
        }
        let bytes =
            crate::sync_protocol::types::encode_persisted_loro_vvs(&self.peer_advertised_loro_vvs);
        let mut tx =
            agaric_store::db::begin_immediate_logged(&self.pool, "sync_persist_peer_vvs").await?;
        self.ensure_peer_row_in_tx(&mut tx, peer_id).await?;
        let written = peer_refs::update_loro_vv_bytes_in_tx(&mut tx, peer_id, &bytes).await;
        if still_paired(self.peer_paired_at_start, peer_id, written)? {
            tx.commit().await?;
        }
        Ok(())
    }

    /// The peer's last-session Loro frontier, used as an export floor.
    ///
    /// Persisted per-peer VV floor. When the initiator advertised
    /// no vv for a space (an older peer, or the every-tick churn case), fall
    /// back to the frontier this peer advertised at its LAST completed session
    /// (`peer_refs.loro_vv_bytes`) so we still ship an incremental Update
    /// instead of a full Snapshot. A stale/ahead persisted floor is safe: the
    /// receiver's `apply_remote` reachability gate catches an unbridgeable
    /// `from_vv` and falls back to a snapshot. Empty when we have no persisted
    /// frontier for this peer (never synced, or the peer id is unresolved).
    ///
    /// The READ asks the same question [`Self::may_key_bookkeeping_on`]
    /// asks on every WRITE. On a pairing-window session
    /// `remote_device_id` is a *claim* — the first non-self advertised head —
    /// and audit replication makes advertising a foreign device's frontier NORMAL, so a
    /// legitimate joiner routinely keys this session on an id that is not its
    /// own. Reading that row's floor computes this peer's delta from ANOTHER
    /// device's frontier: never more than it should get (a further-ahead
    /// baseline omits ops, it does not add any), but a truncated stream that
    /// `apply_remote`'s reachability gate then refuses, costing a
    /// `ResetRequired` → full-snapshot round trip on the first pairing — the
    /// slowest possible path, for a peer doing nothing wrong. Treating the
    /// floor as ABSENT ships the full stream directly, which is the outcome
    /// that round trip was going to reach anyway.
    async fn persisted_peer_loro_floor(
        &self,
    ) -> Result<Vec<crate::sync_protocol::types::SpaceVersionVector>, AppError> {
        let mut floor = Vec::new();
        if let Some(peer_id) = self.remote_device_id.clone().filter(|s| !s.is_empty())
            && self.may_key_bookkeeping_on(&peer_id).await
            && let Some(bytes) =
                agaric_store::peer_refs::get_loro_vv_bytes(&self.pool, &peer_id).await?
        {
            floor = crate::sync_protocol::types::decode_persisted_loro_vvs(&bytes, &peer_id);
        }
        Ok(floor)
    }

    /// Build and queue outgoing [`SyncMessage::LoroSync`] messages,
    /// one per [`DocKey`] currently held in the caller-supplied
    /// `LoroState`'s registry (engine state is threaded in
    /// explicitly; there is no process-global accessor).
    ///
    /// Strategy:
    /// * Build one message per registered space via
    ///   [`crate::sync_protocol::loro_sync::prepare_outgoing`]. When the
    ///   initiator advertised a version vector for the space (looked up
    ///   from `peer_vvs`), ship an incremental Update (the delta since
    ///   that vv); otherwise — a space the initiator lacks, or an older
    ///   peer that sent no vvs — ship a full Snapshot (`peer_vv = None`).
    /// * Mark the **last** message with `is_last: true`; everything
    ///   else with `is_last: false`. The receiver transitions to
    ///   `Merging`/`Complete` when it processes the `is_last: true`
    ///   message.
    /// * If the registry has no spaces (Loro state not yet initialised,
    ///   no spaces touched yet, etc.), short-circuit straight to
    ///   [`SyncMessage::SyncComplete`] — no streaming-phase payload at
    ///   all. The receiver's state validation accepts `SyncComplete` in
    ///   `ExchangingHeads` so the peer advances cleanly without ever
    ///   entering `StreamingOps`.
    ///
    /// State transition: `ExchangingHeads` → `StreamingOps` (when at
    /// least one space is registered) or `ExchangingHeads` →
    /// `Complete` (empty-stream short-circuit).
    #[tracing::instrument(skip_all, err)]
    async fn head_exchange_outgoing_loro(
        &mut self,
        peer_vvs: &[crate::sync_protocol::types::SpaceVersionVector],
    ) -> Result<Option<SyncMessage>, AppError> {
        use crate::sync_protocol::loro_sync;
        use crate::sync_protocol::loro_sync_types::LoroSyncMessage;

        // Snapshot the registry's currently-registered space ids
        // (engine state is always present — threaded from the
        // materializer / test override; an empty registry simply means
        // nothing to ship).
        let loro_state = self.loro_state();
        let space_ids: Vec<agaric_engine::loro::doc_key::DocKey> = loro_state.registry.doc_keys();

        // Audit-only op records the peer still lacks, batched
        // for the wire. Empty unless we hold op records beyond its advertised
        // per-device frontier.
        // These stream *after* the LoroSync deltas (see `next_message`), so a
        // device with no registered spaces but pending audit records still
        // replicates them.
        let op_batches = self.collect_op_batches_for_peer().await?;

        // Enumerate spaces and build one LoroSync per space. When the
        // initiator advertised a version vector for a space, ship an
        // incremental Update (the delta since their vv); otherwise — a
        // space the initiator doesn't have, or an older peer that sent no
        // Vvs — ship a full Snapshot. The receiver's reachability
        // gate (`apply_remote`) catches an unreachable `from_vv` and falls
        // back to a snapshot, so a stale advertised vv is safe. Skipped
        // entirely when the registry is empty (nothing to ship).
        let mut messages: VecDeque<LoroSyncMessage> = VecDeque::with_capacity(space_ids.len());
        let mut refused: Vec<agaric_engine::loro::doc_key::DocKey> = Vec::new();
        if !space_ids.is_empty() {
            // Read the vault-wide SQL-soft-deleted id set ONCE for this
            // whole sync round, then thread it into every per-space
            // `prepare_outgoing`, rather than each space re-running the identical
            // full-vault `SELECT id FROM blocks WHERE deleted_at IS NOT NULL` (S
            // identical reads on every sync tick / debounced change / mDNS
            // discovery). The set's content does not depend on the space, so
            // sharing it across spaces is behaviour-preserving.
            let sql_deleted = loro_sync::read_sql_soft_deleted_ids(&self.pool).await?;

            let persisted_floor = self.persisted_peer_loro_floor().await?;

            for sid in &space_ids {
                let peer_vv = peer_vvs
                    .iter()
                    .find(|v| &v.space_id == sid)
                    .map(|v| v.vv.as_slice())
                    // Fallback: the peer's last-session frontier.
                    .or_else(|| {
                        persisted_floor
                            .iter()
                            .find(|v| &v.space_id == sid)
                            .map(|v| v.vv.as_slice())
                    });
                // Freshness gate: `prepare_outgoing` returns `None` when the
                // engine is stale vs SQL for this space (it would export a block SQL
                // has soft-deleted) and its one repair did not settle that. On
                // refusal, skip the space — emit no payload for it this round, and
                // name it in the round's report below.
                match loro_sync::prepare_outgoing(
                    &self.pool,
                    &loro_state.registry,
                    sid,
                    &self.device_id,
                    peer_vv,
                    &sql_deleted,
                )
                .await?
                {
                    Some(m) => messages.push_back(m),
                    None => {
                        tracing::warn!(
                            device_id = %self.device_id,
                            space_id = %sid.as_str(),
                            "loro: #1257 freshness gate refused export for space; \
                             skipping it in this push"
                        );
                        refused.push(sid.clone());
                    }
                }
            }
        }
        if let Some(report) = loro_sync::export_refusal_report(&refused) {
            self.emit(report);
        }

        // Empty-stream short-circuit. Nothing to ship — no registered spaces
        // (or every space refused by the freshness gate) AND no audit
        // records to replicate. Reply `SyncComplete` directly so we do not
        // waste a round-trip on an empty `LoroSync`; the remote's state
        // validation accepts `SyncComplete` in `ExchangingHeads` for exactly
        // this case.
        //
        // `streamed_to_peer` is deliberately NOT set on this path — we
        // queued no stream, and the flag's job (below) is to keep the SyncComplete
        // arm from advancing `synced_at`, an arm this return never reaches. The
        // bookkeeping this session still owes lives inside `reply_sync_complete`
        // itself, unconditionally, for exactly that reason: a bookkeeping call
        // gated on `if self.streamed_to_peer` would silently skip this path.
        if messages.is_empty() && op_batches.is_empty() {
            return self.reply_sync_complete().await;
        }

        // Once the peer holds these ops, a power cut that rolled their
        // commits back would leave this device behind its own history. Every
        // op the stream carries is read by now, and none is queued yet, so a
        // failed barrier sends nothing.
        agaric_store::db::make_commits_durable(&self.pool).await?;

        // This counts outbound LoroSync *messages* (one per registered
        // space, each a full CRDT snapshot/update), not individual CRDT
        // operations. audit op batches are metadata, not state deltas,
        // so they are deliberately not counted here. Surfaced in the UI as
        // "Ops Sent"; the i18n tooltip is worded as "sync messages" to match.
        self.session.ops_sent = messages.len();

        // We are streaming to the peer — this is the responder
        // (pull-from-us) role. Mark it so the post-session bookkeeping does
        // NOT advance our `synced_at` for this peer (we pulled nothing from
        // them); only the puller records `synced_at`. Streaming audit-only op
        // records counts as streaming for this purpose — the peer still pulled
        // from us, we pulled nothing back this session.
        self.streamed_to_peer = true;

        self.state = SyncState::StreamingOps;
        self.session.state = SyncState::StreamingOps;
        self.emit(crate::sync_events::SyncEvent::Progress {
            state: crate::sync_events::sync_state_label(&self.state).to_string(),
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
        });

        // Queue the whole outgoing stream (LoroSync deltas first, then op
        // batches) and return the first message. `next_message` orders the two
        // queues and sets `is_last` only on the final message across both — so
        // the receiver completes exactly once, after state deltas AND audit
        // records have arrived. Non-empty here: the short-circuit above
        // returned when both queues were empty.
        self.pending_loro_messages = messages;
        self.pending_op_batches = VecDeque::from(op_batches);
        Ok(Some(self.next_message().expect(
            "stream is non-empty: the empty messages + empty op_batches short-circuit returned above",
        )))
    }

    /// Reply to a `HeadExchange` with `SyncComplete` when there is nothing to
    /// stream (empty registry, every space refused by the freshness
    /// gate, and no audit records to replicate). Transitions to
    /// `Complete` and emits the terminal event, mirroring the puller-side
    /// completion but from the streamer's empty-stream short-circuit.
    ///
    /// # Bookkeeping
    ///
    /// This path returns before `streamed_to_peer` is set and before the
    /// `SyncComplete`-receive arm that carries every other completion's
    /// bookkeeping, so it records its own: without that, a device whose sessions
    /// all take this branch would leave its `peer_refs` row as blank as a peer it
    /// had never met.
    ///
    /// It stamps **`streamed_at`**, not `synced_at`, and the distinction is the
    /// whole point of the two columns. This is the responder half of the
    /// session — we processed the peer's `HeadExchange` and the peer pulled
    /// from us — so "this peer pulled from us" (`streamed_at`) is what actually
    /// happened, while "we pulled from this peer" (`synced_at`) did not: we
    /// received no state at all. Stamping `synced_at` here would also be a
    /// scheduling change, not just a display one — `peers_due_for_resync` reads
    /// `synced_at` and only `synced_at`, so a responder refreshing it on every
    /// inbound session would never find the initiator overdue, which is the
    /// scheduler starvation it guards against. An empty stream is still a stream
    /// of zero bytes the peer asked for and got.
    ///
    /// # What the stamp does and does not claim
    ///
    /// `streamed_at` never meant "bytes moved", on this branch or any other.
    /// `loro_sync::prepare_outgoing`'s incremental arm returns a `LoroSyncMessage`
    /// for a space with no new ops just as it does for one with a thousand, so a
    /// steady-state responder already stamped `streamed_at` on sessions that
    /// shipped nothing of substance. The column means "a peer completed a pull
    /// session against us this recently", and that is exactly as true here.
    ///
    /// That matters because `streamed_at` has one consumer beyond the device
    /// list's `MAX(synced_at, streamed_at)`: `peer_pulled_from_us_recently`,
    /// which suppresses *repeat* reports of an *already-reported*
    /// outbound pull failure while the peer is still pulling from us. Stamping
    /// here feeds that window, and deliberately so — a peer completing sessions
    /// against us every cycle is the condition the window is asking about. The
    /// first report of any failure still lands unconditionally, so nothing goes
    /// unreported; only the second identical toast about a peer we are visibly
    /// still serving is withheld.
    ///
    /// The one arguable case is the *degraded* reason this branch fires: the
    /// freshness gate refusing **every** registered space, i.e. we held
    /// state and declined to export it. Stamping is still the consistent
    /// answer — a *partial* refusal already streams and already stamps, so
    /// exempting the total refusal would buy no guarantee while adding a third
    /// meaning to the column — and the refusal is not silent: `prepare_outgoing`
    /// `warn!`s per space per round, and the round names the refused spaces to
    /// the frontend (`loro_sync::export_refusal_report`).
    ///
    /// The peer's advertised frontier is persisted for the same reason the
    /// normal streaming path persists it: the session completed, so the
    /// frontier the peer advertised is a valid export floor for next time.
    /// `persist_peer_loro_vvs` is a no-op when the stash is empty.
    ///
    /// Note what the floor *is*, which is why the degraded case does not make it
    /// unsafe to persist: it is the frontier the **peer** advertised holding, not
    /// a record of what we sent. Failing to satisfy it does not make it false.
    /// It is consulted only when the peer advertises no vv for a space next time
    /// (`head_exchange_outgoing_loro`'s `or_else`), and a stale or ahead floor is
    /// already handled by the receiver's `apply_remote` reachability gate, which
    /// falls back to a snapshot on an unbridgeable `from_vv`.
    ///
    /// # A new failure mode
    ///
    /// Writing bookkeeping here puts `record_stream_in_tx` and
    /// `persist_peer_loro_vvs` on the error path: a transient `SQLITE_BUSY`
    /// acquiring either `BEGIN IMMEDIATE` fails this reply via `?` rather
    /// than completing and sending `SyncComplete`. This matches the
    /// `SyncComplete` arm, which propagates the same errors for the
    /// non-empty-stream case;
    /// it fails safe (the caller's normal backoff/retry picks the session back
    /// up, and nothing recorded so far needs undoing), but it is a failure
    /// mode this branch did not have before, and no test exercises it.
    async fn reply_sync_complete(&mut self) -> Result<Option<SyncMessage>, AppError> {
        let last_hash = get_local_heads(&self.pool)
            .await?
            .into_iter()
            .find(|h| h.device_id == self.device_id)
            .map(|h| h.hash)
            .unwrap_or_default();

        // Record the session before announcing it. `resolve_remote_peer_id`
        // also back-fills `session.remote_device_id`, so the `Complete` event
        // below is attributable even on a session that learned the id
        // only from the advertised heads. `None` means no identity from either
        // source (it logs the warning itself); there is no peer to key a row on,
        // so the session still completes — it shipped nothing and applied
        // nothing — but writes no bookkeeping rather than a bogus `peer_id = ""`
        // row. `complete_pull_session` handles the same `None` case the same
        // way (skip the write, still complete), though its own `else { warn! }`
        // means that site logs the miss twice where this one — relying solely
        // on `resolve_remote_peer_id`'s own warning — logs it once.
        if let Some(peer_id) = self.resolve_remote_peer_id() {
            self.record_stream_in_tx(&peer_id).await?;
            self.persist_peer_loro_vvs(&peer_id).await?;
        }

        self.state = SyncState::Complete;
        self.session.state = SyncState::Complete;
        self.emit(crate::sync_events::SyncEvent::Complete {
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
            // Empty-stream short-circuit applies no inbound ops, so the
            // accumulated set is empty — read it from the session uniformly
            // with the other Complete sites.
            changed_page_ids: self.session.changed_page_ids.clone(),
            // Likewise zero — this arm applied nothing by construction.
            // Read from the session rather than hardcoded so the field cannot
            // drift from the accumulator the other sites report.
            changed_blocks: Some(self.session.changed_blocks),
        });
        Ok(Some(SyncMessage::SyncComplete { last_hash }))
    }

    /// collect the audit-only op-log batches to stream to the
    /// peer after the LoroSync deltas: the op records the peer lacks
    /// ([`collect_ops_for_peer`], `seq > the peer's advertised per-device
    /// frontier`), partitioned by [`batch_ops_for_wire`]. A single record
    /// larger than the batch bound gets a batch of its own and ships as one
    /// oversized `OpLogBatch`; only a batch over the frame cap
    /// [`MAX_OP_LOG_BATCH_PAYLOAD_SIZE`] is skipped.
    ///
    /// [`MAX_OP_LOG_BATCH_PAYLOAD_SIZE`]: crate::sync_constants::MAX_OP_LOG_BATCH_PAYLOAD_SIZE
    async fn collect_op_batches_for_peer(&self) -> Result<Vec<Vec<OpTransfer>>, AppError> {
        use crate::sync_constants::{MAX_OP_LOG_BATCH_PAYLOAD_SIZE, OP_LOG_BATCH_INLINE_MAX_BYTES};
        let records = collect_ops_for_peer(&self.pool, &self.peer_advertised_heads).await?;
        let mut batches = batch_ops_for_wire(records, OP_LOG_BATCH_INLINE_MAX_BYTES);
        // `batch_ops_for_wire` isolates any over-bound record in its own
        // batch, so filtering at the batch level drops exactly that record.
        batches.retain(|batch| {
            let size = serde_json::to_string(batch).map_or(usize::MAX, |s| s.len());
            if size as u64 > MAX_OP_LOG_BATCH_PAYLOAD_SIZE {
                tracing::warn!(
                    device_id = %self.device_id,
                    size,
                    cap = MAX_OP_LOG_BATCH_PAYLOAD_SIZE,
                    "#2593: skipping an op batch that exceeds the transport payload cap \
                     (unshippable at any size); its state still syncs via LoroSync"
                );
                return false;
            }
            true
        });
        Ok(batches)
    }

    /// Ingest the buffered audit records now that the streaming phase
    /// is done. Fire the debounced inbound-sync cache rebuild this session's
    /// `LoroSync` imports armed and flush the materializer FIRST, so this
    /// write does not race that rebuild (SQLite single-writer; an
    /// oversized-block FTS rebuild can otherwise hold the write lock past
    /// the busy_timeout and fail the audit write), and so `page_id`,
    /// which the projection leaves NULL on a synced-in block and stale on a
    /// moved one, is current when each ingested op raises its page's
    /// `last_edited_ms`. Best-effort throughout — the op log is
    /// not load-bearing for state, so a flush error or a single corrupt
    /// record (hash mismatch, NUL byte) is logged and skipped, never
    /// faulting an otherwise-successful pull (which would re-ship + re-fault
    /// the same record every session → permanent backoff over non-state
    /// data). The unresolved-parent-gap case is already handled inside
    /// `insert_replicated_op` under the Audit profile (warn-and-land).
    ///
    /// The per-record failure policy is NOT uniform, and the ordering
    /// it enforces is what keeps the frontier honest — see
    /// [`ingest_replicated_batch`](crate::sync_protocol::ingest_replicated_batch),
    /// which owns it. In short: a *transient* failure defers the rest of that
    /// device's chain (our advertised `MAX(seq)` for it must not step over a
    /// record we do not hold, or the peer never offers it again), while a
    /// *corrupt* record is skipped permanently and the frontier is allowed
    /// past it.
    async fn ingest_pending_records(&mut self) {
        if self.pending_ingest_records.is_empty() {
            return;
        }
        self.host.fire_pending_inbound_rebuild();
        if let Err(e) = self.host.flush().await {
            tracing::warn!(
                device_id = %self.device_id,
                error = %e,
                "#2481: materializer flush before op-log ingest failed; \
                 ingesting anyway (best-effort)"
            );
        }
        let records = std::mem::take(&mut self.pending_ingest_records);
        let outcome = crate::sync_protocol::ingest_replicated_batch(
            &self.pool,
            &records,
            &self.device_id,
            &self.session.remote_device_id,
        )
        .await;
        tracing::debug!(
            device_id = %self.device_id,
            remote_device_id = %self.session.remote_device_id,
            ingested = outcome.ingested,
            already_held = outcome.already_held,
            rejected = outcome.rejected,
            deferred = outcome.deferred,
            out_of_order = outcome.out_of_order,
            total = records.len(),
            "#2481: ingested buffered op-log audit records at session completion"
        );
    }

    /// Complete a pull session on the puller (initiator) side: record the
    /// `synced_at` bookkeeping and return the terminal `SyncComplete`.
    ///
    /// Called from the final-message arm of the streaming phase — the last
    /// `LoroSync` when no audit records follow, or the last
    /// [`SyncMessage::OpLogBatch`] when they do. Only the puller
    /// reaches this path (the streamer sends the stream and never receives
    /// it), so recording `synced_at` here is unconditional and correct:
    /// we pulled the peer's state into our store, so the scheduler should stop
    /// marking us due every tick. Skips the write only when the peer was never
    /// identified — never fabricates a bogus empty-`peer_id` row.
    async fn complete_pull_session(&mut self) -> Result<Option<SyncMessage>, AppError> {
        self.ingest_pending_records().await;

        // Every space's doc this session carried has landed, so a block
        // its imports took out of a doc that no engine holds now was purged,
        // not moved, unless another pull is still importing: the last one to
        // end sweeps. Before the bookkeeping, so a failed sweep leaves the peer
        // due and the next pull retries it.
        let swept = crate::sync_protocol::loro_sync::sweep_deferred_purges_if_last(
            &self.pool,
            &self.loro_state().registry,
            &self.device_id,
            self.inbound.take(),
        )
        .await?;
        if let Some(report) = crate::sync_protocol::loro_sync::local_text_kept_report(&swept.kept) {
            self.emit(report);
        }
        self.session.changed_blocks = self
            .session
            .changed_blocks
            .saturating_add(swept.purged.len() + swept.changed.len());
        if let Err(e) = self
            .host
            .enqueue_inbound_sync_rebuilds(&swept.changed, &swept.purged)
            .await
        {
            tracing::warn!(
                device_id = %self.device_id,
                error = %e,
                "failed to enqueue the cache rebuilds for the swept purges"
            );
        }

        let last_hash = get_local_heads(&self.pool)
            .await?
            .into_iter()
            .find(|h| h.device_id == self.device_id)
            .map(|h| h.hash)
            .unwrap_or_default();

        if let Some(peer_id) = self.resolve_remote_peer_id() {
            self.record_pull_in_tx(&peer_id, &last_hash).await?;
        } else {
            tracing::warn!(
                device_id = %self.device_id,
                "completed a pull session but the remote device_id was \
                 never identified; skipping synced_at bookkeeping (#610)"
            );
        }

        self.state = SyncState::Complete;
        self.session.state = SyncState::Complete;
        self.emit(crate::sync_events::SyncEvent::Complete {
            remote_device_id: self.session.remote_device_id.clone(),
            ops_received: self.session.ops_received,
            ops_sent: self.session.ops_sent,
            // Deduped page ids accumulated from this session's applied
            // ops (empty when no Imported outcome occurred).
            changed_page_ids: self.session.changed_page_ids.clone(),
            // Blocks this pull actually moved. A pull that imported
            // only empty per-space deltas reports `Some(0)` and is silent.
            changed_blocks: Some(self.session.changed_blocks),
        });
        Ok(Some(SyncMessage::SyncComplete { last_hash }))
    }

    /// Returns true iff the session ended in `SyncState::Complete` — i.e. the
    /// op-batch exchange finished cleanly, no peer-reported failure, no
    /// snapshot-reset required.
    ///
    /// **Contrast with [`is_terminal`](Self::is_terminal):** `is_terminal`
    /// returns true for `Complete | Failed(_) | ResetRequired` — any state
    /// from which the session cannot make further progress. `is_succeeded`
    /// is the strict subset of `is_terminal` where the work was successful.
    ///
    /// The file-transfer gate in `run_sync_session` uses this predicate so that
    /// `Failed(_)` and `ResetRequired` skip file transfer in favour of
    /// retry / snapshot-transfer respectively.
    pub fn is_succeeded(&self) -> bool {
        self.state == SyncState::Complete
    }

    /// Whether the peer that dialled us advertised state we lack and have not
    /// already pulled for: the responder's cue to pull back. Always
    /// `false` on the dialling side, which receives no `HeadExchange`.
    pub fn peer_holds_news(&self) -> bool {
        self.peer_holds_news
    }

    /// Whether the peer refused this session over the engine format, a
    /// refusal this orchestrator has already reported in words.
    pub fn peer_refused_engine_format(&self) -> bool {
        matches!(&self.state, SyncState::Failed(reason)
            if peer_is_older_from_engine_refusal(reason).is_some())
    }

    /// Returns `true` when the sync session has reached a terminal state
    /// (Complete, Failed, or ResetRequired).
    pub fn is_terminal(&self) -> bool {
        matches!(
            self.state,
            SyncState::Complete | SyncState::Failed(_) | SyncState::ResetRequired
        )
    }

    /// Drain the next queued streaming message, if any.
    ///
    /// After [`handle_message`](Self::handle_message) returns the first
    /// message, the transport layer should call this method in a loop to
    /// drain remaining queued messages:
    ///
    /// ```ignore
    /// while let Some(msg) = orchestrator.next_message() {
    ///     send(msg).await;
    /// }
    /// ```
    ///
    /// The stream is ordered: all per-space [`SyncMessage::LoroSync`] deltas
    /// first, then any audit-only [`SyncMessage::OpLogBatch`] messages.
    /// The single final message overall — the last op batch, or the last
    /// `LoroSync` when there are no op batches — carries `is_last: true`, so
    /// the receiver transitions to `Complete` exactly once, after the whole
    /// stream (state deltas *and* audit records) has been delivered.
    pub fn next_message(&mut self) -> Option<SyncMessage> {
        // When `head_exchange_outgoing_loro`'s registry-empty branch
        // fires, both queues stay empty and the session reply is
        // `SyncComplete` (returned directly from `handle_message`) —
        // `next_message` then returns `None` immediately. Otherwise it
        // drains the LoroSync queue, then the op-batch queue, one message
        // at a time. `is_last` is only set on the very last message across
        // *both* queues.
        if let Some(msg) = self.pending_loro_messages.pop_front() {
            let is_last =
                self.pending_loro_messages.is_empty() && self.pending_op_batches.is_empty();
            return Some(SyncMessage::LoroSync { msg, is_last });
        }
        if let Some(records) = self.pending_op_batches.pop_front() {
            let is_last = self.pending_op_batches.is_empty();
            return Some(SyncMessage::OpLogBatch { records, is_last });
        }
        None
    }

    /// Say what an exchange that did not complete imported: it is in, and
    /// no [`SyncEvent::Complete`](crate::sync_events::SyncEvent::Complete)
    /// names it.
    pub fn report_imported_before_failing(&mut self) {
        if self.session.changed_blocks == 0 {
            return;
        }
        let remote_device_id = self.resolve_remote_peer_id().unwrap_or_default();
        self.emit(crate::sync_events::SyncEvent::ImportedBeforeFailing {
            remote_device_id,
            changed_page_ids: self.session.changed_page_ids.clone(),
            changed_blocks: Some(self.session.changed_blocks),
        });
    }

    /// Borrow the session counters.
    pub fn session(&self) -> &SyncSession {
        &self.session
    }

    /// Read the daemon-provided `expected_remote_id` so callers
    /// (snapshot catch-up) can mirror the [`SyncMessage::SyncComplete`]
    /// fallback when `session.remote_device_id` is empty. Returns
    /// `None` if no expected id was set (e.g., an in-process test
    /// harness without `with_expected_remote_id`).
    pub fn expected_remote_id(&self) -> Option<&str> {
        self.expected_remote_id.as_deref()
    }

    /// The peer's refused offers, for the file phase.
    pub fn refused_offers(&self) -> &crate::sync_files::RefusedOffers {
        &self.refused_offers
    }

    /// Whether this session was marked [`Self::with_paired_peer`].
    pub fn peer_paired_at_start(&self) -> bool {
        self.peer_paired_at_start
    }

    /// Take the answering device's word on how it admitted this one, read off
    /// the first frame of its reply before that frame is dispatched:
    /// `Some(true)` by the pairing passphrase proof, `Some(false)` on a key it
    /// already holds.
    ///
    /// A device this one does not list ([`Self::with_unlisted_peer`]),
    /// admitting it on a key it already holds, is one the user removed here
    /// and not the device a pairing window was opened for: the session ends
    /// with nothing of it merged.
    ///
    /// `None` is a peer that predates the word, and its session runs as it
    /// always did: refusing it would break pairing with a device not yet
    /// updated.
    ///
    /// # Errors
    /// When the session ends so; [`Self::declined_unproven_admission`] holds.
    pub fn accept_admission(&mut self, by_proof: Option<bool>) -> Result<(), AppError> {
        self.admitted_by_proof = by_proof;
        if self.declined_unproven_admission() {
            return Err(AppError::InvalidOperation(
                "the peer admitted this device on a key it already holds, \
                 and this device does not list it"
                    .into(),
            ));
        }
        Ok(())
    }

    /// The word [`Self::accept_admission`] took.
    pub fn admitted_by_proof(&self) -> Option<bool> {
        self.admitted_by_proof
    }

    /// Whether [`Self::accept_admission`] ended the session.
    pub fn declined_unproven_admission(&self) -> bool {
        self.admitted_by_proof == Some(false) && self.peer_unlisted_at_start
    }

    /// Hand this session's claim on the in-flight inbound syncs to the
    /// snapshot catch-up that continues it. The catch-up's sweep ends the
    /// session, so the claim must not stay behind here and keep it from being
    /// the last.
    pub(crate) fn take_inbound_sync(
        &mut self,
    ) -> Option<agaric_engine::loro::registry::InboundSync> {
        self.inbound.take()
    }
}

/// `Ok(false)` when a bookkeeping `UPDATE` found no row for a `paired` peer: the
/// user unpaired it while the session ran, and the caller drops the transaction so
/// the unpair stands.
pub(crate) fn still_paired(
    paired: bool,
    peer_id: &str,
    written: Result<(), AppError>,
) -> Result<bool, AppError> {
    match written {
        Err(AppError::NotFound(_)) if paired => {
            tracing::info!(
                peer_id,
                "the peer was unpaired during this session; recording nothing for it"
            );
            Ok(false)
        }
        other => other.map(|()| true),
    }
}

#[cfg(test)]
mod tests {
    //! `peer_is_bound_to_another_key`'s own unit tests
    //! (`sync_daemon::server`) cover its `Err` arm, but only by handing it an
    //! injected `Result::Err` directly — that pins the predicate, not the wiring
    //! at THIS call site. [`SyncOrchestrator::may_key_bookkeeping_on`] hands the
    //! predicate the outcome of a real `list_peer_refs(&self.pool).await`, with
    //! no `?` / `ok()` / `unwrap_or_default()` in between; nothing asserted that
    //! a real failed read actually reaches the same deny. A future refactor that
    //! inserted `.unwrap_or_default()` here would fail OPEN — permit the write —
    //! with every existing test (including the predicate's own) still green.

    use std::sync::Arc;

    use super::*;
    use crate::apply_host::test_support::RecordingApplyHost;

    /// Build an armed orchestrator: an unverified claim on `endpoint_id`, over
    /// `pool`. The `ApplyHost` is a recording double — this test never runs a
    /// session, it only calls the private guard directly.
    async fn orchestrator_with_claim(pool: &SqlitePool, endpoint_id: &str) -> SyncOrchestrator {
        let host: Arc<dyn ApplyHost> = Arc::new(RecordingApplyHost::new());
        SyncOrchestrator::new(pool.clone(), "device-under-test".to_owned(), host)
            .with_unverified_claim_guard(endpoint_id.to_owned())
            .await
    }

    /// A `list_peer_refs` read that fails for real — not an
    /// injected `Result::Err` — must still deny.
    ///
    /// The peer_refs table starts empty, so a SUCCESSFUL read finds nothing
    /// bound to another key and permits (asserted first, as a control — without
    /// it a guard that always denied would pass the second assertion for the
    /// wrong reason). Then the pool is closed, the same way
    /// `loro_sync::tests::a_probe_that_cannot_run_is_counted_rather_than_read_as_a_present_parent`
    /// forces a real read failure elsewhere in this crate, and the same call
    /// must flip to deny.
    #[tokio::test]
    async fn a_real_failed_peer_ref_read_denies_bookkeeping() {
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let orch = orchestrator_with_claim(&pool, "claimed-endpoint-key").await;

        assert!(
            orch.may_key_bookkeeping_on("PEER-A").await,
            "control: an empty peer_refs table has nothing to conflict with, so a \
             successful read must permit"
        );

        pool.close().await;

        assert!(
            !orch.may_key_bookkeeping_on("PEER-A").await,
            "a list_peer_refs read that fails for real must deny bookkeeping, the \
             same as peer_is_bound_to_another_key's own tests pin for an injected \
             Err — a closed pool is this crate's established way to force a real \
             read failure"
        );
    }

    // -----------------------------------------------------------------------
    // The honest change count
    // -----------------------------------------------------------------------

    /// Two space ids, because two is the number the reporting user had and the
    /// number their toast said, once a minute, forever.
    const TWO_SPACES: [&str; 2] = ["01ARZ3NDEKTSV4RRFFQ69G5FA1", "01ARZ3NDEKTSV4RRFFQ69G5FA2"];

    /// Register (and thereby instantiate) every space in `TWO_SPACES` on a
    /// registry. Instantiating them is load-bearing: an orchestrator with an
    /// *empty* registry takes the empty-stream short-circuit and never streams
    /// at all, which is not the case under test.
    fn seed_spaces(state: &agaric_engine::loro::shared::LoroState, device_id: &str) {
        for sid in TWO_SPACES {
            let space = agaric_engine::loro::doc_key::DocKey::from_stored(sid);
            drop(
                state
                    .registry
                    .for_doc(&space, device_id)
                    .expect("engine for space"),
            );
        }
    }

    /// A pull session against a peer engine whose per-space payloads have not
    /// been delivered yet: a real session over the real state machine. We
    /// `start()` as the puller, and the peer answers with one `LoroSync` per
    /// registered space built against the version vectors we just advertised.
    /// Delivering the last of them completes the session, exactly the wire
    /// traffic of one resync tick.
    struct OpenPull {
        orch: SyncOrchestrator,
        sink: Arc<crate::sync_events::RecordingEventSink>,
        host: Arc<crate::apply_host::test_support::RecordingApplyHost>,
        payloads: VecDeque<crate::sync_protocol::loro_sync_types::LoroSyncMessage>,
    }

    impl OpenPull {
        /// Import the peer's next per-space payload.
        async fn deliver_next(&mut self) {
            let is_last = self.payloads.len() == 1;
            let msg = self.payloads.pop_front().expect("a payload left");
            self.orch
                .handle_message(SyncMessage::LoroSync { msg, is_last })
                .await
                .expect("import the peer's per-space payload");
        }

        /// Import every payload still owed; the session completes.
        async fn deliver_rest(&mut self) {
            while !self.payloads.is_empty() {
                self.deliver_next().await;
            }
        }

        /// The terminal `Complete` event's `(ops_received, changed_blocks)`.
        fn complete(&self) -> (usize, Option<usize>) {
            use crate::sync_events::SyncEvent;
            self.sink
                .events()
                .into_iter()
                .find_map(|e| match e {
                    SyncEvent::Complete {
                        ops_received,
                        changed_blocks,
                        ..
                    } => Some((ops_received, changed_blocks)),
                    _ => None,
                })
                .expect("the session must reach Complete")
        }
    }

    async fn open_pull(
        pool: &SqlitePool,
        local_state: &Arc<agaric_engine::loro::shared::LoroState>,
        peer_state: &agaric_engine::loro::shared::LoroState,
    ) -> OpenPull {
        use crate::sync_events::RecordingEventSink;
        use crate::sync_protocol::loro_sync;

        let sink = Arc::new(RecordingEventSink::new());
        let recording = Arc::new(
            crate::apply_host::test_support::RecordingApplyHost::with_loro_state(Arc::clone(
                local_state,
            )),
        );
        let host: Arc<dyn ApplyHost> = Arc::clone(&recording) as Arc<dyn ApplyHost>;
        let mut orch = SyncOrchestrator::new(pool.clone(), "DEV_LOCAL".to_owned(), host)
            .with_expected_remote_id("DEV_PEER".to_owned())
            .with_event_sink(Box::new(Arc::clone(&sink)));

        let SyncMessage::HeadExchange { loro_vvs, .. } =
            orch.start().await.expect("start the pull session")
        else {
            panic!("the puller opens with a HeadExchange");
        };

        let sql_deleted = std::collections::HashSet::new();
        let mut payloads = VecDeque::new();
        for sid in TWO_SPACES {
            let space = agaric_engine::loro::doc_key::DocKey::from_stored(sid);
            let peer_vv = loro_vvs
                .iter()
                .find(|v| v.space_id == space)
                .map(|v| v.vv.as_slice());
            payloads.push_back(
                loro_sync::prepare_outgoing(
                    pool,
                    &peer_state.registry,
                    &space,
                    "DEV_PEER",
                    peer_vv,
                    &sql_deleted,
                )
                .await
                .expect("prepare_outgoing")
                .expect("a registered space always yields a payload"),
            );
        }
        OpenPull {
            orch,
            sink,
            host: recording,
            payloads,
        }
    }

    /// Drive one pull session against a peer engine and return the terminal
    /// `Complete` event's `(ops_received, changed_blocks)`.
    async fn pull_from(
        pool: &SqlitePool,
        local_state: &Arc<agaric_engine::loro::shared::LoroState>,
        peer_state: &agaric_engine::loro::shared::LoroState,
    ) -> (usize, Option<usize>) {
        pull_from_recording(pool, local_state, peer_state).await.0
    }

    /// [`pull_from`], also returning every cache fan-out the session asked
    /// its host for, in order.
    async fn pull_from_recording(
        pool: &SqlitePool,
        local_state: &Arc<agaric_engine::loro::shared::LoroState>,
        peer_state: &agaric_engine::loro::shared::LoroState,
    ) -> (
        (usize, Option<usize>),
        Vec<crate::apply_host::test_support::InboundRebuild>,
    ) {
        let mut pull = open_pull(pool, local_state, peer_state).await;
        pull.deliver_rest().await;
        (pull.complete(), pull.host.inbound_rebuilds())
    }

    /// A converged, idle pair still exchanges one `LoroSync` per space
    /// every resync tick, so `ops_received` is a non-zero constant on a session
    /// in which nothing whatsoever happened. The event must carry a second,
    /// honest number that says so — otherwise the only count available to a
    /// toast is the space count, which is what put "Synced 2 changes from
    /// device" on the user's screen every sixty seconds on a pair with no
    /// edits on either side.
    ///
    /// The second half of the test is not decoration: without it, hardcoding
    /// `changed_blocks: Some(0)` at the emission site would pass.
    #[tokio::test]
    async fn a_converged_no_op_pull_reports_zero_changes_while_ops_received_counts_spaces_4305() {
        use agaric_engine::loro::shared::LoroState;

        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let local_state = Arc::new(LoroState::new());
        let peer_state = LoroState::new();
        seed_spaces(&local_state, "DEV_LOCAL");
        seed_spaces(&peer_state, "DEV_PEER");

        // ---- Converged: both sides hold the same (empty) state.
        let (ops_received, changed_blocks) = pull_from(&pool, &local_state, &peer_state).await;
        assert_eq!(
            ops_received, 2,
            "the protocol counter is the number of SPACES — one LoroSync each, \
             delta or no delta. This is the number the toast was built from, and \
             it is 2 on a session that did nothing at all"
        );
        assert_eq!(
            changed_blocks,
            Some(0),
            "#4305: …and the honest counter must say the truth about that same \
             session — nothing changed. `Some(0)` is what keeps the frontend silent"
        );

        // ---- Not converged: the peer wrote a block since we last pulled.
        let block = "01HZ00000000000000000CHG01";
        {
            let space = agaric_engine::loro::doc_key::DocKey::from_stored(TWO_SPACES[0]);
            let mut guard = peer_state
                .registry
                .for_doc(&space, "DEV_PEER")
                .expect("peer engine");
            guard
                .engine_mut()
                .apply_create_block(block, "content", "a real edit", None, 0)
                .expect("the peer writes a block");
        }

        let (ops_received, changed_blocks) = pull_from(&pool, &local_state, &peer_state).await;
        assert_eq!(
            ops_received, 2,
            "the protocol counter is unmoved by the edit — it never was a change \
             count, which is the whole point"
        );
        assert_eq!(
            changed_blocks,
            Some(1),
            "…while the honest counter tracks the one block that actually arrived"
        );
    }

    /// A pull that brings a property definition and no block still changed
    /// something the frontend caches, so it does not report the `Some(0)`
    /// that keeps the frontend silent.
    #[tokio::test]
    async fn a_pull_that_brings_only_a_property_definition_reports_a_change() {
        use agaric_engine::loro::shared::LoroState;

        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let local_state = Arc::new(LoroState::new());
        let peer_state = LoroState::new();
        seed_spaces(&local_state, "DEV_LOCAL");
        seed_spaces(&peer_state, "DEV_PEER");
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'A', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql)
                .bind(TWO_SPACES[0])
                .execute(&pool)
                .await
                .expect("register the space");
        }
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(TWO_SPACES[0]);
        peer_state
            .registry
            .for_doc(&space, "DEV_PEER")
            .expect("peer engine")
            .engine_mut()
            .apply_set_property_def(
                "stage",
                Some(&agaric_store::op::PropertyDefState {
                    value_type: "select".to_owned(),
                    options: Some(r#"["a","b"]"#.to_owned()),
                    multiple: false,
                    description: None,
                }),
            )
            .expect("the peer defines a property");

        let (_, changed_blocks) = pull_from(&pool, &local_state, &peer_state).await;

        let defined: Vec<String> =
            sqlx::query_scalar("SELECT key FROM property_definitions WHERE space_id = ?")
                .bind(TWO_SPACES[0])
                .fetch_all(&pool)
                .await
                .expect("read property_definitions");
        assert_eq!(defined, ["stage"], "the pull projected the definition");
        assert_eq!(changed_blocks, Some(1), "and reports it as a change");
    }

    /// A pull that brings a purge records it at the import and purges
    /// it when the session ends, after every doc has landed: the purged
    /// blocks count as changed, and the last fan-out hands them to the host
    /// as purged.
    #[tokio::test]
    async fn a_pull_purges_what_it_brought_at_its_end_and_fans_it_out_5712() {
        use agaric_engine::loro::shared::LoroState;

        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let local_state = Arc::new(LoroState::new());
        let peer_state = LoroState::new();
        seed_spaces(&local_state, "DEV_LOCAL");
        seed_spaces(&peer_state, "DEV_PEER");
        let (page, child) = ("01HZ0000000000000000PAGE57", "01HZ000000000000000CHILD57");
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(TWO_SPACES[0]);
        {
            let mut guard = peer_state
                .registry
                .for_doc(&space, "DEV_PEER")
                .expect("peer engine");
            let engine = guard.engine_mut();
            engine
                .apply_create_block(page, "page", "Plan", None, 0)
                .expect("page");
            engine
                .apply_create_block(child, "content", "step", Some(page), 0)
                .expect("child");
        }
        pull_from(&pool, &local_state, &peer_state).await;
        peer_state
            .registry
            .for_doc(&space, "DEV_PEER")
            .expect("peer engine")
            .engine_mut()
            .apply_purge_block(page)
            .expect("the peer purges the page");

        let ((_, changed_blocks), rebuilds) =
            pull_from_recording(&pool, &local_state, &peer_state).await;

        assert_eq!(
            changed_blocks,
            Some(2),
            "the session counts the two blocks it purged"
        );
        let mut purged = vec![child, page];
        purged.sort_unstable();
        assert_eq!(
            rebuilds.last().map(|r| (
                r.changed_blocks.is_empty(),
                r.purged_blocks
                    .iter()
                    .map(agaric_core::ulid::BlockId::as_str)
                    .collect::<Vec<_>>()
            )),
            Some((true, purged)),
            "the session's last fan-out hands the host the purged blocks"
        );
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id IN (?, ?)")
            .bind(page)
            .bind(child)
            .fetch_one(&pool)
            .await
            .expect("count rows");
        assert_eq!(rows, 0, "the purge reached SQL by the session's end");
    }

    /// A block written on a page while its purge waited is kept by the sweep
    /// that ends the pull. The session counts it with the purged blocks, and
    /// hands it to the host as changed, so the screen is refreshed for a sweep
    /// that kept more than it purged.
    #[tokio::test]
    async fn a_pull_whose_sweep_keeps_a_block_counts_it_and_fans_it_out() {
        use agaric_engine::loro::shared::LoroState;

        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let local_state = Arc::new(LoroState::new());
        let peer_state = LoroState::new();
        seed_spaces(&local_state, "DEV_LOCAL");
        seed_spaces(&peer_state, "DEV_PEER");
        let (page, written) = ("01HZ0000000000000000PAGE58", "01HZ00000000000000WRITTEN58");
        let steps = ["01HZ00000000000000STEP0A58", "01HZ00000000000000STEP0B58"];
        let space = agaric_engine::loro::doc_key::DocKey::from_stored(TWO_SPACES[0]);
        // The kept page goes to the space of the page it replaces.
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'space', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql)
                .bind(TWO_SPACES[0])
                .execute(&pool)
                .await
                .expect("register the space");
        }
        {
            let mut guard = peer_state
                .registry
                .for_doc(&space, "DEV_PEER")
                .expect("peer engine");
            let engine = guard.engine_mut();
            engine
                .apply_create_block(page, "page", "Plan", None, 0)
                .expect("page");
            for step in steps {
                engine
                    .apply_create_block(step, "content", "step", Some(page), 0)
                    .expect("step");
            }
        }
        pull_from(&pool, &local_state, &peer_state).await;
        peer_state
            .registry
            .for_doc(&space, "DEV_PEER")
            .expect("peer engine")
            .engine_mut()
            .apply_purge_block(page)
            .expect("the peer purges the page");
        let mut pull = open_pull(&pool, &local_state, &peer_state).await;
        pull.deliver_next().await;
        // A local create that reached SQL alone, as one under a page no
        // engine holds does.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, page_id, position, space_id) \
             SELECT ?1, 'content', 'written since', id, id, 9, space_id FROM blocks WHERE id = ?2",
        )
        .bind(written)
        .bind(page)
        .execute(&pool)
        .await
        .expect("write under the page awaiting its purge");

        pull.deliver_rest().await;

        let kept_page: String = sqlx::query_scalar(
            "SELECT parent_id FROM blocks WHERE id = ? AND deleted_at IS NOT NULL",
        )
        .bind(written)
        .fetch_one(&pool)
        .await
        .expect("the written block is in the Trash under its kept page");
        let mut kept = vec![written, kept_page.as_str()];
        kept.sort_unstable();
        let rebuilds = pull.host.inbound_rebuilds();
        let last = rebuilds.last().expect("the sweep fans out");
        let mut changed: Vec<&str> = last
            .changed_blocks
            .iter()
            .map(agaric_core::ulid::BlockId::as_str)
            .collect();
        changed.sort_unstable();
        let mut purged: Vec<&str> = last
            .purged_blocks
            .iter()
            .map(agaric_core::ulid::BlockId::as_str)
            .collect();
        purged.sort_unstable();
        assert_eq!(
            (pull.complete().1, changed, purged),
            (Some(5), kept, vec![page, steps[0], steps[1]]),
            "three blocks purged, and the written block and its kept page changed"
        );
    }

    /// Pulls from two peers run at the same time. The one that ends
    /// first must not purge what the other deferred and is about to claim,
    /// and the one that ends last purges whatever nobody claimed.
    ///
    /// Peer one moves `moved` from space 0 to space 1 and purges `gone`.
    /// Local pulls peer one's space 0 doc, the old doc of the move, and is
    /// still importing when a pull from peer two, which knows of neither,
    /// completes.
    #[tokio::test]
    async fn a_pull_ending_while_another_still_imports_leaves_its_deferred_purges_5712() {
        use agaric_engine::loro::doc_key::DocKey;
        use agaric_engine::loro::shared::LoroState;

        let (moved, moved_kid) = ("01HZ0000000000000000MOVED5", "01HZ000000000000MOVEDKID57");
        let (gone, gone_kid) = ("01HZ00000000000000000GONE5", "01HZ0000000000000GONEKID57");
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let local_state = Arc::new(LoroState::new());
        let (peer_one, peer_two) = (LoroState::new(), LoroState::new());
        seed_spaces(&local_state, "DEV_LOCAL");
        seed_spaces(&peer_one, "DEV_PEER");
        seed_spaces(&peer_two, "DEV_PEER2");
        let (space0, space1) = (
            DocKey::from_stored(TWO_SPACES[0]),
            DocKey::from_stored(TWO_SPACES[1]),
        );
        {
            let mut guard = peer_one
                .registry
                .for_doc(&space0, "DEV_PEER")
                .expect("peer engine");
            for (id, block_type, content, parent) in [
                (moved, "page", "Plan", None),
                (moved_kid, "content", "step", Some(moved)),
                (gone, "page", "Old", None),
                (gone_kid, "content", "dust", Some(gone)),
            ] {
                guard
                    .engine_mut()
                    .apply_create_block(id, block_type, content, parent, 0)
                    .expect("create");
            }
        }
        // Peer two has peer one's history so far, and nothing since.
        for space in [&space0, &space1] {
            let snapshot = peer_one
                .registry
                .for_doc(space, "DEV_PEER")
                .expect("peer one")
                .engine_mut()
                .export_snapshot()
                .expect("snapshot");
            peer_two
                .registry
                .for_doc(space, "DEV_PEER2")
                .expect("peer two")
                .engine_mut()
                .import(&snapshot)
                .expect("import");
        }
        pull_from(&pool, &local_state, &peer_one).await;
        for sql in [
            "INSERT INTO block_drafts (block_id, content, updated_at) VALUES ('01HZ000000000000MOVEDKID57', 'unsaved', 1)",
            "INSERT INTO page_opens (page_id, opened_ms) VALUES ('01HZ0000000000000000MOVED5', 7)",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .execute(&pool)
                .await
                .expect("seed a row only local has");
        }

        // Peer one moves `moved` to space 1 and purges `gone`.
        {
            let mut guard = peer_one
                .registry
                .for_doc(&space0, "DEV_PEER")
                .expect("peer engine");
            guard.engine_mut().apply_purge_block(moved).expect("prune");
            guard.engine_mut().apply_purge_block(gone).expect("purge");
        }
        {
            let mut guard = peer_one
                .registry
                .for_doc(&space1, "DEV_PEER")
                .expect("peer engine");
            let engine = guard.engine_mut();
            engine
                .apply_create_block(moved, "page", "Plan", None, 0)
                .expect("hydrate the page");
            engine
                .apply_create_block(moved_kid, "content", "step", Some(moved), 0)
                .expect("hydrate its block");
        }

        /// The four blocks' rows, the two device-local rows and the deferred ids.
        async fn local_rows(pool: &SqlitePool) -> (Vec<String>, i64, i64, Vec<String>) {
            let blocks = sqlx::query_scalar(
                "SELECT id FROM blocks WHERE id LIKE '01HZ%MOVED%' OR id LIKE '01HZ%GONE%' \
                 ORDER BY id",
            )
            .fetch_all(pool)
            .await
            .expect("read blocks");
            let drafts = sqlx::query_scalar("SELECT COUNT(*) FROM block_drafts")
                .fetch_one(pool)
                .await
                .expect("count drafts");
            let opens = sqlx::query_scalar("SELECT COUNT(*) FROM page_opens")
                .fetch_one(pool)
                .await
                .expect("count opens");
            let deferred =
                sqlx::query_scalar("SELECT block_id FROM sync_deferred_purges ORDER BY block_id")
                    .fetch_all(pool)
                    .await
                    .expect("read deferred");
            (blocks, drafts, opens, deferred)
        }
        let mut all_four: Vec<String> = [moved, moved_kid, gone, gone_kid]
            .iter()
            .map(|id| (*id).to_owned())
            .collect();
        all_four.sort_unstable();

        let mut pull_one = open_pull(&pool, &local_state, &peer_one).await;
        pull_one.deliver_next().await;
        assert_eq!(
            local_rows(&pool).await,
            (all_four.clone(), 1, 1, all_four.clone()),
            "the old doc's import defers the move and the purge, and deletes nothing"
        );

        let (_, changed_blocks) = pull_from(&pool, &local_state, &peer_two).await;
        assert_eq!(
            (changed_blocks, local_rows(&pool).await),
            (Some(0), (all_four.clone(), 1, 1, all_four.clone())),
            "a pull that ends while pull one still imports purges nothing"
        );

        pull_one.deliver_rest().await;
        let mut kept = vec![moved.to_owned(), moved_kid.to_owned()];
        kept.sort_unstable();
        assert_eq!(
            local_rows(&pool).await,
            (kept, 1, 1, Vec::new()),
            "the new doc claims the move; the last pull to end purges the rest, \
             and local keeps its own rows on the moved page"
        );
        let mut purged = vec![gone.to_owned(), gone_kid.to_owned()];
        purged.sort_unstable();
        assert_eq!(
            pull_one.host.inbound_rebuilds().last().map(|r| (
                r.changed_blocks.is_empty(),
                r.purged_blocks
                    .iter()
                    .map(|id| id.as_str().to_owned())
                    .collect::<Vec<_>>()
            )),
            Some((true, purged)),
            "pull one's last fan-out hands the host what it purged"
        );
    }
}
