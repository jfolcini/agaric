//! Sync scheduling infrastructure.
//!
//! Provides per-peer mutual exclusion, exponential backoff on failure,
//! debounced change notifications, and periodic resync tracking.
//! Consumed by the sync daemon.
//!
//! ## dual schedulers, no coordination
//!
//! This is the **authoritative** sync scheduler. It owns:
//! - per-peer mutexes (no concurrent syncs to the same peer),
//! - per-peer exponential backoff `2s → 4s → … → 60s` (see `MIN_BACKOFF`
//!   / `MAX_BACKOFF` below),
//! - jittered retry timing,
//! - silent rejection of redundant `startSync` IPC calls during a
//!   peer's backoff window.
//!
//! The frontend (`src/hooks/useSyncTrigger.ts`) runs its OWN exponential
//! backoff (`60s → 600s`) — a coarse "wake the scheduler" hint at a much
//! slower cadence. The two schedulers do not coordinate: when this scheduler
//! is mid-backoff, the frontend's `startSync()` call resolves with a quick
//! no-op, then the frontend's own backoff doubles. That dual-layer is a
//! deliberate split: this scheduler is best for *per-peer* retry sizing
//! (it knows which peer failed); the frontend trigger is best for *user-
//! observable* cadence (it doesn't matter which peer failed). Do not add
//! cross-layer coordination here without re-reading both files end-to-end
//! and updating this doc + the matching note in `useSyncTrigger.ts`.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use agaric_store::peer_refs::PeerRef;

use rand::RngExt;
use tokio::sync::{Mutex, watch};

use crate::mdns::DiscoveredPeer;
use crate::sync_events::{SyncErrorCode, SyncEventSink};
use crate::sync_files::RefusedOffers;

/// A factory that wraps a base sync-event sink with
/// a per-session progress channel.
///
/// The app builds this closure with a real `tauri::ipc::Channel` (see
/// `commands::sync_cmds::start_sync` + `sync_event_sinks::ChannelEventSink`),
/// and the sync layer only ever sees the opaque wrapper. This keeps the Tauri
/// IPC channel type — and thus the whole Tauri framework — out of `agaric-sync`
/// while preserving the "stash a per-peer progress channel that
/// `try_sync_with_peer` picks up" handoff. `FnOnce` because `take_channel`
/// consumes the entry (one session per registration).
pub type SessionSinkWrapper =
    Box<dyn FnOnce(Arc<dyn SyncEventSink>) -> Arc<dyn SyncEventSink> + Send>;

// ---------------------------------------------------------------------------
// Per-peer sync mutex
// ---------------------------------------------------------------------------

/// Guard returned by [`SyncScheduler::try_lock_peer`].  Releases the
/// per-peer mutex on drop.
pub struct PeerSyncGuard {
    _guard: tokio::sync::OwnedMutexGuard<()>,
    pub peer_id: String,
}

/// RAII guard returned by [`SyncScheduler::begin_session_activity`].
///
/// Marks a *committed* sync session (initiator: about to dial;
/// responder: identity verified and the per-peer lock held). While at least one guard is
/// alive, [`SyncScheduler::request_cancel`] will latch the shared cancel
/// flag; with none alive it is a no-op — so a cancel issued when nothing
/// is running can never latch the flag and poison future sessions.
///
/// Dropping the guard decrements the live-session count. The session's
/// own cancel-ownership guard (`CancelGuard` in the daemon) is declared
/// *before* this one, so on unwind the activity count drops first and the
/// guard clears the flag last, and only once the count reads zero —
/// `request_cancel`'s post-store re-check (see there) then closes the
/// set-after-teardown race.
pub struct SessionActivityGuard<'a> {
    scheduler: &'a SyncScheduler,
}

impl Drop for SessionActivityGuard<'_> {
    fn drop(&mut self) {
        self.scheduler
            .active_sessions
            .fetch_sub(1, Ordering::SeqCst);
    }
}

/// Manages per-peer sync locks, backoff state, and scheduling signals.
pub struct SyncScheduler {
    /// One mutex per peer — prevents concurrent syncs to the same device.
    peer_locks: std::sync::Mutex<HashMap<String, Arc<Mutex<()>>>>,

    /// Backoff state per peer.
    backoff: std::sync::Mutex<HashMap<String, BackoffState>>,

    /// Since when each paired peer has left every dial unanswered. Apart from
    /// `backoff`, which a press on Sync drops: a press ends no silence.
    silent_since: std::sync::Mutex<HashMap<String, tokio::time::Instant>>,

    /// Each peer's offers this device refused, under the peer's lock key.
    refused_offers: std::sync::Mutex<HashMap<String, Arc<RefusedOffers>>>,

    /// Per-peer progress-channel handoff. Stores an opaque
    /// [`SessionSinkWrapper`] (built app-side from a `tauri::ipc::Channel`) so
    /// the daemon can wrap the base event sink with the streaming channel
    /// without `agaric-sync` depending on Tauri.
    channels: std::sync::Mutex<HashMap<String, (tokio::time::Instant, SessionSinkWrapper)>>,

    /// Number of sync sessions currently *committed to run*
    /// (initiator sessions from the moment they commit to dialling;
    /// responder sessions past identity checks + peer lock). Incremented by
    /// [`Self::begin_session_activity`], decremented when the returned
    /// guard drops. Read by [`Self::request_cancel`] so a user cancel
    /// only ever latches the shared flag while a session exists to
    /// consume (and reset) it.
    active_sessions: AtomicUsize,

    /// Counts local changes signalled by [`Self::notify_change`].
    ///
    /// A count rather than a `Notify` permit because
    /// [`Self::wait_for_debounced_change`] is one arm of `daemon_loop`'s
    /// `select!` and is dropped whenever a sibling arm wins. A permit
    /// consumed by the dropped future is gone; a count is scheduler state
    /// the drop cannot reach.
    change_count: watch::Sender<u64>,

    /// The highest [`Self::change_count`] a debounce window has run to
    /// completion for. Changes above it are still owed a sync round.
    debounced_through: AtomicU64,

    /// When the debounce window closes. Scheduler state rather than a `sleep`,
    /// because a `sleep` owned by a dropped future starts over.
    quiet_at: std::sync::Mutex<tokio::time::Instant>,

    /// The [`Self::change_count`] of the latest [`Self::notify_change`]. While
    /// it is ahead of `debounced_through` a prompt round is owed, and a local
    /// edit must not push that round out to its own longer window.
    prompt_through: AtomicU64,

    /// Debounce window for a requested round: "Sync now", pairing, a pull-back.
    pub debounce_window: Duration,

    /// Debounce window for a round a local edit asks for.
    pub local_edit_debounce: Duration,

    /// Interval for periodic resync.
    pub resync_interval: Duration,

    /// How long an outbound dial may take before it is written off:
    /// [`crate::sync_constants::CONNECT_TIMEOUT`], except in tests that dial a peer
    /// nobody answers, where a UDP dial to nowhere always burns the whole budget.
    pub(crate) connect_timeout: Duration,

    /// This device's own dialable coordinates, published by the daemon the
    /// moment its QUIC endpoint is bound.
    ///
    /// The scheduler is the only thing `daemon_loop` and the pairing commands
    /// both already hold, which is the whole reason the slot is here rather
    /// than somewhere more obviously about endpoints: the alternative is
    /// handing `pairing::start_pairing_armed` an `iroh::Endpoint`, and the
    /// endpoint does not exist yet on the one flow that needs this — a
    /// first-ever pair starts with the daemon dormant.
    ///
    /// A `watch` rather than a `Mutex<Option<_>>` because the reader has to be
    /// able to *wait*: arming the pairing marker is what wakes the dormant
    /// daemon, so the QR's address is published a moment after the command
    /// that needs it starts running. See [`Self::await_local_endpoint`].
    local_endpoint: watch::Sender<Option<LocalEndpointAdvert>>,

    /// The peer a scanned pairing QR named, if one has been scanned this
    /// process.
    ///
    /// An alternative *discovery source*, not an alternative dial path: the
    /// daemon folds it into the same round `peers_for_change_round` composes
    /// from mDNS, and `try_sync_with_peer` cannot tell where the candidate came
    /// from. It sits on the scheduler for the same reason `local_endpoint`
    /// does — the scheduler is the one thing `confirm_pairing` and
    /// `daemon_loop` both already hold.
    scanned_peer: watch::Sender<Option<DiscoveredPeer>>,
}

/// Where a peer can dial this device, and who it will reach, as the pairing QR
/// advertises it.
///
/// The same three values the mDNS TXT record carries, for the same reason: a
/// joiner needs all three to open a session. `endpoint_id` and `addrs` are read
/// back from the bound endpoint, never derived independently — an advertised
/// key nobody is listening on, or a port nothing is bound to, costs the peer a
/// dial and tells it nothing (the reason `SyncService::endpoint_id`'s docs give
/// for the mDNS announce). `device_id` rides along because a dial is only half
/// of what the joiner needs: the session is keyed on the peer's device id, and
/// a QR-dialled peer has no announcement to read one from. Publishing all three
/// together is what keeps the QR from naming a device the daemon is not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalEndpointAdvert {
    /// This device's own id — the `peer_refs.peer_id` the joiner will bind.
    pub device_id: String,
    /// The `EndpointId` a peer dials, rendered as iroh renders it.
    pub endpoint_id: String,
    /// Every socket the endpoint is bound to. All of them, because iroh races
    /// candidate paths itself and a multi-homed host has no way to know which
    /// one the joiner shares a link with.
    pub addrs: Vec<std::net::SocketAddr>,
}

/// The eviction discriminator: is this peer one this vault has a
/// `peer_refs` row for?
///
/// # Why membership and NOT `endpoint_id.is_some()`
///
/// The obvious reading of "a peer this device has actually paired with" is the
/// iroh bind, and it is wrong on exactly the peers this policy exists to
/// protect:
///
/// * **Migrated pairs.** `migrations/0107_peer_refs_endpoint_id.sql` is
///   explicit — nullable, no `DEFAULT`, no backfill. Every pre-iroh pair has
///   `endpoint_id IS NULL` until its first *successful* iroh session, and TOFU
///   on that session is the path by which a migrated pair re-acquires a
///   binding. So a migrated pair that is currently FAILING is, by definition,
///   unbound *and* in the backoff map, indefinitely: the bind predicate would
///   evict it first.
/// * **Refused binds.** A refused bind leaves the `peer_refs` row present and
///   unbound (`server.rs`'s pinned-identity refusal, `peer_refs.rs`'s
///   bind guard).
///
/// Membership is also strictly cheaper: same site, same slice, one *fewer*
/// field access.
///
/// # The window where the two classes are indistinguishable
///
/// An unpaired device id can be dialled at all only while `pairing_pending`
/// (bounded by `PAIRING_TIMEOUT`), and in the normal first-ever-pair case the
/// genuine partner has no `peer_refs` row either — partner and flooder are
/// byte-for-byte the same under any predicate available here. Two things keep
/// that from sinking the policy: both pairing commands call
/// [`SyncScheduler::clear_backoff`], so the map is emptied at each pairing act
/// and a flood must re-fill every slot from scratch inside that window; and
/// losing a retry HINT during pairing is not a punishment — it lets the peer
/// retry immediately instead of after an accumulated wait, which is the
/// desired behaviour while a user is standing at a pairing dialog. Outside the
/// window — the eviction treadmill — the peer being booked is
/// a `peer_refs` member and the residents are unpaired announcers, and that is
/// where the policy pays.
///
/// A `bool` would fit in the same space; the named type exists because the one
/// call site that computes it also passes a `peer_still_serving` flag
/// ([`SyncScheduler::record_failure_and_take_report`]), and two adjacent bools
/// of opposite meaning is a call-site footgun the compiler cannot catch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerMembership {
    /// This device holds a `peer_refs` row for the peer — bound or not.
    Known,
    /// No `peer_refs` row: an mDNS announcer this device has never paired
    /// with, or a genuine partner still inside the pairing window (see the
    /// type docs).
    Unknown,
}

impl PeerMembership {
    /// Classify `peer_id` against the caller's already-loaded `peer_refs`
    /// rows.
    ///
    /// Positive classification: `Known` is returned only when a row is
    /// actually present. Every path that has not checked says
    /// [`PeerMembership::Unknown`] and is evicted first — the "noisier, never
    /// quieter" direction the cap is documented to prefer.
    #[must_use]
    pub fn of(peer_refs: &[PeerRef], peer_id: &str) -> Self {
        if peer_refs.iter().any(|p| p.peer_id == peer_id) {
            Self::Known
        } else {
            Self::Unknown
        }
    }

    /// Eviction rank helper: `false` sorts first, so unknown announcers are
    /// the first victims. See [`evict_for_new_peer`].
    const fn is_known(self) -> bool {
        matches!(self, Self::Known)
    }
}

#[derive(Debug, Clone)]
struct BackoffState {
    /// Was this peer a [`PeerMembership::Known`] device — one this
    /// vault holds a `peer_refs` row for — at the moment the most recent
    /// failure was booked for it?
    ///
    /// Stored rather than looked up because [`evict_for_new_peer`] has to rank
    /// the RESIDENTS, and it runs under a `std::sync::Mutex` with no pool and
    /// no async handle: a DB read there would be a blocking call inside a sync
    /// mutex on an async runtime. The caller already holds the rows
    /// (`record_initiator_failure` is handed a fresh `&[PeerRef]`), so the
    /// answer is computed there and rides in with the booking — the same shape
    /// as [`SyncScheduler::peers_due_for_resync`], which is also handed its
    /// `&[PeerRef]`.
    ///
    /// It is therefore the last computed answer, not a live one. Every booking
    /// refreshes it (see [`book_failure`]), so a device that pairs mid-streak
    /// stops being first in the eviction queue on its next failure rather than
    /// at the next restart.
    membership: PeerMembership,
    /// When the peer may next be retried.
    next_retry_at: Instant,
    /// The last failure was a history fork, which every retry meets
    /// again once the whole snapshot has crossed: the wait does not run out,
    /// and ends only with the entry, on a press on Sync
    /// ([`SyncScheduler::clear_peer_backoff`]), a pairing act
    /// ([`SyncScheduler::clear_backoff`]) or a restart. The device that forked
    /// comes back through a pairing, so nothing else has to end the wait.
    held: bool,
    /// Current backoff duration (doubles on each failure).
    backoff: Duration,
    /// Number of consecutive failures.
    consecutive_failures: u32,
    /// The user-facing failure texts already *reported* for this peer during
    /// the current streak, oldest first, capped at [`MAX_REMEMBERED_REPORTS`].
    /// A `Busy` refusal's text is remembered too, though the supervisor never
    /// shows it; it can only match a later `Busy`, also never shown.
    ///
    /// Lives here, next to the streak it belongs to, because "the user has
    /// already been told this" stops being true wherever the streak resets.
    /// It also does when the screen drops the failure mid-streak: a `PeerAway`
    /// failure and [`SyncScheduler::forget_reported_failures`] clear the texts
    /// and keep the backoff. Read and written by
    /// `session_supervisor::record_initiator_failure` via
    /// [`SyncScheduler::record_failure_and_take_report`].
    ///
    /// # Why a set and not a single slot
    ///
    /// With one slot holding the most recent reported text, suppression
    /// engages only on byte-equality with it. A peer failing
    /// `A, B, A, B, …` — a dial timeout one cycle, a mid-session error the
    /// next — would never match, so the repeat toast would come straight back
    /// at half the rate. Remembering the whole streak's reported texts closes
    /// that, and does it without widening what a *repeat* means: the key is
    /// still the exact text, so a cause the user has never been shown is
    /// still news.
    ///
    /// # Why the entries are keyed on more than the text
    ///
    /// A *gate* of `already_reported && still_serving`, with `still_serving`
    /// supplied per call and never stored, fails on a peer that has genuinely
    /// gone away: it stops streaming to us immediately, so within about two
    /// resync intervals `still_serving` goes false, suppression stops engaging
    /// entirely, and the same unchanged `Sync failed: …` toast fires every
    /// sixty seconds for as long as the app runs.
    ///
    /// The information "and now the peer is not talking to us in either
    /// direction" is real, so it is not discarded: it is folded into the key
    /// instead of the gate. A streak therefore reports each distinct text at
    /// most twice — once while the peer was still serving us, once after it
    /// went dark — and then stops. Everything after that lives on the peer row
    /// and the sync status dot, which are durable surfaces; a toast is
    /// transient, and transient has to mean *once*.
    reported_errors: Vec<ReportedFailure>,
}

/// One entry of a streak's report memory: what the user was told, and what was
/// true about the pair when they were told it.
///
/// Deriving `PartialEq` is what makes "have we already reported this?" a
/// lookup rather than a policy — the two fields together *are* the suppression
/// key, so a change to either is, by construction, news.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ReportedFailure {
    /// The exact user-facing text that was emitted.
    message: String,
    /// Whether the peer was still pulling from us when this was reported —
    /// `session_supervisor::peer_pulled_from_us_recently`'s answer at that
    /// moment.
    ///
    /// Part of the key because the same sentence means two different things
    /// on either side of it: "our pull keeps failing while the pair otherwise
    /// works" and "the pair has gone dark". The user is entitled to hear the
    /// second one even after hearing the first — once.
    peer_still_serving: bool,
}

/// What one call to [`SyncScheduler::record_failure_and_take_report`] decided.
///
/// The failure count rides along rather than being fetched afterwards so the
/// caller's log line describes the same instant the decision was taken — a
/// second `failure_count()` call would be a second acquisition, which is the
/// race this closes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FailureBooking {
    /// Should the caller emit the user-facing event for this failure?
    pub report: bool,
    /// The peer's consecutive-failure count *including* the failure just
    /// booked.
    pub consecutive_failures: u32,
}

/// Advance one peer's backoff ladder by a single failure, returning the entry.
///
/// Split out of [`SyncScheduler::record_failure`] so
/// [`SyncScheduler::record_failure_and_take_report`] can book the failure and
/// consult the report memory under **one** acquisition of the mutex, without
/// the two paths drifting into two different ladders.
///
/// This is the ONLY place a `backoff` entry is created, which is why the
/// [`MAX_BACKOFF_PEERS`] cap is enforced here.
///
/// `membership` is the caller's answer to "does this vault hold a `peer_refs`
/// row for `peer_id`?". It is stored on the entry — and REFRESHED on
/// every booking, so a device that pairs mid-streak stops being first in the
/// eviction queue on its next failure — because [`evict_for_new_peer`] ranks
/// the residents and cannot go to the DB itself. See [`PeerMembership`].
fn book_failure<'a>(
    backoff: &'a mut HashMap<String, BackoffState>,
    peer_id: &str,
    membership: PeerMembership,
) -> &'a mut BackoffState {
    evict_for_new_peer(backoff, peer_id);
    let state = backoff.entry(peer_id.to_string()).or_insert(BackoffState {
        membership,
        next_retry_at: Instant::now(),
        held: false,
        backoff: MIN_BACKOFF,
        consecutive_failures: 0,
        reported_errors: Vec::new(),
    });
    // Refresh rather than keep the seed value: the entry outlives the pairing
    // act that creates the row (the map is cleared on a pairing act, but the
    // responder bind path and a `peer_refs` insert from the OTHER side are not
    // pairing acts here), so the newest answer is the right one in both
    // directions.
    state.membership = membership;
    state.consecutive_failures += 1;
    // Doubling happens *before* we write `next_retry_at`, so the
    // first call doubles the `MIN_BACKOFF` seed `1s → 2s`. The sequence
    // an external observer sees is therefore 2, 4, 8, 16, 32, 60s — the
    // raw `1s` seed is never the value of a scheduled retry.
    let base = (state.backoff * 2).min(MAX_BACKOFF);
    // ±10 % jitter to spread out simultaneous retries across devices.
    let jitter = rand::rng().random_range(0.9..=1.1);
    let jittered_secs = (base.as_secs_f64() * jitter).max(MIN_BACKOFF.as_secs_f64());
    state.backoff = base; // store the deterministic base for the next doubling
    state.next_retry_at = Instant::now() + Duration::from_secs_f64(jittered_secs);
    state
}

/// Make room for a *new* `peer_id` in `backoff`, evicting the
/// least-defensible entry once the map is at [`MAX_BACKOFF_PEERS`].
///
/// The victim is chosen by `(membership.is_known(), next_retry_at)` ascending:
/// [`PeerMembership::Unknown`] entries go first, and only within one
/// membership class does the `next_retry_at` order below decide.
///
/// A no-op when `peer_id` already has an entry (booking another failure for a
/// peer already in the map cannot grow it) or when the map is below the cap —
/// so on a real LAN, where the peer count is single digits, this never runs.
///
/// # What the `next_retry_at` order does and does not say
///
/// [`book_failure`] rewrites `next_retry_at` to `now + backoff` on every
/// failure, so the earliest stamp is a *rough* proxy for the least recently
/// touched entry — and rough is all this claims. The stamp is the touch time
/// offset by a ladder value, so it separates peers on different rungs (one
/// still at `2s` sorts ahead of one at `60s` however they were touched), but
/// once entries have saturated at [`MAX_BACKOFF`] every offset is 60s ±10 % —
/// a ~12s spread that swamps the true touch-time spread of peers that failed
/// close together. Within one such saturated cohort the victim is effectively
/// **arbitrary**, not least-recently-touched.
///
/// The decision does not rest on picking the right victim: by the section
/// below, evicting *any* entry costs at most one premature retry, so a true
/// LRU order would buy nothing here and would cost a second `Instant` per
/// entry whose only reader is this function.
///
/// # Why evicting is safe
///
/// The entry is a *retry hint*, not a fact: dropping one lets that peer retry
/// immediately instead of after its accumulated wait, and clears the report
/// memory so its next failure text is reportable again. Both are the
/// pre-backoff behaviour — noisier, never quieter, and never wrong. That is
/// the same safe direction [`MAX_REMEMBERED_REPORTS`]'s overflow takes, and
/// the reason a cap is preferable to letting the map track a key set the local
/// network decides: entries are created from mDNS-announced device ids, and
/// only [`SyncScheduler::clear_peer_backoff`] / [`SyncScheduler::clear_backoff`]
/// remove them, so a peer that never succeeds is otherwise never evicted.
fn evict_for_new_peer(backoff: &mut HashMap<String, BackoffState>, peer_id: &str) {
    if backoff.len() < MAX_BACKOFF_PEERS || backoff.contains_key(peer_id) {
        return;
    }
    // Membership is the PRIMARY key and `next_retry_at` only breaks ties
    // within a class. `false < true`, so every `Unknown` announcer is exhausted
    // before the first `Known` peer is considered — which is what makes a flood
    // of unpaired ids unable to displace a real peer's hint, without changing
    // the cap or the ladder. With no known peers in the map the primary key is
    // constant and the order degenerates to plain `min(next_retry_at)`,
    // exactly as before, so the cap keeps functioning on a vault that has
    // never paired.
    let victim = backoff
        .iter()
        .min_by_key(|(_, state)| (state.membership.is_known(), state.next_retry_at))
        .map(|(id, state)| (id.clone(), state.membership));
    if let Some((victim, victim_membership)) = victim {
        tracing::debug!(
            evicted_peer = %victim,
            evicted_peer_membership = ?victim_membership,
            for_peer = %peer_id,
            cap = MAX_BACKOFF_PEERS,
            "sync scheduler: backoff map at cap; evicting the least-defensible \
             peer's retry hint — unpaired announcers before `peer_refs` \
             members, earliest retry within a class (#4231/#4385)"
        );
        backoff.remove(&victim);
    }
}

/// Push a reported failure onto a streak's report memory, evicting the oldest
/// entry once the set is full.
///
/// A no-op for an entry already present: re-pushing it would consume a slot and
/// evict a *different* cause the user has been told about, which is the one
/// direction of eviction that loses information rather than adding noise.
fn remember(state: &mut BackoffState, entry: ReportedFailure) {
    if state.reported_errors.contains(&entry) {
        return;
    }
    if state.reported_errors.len() >= MAX_REMEMBERED_REPORTS {
        state.reported_errors.remove(0);
    }
    state.reported_errors.push(entry);
}

/// Initial seed for the per-peer backoff state.
///
/// This is **not** the user-observed first-failure wait. The seed
/// is `1s`, but [`SyncScheduler::record_failure`] doubles the stored
/// backoff *before* it computes `next_retry_at`, so the first call after
/// a clean state advances `state.backoff` from `1s` to `2s`. The
/// observable wait sequence on consecutive failures is therefore:
///
/// ```text
/// failure #: 1 2 3 4 5 6+
/// backoff: 2s 4s 8s 16s 32s 60s (capped at MAX_BACKOFF)
/// ```
///
/// `1s` exists only as the internal seed that produces `2s` on the first
/// doubling — it is never itself written to `next_retry_at`. The floor on
/// the jittered wall-clock retry is also `MIN_BACKOFF` (1s), which keeps
/// the very first jittered retry from dipping below the seed under
/// adverse jitter.
pub(crate) const MIN_BACKOFF: Duration = Duration::from_secs(1);
/// How many distinct *reported* failure texts one peer's streak remembers.
///
/// A bound with a safe overflow — **not** a derivation. An earlier draft of
/// this comment claimed it was derived from the failure sites, and that claim
/// was retracted in review: `try_sync_with_peer` has **five** sites that reach
/// `session_supervisor::record_initiator_failure` (the pinned-identity
/// refusal, the connect timeout, the connect error, the stream-open error and
/// the session error), but only **four** distinct text builders serve them —
/// and two of those interpolate an iroh `Display`. So the number of distinct
/// texts one peer can produce is **unbounded**, and no denominator here yields
/// eight.
///
/// What makes eight safe is the overflow behaviour below, not the count. It
/// comfortably holds the fixed-text causes that can genuinely alternate, and
/// bounds the memory at eight short strings per peer *in backoff* (the map is
/// emptied by [`SyncScheduler::clear_peer_backoff`] and
/// [`SyncScheduler::clear_backoff`]). The number of *peers* is bounded
/// separately by `MAX_BACKOFF_PEERS` — this const alone bounds only
/// the per-entry payload, which is the gap that issue names.
///
/// If you are here because you added a sixth failure site: you do not need to
/// raise this. Read the overflow paragraph.
///
/// Overflow evicts the **oldest** remembered text, which makes that text
/// reportable again — the safe direction, and the same one a churning error
/// string already degrades to: reporting every cycle, never quieter than it.
pub const MAX_REMEMBERED_REPORTS: usize = 8;
/// Cap on the per-peer backoff. Once `state.backoff` reaches `60s` it
/// stays there — every further failure schedules another retry roughly
/// 60s out (±10% jitter).
pub(crate) const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// Cap on how many peers the backoff map retains at once.
///
/// The map's key set is not chosen by the user: entries are created from
/// mDNS-announced device ids, and are removed only by
/// [`SyncScheduler::clear_peer_backoff`] (that one peer) and
/// [`SyncScheduler::clear_backoff`] (all peers). A peer that fails *forever*
/// therefore never leaves, so on a busy LAN the map grows with the number of
/// announcers rather than with anything the local device did, and each entry can
/// hold up to [`MAX_REMEMBERED_REPORTS`] short strings.
///
/// 64 is a ceiling, not a working set: a household vault pairs single digits of
/// devices, so the cap is expected never to bind in production. See
/// [`evict_for_new_peer`] for why exceeding it costs at most one premature retry.
///
/// Membership is the primary eviction key: a `peer_refs` member is considered only
/// after every unpaired announcer in the map has been exhausted, so unknown ids can
/// never displace a real peer's hint. What remains is the pairing window, where a
/// genuine first-ever partner has no `peer_refs` row and is indistinguishable from
/// an unknown announcer; see [`PeerMembership`] for why that is benign (the map is
/// cleared at each pairing act, and retrying sooner is the desired behaviour while a
/// user is pairing).
///
/// An eviction costs a retry on the "noisier, never quieter" side that
/// [`evict_for_new_peer`] documents.
const MAX_BACKOFF_PEERS: usize = 64;
const DEFAULT_DEBOUNCE: Duration = Duration::from_millis(250);
/// Longer than the editor's idle commit, so the commits of someone typing keep
/// extending one window and a pause sends one round; short enough that the other
/// device shows the edit while the user is still looking.
const LOCAL_EDIT_DEBOUNCE: Duration = Duration::from_secs(2);
const DEFAULT_RESYNC: Duration = Duration::from_secs(60);

impl SyncScheduler {
    /// Create a new scheduler with `DEFAULT_DEBOUNCE` and `DEFAULT_RESYNC`.
    pub fn new() -> Self {
        Self {
            peer_locks: std::sync::Mutex::new(HashMap::new()),
            backoff: std::sync::Mutex::new(HashMap::new()),
            silent_since: std::sync::Mutex::new(HashMap::new()),
            refused_offers: std::sync::Mutex::new(HashMap::new()),
            channels: std::sync::Mutex::new(HashMap::new()),
            active_sessions: AtomicUsize::new(0),
            change_count: watch::Sender::new(0),
            debounced_through: AtomicU64::new(0),
            quiet_at: std::sync::Mutex::new(tokio::time::Instant::now()),
            prompt_through: AtomicU64::new(0),
            debounce_window: DEFAULT_DEBOUNCE,
            local_edit_debounce: LOCAL_EDIT_DEBOUNCE,
            resync_interval: DEFAULT_RESYNC,
            connect_timeout: crate::sync_constants::CONNECT_TIMEOUT,
            local_endpoint: watch::Sender::new(None),
            scanned_peer: watch::Sender::new(None),
        }
    }

    /// Create with custom intervals.
    pub fn with_intervals(debounce_window: Duration, resync_interval: Duration) -> Self {
        Self {
            debounce_window,
            resync_interval,
            ..Self::new()
        }
    }

    /// Shorten the dial budget, for tests whose peer never answers.
    #[cfg(test)]
    pub(crate) fn with_connect_timeout(self, connect_timeout: Duration) -> Self {
        Self {
            connect_timeout,
            ..self
        }
    }

    // -- Per-peer mutex -----------------------------------------------

    /// Try to acquire the sync lock for `peer_id` without blocking.
    /// Returns `None` if another sync is already in progress for this peer.
    pub fn try_lock_peer(&self, peer_id: &str) -> Option<PeerSyncGuard> {
        let mutex = {
            let mut locks = self
                .peer_locks
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            Arc::clone(
                locks
                    .entry(peer_id.to_string())
                    .or_insert_with(|| Arc::new(Mutex::new(()))),
            )
        };
        match mutex.try_lock_owned() {
            Ok(guard) => Some(PeerSyncGuard {
                _guard: guard,
                peer_id: peer_id.to_string(),
            }),
            Err(_) => None,
        }
    }

    /// The record of `peer_id`'s refused offers, kept until
    /// [`Self::forget_refused_offers`]. `peer_id` is the key [`Self::try_lock_peer`] takes, so
    /// both roles of a session reach the same record.
    pub fn refused_offers(&self, peer_id: &str) -> Arc<RefusedOffers> {
        Arc::clone(
            self.refused_offers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .entry(peer_id.to_string())
                .or_default(),
        )
    }

    /// Ask `peer_id` again for the files it was refused, which it may have
    /// repaired since. A press on Sync does. `peer_id` is as for
    /// [`Self::refused_offers`].
    pub fn forget_refused_offers(&self, peer_id: &str) {
        self.refused_offers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(peer_id);
    }

    /// Register a per-session sink wrapper for streaming progress to the
    /// frontend. The app supplies the [`SessionSinkWrapper`] (built from a
    /// `tauri::ipc::Channel`); see the type's docs for the inversion rationale.
    pub fn register_channel(&self, peer_id: &str, wrapper: SessionSinkWrapper) {
        self.channels
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(peer_id.to_string(), (tokio::time::Instant::now(), wrapper));
    }

    /// Take the registered sink wrapper for a peer, if any.
    pub fn take_channel(&self, peer_id: &str) -> Option<SessionSinkWrapper> {
        self.take_channel_waiting(peer_id, Duration::ZERO)
    }

    /// [`Self::take_channel`], but only one that has waited at least `wait`.
    pub(crate) fn take_channel_waiting(
        &self,
        peer_id: &str,
        wait: Duration,
    ) -> Option<SessionSinkWrapper> {
        let mut channels = self
            .channels
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if channels.get(peer_id)?.0.elapsed() < wait {
            return None;
        }
        channels.remove(peer_id).map(|(_, wrapper)| wrapper)
    }

    // -- Session activity + targeted cancel ---------------------------

    /// Mark a sync session as *live* for cancellation purposes.
    ///
    /// Called by the initiator once it commits to a session, before
    /// the dial (the same point at which it takes ownership of the
    /// shared cancel flag), and by the responder once
    /// identity checks pass and the per-peer lock is held. The returned
    /// guard decrements the count on drop.
    pub fn begin_session_activity(&self) -> SessionActivityGuard<'_> {
        self.active_sessions.fetch_add(1, Ordering::SeqCst);
        SessionActivityGuard { scheduler: self }
    }

    /// `true` while at least one sync session is committed/running.
    pub fn has_active_session(&self) -> bool {
        self.active_sessions.load(Ordering::SeqCst) > 0
    }

    /// Request cancellation of the currently-active sync session(s).
    ///
    /// A cancel with no session running would never be reset (the only
    /// resetter is the initiator-side `CancelGuard`, armed after an outbound
    /// connection establishes), so a stray cancel would poison every subsequent
    /// inbound session ("sync cancelled").
    ///
    /// This method targets live sessions only: the flag is stored **iff** a
    /// session is active (per [`Self::begin_session_activity`]); otherwise
    /// the call is a no-op and returns `false`. After storing, the activity
    /// count is re-checked — if the last session tore down concurrently
    /// (its flag-clearing guard may already have run), the store is undone
    /// so the flag cannot latch with no owner left to reset it.
    ///
    /// Returns `true` iff a cancellation was actually signalled.
    pub fn request_cancel(&self, cancel_flag: &AtomicBool) -> bool {
        if !self.has_active_session() {
            return false;
        }
        // `SeqCst` (not `Release`) is load-bearing: with a release store,
        // the re-check load below may execute while this store still sits
        // in the local store buffer (TSO store→load reordering; likewise
        // unordered in the C++ model, where a release store does not join
        // the SC total order). The re-check could then read a stale
        // non-zero count — skipping the un-latch — while the buffered
        // `true` becomes globally visible AFTER the last owner's guard
        // stored `false`, latching the flag with zero sessions left to
        // reset it. SeqCst orders the store before the re-check load, so:
        // * re-check sees 0 → our own SeqCst `false` below is final;
        //   * re-check sees ≥1 → that owner's activity decrement had not
        //     run at the re-check, so the last owner out, whose
        //     `CancelGuard` reads the count after its own decrement and then
        //     stores a SeqCst `false`, is ordered after our `true` in the
        //     flag's modification order.
        // Either way the flag cannot outlive its consumers.
        cancel_flag.store(true, Ordering::SeqCst);
        // Close the check→store race: if every session ended between the
        // check above and the store, the owners' reset guards may have
        // already run — un-latch so the flag never outlives its consumers.
        if !self.has_active_session() {
            cancel_flag.store(false, Ordering::SeqCst);
            return false;
        }
        true
    }

    /// Garbage-collect entries from `peer_locks` whose `Arc::strong_count`
    /// is exactly 1, meaning no `PeerSyncGuard` currently holds the lock.
    ///
    /// `peer_locks` grows monotonically in `try_lock_peer` — each new peer
    /// adds one entry, never removed. At realistic single-user single-digit
    /// paired-peer counts this is dust, but bounded growth is the right
    /// invariant for a long-lived background service.
    ///
    /// **Caller responsibility:** invoke this periodically (hourly is more
    /// than sufficient) from the sync daemon's tick loop, or before
    /// allocating a fresh peer lock if the HashMap has crossed a heuristic
    /// size. The scheduler itself does not spawn a background task — it
    /// stays a passive state machine per its existing convention. The
    /// production caller is the daemon resync tick in
    /// `crate::sync_daemon::session_supervisor`, which runs this on a coarse
    /// (~hourly) cadence (`RESYNC_TICKS_PER_GC`).
    ///
    /// Returns the number of entries removed (0 if everything is in use).
    pub fn gc_unused_peer_locks(&self) -> usize {
        let mut locks = self
            .peer_locks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = locks.len();
        locks.retain(|_, arc| Arc::strong_count(arc) > 1);
        before - locks.len()
    }

    /// Test-only accessor: number of entries currently in `peer_locks`.
    #[cfg(test)]
    pub(crate) fn peer_locks_len(&self) -> usize {
        self.peer_locks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
    }

    // -- Exponential backoff ------------------------------------------

    /// Check whether `peer_id` is allowed to retry now.
    pub fn may_retry(&self, peer_id: &str) -> bool {
        let backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match backoff.get(peer_id) {
            None => true,
            Some(state) => !state.held && Instant::now() >= state.next_retry_at,
        }
    }

    /// End `peer_id`'s backoff wait now, keeping its failure count and report
    /// memory: the state a daemon cycle is in once the wait has run out.
    #[cfg(test)]
    pub(crate) fn expire_backoff(&self, peer_id: &str) {
        if let Some(state) = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get_mut(peer_id)
        {
            state.next_retry_at = Instant::now();
        }
    }

    /// Record a sync failure for `peer_id`, advancing the backoff one step.
    ///
    /// The stored state and the wall-clock retry deadline are *two
    /// different views* of the backoff and they intentionally diverge:
    ///
    /// - **Internal `state.backoff` (deterministic).** Doubled on every
    ///   call and capped at `MAX_BACKOFF`: `1s → 2s → 4s → 8s → 16s →
    ///   32s → 60s → 60s …`. The leading `1s` is the `MIN_BACKOFF`
    ///   seed planted by the `or_insert`; it is overwritten by `2s`
    ///   *inside this very call*, so callers never observe `1s` after
    ///   `record_failure` returns. See on `MIN_BACKOFF` for the
    ///   user-visible sequence.
    /// - **Wall-clock `state.next_retry_at` (jittered).** Computed as
    ///   `now + state.backoff * jitter` where `jitter ∈ [0.9, 1.1]`,
    ///   floored at `MIN_BACKOFF`. The ±10 % spread prevents multiple
    ///   peers that fail in the same instant from all retrying together.
    ///
    /// Telemetry / logs that read `state.backoff` (e.g. `failure_count`
    /// adjacent to the stored duration) see the deterministic ladder —
    /// the actual retry instant floats by ±10 % around that value, so a
    /// peer with `state.backoff = 8s` may retry anywhere in
    /// `[now + 7.2s, now + 8.8s]`.
    ///
    /// # The membership-BLIND entry point
    ///
    /// This one books with [`PeerMembership::Unknown`], because it has not
    /// been given the `peer_refs` rows and must not claim a membership it did
    /// not check. The consequence: an entry
    /// booked here is the FIRST one `evict_for_new_peer` takes once the map
    /// is at `MAX_BACKOFF_PEERS`, so a real peer booked through this method
    /// gets exactly the eviction treadmill.
    ///
    /// That is deliberate and it is the safe direction — losing a retry hint
    /// costs one premature retry, "noisier, never quieter" (see
    /// `evict_for_new_peer`) — but it means production code with a peer it
    /// believes in must route through
    /// [`record_failure_and_take_report`](Self::record_failure_and_take_report)
    /// and pass [`PeerMembership::of`]. Its only callers are tests, which
    /// never reach the cap.
    pub fn record_failure(&self, peer_id: &str) {
        let mut backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        book_failure(&mut backoff, peer_id, PeerMembership::Unknown);
    }

    /// Book a failure for `peer_id` **and** decide whether `message` is worth
    /// telling the user, under a single acquisition of the backoff mutex.
    ///
    /// # Why this is one method and not three calls
    ///
    /// Separate `last_reported_failure(peer)` → `record_failure(peer)`
    /// → `set_last_reported_failure(peer, msg)` calls would be three
    /// acquisitions that read as one critical section and are not one: two
    /// tasks reaching it for the same peer could both observe "not yet
    /// reported" and both emit a *duplicate* toast. Collapsing it here removes
    /// the window, and does so **without** holding the
    /// lock across the event-sink call: the caller emits after this returns.
    ///
    /// # The inputs
    ///
    /// * `message` — the exact user-facing text the caller would emit. It is
    ///   the suppression key, so "repeat" means *this peer, this text, this
    ///   streak*; a failure whose cause changes mid-streak is never a repeat.
    /// * `peer_still_serving` — whether this peer is demonstrably still
    ///   pulling from *us* right now
    ///   (`session_supervisor::peer_pulled_from_us_recently`). This is half of
    ///   the **key**, not a policy flag: the same text
    ///   reported first while the pair was working and again once the peer
    ///   went dark is two different pieces of news, and the second one lands.
    ///   It cannot *disable* suppression, which would make an unchanged
    ///   failure against a departed peer toast once a minute forever.
    /// * `membership` — whether this vault holds a `peer_refs` row for the
    ///   peer. It has nothing to do with reporting: it rides in
    ///   because this is the one call that CREATES a backoff entry from a
    ///   caller that already has the rows, and `evict_for_new_peer` needs
    ///   the answer stored on the entry to rank it. See [`PeerMembership`] for
    ///   why the predicate is row-presence and not `endpoint_id.is_some()`.
    /// * `code` — the failure's code, if it has one. A history fork
    ///   holds the peer: [`may_retry`](Self::may_retry) refuses it until its
    ///   entry goes, because a retry meets the same fork after the whole
    ///   snapshot crosses again.
    ///
    /// # What it can and cannot suppress
    ///
    /// It can withhold a `(text, peer_still_serving)` pair equal to one of the
    /// last [`MAX_REMEMBERED_REPORTS`] pairs reported for this peer in this
    /// streak. It cannot withhold a first report, a text whose bytes differ by
    /// so much as a character, the first report after the pair goes dark (or
    /// comes back), anything after [`clear_peer_backoff`](Self::clear_peer_backoff),
    /// [`clear_backoff`](Self::clear_backoff),
    /// [`forget_reported_failures`](Self::forget_reported_failures) or a
    /// `PeerAway` failure, or an entry evicted by the cap.
    /// The backoff booking and the caller's tracing are unconditional either
    /// way.
    pub fn record_failure_and_take_report(
        &self,
        peer_id: &str,
        message: &str,
        peer_still_serving: bool,
        membership: PeerMembership,
        code: Option<SyncErrorCode>,
    ) -> FailureBooking {
        let mut backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let state = book_failure(&mut backoff, peer_id, membership);
        state.held |= matches!(
            code,
            Some(SyncErrorCode::OwnHistoryFork | SyncErrorCode::PeerHistoryFork)
        );
        let consecutive_failures = state.consecutive_failures;
        // The frontend shows the peer as away in place of its earlier failure,
        // so that failure is news again when it is back.
        if code == Some(SyncErrorCode::PeerAway) {
            state.reported_errors.clear();
        }
        let entry = ReportedFailure {
            message: message.to_string(),
            peer_still_serving,
        };
        if state.reported_errors.contains(&entry) {
            return FailureBooking {
                report: false,
                consecutive_failures,
            };
        }
        // Recorded whenever a report is granted, so the stored entries answer
        // "what has this user been shown about this peer?" — all but a `Busy`
        // refusal, which the supervisor withholds after booking it.
        remember(state, entry);
        FailureBooking {
            report: true,
            consecutive_failures,
        }
    }

    /// Forget what was reported in `peer_id`'s streak and keep its backoff: a
    /// user cancel and a `not_found` answer take the failure off the screen, so
    /// the next one is news.
    pub fn forget_reported_failures(&self, peer_id: &str) {
        if let Some(state) = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get_mut(peer_id)
        {
            state.reported_errors.clear();
        }
    }

    /// Remember `message` as already reported for `peer_id`, without booking a
    /// failure.
    ///
    /// The seam a test uses to place a peer *mid-streak* — the state a second
    /// cycle is in — which is otherwise unreachable without driving a real
    /// failure first (`src/sync_daemon/tests.rs`'s wiring test). Production
    /// never calls it: the report memory is written by
    /// [`record_failure_and_take_report`](Self::record_failure_and_take_report)
    /// when it grants a report.
    ///
    /// A no-op for a peer with no backoff entry, which is also why the wiring
    /// test books the failure first.
    ///
    /// Gated behind `test-util` for the same reason as
    /// `mdns::test_endpoint_id` and `transport::test_support::quic_pair`: a
    /// method that writes "the user has already been told this" *without* the
    /// user having been told is a hole in the mechanism, and the only thing
    /// keeping it out of production is a doc line unless the compiler keeps it
    /// out. The app crate re-declares `agaric-sync` with `test-util` in
    /// `[dev-dependencies]`, so its test target still sees it.
    #[cfg(any(test, feature = "test-util"))]
    #[doc(hidden)]
    pub fn remember_reported_failure(
        &self,
        peer_id: &str,
        message: &str,
        peer_still_serving: bool,
    ) {
        let mut backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = ReportedFailure {
            message: message.to_string(),
            peer_still_serving,
        };
        if let Some(state) = backoff.get_mut(peer_id) {
            remember(state, entry);
        }
    }

    /// Forget every peer's accumulated backoff.
    ///
    /// # Why a pairing act clears it, and why for *all* peers
    ///
    /// `confirm_pairing` (and `start_pairing`) ends with a single
    /// `notify_change()`, and that one wake is what Branch B turns into the dial
    /// that a first-ever pair depends on. If it lands inside an accumulated
    /// backoff window, [`may_retry`](Self::may_retry) skips it and nothing
    /// retries until the next scheduled round — the pairing symptom
    /// reached by a different route, and one that gets *more* likely the slower
    /// the user is, which is precisely the user already struggling with pairing.
    ///
    /// A user-initiated pairing act is new information: whatever the earlier
    /// failures were about, they were not about the marker that has just been
    /// written. Clearing makes the post-confirm dial deterministic instead of
    /// probabilistic.
    ///
    /// It clears *every* peer rather than one because during a first-ever pair
    /// there is no peer id to name — `peer_refs` is empty and the device this is
    /// about is whichever unpaired endpoint answers. The blast radius is one
    /// extra dial round for any peer that happened to be in backoff, bounded to
    /// the moment a user pressed a button in the pairing dialog.
    pub fn clear_backoff(&self) {
        self.backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    /// Forget every backoff a new network can end, which a
    /// [held](Self::record_failure_and_take_report) peer's is not: the daemon
    /// calls it when it binds its endpoint again, since what failed on
    /// the old network says nothing about the new one.
    pub fn clear_backoff_for_new_network(&self) {
        self.backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|_, state| state.held);
        self.silent_since
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    /// Note a dial `peer_id` left unanswered, and say how long it has answered
    /// none: zero for the first. `present` is whether anything else says that
    /// the peer is there. While nothing does it is away, and its silence counts
    /// again from its last dial before it came back.
    pub(crate) fn note_unanswered_dial(&self, peer_id: &str, present: bool) -> Duration {
        let mut silent_since = self
            .silent_since
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = tokio::time::Instant::now();
        let since = silent_since.entry(peer_id.to_string()).or_insert(now);
        if !present {
            *since = now;
        }
        now - *since
    }

    /// `peer_id` answered a dial.
    pub(crate) fn end_silence(&self, peer_id: &str) {
        self.silent_since
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(peer_id);
    }

    /// Put `peer_id` where it has left every dial unanswered for `silent_for`.
    #[cfg(test)]
    pub(crate) fn begin_silence(&self, peer_id: &str, silent_for: Duration) {
        self.silent_since
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(
                peer_id.to_string(),
                tokio::time::Instant::now() - silent_for,
            );
    }

    /// Forget `peer_id`'s backoff and what was reported in its streak. A
    /// successful sync calls this, and so does a press on Sync: the user
    /// asked, so the dial runs now and its failure is reported even when it
    /// repeats an earlier one. A timer or an edit that called it would
    /// dial an away peer forever.
    pub fn clear_peer_backoff(&self, peer_id: &str) {
        self.backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(peer_id);
    }

    /// Return the current consecutive failure count for a peer (0 if none).
    pub fn failure_count(&self, peer_id: &str) -> u32 {
        let backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        backoff.get(peer_id).map_or(0, |s| s.consecutive_failures)
    }

    /// How many distinct failure texts have been reported for `peer_id` in the
    /// current streak. `0` for a peer the scheduler has never seen fail.
    ///
    /// Exists so the bound in [`MAX_REMEMBERED_REPORTS`] is observable: a set
    /// that grew without limit would still suppress correctly and would leak.
    pub fn reported_failure_count(&self, peer_id: &str) -> usize {
        let backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        backoff.get(peer_id).map_or(0, |s| s.reported_errors.len())
    }

    /// Return `(peer_id, consecutive_failures)` pairs for every peer the
    /// scheduler has seen fail at least once. Returns an empty vector when
    /// no peers are in backoff. Used by the materializer status snapshot
    /// To surface sync health without coupling the scheduler
    /// struct into `Materializer`.
    pub fn failure_counts(&self) -> Vec<(String, u32)> {
        let backoff = self
            .backoff
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        backoff
            .iter()
            .filter(|(_, s)| s.consecutive_failures > 0)
            .map(|(id, s)| (id.clone(), s.consecutive_failures))
            .collect()
    }

    // -- Change-triggered debounce ------------------------------------

    /// Ask for a sync round now: "Sync now", the two pairing commands, and a
    /// responder that served a peer holding something it lacks.
    pub fn notify_change(&self) {
        // The window moves before the count, under one lock, so a waiter that
        // sees the count sees the window.
        let mut quiet_at = self
            .quiet_at
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *quiet_at = tokio::time::Instant::now() + self.debounce_window;
        self.change_count.send_modify(|count| {
            *count += 1;
            self.prompt_through.store(*count, Ordering::Release);
        });
    }

    /// Ask for a sync round because a local edit committed.
    ///
    /// The round waits out [`Self::local_edit_debounce`] of quiet, so a burst
    /// of commits is one round. A session is a pull, so this round delivers
    /// nothing by itself: it shows the peer our version vectors, and the peer
    /// pulls back (`SyncOrchestrator::peer_holds_news`).
    pub fn notify_local_edit(&self) {
        let mut quiet_at = self
            .quiet_at
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let prompt_round_owed = self.prompt_through.load(Ordering::Acquire)
            > self.debounced_through.load(Ordering::Acquire);
        if !prompt_round_owed {
            *quiet_at = tokio::time::Instant::now() + self.local_edit_debounce;
        }
        self.change_count.send_modify(|count| *count += 1);
    }

    /// Publish this device's dialable coordinates. Called by the daemon
    /// each time it binds its QUIC endpoint.
    pub fn publish_local_endpoint(&self, advert: LocalEndpointAdvert) {
        self.local_endpoint.send_replace(Some(advert));
    }

    /// This device's dialable coordinates as last published; `None` while the
    /// daemon has bound no endpoint.
    pub fn local_endpoint(&self) -> Option<LocalEndpointAdvert> {
        self.local_endpoint.borrow().clone()
    }

    /// This device's dialable coordinates, waiting up to `budget` for the
    /// daemon to publish them.
    ///
    /// Returns immediately when they are already known, which is every case
    /// except the one this budget exists for: on a first-ever pair the daemon
    /// is dormant and has bound no endpoint, and the caller's own act of
    /// arming the pairing marker is what wakes it. So the wait covers a
    /// dormant→active transition, which costs the bind and little else: the
    /// dormant waiter watches the raw counter and transitions on the wake
    /// itself, so no debounce window is spent inside `budget`.
    ///
    /// `None` on timeout is a legitimate answer, not an error: a device with
    /// no bound endpoint has no address to advertise, and the QR degrades to
    /// the passphrase-only shape that mDNS has always been enough for.
    pub async fn await_local_endpoint(&self, budget: Duration) -> Option<LocalEndpointAdvert> {
        let mut rx = self.local_endpoint.subscribe();
        if let Some(advert) = rx.borrow_and_update().clone() {
            return Some(advert);
        }
        // `self` owns the sender, so `changed()` cannot fail while this borrow
        // is alive; a timeout is the only way out other than a publish.
        let waited = tokio::time::timeout(budget, async {
            while rx.changed().await.is_ok() {
                if let Some(advert) = rx.borrow_and_update().clone() {
                    return Some(advert);
                }
            }
            None
        })
        .await;
        waited.ok().flatten()
    }

    /// Record the peer a pairing QR named, so the next change round dials it
    /// even if multicast never delivers an announcement.
    ///
    /// Overwrites: a second scan replaces the first, because the QR on screen
    /// is the one the user is pairing with.
    pub fn publish_scanned_peer(&self, peer: DiscoveredPeer) {
        self.scanned_peer.send_replace(Some(peer));
    }

    /// The peer a scanned pairing QR named, if any.
    ///
    /// Read once per change round rather than consumed, so a candidate stays
    /// available across the retries a pairing window allows. The
    /// `pairing_pending` gate in [`crate::sync_daemon::peers_for_change_round`]
    /// keeps it inert BETWEEN windows — but only between them, which is why
    /// [`Self::clear_scanned_peer`] exists: without it an abandoned scan would
    /// be re-dialled in every later window for the process lifetime, including
    /// one this device opens as host for a different peer.
    #[must_use]
    pub fn scanned_peer(&self) -> Option<DiscoveredPeer> {
        self.scanned_peer.borrow().clone()
    }

    /// Forget the scanned peer.
    ///
    /// Called when a pairing attempt is cancelled: the candidate belongs to that
    /// attempt, and the `pairing_pending` gate alone would let it ride into the
    /// next window.
    pub fn clear_scanned_peer(&self) {
        self.scanned_peer.send_replace(None);
    }

    /// How many changes have been signalled. The caller's high-water mark for
    /// [`Self::wait_for_change_after`].
    #[must_use]
    pub fn change_count(&self) -> u64 {
        *self.change_count.borrow()
    }

    /// Wait until the change counter moves past `seen`, and return where it
    /// got to — an undebounced wake that does **not** mark the change served.
    ///
    /// For the dormant waiter only. That waiter is not a sync round: it runs
    /// one `should_start_active` query and either starts the daemon or goes
    /// back to sleep, so coalescing buys it nothing and cost the pairing dialog
    /// a full [`Self::debounce_window`] before the QUIC endpoint was even
    /// bound. Leaving `debounced_through` alone is the other half: the wake
    /// that started the daemon is still owed to Branch B, the branch that turns
    /// a pairing act into a dial.
    ///
    /// Level-triggered on the counter rather than edge-triggered on the
    /// channel, because a wake must be *observed*, not consumed.
    /// The caller's `seen` is what makes it so: a change that lands between two
    /// calls is still ahead of `seen` when the next one starts, so it is not
    /// missed, and a change already counted does not re-fire and spin.
    pub async fn wait_for_change_after(&self, seen: u64) -> u64 {
        let mut changes = self.change_count.subscribe();
        let mut count = *changes.borrow_and_update();
        while count <= seen {
            // `self` owns the sender, so `changed()` cannot fail while this
            // borrow is alive.
            let _ = changes.changed().await;
            count = *changes.borrow_and_update();
        }
        count
    }

    /// Wait for a debounced change signal. Returns once the window of the
    /// latest [`Self::notify_change`] or [`Self::notify_local_edit`] closes.
    ///
    /// Cancelling this future — which `daemon_loop` does on every round a
    /// sibling `select!` arm wins, including Branch C's first resync tick at
    /// startup — never loses a change: the count it is waiting on outlives the
    /// future, so the next call picks the same change back up. Nor does
    /// it restart the window, which runs from the last `notify_change()` rather
    /// than from the call, so a sibling arm that keeps winning cannot hold the
    /// round off.
    pub async fn wait_for_debounced_change(&self) {
        // `self` owns the sender, so the receiver can never see it closed and
        // `changed()` cannot fail while this borrow is alive.
        let mut changes = self.change_count.subscribe();
        let mut count = *changes.borrow_and_update();

        while count <= self.debounced_through.load(Ordering::Acquire) {
            let _ = changes.changed().await;
            count = *changes.borrow_and_update();
        }

        // Keep waiting while changes keep arriving within the window.
        loop {
            let quiet_at = *self
                .quiet_at
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            tokio::select! {
                _ = changes.changed() => {
                    // Another change arrived, and may have moved `quiet_at`.
                    count = *changes.borrow_and_update();
                }
                () = tokio::time::sleep_until(quiet_at) => {
                    // Quiet period elapsed — debounce complete.
                    break;
                }
            }
        }

        self.debounced_through.store(count, Ordering::Release);
    }

    // -- Periodic resync -----------------------------------------------

    /// Given a slice of [`PeerRef`] rows, return the peer IDs that are
    /// overdue for a resync (`synced_at` is `None` or older than
    /// `resync_interval`).
    ///
    /// Borrows the rows directly, so up-to-date peers cost no per-tick clone; one
    /// `String` is allocated per overdue peer (the daemon needs an owned id).
    pub fn peers_due_for_resync(&self, peers: &[PeerRef]) -> Vec<String> {
        // `synced_at` is epoch-ms, so the staleness check is plain integer
        // subtraction against the current instant.
        let now_ms = agaric_store::db::now_ms();
        let interval_ms = i64::try_from(self.resync_interval.as_millis()).unwrap_or(i64::MAX);

        peers
            .iter()
            .filter(|p| {
                // Skip peers in backoff
                if !self.may_retry(&p.peer_id) {
                    return false;
                }
                match p.synced_at {
                    None => true,
                    Some(synced_ms) => now_ms - synced_ms > interval_ms,
                }
            })
            .map(|p| p.peer_id.clone())
            .collect()
    }
}

impl Default for SyncScheduler {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// `remember` enforces its own invariant. Re-pushing an entry that
    /// is already remembered must neither duplicate it nor evict the oldest
    /// distinct cause, in every build.
    #[test]
    fn remembering_a_duplicate_is_a_no_op_not_an_eviction_4638() {
        let mut state = BackoffState {
            membership: PeerMembership::Known,
            next_retry_at: Instant::now(),
            held: false,
            backoff: MIN_BACKOFF,
            consecutive_failures: 0,
            reported_errors: Vec::new(),
        };
        let entry = |i: usize| ReportedFailure {
            message: format!("cause {i}"),
            peer_still_serving: false,
        };
        for i in 0..MAX_REMEMBERED_REPORTS {
            remember(&mut state, entry(i));
        }

        remember(&mut state, entry(0));

        assert_eq!(
            state.reported_errors.len(),
            MAX_REMEMBERED_REPORTS,
            "a duplicate must not grow the memory"
        );
        assert_eq!(
            state.reported_errors[0],
            entry(0),
            "a duplicate must not evict the oldest distinct cause"
        );
        assert_eq!(
            state
                .reported_errors
                .iter()
                .filter(|e| **e == entry(0))
                .count(),
            1,
            "a duplicate must be remembered exactly once"
        );
    }

    #[test]
    fn try_lock_peer_succeeds_first_time() {
        let sched = SyncScheduler::new();
        let guard = sched.try_lock_peer("peer-a");
        assert!(guard.is_some());
        assert_eq!(guard.unwrap().peer_id, "peer-a");
    }

    #[test]
    fn try_lock_peer_fails_when_already_held() {
        let sched = SyncScheduler::new();
        let _held = sched.try_lock_peer("peer-a").unwrap();
        assert!(sched.try_lock_peer("peer-a").is_none());
    }

    #[test]
    fn try_lock_different_peers_independent() {
        let sched = SyncScheduler::new();
        let _a = sched.try_lock_peer("peer-a").unwrap();
        let b = sched.try_lock_peer("peer-b");
        assert!(b.is_some());
    }

    #[test]
    fn lock_released_on_drop() {
        let sched = SyncScheduler::new();
        {
            let _g = sched.try_lock_peer("peer-a").unwrap();
        }
        // Should be available again after drop
        assert!(sched.try_lock_peer("peer-a").is_some());
    }

    // -- gc_unused_peer_locks --------------------------------------

    #[test]
    fn gc_unused_peer_locks_removes_idle_entries() {
        let sched = SyncScheduler::new();
        // Acquire then immediately drop the guard so the HashMap holds the
        // sole strong reference to the Arc.
        {
            let _g = sched.try_lock_peer("p1").unwrap();
        }
        assert_eq!(
            sched.peer_locks_len(),
            1,
            "peer_locks should have 1 entry after try_lock_peer"
        );
        let removed = sched.gc_unused_peer_locks();
        assert_eq!(removed, 1, "GC should remove the idle entry");
        assert_eq!(
            sched.peer_locks_len(),
            0,
            "peer_locks should be empty after GC"
        );
    }

    #[test]
    fn gc_unused_peer_locks_keeps_held_entries() {
        let sched = SyncScheduler::new();
        let guard = sched.try_lock_peer("p1").unwrap();
        // The guard holds a clone of the Arc → strong_count == 2 → keep.
        let removed = sched.gc_unused_peer_locks();
        assert_eq!(
            removed, 0,
            "GC should not remove an entry with a live guard"
        );
        assert_eq!(sched.peer_locks_len(), 1, "entry must still be present");
        // Drop the guard and GC again — now it's idle.
        drop(guard);
        let removed = sched.gc_unused_peer_locks();
        assert_eq!(
            removed, 1,
            "GC should remove the entry once the guard is dropped"
        );
        assert_eq!(sched.peer_locks_len(), 0);
    }

    #[test]
    fn gc_unused_peer_locks_handles_empty_map() {
        let sched = SyncScheduler::new();
        let removed = sched.gc_unused_peer_locks();
        assert_eq!(removed, 0, "empty map GC should return 0");
        assert_eq!(sched.peer_locks_len(), 0);
    }

    #[test]
    fn backoff_starts_at_zero() {
        let sched = SyncScheduler::new();
        assert!(sched.may_retry("peer-a"));
        assert_eq!(sched.failure_count("peer-a"), 0);
    }

    #[test]
    fn record_failure_blocks_immediate_retry() {
        let sched = SyncScheduler::new();
        sched.record_failure("peer-a");
        assert!(!sched.may_retry("peer-a"));
        assert_eq!(sched.failure_count("peer-a"), 1);
    }

    #[test]
    fn clear_peer_backoff_resets_backoff() {
        let sched = SyncScheduler::new();
        sched.record_failure("peer-a");
        sched.record_failure("peer-a");
        assert_eq!(sched.failure_count("peer-a"), 2);
        sched.clear_peer_backoff("peer-a");
        assert!(sched.may_retry("peer-a"));
        assert_eq!(sched.failure_count("peer-a"), 0);
    }

    /// A `peer_refs` MEMBER's retry hint must survive a flood of
    /// unknown announcers — even from the exact position that made the
    /// treadmill self-sustaining under a pure `min(next_retry_at)`
    /// order.
    ///
    /// The stamp is pinned to `Instant::now()` rather than left to the ±10 %
    /// jitter: the member is booked first, so its `now + ~2s` and a flooder's
    /// `now + ~2s` overlap and "booked earlier" would not reliably mean "sorts
    /// earlier". Pinned, it is the STRICT minimum of the map for the whole
    /// flood — i.e. the first victim under a time-only key, every single time.
    ///
    /// Reverting `evict_for_new_peer`'s key to `state.next_retry_at` reddens
    /// this on the first eviction.
    #[test]
    fn a_peer_refs_member_survives_an_announcer_flood_at_the_bottom_rung_4385() {
        const REAL: &str = "real-peer";
        let sched = SyncScheduler::new();

        sched.record_failure_and_take_report(
            REAL,
            "Sync failed: sync ended in terminal state",
            true,
            PeerMembership::Known,
            None,
        );
        {
            let mut backoff = sched.backoff.lock().unwrap();
            backoff
                .get_mut(REAL)
                .expect("precondition: the member was just booked")
                .next_retry_at = Instant::now();
        }
        assert_eq!(
            sched.failure_count(REAL),
            1,
            "precondition: the member holds a one-failure streak"
        );

        for i in 0..MAX_BACKOFF_PEERS * 4 {
            sched.record_failure(&format!("announcer-{i:04}"));
        }

        // The flood must actually have BOUND — otherwise the survival below is
        // true for the wrong reason (nothing was ever evicted). Counted by
        // CLASS rather than by naming one victim: which announcer goes is
        // decided by the ±10 % jitter within the unknown class, so
        // `announcer-0000` specifically is not guaranteed to be the one, and
        // asserting on it would make this precondition flaky.
        {
            let backoff = sched.backoff.lock().unwrap();
            assert_eq!(
                backoff.len(),
                MAX_BACKOFF_PEERS,
                "the cap still binds — #4385 changes the victim, not the bound"
            );
            assert_eq!(
                backoff
                    .keys()
                    .filter(|k| k.starts_with("announcer-"))
                    .count(),
                MAX_BACKOFF_PEERS - 1,
                "precondition: {} announcers were booked into {} slots, so all \
                 but {} of them must have been evicted — otherwise this test \
                 proves nothing about eviction ORDER",
                MAX_BACKOFF_PEERS * 4,
                MAX_BACKOFF_PEERS,
                MAX_BACKOFF_PEERS - 1,
            );
        }

        assert_eq!(
            sched.failure_count(REAL),
            1,
            "#4385: an unpaired announcer flood must not be able to displace a \
             `peer_refs` member's retry hint, however early that member's \
             `next_retry_at` sorts"
        );
    }

    /// The complement, and the one a "never evict a member" policy fails:
    /// when every resident IS a member, the cap must still evict. Otherwise
    /// the bound quietly stops existing.
    ///
    /// Within one membership class the `next_retry_at` order still decides, so the
    /// pinned-minimum member is the victim.
    #[test]
    fn a_map_full_of_peer_refs_members_still_evicts_4385() {
        let sched = SyncScheduler::new();
        for i in 0..MAX_BACKOFF_PEERS {
            sched.record_failure_and_take_report(
                &format!("member-{i:04}"),
                "boom",
                true,
                PeerMembership::Known,
                None,
            );
        }
        assert_eq!(
            sched.backoff.lock().unwrap().len(),
            MAX_BACKOFF_PEERS,
            "precondition: the map is exactly at its cap, all members"
        );

        // Deterministic victim: push every other member an hour out and leave
        // one at the minimum.
        const DOOMED: &str = "member-0000";
        {
            let mut backoff = sched.backoff.lock().unwrap();
            let far = Instant::now() + Duration::from_secs(3600);
            for (id, state) in backoff.iter_mut() {
                if id != DOOMED {
                    state.next_retry_at = far;
                }
            }
        }

        sched.record_failure_and_take_report(
            "member-new",
            "boom",
            true,
            PeerMembership::Known,
            None,
        );

        let backoff = sched.backoff.lock().unwrap();
        assert_eq!(
            backoff.len(),
            MAX_BACKOFF_PEERS,
            "#4385 must not turn the cap into a soft limit: a map of members \
             still evicts one to make room"
        );
        assert!(
            !backoff.contains_key(DOOMED),
            "within one membership class the #4231 `min(next_retry_at)` order \
             still picks the victim"
        );
        assert!(
            backoff.contains_key("member-new"),
            "the peer whose failure triggered the eviction takes the freed slot"
        );
    }

    /// Membership is the PRIMARY key, not a tie-break.
    ///
    /// One unknown announcer sitting an hour out must be evicted ahead of 63
    /// members that are all overdue RIGHT NOW. Ordering the key the other way
    /// round — `(next_retry_at, is_known)` — reddens this, and that ordering
    /// is the plausible mistake: it looks like it "prefers unknowns" while
    /// actually never consulting membership at all except on an exact stamp
    /// tie.
    #[test]
    fn membership_outranks_the_retry_stamp_when_choosing_a_victim_4385() {
        const LATE_UNKNOWN: &str = "announcer-late";
        let sched = SyncScheduler::new();

        sched.record_failure(LATE_UNKNOWN);
        for i in 0..MAX_BACKOFF_PEERS - 1 {
            sched.record_failure_and_take_report(
                &format!("member-{i:04}"),
                "boom",
                true,
                PeerMembership::Known,
                None,
            );
        }
        {
            let mut backoff = sched.backoff.lock().unwrap();
            let now = Instant::now();
            let far = now + Duration::from_secs(3600);
            for (id, state) in backoff.iter_mut() {
                state.next_retry_at = if id == LATE_UNKNOWN { far } else { now };
            }
        }
        assert_eq!(
            sched.backoff.lock().unwrap().len(),
            MAX_BACKOFF_PEERS,
            "precondition: at the cap, 1 unknown + 63 members"
        );

        sched.record_failure("announcer-new");

        let backoff = sched.backoff.lock().unwrap();
        assert!(
            !backoff.contains_key(LATE_UNKNOWN),
            "#4385: the lone unpaired announcer goes first even though its \
             `next_retry_at` is the LATEST in the map"
        );
        assert_eq!(
            backoff
                .iter()
                .filter(|(_, s)| s.membership == PeerMembership::Known)
                .count(),
            MAX_BACKOFF_PEERS - 1,
            "no member may be evicted while an unknown announcer is resident"
        );
    }

    /// The discriminator is `peer_refs` ROW PRESENCE, not the iroh
    /// bind.
    ///
    /// `pr()` builds rows with `endpoint_id: None` — the migrated pre-iroh
    /// pair migration 0107 deliberately left unbacked-filled. That pair is a
    /// genuine paired device and, while it is failing, is precisely the peer
    /// holding a backoff entry; classifying it by `endpoint_id.is_some()`
    /// would put it first in the eviction queue, which is the case this
    /// assertion exists to keep out.
    #[test]
    fn membership_is_row_presence_not_the_iroh_bind_4385() {
        let refs = vec![pr("migrated-pair", None), pr("bound-pair", None)];

        assert_eq!(
            PeerMembership::of(&refs, "migrated-pair"),
            PeerMembership::Known,
            "#4385: a `peer_refs` row with `endpoint_id IS NULL` is a paired \
             device — every pre-iroh pair looks like this until its first \
             successful iroh session"
        );
        assert_eq!(
            PeerMembership::of(&refs, "some-lan-announcer"),
            PeerMembership::Unknown,
            "an id this vault holds no row for is an announcer, not a peer"
        );
        assert_eq!(
            PeerMembership::of(&[], "migrated-pair"),
            PeerMembership::Unknown,
            "with no rows at all — a never-paired vault — nothing is known"
        );
    }

    /// The backoff map's key set is influenced by whatever announces
    /// itself on the local network, and an entry leaves only via
    /// `clear_peer_backoff` (that peer) or `clear_backoff` (all peers) — so a peer
    /// that fails FOREVER is never evicted, and each stuck entry
    /// can hold up to `MAX_REMEMBERED_REPORTS` strings rather than one.
    ///
    /// Announce four times the cap in peers that never succeed and assert the
    /// map stops growing. RED before `evict_for_new_peer`: the map held every
    /// announcer.
    #[test]
    fn backoff_map_is_bounded_by_max_backoff_peers_4231() {
        let sched = SyncScheduler::new();

        for i in 0..MAX_BACKOFF_PEERS * 4 {
            sched.record_failure(&format!("announcer-{i:04}"));
        }
        assert_eq!(
            sched.backoff.lock().unwrap().len(),
            MAX_BACKOFF_PEERS,
            "#4231: four times the cap in never-succeeding peers must leave \
             exactly the cap behind, not one entry per announcer"
        );

        // A peer that is ALREADY resident cannot grow the map, however long
        // its streak runs — the cap is about the key set, not the ladder.
        let resident = sched
            .backoff
            .lock()
            .unwrap()
            .keys()
            .next()
            .expect("the map is at its cap, so it is non-empty")
            .clone();
        for _ in 0..50 {
            sched.record_failure(&resident);
        }
        assert_eq!(
            sched.backoff.lock().unwrap().len(),
            MAX_BACKOFF_PEERS,
            "booking further failures for a resident peer must not evict anyone"
        );
        assert!(
            sched.failure_count(&resident) >= 50,
            "the resident's own streak must have kept advancing"
        );

        // The victim is the LEAST-RECENTLY-TOUCHED entry, not an arbitrary
        // one. `next_retry_at` is the stamp that decides (see
        // `evict_for_new_peer`), so push every other resident's stamp far into
        // the future and leave `stale` as the minimum — deterministic, where
        // relying on the ±10 % jitter of a same-instant fill would not be.
        let stale = "announcer-stale";
        sched.record_failure(stale);
        {
            let mut backoff = sched.backoff.lock().unwrap();
            let far = Instant::now() + Duration::from_secs(3600);
            for (id, state) in backoff.iter_mut() {
                if id != stale {
                    state.next_retry_at = far;
                }
            }
        }
        sched.record_failure("announcer-fresh");

        let backoff = sched.backoff.lock().unwrap();
        assert_eq!(
            backoff.len(),
            MAX_BACKOFF_PEERS,
            "the map stays at the cap across an eviction"
        );
        assert!(
            !backoff.contains_key(stale),
            "#4231: the entry nothing has touched in an hour is the one that goes"
        );
        assert!(
            backoff.contains_key("announcer-fresh"),
            "the peer whose failure triggered the eviction must be the one that \
             took the freed slot"
        );
    }

    /// Pin the documented intent — the first `record_failure` call
    /// doubles the `MIN_BACKOFF` seed `1s → 2s`, so the user-observable
    /// first wait is `2s`, not `1s`. The doc-comments on `MIN_BACKOFF` and
    /// `record_failure` describe the `2,4,8,16,32,60` sequence; this test
    /// guards the very first step of that sequence so a future refactor
    /// that "fixes" the apparent off-by-one (e.g. inserting `MIN_BACKOFF`
    /// directly into `next_retry_at` on the first call) would have to
    /// also update the docs.
    #[test]
    fn min_backoff_seed_doubles_to_two_seconds_on_first_failure() {
        let sched = SyncScheduler::new();
        sched.record_failure("peer-a");
        let backoff = sched.backoff.lock().unwrap();
        let state = backoff.get("peer-a").unwrap();
        assert_eq!(
            state.backoff,
            Duration::from_secs(2),
            "first record_failure must double the 1s MIN_BACKOFF seed to 2s"
        );
        assert_eq!(state.consecutive_failures, 1);
    }

    #[test]
    fn backoff_doubles_on_consecutive_failures() {
        let sched = SyncScheduler::new();
        sched.record_failure("peer-a");
        sched.record_failure("peer-a");
        sched.record_failure("peer-a");
        assert_eq!(sched.failure_count("peer-a"), 3);
        // Seed 1s -> 2s -> 4s -> 8s after 3 failures (the 1s seed
        // is never observable; observers see the 2,4,8,... ladder).
        let backoff = sched.backoff.lock().unwrap();
        let state = backoff.get("peer-a").unwrap();
        assert_eq!(state.backoff, Duration::from_secs(8)); // 1*2=2, 2*2=4, 4*2=8
    }

    #[test]
    fn backoff_caps_at_max() {
        let sched = SyncScheduler::new();
        for _ in 0..20 {
            sched.record_failure("peer-a");
        }
        let backoff = sched.backoff.lock().unwrap();
        let state = backoff.get("peer-a").unwrap();
        assert!(state.backoff <= MAX_BACKOFF);
    }

    #[test]
    fn backoff_jitter_stays_within_ten_percent() {
        // Run many iterations to exercise the random jitter range.
        // For a base backoff of 10 s the jittered next_retry_at should
        // always fall within [9 s, 11 s] of `now`.
        let sched = SyncScheduler::new();
        for _ in 0..200 {
            sched.clear_peer_backoff("jitter-peer"); // reset each iteration

            // Drive the deterministic base to exactly 8 s (1→2→4→8)
            // so the *next* record_failure doubles it to 16 s.
            // We can instead just use a single failure: base goes 1→2.
            // Let's drive to a rounder number for clarity:
            //   fail 1: base = 2 s
            //   fail 2: base = 4 s
            //   fail 3: base = 8 s
            //   fail 4: base = 16 s
            for _ in 0..3 {
                sched.record_failure("jitter-peer");
            }
            // After 3 failures the deterministic base is 8 s.
            // The 4th failure will double to 16 s and apply jitter.
            let before = Instant::now();
            sched.record_failure("jitter-peer");
            let after = Instant::now();

            let state = sched.backoff.lock().unwrap();
            let s = state.get("jitter-peer").unwrap();
            let retry_at = s.next_retry_at;
            drop(state);

            // Expected base = 16 s, jitter ∈ [0.9, 1.1] → [14.4 s, 17.6 s]
            let lo = before + Duration::from_secs_f64(16.0 * 0.9 - 0.05);
            let hi = after + Duration::from_secs_f64(16.0 * 1.1 + 0.05);
            assert!(
                retry_at >= lo && retry_at <= hi,
                "jittered retry_at should be within ±10 %% of 16 s base"
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn debounce_fires_after_quiet_period() {
        let sched = Arc::new(SyncScheduler::with_intervals(
            Duration::from_millis(50),
            DEFAULT_RESYNC,
        ));
        let sched2 = Arc::clone(&sched);

        // Notify from a spawned task
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            sched2.notify_change();
        });

        // Should complete within debounce_window + some margin
        let result = tokio::time::timeout(
            Duration::from_millis(200),
            sched.wait_for_debounced_change(),
        )
        .await;
        assert!(result.is_ok());
    }

    /// A signalled change must survive a debounce that another
    /// `select!` branch cancels.
    ///
    /// `daemon_loop` waits on this future as one arm of a `select!`, and
    /// Branch C's resync interval fires its first tick the instant the loop
    /// starts. A `notify_change()` landing in that startup window opens a
    /// debounce window that Branch C then cancels. If the signal died with the
    /// dropped future (`Notify` stores one permit and the debounce consumes
    /// it up front), the wake would be swallowed, and `start_pairing_armed_inner`
    /// notifies on exactly that path: a pairing dialog that never dials.
    #[tokio::test(start_paused = true)]
    async fn debounced_change_survives_cancelled_window_4025() {
        let sched = SyncScheduler::with_intervals(Duration::from_millis(100), DEFAULT_RESYNC);

        sched.notify_change();

        // Stand in for Branch C's immediate first tick: a sibling branch wins
        // the `select!` while the debounce window is still open.
        tokio::select! {
            () = sched.wait_for_debounced_change() => {
                panic!("debounce completed before the sibling branch; the test proves nothing")
            }
            () = tokio::time::sleep(Duration::from_millis(10)) => {}
        }

        // Nothing consumed the change, so the next wait must still see it.
        tokio::time::timeout(Duration::from_secs(1), sched.wait_for_debounced_change())
            .await
            .expect("#4025: a change signalled before a cancelled debounce was swallowed");
    }

    /// The debounce window survives a sibling `select!` arm that keeps
    /// cancelling the wait: it still closes one window after the change.
    ///
    /// The sibling stands in for Branch A: `iroh-mdns-address-lookup` reports
    /// every republish of a known peer as a fresh discovery, so a window that
    /// restarted with each re-created future never closed and "Sync now"
    /// never dialled.
    #[tokio::test(start_paused = true)]
    async fn debounce_window_survives_a_sibling_arm_that_keeps_winning() {
        let window = Duration::from_secs(3);
        let sched = SyncScheduler::with_intervals(window, DEFAULT_RESYNC);
        let start = tokio::time::Instant::now();
        sched.notify_change();

        // Bounded well past the window, so a window that never closes fails
        // the assertion below instead of hanging.
        let mut fired_at = None;
        for _ in 0..10 {
            tokio::select! {
                () = sched.wait_for_debounced_change() => {
                    fired_at = Some(start.elapsed());
                    break;
                }
                () = tokio::time::sleep(Duration::from_millis(800)) => {}
            }
        }

        assert_eq!(
            fired_at,
            Some(window),
            "the debounce must close one window after the change, \
             even while a sibling arm keeps cancelling it"
        );
    }

    /// A change landing inside a live window pushes the round out to one
    /// window after that change.
    #[tokio::test(start_paused = true)]
    async fn a_change_inside_the_debounce_window_extends_it() {
        let window = Duration::from_secs(3);
        let second_change = Duration::from_secs(1);
        let sched = SyncScheduler::with_intervals(window, DEFAULT_RESYNC);
        let start = tokio::time::Instant::now();
        sched.notify_change();

        let wait = sched.wait_for_debounced_change();
        tokio::pin!(wait);
        tokio::select! {
            () = &mut wait => {
                panic!("the window closed before the second change; the test proves nothing")
            }
            () = tokio::time::sleep(second_change) => sched.notify_change(),
        }
        wait.await;

        assert_eq!(start.elapsed(), second_change + window);
    }

    /// "Sync now" waits on the default window before any session starts, so
    /// the round must open promptly; and since it calls `notify_change` once
    /// per paired peer a few ms apart, that burst must still be one round.
    #[tokio::test(start_paused = true)]
    async fn sync_now_opens_one_prompt_round_per_burst() {
        let prompt = Duration::from_millis(500);
        let sched = Arc::new(SyncScheduler::new());
        let rounds = Arc::new(std::sync::Mutex::new(Vec::new()));
        let waiter = {
            let (sched, rounds) = (Arc::clone(&sched), Arc::clone(&rounds));
            tokio::spawn(async move {
                loop {
                    let asked_at = tokio::time::Instant::now();
                    sched.wait_for_debounced_change().await;
                    rounds.lock().unwrap().push(asked_at.elapsed());
                }
            })
        };
        let rounds_so_far = || rounds.lock().unwrap().len();

        sched.notify_change();
        tokio::time::sleep(Duration::from_secs(10)).await;
        assert_eq!(rounds_so_far(), 1, "one change, one round");
        let first = rounds.lock().unwrap()[0];
        assert!(
            first <= prompt,
            "a single Sync opened its round after {first:?}"
        );

        for _ in 0..5 {
            sched.notify_change();
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
        assert_eq!(rounds_so_far(), 2, "a burst inside the window is one round");

        waiter.abort();
    }

    /// When each round opened, measured from the call, while `changes` runs.
    async fn round_times(
        sched: &Arc<SyncScheduler>,
        changes: impl Future<Output = ()>,
    ) -> Vec<Duration> {
        let start = tokio::time::Instant::now();
        let rounds = Arc::new(std::sync::Mutex::new(Vec::new()));
        let waiter = {
            let (sched, rounds) = (Arc::clone(sched), Arc::clone(&rounds));
            tokio::spawn(async move {
                loop {
                    sched.wait_for_debounced_change().await;
                    rounds.lock().unwrap().push(start.elapsed());
                }
            })
        };
        changes.await;
        tokio::time::sleep(Duration::from_secs(30)).await;
        waiter.abort();
        rounds.lock().unwrap().clone()
    }

    /// Commits that keep arriving inside the edit window are one round,
    /// opened one window after the last of them.
    #[tokio::test(start_paused = true)]
    async fn a_burst_of_local_edits_is_one_round_after_the_last_6551() {
        let sched = Arc::new(SyncScheduler::new());
        let between_commits = Duration::from_secs(1);

        let rounds = round_times(&sched, async {
            sched.notify_local_edit();
            tokio::time::sleep(between_commits).await;
            sched.notify_local_edit();
            tokio::time::sleep(between_commits).await;
            sched.notify_local_edit();
        })
        .await;

        assert_eq!(rounds, vec![between_commits * 2 + LOCAL_EDIT_DEBOUNCE]);
    }

    /// A round asked for now opens after its own short window whether
    /// the edit came before it or after it, and the next edit is back on the
    /// edit window.
    #[tokio::test(start_paused = true)]
    async fn a_local_edit_does_not_hold_back_a_round_asked_for_now_6551() {
        let gap = Duration::from_millis(100);

        let sched = Arc::new(SyncScheduler::new());
        let edit_then_press = round_times(&sched, async {
            sched.notify_local_edit();
            tokio::time::sleep(gap).await;
            sched.notify_change();
        })
        .await;
        assert_eq!(edit_then_press, vec![gap + DEFAULT_DEBOUNCE]);

        let sched = Arc::new(SyncScheduler::new());
        let later_edit = Duration::from_secs(5);
        let press_then_edit = round_times(&sched, async {
            sched.notify_change();
            tokio::time::sleep(gap).await;
            sched.notify_local_edit();
            tokio::time::sleep(later_edit).await;
            sched.notify_local_edit();
        })
        .await;
        assert_eq!(
            press_then_edit,
            vec![DEFAULT_DEBOUNCE, gap + later_edit + LOCAL_EDIT_DEBOUNCE]
        );
    }

    /// Test helper: build a `PeerRef` with only the two fields
    /// `peers_due_for_resync` reads (`peer_id`, `synced_at`); the rest
    /// default to None / 0. Keeps the resync tests as terse as the
    /// earlier tuple form they replaced.
    fn pr(peer_id: &str, synced_at: Option<i64>) -> PeerRef {
        PeerRef {
            peer_id: peer_id.to_string(),
            last_hash: None,
            last_sent_hash: None,
            synced_at,
            streamed_at: None,
            reset_count: 0,
            last_reset_at: None,
            cert_hash: None,
            device_name: None,
            remote_device_name: None,
            last_address: None,
            endpoint_id: None,
            unpaired_by_peer_at_ms: None,
        }
    }

    #[test]
    fn peers_due_for_resync_none_synced() {
        let sched = SyncScheduler::with_intervals(DEFAULT_DEBOUNCE, Duration::from_secs(60));
        let peers = vec![pr("peer-a", None), pr("peer-b", None)];
        let due = sched.peers_due_for_resync(&peers);
        assert_eq!(due.len(), 2);
    }

    /// `streamed_at` is bookkeeping, not scheduling input.
    ///
    /// A responder-only device now stamps `streamed_at` on every inbound
    /// session, and the tempting next step is to treat a fresh one as "not
    /// due". That is the starvation bug wearing a new column name: under
    /// sustained one-way activity the initiator refreshes our `streamed_at`
    /// every tick, so we would never find it overdue and would never pull its
    /// state. This peer streamed to us one millisecond ago and is still due.
    ///
    /// BOTH `synced_at` shapes are pinned, because the two plausible
    /// `streamed_at`-aware rewrites fail differently. A "MAX(synced_at,
    /// streamed_at) is the staleness basis" rewrite breaks on the
    /// never-pulled peer; a "keep `None => true`, but freshen an existing
    /// `synced_at` with `streamed_at`" rewrite only breaks on the
    /// stale-`synced_at` peer, and would sail past a test that pinned the
    /// first case alone.
    #[test]
    fn peers_due_for_resync_ignores_streamed_at_4084() {
        let sched = SyncScheduler::with_intervals(DEFAULT_DEBOUNCE, Duration::from_secs(60));
        let just_now = agaric_store::db::now_ms();

        // (a) never pulled from this peer, streamed to it one ms ago.
        let mut never_pulled = pr("peer-a", None);
        never_pulled.streamed_at = Some(just_now);

        // (b) pulled from it long ago (well past the 60 s interval), streamed
        // to it one ms ago — the sustained one-way-activity shape.
        let mut stale_pull = pr("peer-b", Some(just_now - 3_600_000));
        stale_pull.streamed_at = Some(just_now);

        let due = sched.peers_due_for_resync(&[never_pulled, stale_pull]);
        assert_eq!(
            due,
            vec!["peer-a".to_string(), "peer-b".to_string()],
            "#4084/#610: a peer we just streamed to is still due for OUR pull, \
             whether or not we ever pulled from it — the scheduler reads \
             synced_at and only synced_at"
        );
    }

    #[test]
    fn peers_due_for_resync_recent_excluded() {
        let sched = SyncScheduler::with_intervals(DEFAULT_DEBOUNCE, Duration::from_secs(60));
        let recent = agaric_store::db::now_ms();
        let peers = vec![pr("peer-a", Some(recent)), pr("peer-b", None)];
        let due = sched.peers_due_for_resync(&peers);
        assert_eq!(due, vec!["peer-b".to_string()]);
    }

    #[test]
    fn peers_due_for_resync_old_included() {
        let sched = SyncScheduler::with_intervals(DEFAULT_DEBOUNCE, Duration::from_secs(60));
        let old = agaric_store::db::now_ms() - 120_000;
        let peers = vec![pr("peer-a", Some(old))];
        let due = sched.peers_due_for_resync(&peers);
        assert_eq!(due, vec!["peer-a".to_string()]);
    }

    #[test]
    fn peers_due_for_resync_skips_backed_off() {
        let sched = SyncScheduler::with_intervals(DEFAULT_DEBOUNCE, Duration::from_secs(60));
        sched.record_failure("peer-a");
        let peers = vec![pr("peer-a", None)];
        let due = sched.peers_due_for_resync(&peers);
        assert!(due.is_empty());
    }

    /// A held peer's wait does not run out, and a new network, which
    /// ends every other wait, leaves it: the fork is not the network's.
    #[test]
    fn a_held_peer_outwaits_its_backoff_and_a_new_network_7065() {
        let sched = SyncScheduler::new();
        sched.record_failure_and_take_report(
            "forked",
            "forked",
            true,
            PeerMembership::Known,
            Some(SyncErrorCode::OwnHistoryFork),
        );
        sched.record_failure("unreachable");

        sched.expire_backoff("forked");
        assert!(
            !sched.may_retry("forked"),
            "the backoff running out does not end the hold"
        );

        sched.clear_backoff_for_new_network();
        assert!(
            !sched.may_retry("forked"),
            "a new network does not end the hold"
        );
        assert_eq!(sched.failure_count("forked"), 1, "the entry is kept whole");
        assert!(
            sched.may_retry("unreachable"),
            "what failed on the old network is dialled on the new one"
        );
        assert_eq!(sched.failure_count("unreachable"), 0);
    }

    // ======================================================================
    // sync_scheduler edge cases
    // ======================================================================

    #[tokio::test(start_paused = true)]
    async fn debounce_rapid_notifications_collapse_to_one() {
        let window = Duration::from_millis(50);
        let gap = Duration::from_millis(2);
        let sched = Arc::new(SyncScheduler::with_intervals(
            window,
            Duration::from_secs(60),
        ));
        let s = sched.clone();
        let start = tokio::time::Instant::now();
        let handle = tokio::spawn(async move {
            s.wait_for_debounced_change().await;
            start.elapsed()
        });

        for _ in 0..15 {
            tokio::time::sleep(gap).await;
            sched.notify_change();
        }

        assert_eq!(
            handle.await.unwrap(),
            gap * 15 + window,
            "one window after the last change"
        );
    }

    #[test]
    fn peers_due_for_resync_empty_list() {
        let sched = SyncScheduler::new();
        let result = sched.peers_due_for_resync(&[]);
        assert!(
            result.is_empty(),
            "empty peer list should return empty result"
        );
    }

    #[test]
    fn peers_due_for_resync_epoch_zero_is_overdue() {
        // `synced_at` is epoch-ms, so there is no "unparseable" case; the
        // analogous edge is an ancient timestamp.
        // Epoch 0 (1970) is far older than any resync interval → overdue.
        let sched = SyncScheduler::with_intervals(Duration::from_secs(3), Duration::from_secs(60));
        let peers = vec![pr("PEER_OLD", Some(0))];
        let due = sched.peers_due_for_resync(&peers);
        assert_eq!(due, vec!["PEER_OLD"], "epoch-0 timestamp should be overdue");
    }

    #[test]
    fn peers_due_for_resync_future_timestamp() {
        let sched = SyncScheduler::with_intervals(Duration::from_secs(3), Duration::from_secs(60));
        let future = agaric_store::db::now_ms() + 3_600_000; // +1h
        let peers = vec![pr("PEER_FUTURE", Some(future))];
        let due = sched.peers_due_for_resync(&peers);
        assert!(
            due.is_empty(),
            "future timestamp should NOT be due for resync (now - future is negative)"
        );
    }

    #[test]
    fn peers_due_for_resync_all_backed_off_returns_empty() {
        let sched = SyncScheduler::with_intervals(Duration::from_secs(3), Duration::from_secs(60));
        // Put both peers in backoff
        sched.record_failure("P1");
        sched.record_failure("P2");
        let peers = vec![pr("P1", None), pr("P2", None)];
        let due = sched.peers_due_for_resync(&peers);
        assert!(
            due.is_empty(),
            "all peers in backoff should result in empty resync list"
        );
    }

    // ── Phase 1 — channel registration / handoff ───────────────────────
    //
    // The scheduler holds the per-peer `Channel<SyncProgressUpdate>` set up by
    // `start_sync` so the daemon's `try_sync_with_peer` can hand it off to the
    // orchestrator's event sink. These tests pin the in/out semantics so a
    // future change to the storage shape (e.g. supporting multiple concurrent
    // observers per peer, or moving to a tokio channel) is a deliberate
    // breaking decision.

    fn dummy_channel() -> SessionSinkWrapper {
        // the scheduler now stores an opaque `SessionSinkWrapper`
        // (built app-side from a `tauri::ipc::Channel`) rather than the Tauri
        // channel itself. The tests below only exercise register/take, so an
        // identity wrapper (returns the base sink unchanged) is enough.
        Box::new(|inner| inner)
    }

    #[test]
    fn register_then_take_channel_returns_some() {
        let sched = SyncScheduler::new();
        sched.register_channel("PEER1", dummy_channel());
        assert!(
            sched.take_channel("PEER1").is_some(),
            "registered channel must be retrievable"
        );
    }

    #[test]
    fn take_channel_consumes_the_entry() {
        // Take is a one-shot — the orchestrator owns the channel after
        // handoff, so a second take returns None.
        let sched = SyncScheduler::new();
        sched.register_channel("PEER1", dummy_channel());
        assert!(sched.take_channel("PEER1").is_some());
        assert!(
            sched.take_channel("PEER1").is_none(),
            "second take must be empty"
        );
    }

    /// The answer a round owes the presses before it must not take the channel of
    /// a press made while that answer was waiting.
    #[tokio::test(start_paused = true)]
    async fn take_channel_waiting_leaves_a_younger_channel() {
        let wait = Duration::from_secs(10);
        let sched = SyncScheduler::new();
        sched.register_channel("PEER1", dummy_channel());
        tokio::time::advance(wait - Duration::from_millis(1)).await;
        assert!(sched.take_channel_waiting("PEER1", wait).is_none());
        tokio::time::advance(Duration::from_millis(1)).await;
        assert!(sched.take_channel_waiting("PEER1", wait).is_some());
        assert!(sched.take_channel_waiting("PEER1", wait).is_none());
    }

    /// A peer's sessions share one record of the files it was refused, until a
    /// press on Sync forgets that peer's record and no other's.
    #[test]
    fn refused_offers_are_kept_per_peer_until_forgotten() {
        let sched = SyncScheduler::new();
        let pressed = sched.refused_offers("PEER1");
        let other = sched.refused_offers("PEER2");
        assert!(Arc::ptr_eq(&pressed, &sched.refused_offers("PEER1")));
        assert!(!Arc::ptr_eq(&pressed, &other));

        sched.forget_refused_offers("PEER1");

        assert!(!Arc::ptr_eq(&pressed, &sched.refused_offers("PEER1")));
        assert!(Arc::ptr_eq(&other, &sched.refused_offers("PEER2")));
    }

    #[test]
    fn take_channel_for_unknown_peer_returns_none() {
        let sched = SyncScheduler::new();
        assert!(sched.take_channel("PEER_UNKNOWN").is_none());
    }

    #[test]
    fn registering_replaces_prior_channel_for_same_peer() {
        // A second start_sync on the same peer (e.g. user clicks Sync Now
        // twice in quick succession) must not leak the first channel — the
        // newer one wins. Semantics chosen because two concurrent
        // try_lock_peer calls are mutually exclusive, so only one
        // registration is "live" at a time anyway.
        let sched = SyncScheduler::new();
        sched.register_channel("PEER1", dummy_channel());
        sched.register_channel("PEER1", dummy_channel());
        assert!(sched.take_channel("PEER1").is_some());
        assert!(sched.take_channel("PEER1").is_none());
    }

    /// Teardown-race stress: `request_cancel` racing the last owning
    /// session's teardown must never leave the flag latched once the system
    /// is quiescent (no live sessions).
    ///
    /// Reproduces the schedule the SeqCst orderings in `request_cancel` /
    /// the daemon's `CancelGuard` close: canceller checks the count (≥1),
    /// stores `true`; the session concurrently drops its activity guard
    /// (count → 0) then clears the flag on its owning-guard Drop; the
    /// canceller's re-check must either observe the drained count and
    /// un-latch, or the owner's `false` must be ordered after the
    /// canceller's `true`. With `Release` flag stores (store→load
    /// reordering past the re-check), the buffered `true` could land after
    /// the owner's `false` — latching an ownerless flag. This hammers the
    /// window from two threads and asserts the invariant at every
    /// quiescent point.
    #[test]
    fn request_cancel_racing_session_teardown_never_latches_ownerless_flag() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let sched = std::sync::Arc::new(SyncScheduler::new());
        let flag = std::sync::Arc::new(AtomicBool::new(false));
        let start = std::sync::Arc::new(std::sync::Barrier::new(2));

        const ROUNDS: usize = 20_000;

        // Session thread: begin activity, then immediately tear down in the
        // production drop order — activity guard first (count → 0), owning
        // cancel-clear second, gated on the count as `CancelGuard`'s is
        // (mirrors `SessionActivityGuard` being declared after `CancelGuard`,
        // so it drops first).
        let session = {
            let sched = sched.clone();
            let flag = flag.clone();
            let start = start.clone();
            std::thread::spawn(move || {
                start.wait();
                for _ in 0..ROUNDS {
                    let activity = sched.begin_session_activity();
                    drop(activity); // count → 0
                    if !sched.has_active_session() {
                        flag.store(false, Ordering::SeqCst); // owning guard's clear
                    }
                }
            })
        };

        // Canceller thread: fire cancels into the churn.
        let canceller = {
            let sched = sched.clone();
            let flag = flag.clone();
            let start = start.clone();
            std::thread::spawn(move || {
                start.wait();
                for _ in 0..ROUNDS {
                    sched.request_cancel(&flag);
                    std::hint::spin_loop();
                }
            })
        };

        session.join().unwrap();
        canceller.join().unwrap();

        // Quiescent: no live session may exist and the flag must not have
        // latched — there is no owner left to ever reset it.
        assert!(
            !sched.has_active_session(),
            "activity count must drain to zero"
        );
        assert!(
            !flag.load(Ordering::SeqCst),
            "#2537: a cancel racing the last session's teardown must never \
             leave the shared flag latched with no owner left to reset it"
        );
    }

    // ======================================================================
    // The repeat-report memory
    // ======================================================================

    /// The check ("has the user been told this?") and the record
    /// ("they have now") happen under **one** acquisition of the backoff mutex.
    ///
    /// Taking the mutex three times — read, book, write — would let two
    /// tasks reaching it for the same peer could both observe "not yet
    /// reported" and both emit. Under one acquisition exactly one caller in the
    /// whole race can be handed the report, whatever the interleaving.
    ///
    /// The count assertion is the other half: an implementation that made this
    /// atomic by *skipping* the booking on the losers would pass the first
    /// assertion and silently stop pacing the retry.
    #[test]
    fn the_check_and_record_of_a_report_is_one_critical_section_4202() {
        const THREADS: usize = 8;
        const ROUNDS: usize = 300;
        const MESSAGE: &str = "Connection failed: peer did not answer within 10s";

        // A fresh peer per round, so every round is a fresh check-and-record
        // race rather than one race at the start followed by 299 uncontended
        // repeats. Ids are precomputed: allocating inside the loop would put a
        // malloc between the barrier and the call and blunt the very
        // interleaving this test exists to catch.
        let peers: Arc<Vec<String>> =
            Arc::new((0..ROUNDS).map(|r| format!("peer-4202-{r}")).collect());
        let sched = Arc::new(SyncScheduler::new());
        let gate = Arc::new(std::sync::Barrier::new(THREADS));
        let workers: Vec<_> = (0..THREADS)
            .map(|_| {
                let sched = sched.clone();
                let gate = gate.clone();
                let peers = peers.clone();
                std::thread::spawn(move || {
                    let mut reports = 0usize;
                    for peer in peers.iter() {
                        gate.wait();
                        if sched
                            .record_failure_and_take_report(
                                peer,
                                MESSAGE,
                                true,
                                PeerMembership::Known,
                                None,
                            )
                            .report
                        {
                            reports += 1;
                        }
                    }
                    reports
                })
            })
            .collect();
        let reports: usize = workers.into_iter().map(|w| w.join().unwrap()).sum();

        assert_eq!(
            reports, ROUNDS,
            "#4202: {THREADS} threads race on each of {ROUNDS} peers with the SAME \
             failure text, and each peer must yield exactly one report — the check \
             and the record are one critical section, so no interleaving can let two \
             callers both see 'not yet reported'"
        );
        // `ROUNDS` (300) exceeds `MAX_BACKOFF_PEERS` (64), so by the end
        // the map holds only the most recent cap's worth of peers and the
        // earlier ones have been EVICTED, not mis-booked. The two mechanisms
        // are unrelated and this assertion is about the first: an "atomic"
        // check-and-record variant that dropped the losers' bookings would be a
        // hot loop, because the backoff is what paces the retry. Eviction is a
        // deliberate bound on the key set, deciding nothing about whether a
        // racing call was booked while its peer was resident.
        //
        // So the claim is scoped to residency rather than weakened: every peer
        // STILL in the map carries all `THREADS` bookings, and the map holds
        // exactly the cap — which also proves eviction happened rather than
        // bookings silently going missing.
        let resident: Vec<(String, u32)> = sched.failure_counts();
        assert_eq!(
            resident.len(),
            MAX_BACKOFF_PEERS,
            "#4231: {ROUNDS} distinct peers against a {MAX_BACKOFF_PEERS} cap must leave \
             exactly the cap resident — a different count means the bound is not holding, \
             not that a booking was lost"
        );
        assert!(
            resident
                .iter()
                .all(|(_, n)| *n == u32::try_from(THREADS).unwrap()),
            "…and every racing call against a RESIDENT peer is still booked as a failure: \
             the backoff is what paces the retry, and an 'atomic' variant that dropped the \
             losers' bookings would be a hot loop"
        );
    }

    /// The symmetric arm of the test above, and the guard on the direction that
    /// actually hurts: suppression must never swallow a cause the user has not
    /// been shown, however busy the peer's streak is.
    #[test]
    fn a_new_failure_text_is_always_reported_however_busy_the_streak_4202() {
        const PEER: &str = "peer-4202-new";
        let sched = SyncScheduler::new();

        assert!(
            sched
                .record_failure_and_take_report(PEER, "cause A", true, PeerMembership::Known, None)
                .report,
            "precondition: the first report of a streak always lands"
        );
        for _ in 0..20 {
            assert!(
                !sched
                    .record_failure_and_take_report(
                        PEER,
                        "cause A",
                        true,
                        PeerMembership::Known,
                        None
                    )
                    .report,
                "precondition: its repeats are suppressed"
            );
        }

        assert!(
            sched
                .record_failure_and_take_report(PEER, "cause B", true, PeerMembership::Known, None)
                .report,
            "a text the user has never been shown is news, no matter how long the \
             peer has been failing for another reason"
        );
    }

    /// At the scheduler layer: a peer alternating
    /// between two causes remembers **both**, so each is reported once instead
    /// of both being reported forever.
    ///
    /// A single slot holds only the most recent text, so `A` would never be
    /// in the slot when `A` came round again — the repeat toast at half the
    /// rate.
    #[test]
    fn alternating_failure_texts_are_each_remembered_4201() {
        const PEER: &str = "peer-4201-alt";
        let sched = SyncScheduler::new();
        let mut reported = Vec::new();

        for _ in 0..6 {
            for cause in ["cause A", "cause B"] {
                if sched
                    .record_failure_and_take_report(PEER, cause, true, PeerMembership::Known, None)
                    .report
                {
                    reported.push(cause);
                }
            }
        }

        assert_eq!(
            reported,
            vec!["cause A", "cause B"],
            "#4201: an A,B,A,B,… peer must be reported once per distinct cause, not \
             once per cycle — the memory is a set, not a single slot"
        );
        assert_eq!(sched.failure_count(PEER), 12, "every cycle is still booked");
        assert_eq!(
            sched.reported_failure_count(PEER),
            2,
            "…and only the two distinct texts are remembered"
        );
    }

    /// The memory is bounded, and overflowing it degrades toward **reporting**.
    ///
    /// A set that grew with every distinct text would suppress just as well and
    /// would leak — an error string carrying a varying detail is unbounded
    /// cardinality by construction. Evicting the oldest makes that text
    /// reportable again, i.e. reported every cycle for that one cause:
    /// noisier, never quieter.
    #[test]
    fn the_report_memory_is_bounded_and_evicts_the_oldest_4201() {
        const PEER: &str = "peer-4201-cap";
        let sched = SyncScheduler::new();
        let cause = |i: usize| format!("Sync failed: cause #{i}");

        for i in 0..MAX_REMEMBERED_REPORTS {
            assert!(
                sched
                    .record_failure_and_take_report(
                        PEER,
                        &cause(i),
                        true,
                        PeerMembership::Known,
                        None
                    )
                    .report,
                "precondition: each distinct cause is news the first time"
            );
        }
        assert_eq!(
            sched.reported_failure_count(PEER),
            MAX_REMEMBERED_REPORTS,
            "precondition: the set is now exactly full"
        );

        // One more distinct cause pushes the set over the cap.
        assert!(
            sched
                .record_failure_and_take_report(
                    PEER,
                    &cause(MAX_REMEMBERED_REPORTS),
                    true,
                    PeerMembership::Known,
                    None,
                )
                .report
        );
        assert_eq!(
            sched.reported_failure_count(PEER),
            MAX_REMEMBERED_REPORTS,
            "#4201: the memory must stay bounded at MAX_REMEMBERED_REPORTS \
             ({MAX_REMEMBERED_REPORTS}); an unbounded set leaks on any error text \
             that carries a varying detail"
        );

        assert!(
            sched
                .record_failure_and_take_report(PEER, &cause(0), true, PeerMembership::Known, None)
                .report,
            "the OLDEST remembered text is the one evicted, so it is reported again — \
             the safe direction (a duplicate toast), not a swallowed one"
        );
        assert!(
            !sched
                .record_failure_and_take_report(
                    PEER,
                    &cause(MAX_REMEMBERED_REPORTS),
                    true,
                    PeerMembership::Known,
                    None,
                )
                .report,
            "…while the newest text is still remembered and still suppressed, which is \
             what makes the eviction order observable rather than the whole set being \
             dropped"
        );
    }

    /// `peer_still_serving = false` — "this peer has gone dark in both
    /// directions" — is part of the suppression **key**, not a switch that
    /// turns suppression off.
    ///
    /// As a switch it would make a second forever-toast: a peer that has
    /// genuinely gone away stops streaming immediately, so `false` would be
    /// the permanent state of exactly the peer whose failure never changes,
    /// and `already_reported && still_serving` could never close. The
    /// user would get `Sync failed: sync ended in terminal state: …` once every
    /// resync interval for as long as the app ran.
    #[test]
    fn a_dark_peers_unchanged_failure_reports_once_not_every_cycle_4305() {
        const PEER: &str = "peer-4305-dark";
        let sched = SyncScheduler::new();

        assert!(
            sched
                .record_failure_and_take_report(PEER, "cause A", false, PeerMembership::Known, None)
                .report,
            "the first report of a failure always lands, dark or not"
        );
        for cycle in 0..5 {
            assert!(
                !sched
                    .record_failure_and_take_report(
                        PEER,
                        "cause A",
                        false,
                        PeerMembership::Known,
                        None
                    )
                    .report,
                "#4305: cycle {cycle} of an unchanged failure against an unchanged \
                 dark peer must be silent — the durable surfaces are the peer row \
                 and the status dot, not a toast once a minute"
            );
        }
        assert_eq!(
            sched.reported_failure_count(PEER),
            1,
            "…and the entry is remembered exactly once, not re-pushed per cycle — \
             re-pushing would consume the cap and evict a genuinely distinct cause"
        );
    }

    /// …and the fact a `still_serving` gate term would protect survives.
    ///
    /// "Our pull fails while the peer is otherwise serving us" and "the pair has
    /// stopped exchanging in both directions" are different statements about the
    /// user's devices, so the same text crossing that boundary is news exactly
    /// once more. Two reports per distinct text per streak is the bound; a
    /// `streamed_at` flapping across the freshness window cannot exceed it.
    #[test]
    fn the_pair_going_dark_is_news_once_more_and_then_never_again_4305() {
        const PEER: &str = "peer-4305-transition";
        let sched = SyncScheduler::new();
        let take = |serving: bool| {
            sched
                .record_failure_and_take_report(
                    PEER,
                    "cause A",
                    serving,
                    PeerMembership::Known,
                    None,
                )
                .report
        };

        assert!(take(true), "first report while the peer still serves us");
        assert!(!take(true), "…then silent while nothing has changed");
        assert!(
            take(false),
            "the pair going dark is a different fact and must surface"
        );
        assert!(!take(false), "…then silent again");
        // Flapping across the freshness window adds nothing: both values of the
        // flag are already remembered.
        for _ in 0..4 {
            assert!(!take(true), "a flap back to serving is not new information");
            assert!(!take(false), "nor is a flap back to dark");
        }
        assert_eq!(
            sched.reported_failure_count(PEER),
            2,
            "one text, two states, two remembered entries — and the cap is per \
             streak, so a flapping peer cannot grow the memory"
        );
    }

    /// The report memory rides on the backoff entry, so it resets exactly where
    /// "the user has already been told this" stops being true: a successful
    /// pull, a pairing act, and the peer read as away in place of the failure.
    #[test]
    fn the_report_memory_resets_with_the_streak_4201() {
        const PEER: &str = "peer-4201-reset";
        let sched = SyncScheduler::new();
        let take = |sched: &SyncScheduler| {
            sched
                .record_failure_and_take_report(PEER, "cause A", true, PeerMembership::Known, None)
                .report
        };

        assert!(take(&sched));
        assert!(!take(&sched));
        sched.clear_peer_backoff(PEER);
        assert_eq!(
            sched.reported_failure_count(PEER),
            0,
            "a successful pull drops the whole entry"
        );
        assert!(take(&sched), "…so the next failure is news again");
        assert!(!take(&sched));
        sched.clear_backoff();
        assert!(
            take(&sched),
            "#3547: a pairing act is new information about every peer"
        );
        assert!(!take(&sched));
        sched.record_failure_and_take_report(
            PEER,
            "away",
            false,
            PeerMembership::Known,
            Some(SyncErrorCode::PeerAway),
        );
        assert!(
            take(&sched),
            "the frontend showed the peer as away, so its failure is news when it is back"
        );
    }

    // -- The raw change wake, and the scanned-peer slot --------------

    /// An undebounced wake does NOT consume the change, and is not missed when
    /// it lands before the wait starts.
    ///
    /// Three claims, and each is a real failure the dormant waiter has had:
    ///
    /// 1. A change signalled *before* the wait begins still resolves it. An
    ///    edge-triggered `Receiver::changed()` sleeps through that one, which
    ///    is the defect this guards against.
    /// 2. The change is still owed to `wait_for_debounced_change`, i.e. to
    ///    Branch B — the branch that turns a pairing act into a dial. The
    ///    waiter's old `wait_for_debounced_change` consumed it, so the freshly
    ///    started `daemon_loop` parked waiting for a second change that a quiet
    ///    device need never produce.
    /// 3. Passing the returned high-water mark back does not re-fire, or a
    ///    dormant waiter that stays dormant would spin on one change forever.
    #[tokio::test(start_paused = true)]
    async fn an_undebounced_wake_is_not_missed_and_leaves_the_change_owed() {
        let sched =
            SyncScheduler::with_intervals(Duration::from_millis(10), Duration::from_secs(60));
        let seen = sched.change_count();

        // (1) The notify lands first; the wait must still see it.
        sched.notify_change();
        let now_at =
            tokio::time::timeout(Duration::from_secs(5), sched.wait_for_change_after(seen))
                .await
                .expect("a change signalled before the wait began must still resolve it");
        assert_eq!(now_at, seen + 1);

        // (3) …and does not re-fire once the caller has caught up.
        assert!(
            tokio::time::timeout(
                Duration::from_millis(500),
                sched.wait_for_change_after(now_at)
            )
            .await
            .is_err(),
            "a caught-up waiter must park, or the dormant loop spins on one change"
        );

        // (2) The change is still owed to Branch B.
        tokio::time::timeout(Duration::from_secs(5), sched.wait_for_debounced_change())
            .await
            .expect(
                "the wake the dormant waiter observed must still reach Branch B — \
                 consuming it there is what left a first-ever pair with nothing \
                 to dial",
            );
    }

    /// The scanned-host slot: what goes in comes out, and nothing is there
    /// until a scan puts it there.
    #[test]
    fn the_scanned_peer_slot_holds_what_confirm_pairing_publishes() {
        let sched = SyncScheduler::new();
        assert!(
            sched.scanned_peer().is_none(),
            "a device that has scanned nothing must offer the daemon nothing"
        );

        let peer = DiscoveredPeer {
            device_id: "b7f0d0f4-4d9a-4a1e-9f0b-2f6a1c3d4e5f".into(),
            endpoint_id: Some(crate::mdns::test_endpoint_id("QR_HOST_4037")),
            addresses: vec![std::net::IpAddr::from([192, 168, 1, 42])],
            port: 59553,
        };
        sched.publish_scanned_peer(peer.clone());
        assert_eq!(
            sched.scanned_peer(),
            Some(peer),
            "the daemon must read back exactly the host the QR named"
        );
    }

    // -- The local-endpoint slot -------------------------------------

    fn test_advert() -> LocalEndpointAdvert {
        LocalEndpointAdvert {
            device_id: "b7f0d0f4-4d9a-4a1e-9f0b-2f6a1c3d4e5f".into(),
            endpoint_id: crate::mdns::test_endpoint_id("QR_HOST_4037").to_string(),
            addrs: vec![
                "192.168.1.42:59553"
                    .parse()
                    .expect("a valid socket address"),
            ],
        }
    }

    /// The case the budget exists for: nothing is published when the wait
    /// starts, and the publish lands while it is in flight.
    ///
    /// This is the dormant→active shape. A slot that only answered values
    /// published *before* the read would leave a first-ever pair with no
    /// address, which is precisely the pair this pins.
    #[tokio::test]
    async fn await_local_endpoint_returns_a_value_published_while_it_waits() {
        let sched = Arc::new(SyncScheduler::new());
        let publisher = tokio::spawn({
            let sched = Arc::clone(&sched);
            async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                sched.publish_local_endpoint(test_advert());
            }
        });

        let got = sched.await_local_endpoint(Duration::from_secs(5)).await;

        publisher.await.expect("the publishing task does not panic");
        assert_eq!(
            got,
            Some(test_advert()),
            "a publish during the wait must resolve it"
        );
    }

    /// An already-published value resolves without waiting — every pair after
    /// the first, where the daemon has been active all along.
    #[tokio::test]
    async fn await_local_endpoint_returns_an_already_published_value_immediately() {
        let sched = SyncScheduler::new();
        sched.publish_local_endpoint(test_advert());

        // A zero budget cannot elapse into a successful wait, so passing here
        // means the value came from the initial borrow and not from a race.
        assert_eq!(
            sched.await_local_endpoint(Duration::ZERO).await,
            Some(test_advert()),
            "a value already in the slot must not cost a wait"
        );
    }

    /// the `pairing_pending` gate keeps a scanned candidate inert
    /// BETWEEN windows only. Without a clear, an abandoned scan is re-dialled in
    /// every later window for the process lifetime — including one this device
    /// opens as host for a different peer.
    #[tokio::test]
    async fn clear_scanned_peer_forgets_an_abandoned_scan() {
        let scheduler = SyncScheduler::new();
        scheduler.publish_scanned_peer(DiscoveredPeer {
            device_id: "b7f0d0f4-4d9a-4a1e-9f0b-2f6a1c3d4e5f".into(),
            endpoint_id: Some(crate::mdns::test_endpoint_id("QR_HOST_4037")),
            addresses: vec![std::net::IpAddr::from([192, 168, 1, 42])],
            port: 59553,
        });
        assert!(
            scheduler.scanned_peer().is_some(),
            "the publish must land, or this test proves nothing about the clear"
        );

        scheduler.clear_scanned_peer();

        assert!(
            scheduler.scanned_peer().is_none(),
            "a cancelled attempt's candidate must not survive into the next \
             pairing window"
        );
    }

    /// Nothing published inside the budget is `None`, not a hang.
    #[tokio::test]
    async fn await_local_endpoint_times_out_to_none() {
        let sched = SyncScheduler::new();
        assert_eq!(
            sched.await_local_endpoint(Duration::from_millis(30)).await,
            None,
            "a device with no bound endpoint must answer, not block the caller"
        );
    }

    /// A press on Sync drops the peer's backoff and leaves its silence, or each
    /// press would read a firewalled device as one that has left. Another network
    /// and a spell with no sign of the peer start it over.
    #[test]
    fn a_silence_outlives_a_press_and_not_a_new_network_or_an_absence_8281() {
        let silent = Duration::from_secs(180);
        let scheduler = SyncScheduler::new();
        let silent_peer = || {
            scheduler.record_failure("P");
            scheduler.begin_silence("P", silent);
        };

        silent_peer();
        scheduler.clear_peer_backoff("P");
        assert!(scheduler.note_unanswered_dial("P", true) >= silent);

        scheduler.clear_backoff_for_new_network();
        assert_eq!(scheduler.note_unanswered_dial("P", true), Duration::ZERO);

        silent_peer();
        assert_eq!(scheduler.note_unanswered_dial("P", false), Duration::ZERO);
        assert!(scheduler.note_unanswered_dial("P", true) < silent);
    }
}
