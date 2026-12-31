//! Driving a [`SyncOrchestrator`] to
//! completion over a QUIC bi-stream.
//!
//! # One loop for both roles
//!
//! `sync_daemon::server::handle_incoming_sync` (responder) and
//! `sync_daemon::session_supervisor::run_sync_session` (initiator) both drive the
//! orchestrator through this loop: `while !is_terminal { recv → handle_message →
//! send + drain }`. QUIC authenticates the peer in the handshake, so `EndpointId` is
//! known at accept time and the roles differ only in who speaks first.
//!
//! # The receive clock
//!
//! [`SessionLimits::recv`], [`RECV_TIMEOUT`], bounds each wait for a peer that owes a
//! message it has only to send. QUIC has no built-in equivalent:
//! `RecvStream::read_exact` on a peer that simply stops talking waits forever.
//!
//! One timeout wraps a whole frame, which `MAX_FRAME_SIZE` caps at 256 MB, so a
//! maximum-size frame needs roughly 1.5 MB/s sustained to survive. On a LAN the
//! margin is large; a slow Android WiFi link is where it would fail first.
//!
//! Two waits have no clock:
//!
//! * **A dispatch.** `handle_message` is this device's own work, the import of what
//!   came and the write of its rows among it, and a first sync of a large vault takes
//!   minutes of it. Cut there, the document has the import and the rows do not, and
//!   the retry does the same work to the same end.
//! * **The responder's wait for the device that pulls.** All that device still owes
//!   is its `SyncComplete`, after that same work. The wait ends with the frame, a
//!   cancel, or the connection: QUIC's keep-alive closes it under a peer that is gone.
//!
//! # What this module does NOT do
//!
//! [`run_session`] drives the FSM to a terminal state. It is not the whole session.
//! Two sub-flows run *after* the loop, on the same live connection, and neither is
//! driven by the protocol:
//!
//! * **Snapshot catch-up**, when the state is `ResetRequired`: `sync_daemon`'s
//!   `snapshot_transfer`.
//! * **File transfer**, after a successful session: `sync_files`.
//!
//! So `ResetRequired` is terminal for `is_terminal()` and simultaneously the point at
//! which the real work begins. A call site that runs the loop and then calls
//! [`finish_session`] closes the connection out from under both and loses them
//! silently. [`SessionEnd::needs_snapshot_catchup`] makes that ask-able.
//!
//! # Shutdown is a protocol step, not cleanup
//!
//! A side reaches its terminal state the moment it *queues* the final message, one
//! round trip before the peer has read it. Closing there discards the in-flight frame
//! (`Connection::close` lets the remote "drop any data it received but is as yet
//! undelivered to the application"), and the peer fails with "connection lost" having
//! done everything right.
//!
//! So the side that spoke last finishes its stream and waits for the peer's close,
//! which is the only available evidence the last frame landed.
//!
//! **The wait is keyed on who spoke last, not on [`Role`].** Role looks like the right
//! key and is not. The protocol says `SyncComplete` is "sent once by the puller … in
//! the normal flow that is the initiator; in the empty-registry short-circuit the
//! responder sends it directly because it had nothing to stream". So the terminal
//! sender is the *responder* only for two empty vaults, and the *initiator* for every
//! session that actually transfers anything. A role-keyed wait is correct for the
//! degenerate shape and drops the final frame in the normal one — which costs more
//! than a retry: the initiator's `SyncComplete` is what runs `persist_peer_loro_vvs`,
//! so losing it re-ships a full snapshot next session and books a clean sync as a
//! failure the scheduler backs off on.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use iroh::endpoint::{Connection, ConnectionError, RecvStream, SendStream};

use agaric_core::error::AppError;

use crate::sync_constants::CANCEL_POLL_INTERVAL;
use crate::sync_protocol::{SyncMessage, SyncOrchestrator, SyncState};
use crate::transport::session::{
    RECV_TIMEOUT, recv_first_reply, recv_sync_message, send_first_reply, send_sync_message,
};

/// Which end of a session this side drives, and — for the responder — the frame it has
/// already been handed.
///
/// # Why the responder's opening frame is a field and not a `recv`
///
/// Authorization does not fully precede the first receive. It does for a *paired* peer:
/// the QUIC handshake names the key, and the key resolves a `peer_refs` row. It does
/// **not** for a peer in the pairing window, because the pairing proof rides inside
/// `HeadExchange` — there is nothing to authorize against until that frame has arrived.
/// So the responder's order is `recv` → authorize → dispatch.
///
/// A driver that received *and dispatched* the opening frame collapses those three steps
/// into two, and the frame reaches `orch.handle_message` before anyone has checked the
/// proof. That is the bug class to prevent: a single unauthenticated frame reaching the
/// orchestrator, whose `ResetRequired` arm is terminal in any state and leads straight
/// to a full-vault Loro export.
///
/// Carrying the frame in the variant makes the hazard unrepresentable rather than
/// guarded. The driver cannot dispatch a frame it was not given, and the only way to
/// give it one is to have received it — which is the point at which a caller has the
/// frame in hand and can authorize it. No ordering comment can be forgotten, because
/// there is no ordering left to get wrong.
#[derive(Debug, Clone, PartialEq)]
pub enum Role {
    /// Opens the bi-stream and sends the opening `HeadExchange`.
    Initiator,
    /// Answers on a bi-stream the peer opened, starting from the frame the caller has
    /// already received **and authorized**. See the type's docs.
    Responder {
        /// The peer's first frame. [`run_session`] dispatches this before its first
        /// receive, so whatever authorization the caller owes has already run.
        opening: SyncMessage,
        /// Whether that authorization was the pairing passphrase proof, and not
        /// a key this device already holds: the first frame of the reply says
        /// so ([`send_first_reply`]).
        admitted_by_proof: bool,
    },
}

/// The clocks a session runs on.
///
/// A struct rather than two constants so tests can drive the bounds directly. A
/// timeout that only fires after 180 s is a timeout no test asserts, and an unasserted
/// bound is how the receive clock would go missing in the first place.
#[derive(Debug, Clone, Copy)]
pub struct SessionLimits {
    /// Longest wait for a message the peer has only to send, [`RECV_TIMEOUT`] by
    /// default. See the module docs.
    pub recv: Duration,
    /// Longest wait for the peer to close after we have finished sending.
    ///
    /// Deliberately *not* [`Self::recv`]: a peer that vanishes without closing
    /// would hold the session for that clock again.
    pub close_wait: Duration,
}

/// How long to wait for the peer's close: generous headroom for a slow or loaded
/// device, while still failing a genuinely stalled peer fast enough to keep the
/// responder pool flowing.
const CLOSE_WAIT: Duration = Duration::from_secs(10);

impl Default for SessionLimits {
    fn default() -> Self {
        Self {
            recv: RECV_TIMEOUT,
            close_wait: CLOSE_WAIT,
        }
    }
}

/// How a session ended, and who owes the shutdown wait.
#[derive(Debug, Clone)]
pub struct SessionEnd {
    /// The terminal state. May be `Failed` — "terminal" and "succeeded" are different
    /// questions, and conflating them is how a handshake test comes to accept a failure.
    pub state: SyncState,
    /// True when this side wrote the final frame, so the peer has not read it yet.
    ///
    /// See [`SessionEnd::succeeded`] before treating a returned `SessionEnd` as a win.
    ///
    /// This, not [`Role`], is what decides who waits at shutdown. Role looks like the
    /// right key and is not: the protocol says `SyncComplete` is "sent once by the
    /// puller … in the normal flow that is the initiator; in the empty-registry
    /// short-circuit the responder sends it directly because it had nothing to
    /// stream". Both sides are the terminal sender in some sessions, so a role-keyed
    /// wait is correct for one shape and drops the last frame in the other.
    pub spoke_last: bool,
}

impl SessionEnd {
    /// Whether the session actually succeeded.
    ///
    /// Exists because [`run_session`] returns `Ok(SessionEnd { state: Failed(..) })`.
    /// That is deliberate — a peer-reported failure is a completed session, not a
    /// transport error, and collapsing them loses the distinction `ResetRequired`
    /// depends on. But it means a call site written `run_session(..).await?`
    /// books a failed sync as a clean one, and the `?` will look right.
    ///
    /// Asking through a method rather than matching on `state` is what makes the
    /// caller confront that.
    #[must_use]
    pub fn succeeded(&self) -> bool {
        matches!(self.state, SyncState::Complete)
    }

    /// Whether the peer asked for a snapshot reset, which is **not** an ending.
    ///
    /// `is_terminal()` covers `ResetRequired`, so [`run_session`] returns on it — but
    /// this is where the work *starts*: both the initiator (`session_supervisor`) and
    /// the responder (`server`) run snapshot catch-up **on the live connection**, and
    /// the file-transfer phase follows. Neither is driven by the FSM.
    ///
    /// A caller that treats a returned `SessionEnd` as "the session is over" and calls
    /// [`finish_session`] will therefore close a connection that still owes two
    /// sub-flows, and lose both silently — the sync will simply never converge.
    #[must_use]
    pub fn needs_snapshot_catchup(&self) -> bool {
        matches!(self.state, SyncState::ResetRequired)
    }
}

/// How a session's stream was shut down.
///
/// Reported rather than raised: by the time we are waiting, every byte we owed has been
/// written and finished, and failing the whole sync because a peer was impolite would
/// turn a clean session into a spurious error the scheduler then backs off on.
///
/// That is a statement about what we *do*, not a claim that nothing was lost. Both
/// non-`Clean` variants leave the final frame's fate genuinely unknown —
/// [`Self::PeerDidNotClose`] force-closes when the wait expires, which discards that
/// frame if the peer was merely slow rather than gone. Only [`Self::Clean`] is evidence
/// of delivery; the other two are the *absence* of that evidence, which is not the same
/// as evidence the frame was lost — nor a reason to assume it landed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shutdown {
    /// The peer closed the connection *at the application layer*, so the final frame
    /// was certainly read.
    ///
    /// Only `ConnectionError::ApplicationClosed` earns this. It is the variant our own
    /// `conn.close(..)` produces, and the only one that means the peer chose to stop
    /// rather than stopped existing.
    Clean,
    /// The wait elapsed. Our data was sent and finished; the peer never closed.
    PeerDidNotClose,
    /// The connection ended without an application close — reset, idle timeout,
    /// transport error, or a stack-level abort.
    ///
    /// Distinguished from [`Self::Clean`] because folding these into it would report
    /// "the final frame was certainly read" about a peer whose reading we know nothing
    /// about.
    ///
    /// Note what this does *not* cover, since an earlier version of this doc got it
    /// wrong: a peer whose endpoint shuts down emits an **application** close, so that
    /// case maps to [`Self::Clean`] — correctly, since the peer's session loop had to
    /// return before its endpoint could be dropped. What lands here is the connection
    /// ending without either side saying so: stateless reset, idle timeout, transport
    /// error, version mismatch.
    PeerVanished,
}

/// `wait`'s output, or `None` once `cancel` is set, at once if it already is.
///
/// For waits on the peer, the dial and each receive, so a cancel does not sit out
/// their clocks. `wait` is dropped on a cancel, so it is never a dispatch
/// (local work, mid-apply), and never a read of a stream that is read again: a
/// dropped `recv_sync_message` loses the bytes it consumed.
pub(crate) async fn unless_cancelled<T>(
    cancel: Option<&AtomicBool>,
    wait: impl Future<Output = T>,
) -> Option<T> {
    let cancelled = async {
        let Some(cancel) = cancel else {
            return std::future::pending().await;
        };
        while !cancel.load(Ordering::Acquire) {
            tokio::time::sleep(CANCEL_POLL_INTERVAL).await;
        }
    };
    tokio::select! {
        biased;
        () = cancelled => None,
        done = wait => Some(done),
    }
}

/// Drive `orch` until it reaches a terminal state.
///
/// Returns the terminal [`SyncState`] — which may be `Failed`. A caller that needs
/// success must ask for it; "terminal" and "succeeded" are different questions and
/// conflating them is how a handshake test comes to accept a failure.
///
/// # Errors
/// If a frame fails to send or receive, a dispatch fails, the session is cancelled,
/// or a peer that owes a message goes quiet for longer than [`SessionLimits::recv`].
///
/// **Every one of those paths returns with the connection open and `send` unfinished.**
/// That is the caller's to clean up: [`finish_session`] runs only on the success path,
/// so a call site written `run_session(..).await?` leaks the connection to
/// QUIC's idle timeout on every failure — and failures are exactly when a responder
/// permit and per-peer lock are worth releasing promptly.
pub async fn run_session(
    role: Role,
    orch: &mut SyncOrchestrator,
    send: &mut SendStream,
    recv: &mut RecvStream,
    cancel: Option<&AtomicBool>,
    limits: SessionLimits,
) -> Result<SessionEnd, AppError> {
    let end = drive_to_terminal(role, orch, send, recv, cancel, limits).await;
    // Only a completed exchange names what it imported. One that failed, or
    // that fell back to a snapshot catch-up (whose own report covers what the
    // catch-up merges), has to say so here.
    if !orch.is_succeeded() {
        orch.report_imported_before_failing();
    }
    end
}

/// The peer's next frame, and how a first reply says its sender was admitted.
/// Within `clock`, where the peer has only to send it.
async fn next_frame(
    recv: &mut RecvStream,
    first_reply: bool,
    clock: Option<Duration>,
) -> Result<(SyncMessage, Option<bool>), AppError> {
    let frame = async {
        if first_reply {
            recv_first_reply(recv).await
        } else {
            recv_sync_message(recv).await.map(|msg| (msg, None))
        }
    };
    let Some(clock) = clock else {
        return frame.await;
    };
    tokio::time::timeout(clock, frame).await.map_err(|_| {
        AppError::InvalidOperation(format!(
            "[transport::driver] peer sent nothing for {}s",
            clock.as_secs()
        ))
    })?
}

async fn drive_to_terminal(
    role: Role,
    orch: &mut SyncOrchestrator,
    send: &mut SendStream,
    recv: &mut RecvStream,
    cancel: Option<&AtomicBool>,
    limits: SessionLimits,
) -> Result<SessionEnd, AppError> {
    let mut spoke_last = false;
    let mut awaits_first_reply = role == Role::Initiator;
    // What the responder waits for is the puller's own import and save.
    let recv_clock = (role == Role::Initiator).then_some(limits.recv);

    match role {
        Role::Initiator => {
            let opening = orch.start().await?;
            send_sync_message(send, &opening).await?;
            spoke_last = true;
        }
        Role::Responder {
            opening,
            admitted_by_proof,
        } => {
            // The caller received this frame and authorized it. Dispatching it here
            // rather than receiving it here is what makes an unauthorized opening frame
            // unable to reach `handle_message` at all — see [`Role`].
            let reply = orch.handle_message(opening).await?;
            let mut first = Some(admitted_by_proof);
            let answers = reply
                .into_iter()
                .chain(std::iter::from_fn(|| orch.next_message()));
            for answer in answers {
                match first.take() {
                    Some(by_proof) => send_first_reply(send, &answer, by_proof).await?,
                    None => send_sync_message(send, &answer).await?,
                }
                spoke_last = true;
            }
        }
    }

    while !orch.is_terminal() {
        // Every receive races the cancel: otherwise a cancel waits for the peer's next
        // frame, pinning the responder permit and the per-peer lock until it comes.
        // A cancelled session never reads this stream again, so the
        // receive it drops loses nothing.
        //
        // The daemon's own shared flag, not a wrapper around it: `sync_daemon` keys its
        // cancel-ownership proof on this exact `AtomicBool` and on `SeqCst`, and a
        // second representation bridged to it could fail as a cancel that silently
        // does not land.
        let first_reply = std::mem::take(&mut awaits_first_reply);
        let receive = next_frame(recv, first_reply, recv_clock);
        let Some(received) = unless_cancelled(cancel, receive).await else {
            return Err(AppError::InvalidOperation(
                "[transport::driver] session cancelled".to_owned(),
            ));
        };
        let (incoming, admitted_by_proof) = received?;
        // Before the frame is dispatched, so a reply this device declines is
        // one it has merged nothing of.
        if first_reply {
            orch.accept_admission(admitted_by_proof)?;
        }

        let reply = orch.handle_message(incoming).await?;
        spoke_last = false;

        if let Some(reply) = reply {
            send_sync_message(send, &reply).await?;
            spoke_last = true;
        }
        // The FSM queues follow-up batches rather than returning them, so a dispatch
        // that produced no direct reply may still owe the peer messages.
        while let Some(queued) = orch.next_message() {
            send_sync_message(send, &queued).await?;
            spoke_last = true;
        }
    }

    Ok(SessionEnd {
        state: orch.state.clone(),
        spoke_last,
    })
}

/// Decide what the end of a connection tells us about our final frame.
///
/// A free function so the distinction can be tested against constructed errors:
/// producing a genuine reset or idle timeout between two loopback endpoints is not
/// something a unit test can do deterministically, and an untested branch here is
/// exactly the one that would quietly report success.
fn classify_close(reason: &ConnectionError) -> Shutdown {
    match reason {
        // The peer chose to stop. This is what our own `conn.close(..)` produces, and
        // it only happens after the peer's session loop returned — i.e. after it read
        // what we sent.
        ConnectionError::ApplicationClosed(_) => Shutdown::Clean,
        // Everything else means the connection ended without the peer saying so:
        // killed process, idle timeout, stateless reset, protocol violation. The frame
        // may or may not have landed, and claiming otherwise is the bug.
        _ => Shutdown::PeerVanished,
    }
}

/// Close down this side's stream, waiting for the peer where that is what proves the
/// last frame landed. See the module docs for why this is protocol, not cleanup.
///
/// # Errors
/// If the stream cannot be finished. A peer that never closes is reported as
/// [`Shutdown::PeerDidNotClose`], not an error.
pub async fn finish_session(
    spoke_last: bool,
    send: &mut SendStream,
    conn: &Connection,
    limits: SessionLimits,
) -> Result<Shutdown, AppError> {
    // Every exit from here closes the connection, including the error path. Leaving it
    // open hands it to QUIC's idle timeout, which is exactly the pinning `close_wait`
    // exists to bound — and a caller holding a `Connection` clone would keep it alive
    // past the session that owned it.
    if let Err(e) = send.finish() {
        conn.close(0u32.into(), b"sync aborted");
        return Err(AppError::InvalidOperation(format!(
            "[transport::driver] finish send stream: {e}"
        )));
    }

    if spoke_last {
        // We are a round trip ahead of the peer's read. `Connection::close` lets the
        // remote "drop any data it received but is as yet undelivered to the
        // application", so closing here is what discards our own final frame. The
        // peer's close is the only available evidence it was consumed.
        match tokio::time::timeout(limits.close_wait, conn.closed()).await {
            Ok(reason) => {
                let outcome = classify_close(&reason);
                if outcome == Shutdown::PeerVanished {
                    tracing::debug!(
                        error = %reason,
                        "peer connection ended without an application close"
                    );
                }
                Ok(outcome)
            }
            Err(_) => {
                // The wait is over and the peer never closed. Close from this side so
                // the connection does not outlive the session waiting on an idle
                // timeout — the bound would otherwise only cap how long we *watch* it.
                conn.close(0u32.into(), b"peer did not close");
                Ok(Shutdown::PeerDidNotClose)
            }
        }
    } else {
        // The peer spoke last, so everything we are owed has been read. Closing is
        // what releases the peer from the wait above.
        conn.close(0u32.into(), b"sync complete");
        Ok(Shutdown::Clean)
    }
}

#[cfg(test)]
mod tests {
    //! # What these prove
    //!
    //! [`tests::one_driver_carries_a_whole_session_for_both_roles`] is the claim of the
    //! module: the same function drives both ends. It runs two real iroh endpoints and
    //! two real `SyncOrchestrator`s and asserts `is_succeeded` on both — never
    //! `is_terminal`, which `Failed` also satisfies.
    //!
    //! The bound tests exist because [`SessionLimits`] exists. A 180 s timeout that
    //! no test drives is indistinguishable from a missing one, and the receive bound is
    //! precisely the thing this port could have dropped without any symptom until a
    //! peer went quiet in production.

    use std::{
        net::{Ipv4Addr, SocketAddr, SocketAddrV4},
        sync::Arc,
        time::Duration,
    };

    use iroh::endpoint::Builder;
    use iroh_dns::dns::DnsResolver;
    use sqlx::SqlitePool;
    use tempfile::TempDir;

    use super::*;
    use crate::apply_host::ApplyHost;
    use crate::apply_host::test_support::RecordingApplyHost;
    use crate::sync_protocol::SyncMessage;
    use crate::transport::endpoint::{RecordingResolver, lan_only};
    // The canonical constant, not a copy of its value: a local copy would let a bump to
    // `service::SYNC_ALPN` leave every test here green.
    use crate::transport::service::SYNC_ALPN;

    /// Hang detector, not a performance bound.
    const TEST_TIMEOUT: Duration = Duration::from_secs(30);

    fn lan_builder() -> Builder {
        lan_only(
            SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0)),
            8,
            DnsResolver::custom(RecordingResolver::new()),
        )
        .expect("loopback /8 is a valid LAN bind")
    }

    async fn test_pool() -> (SqlitePool, TempDir) {
        agaric_store::test_support::test_pool().await
    }

    /// See `session::tests::orchestrator` for why `with_expected_remote_id` is
    /// modelling production rather than bypassing it: in production the daemon supplies
    /// it from the QUIC-authenticated `EndpointId`.
    fn orchestrator(
        pool: &SqlitePool,
        device_id: &str,
        peer_device_id: &str,
        host: &Arc<RecordingApplyHost>,
    ) -> SyncOrchestrator {
        let erased: Arc<dyn ApplyHost> = host.clone();
        SyncOrchestrator::new(pool.clone(), device_id.to_owned(), erased)
            .with_expected_remote_id(peer_device_id.to_owned())
    }

    /// The barrier: a responder driver dispatches the frame it was **given**, and never
    /// reads one for itself.
    ///
    /// # Why this is the test that matters
    ///
    /// The property is negative — "no code path lets an unauthorized opening frame reach
    /// `orch.handle_message`" — and negative properties are the ones that pass
    /// vacuously. Asserting that the happy path still works would not see the
    /// regression: a driver that received its own opening frame produces a *correct*
    /// session for a well-behaved peer. What it also produces is an unauthenticated
    /// dispatch, because the caller's authorization does not sit between the receive
    /// and the dispatch.
    ///
    /// So the fixture makes the two orders distinguishable. The peer sends exactly one
    /// frame, the caller consumes it (standing in for `server.rs`, which authorizes it
    /// there), and the driver is handed a *different* message. Then the peer goes quiet.
    ///
    /// * With the barrier, the driver dispatches what it was given, reaches a terminal
    ///   state, and never receives at all.
    /// * Without it, the driver receives — and there is nothing left on the wire, so it
    ///   sits until the hang detector ends the test.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_responder_dispatches_the_opening_it_was_given_and_never_recvs_one() {
        let (responder_pool, _responder_dir) = test_pool().await;
        let responder_host = Arc::new(RecordingApplyHost::new());

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("responder endpoint binds");
        let listener_addr = listener.addr();
        let connector = lan_builder().bind().await.expect("peer endpoint binds");

        let responder_task = tokio::spawn({
            let listener = listener.clone();
            let host = responder_host.clone();
            async move {
                let mut orch =
                    orchestrator(&responder_pool, "device-responder", "device-peer", &host);
                let conn = listener
                    .accept()
                    .await
                    .expect("an inbound connection")
                    .await
                    .expect("QUIC handshake completes");
                let (mut send, mut recv) = conn.accept_bi().await.expect("peer opens a bi-stream");

                // Stand-in for the responder's own recv + authorize. The frame is
                // consumed here and deliberately NOT the one handed to the driver, so
                // "dispatched the given frame" and "dispatched the wire's frame" have
                // different observable outcomes.
                let _authorized = recv_sync_message(&mut recv)
                    .await
                    .expect("the peer's one frame arrives");

                run_session(
                    Role::Responder {
                        opening: SyncMessage::ResetRequired {
                            reason: "handed in by the caller, not read off the wire".to_owned(),
                        },
                        admitted_by_proof: false,
                    },
                    &mut orch,
                    &mut send,
                    &mut recv,
                    None,
                    SessionLimits::default(),
                )
                .await
            }
        });

        let conn = connector
            .connect(listener_addr, SYNC_ALPN)
            .await
            .expect("the peer dials the responder");
        let (mut send, _recv) = conn.open_bi().await.expect("the peer opens a bi-stream");
        // One frame, then silence. A locally-opened QUIC stream is invisible to the peer
        // until something is written on it, so this write is also what makes the
        // responder's `accept_bi` resolve.
        send_sync_message(
            &mut send,
            &SyncMessage::Error {
                message: "the frame the driver must not dispatch".to_owned(),
            },
        )
        .await
        .expect("the peer's one frame is sent");

        let end = tokio::time::timeout(TEST_TIMEOUT, responder_task)
            .await
            .expect(
                "the driver went to the wire for an opening frame instead of dispatching \
                 the one it was handed, which is the barrier being gone",
            )
            .expect("the responder task does not panic")
            .expect("the driver reaches a terminal state from the frame it was handed");

        assert!(
            end.needs_snapshot_catchup(),
            "the terminal state must be the one the *given* opening produces \
             (ResetRequired), not whatever the wire's frame would have produced; got {:?}",
            end.state
        );
    }

    /// The module's whole claim: one function, both ends, a real session between them.
    #[tokio::test(flavor = "multi_thread")]
    async fn one_driver_carries_a_whole_session_for_both_roles() {
        let (responder_pool, _responder_dir) = test_pool().await;
        let (initiator_pool, _initiator_dir) = test_pool().await;
        let responder_host = Arc::new(RecordingApplyHost::new());
        let initiator_host = Arc::new(RecordingApplyHost::new());

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("responder endpoint binds");
        let listener_addr = listener.addr();
        let connector = lan_builder()
            .bind()
            .await
            .expect("initiator endpoint binds");

        let responder_task = tokio::spawn({
            let listener = listener.clone();
            let host = responder_host.clone();
            async move {
                let mut orch = orchestrator(
                    &responder_pool,
                    "device-responder",
                    "device-initiator",
                    &host,
                );
                let conn = listener
                    .accept()
                    .await
                    .expect("an inbound connection")
                    .await
                    .expect("QUIC handshake completes");
                let (mut send, mut recv) = conn.accept_bi().await.expect("peer opens a bi-stream");

                // The production responder receives this frame, authorizes the peer
                // behind it, and only then hands it to the driver. The test does the
                // first and third steps; `server.rs` owns the second.
                let opening = recv_sync_message(&mut recv)
                    .await
                    .expect("the initiator's opening frame arrives");

                let end = run_session(
                    Role::Responder {
                        opening,
                        admitted_by_proof: false,
                    },
                    &mut orch,
                    &mut send,
                    &mut recv,
                    None,
                    SessionLimits::default(),
                )
                .await
                .expect("responder drives to a terminal state");

                let shutdown =
                    finish_session(end.spoke_last, &mut send, &conn, SessionLimits::default())
                        .await
                        .expect("responder shuts its stream down");

                (orch.is_succeeded(), end, shutdown)
            }
        });

        let (initiator_succeeded, initiator_end) = tokio::time::timeout(TEST_TIMEOUT, async {
            let mut orch = orchestrator(
                &initiator_pool,
                "device-initiator",
                "device-responder",
                &initiator_host,
            );
            let conn = connector
                .connect(listener_addr, SYNC_ALPN)
                .await
                .expect("initiator connects to the LAN endpoint");
            let (mut send, mut recv) = conn.open_bi().await.expect("initiator opens a bi-stream");

            let end = run_session(
                Role::Initiator,
                &mut orch,
                &mut send,
                &mut recv,
                None,
                SessionLimits::default(),
            )
            .await
            .expect("initiator drives to a terminal state");

            finish_session(end.spoke_last, &mut send, &conn, SessionLimits::default())
                .await
                .expect("initiator shuts its stream down");

            (orch.is_succeeded(), end)
        })
        .await
        .expect("the session must not hang");

        let (responder_succeeded, responder_end, responder_shutdown) =
            tokio::time::timeout(TEST_TIMEOUT, responder_task)
                .await
                .expect("the responder must not hang")
                .expect("responder task does not panic");

        assert!(
            initiator_end.succeeded(),
            "SessionEnd::succeeded must agree with the orchestrator; got {:?}",
            initiator_end.state
        );
        assert!(
            initiator_succeeded,
            "initiator must SUCCEED, not merely reach a terminal state; got {:?}",
            initiator_end.state
        );
        assert!(
            responder_succeeded,
            "responder must SUCCEED, not merely reach a terminal state; got {:?}",
            responder_end.state
        );
        assert_eq!(
            responder_shutdown,
            Shutdown::Clean,
            "the initiator closes after reading the final frame, so the responder's \
             wait must observe it"
        );
        // Pins WHICH shape this test covers. Two empty vaults take the
        // empty-registry short-circuit, where the responder sends `SyncComplete`
        // directly — so this test can never exercise the normal flow, in which the
        // initiator is the terminal sender. That is what
        // `the_terminal_sender_waits_even_when_it_is_the_initiator` is for, and
        // asserting the roles here is what stops the two tests silently converging.
        assert!(
            responder_end.spoke_last,
            "empty-registry short-circuit: the responder sends SyncComplete directly"
        );
        assert!(
            !initiator_end.spoke_last,
            "in this shape the initiator's last action is a read, not a write"
        );

        listener.close().await;
        connector.close().await;
    }

    /// The regression test for the role-keyed shutdown.
    ///
    /// [`one_driver_carries_a_whole_session_for_both_roles`] runs two empty vaults, so
    /// it takes the empty-registry short-circuit where the *responder* sends
    /// `SyncComplete`. That is the one shape a role-keyed wait gets right. In the
    /// normal flow the responder streams and the **initiator** is the terminal
    /// sender — and a version that closes on `Role::Initiator` drops that frame.
    ///
    /// Rather than build a populated Loro vault, the peer is scripted: it plays the
    /// streaming responder by hand, so the initiator reaches `complete_pull_session`
    /// and emits the final `SyncComplete`. The load-bearing assertion is on the peer
    /// side — it must actually *receive* that frame.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_terminal_sender_waits_even_when_it_is_the_initiator() {
        use agaric_store::test_support::ensure_test_space;

        use crate::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};

        let (initiator_pool, _initiator_dir) = test_pool().await;
        ensure_test_space(&initiator_pool).await;
        let initiator_host = Arc::new(RecordingApplyHost::new());

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("listener binds");
        let listener_addr = listener.addr();
        let connector = lan_builder().bind().await.expect("connector binds");

        // A hand-written responder: read the opening HeadExchange, stream one final
        // LoroSync, then read what the initiator sends back.
        let scripted_peer = tokio::spawn({
            let listener = listener.clone();
            async move {
                let conn = listener
                    .accept()
                    .await
                    .expect("inbound connection")
                    .await
                    .expect("handshake completes");
                let (mut send, mut recv) = conn.accept_bi().await.expect("bi-stream");

                let opening = recv_sync_message(&mut recv)
                    .await
                    .expect("the initiator opens with HeadExchange");
                assert!(
                    matches!(opening, SyncMessage::HeadExchange { .. }),
                    "expected HeadExchange, got {opening:?}"
                );

                let doc = loro::LoroDoc::new();
                let bytes = doc
                    .export(loro::ExportMode::Snapshot)
                    .expect("an empty Loro doc exports a snapshot");
                let space_id = agaric_engine::loro::doc_key::DocKey::vault();
                send_sync_message(
                    &mut send,
                    &SyncMessage::LoroSync {
                        msg: LoroSyncMessage::Snapshot {
                            protocol_version: LORO_SYNC_PROTOCOL_VERSION,
                            space_id,
                            bytes,
                        },
                        is_last: true,
                    },
                )
                .await
                .expect("the scripted responder streams its final LoroSync");

                // THE assertion. The initiator has just become the terminal sender; if
                // it closes instead of waiting, this read fails with "connection lost"
                // — the exact failure the module docs describe for the other role.
                let final_frame = recv_sync_message(&mut recv).await;
                let _ = send.finish();
                conn.close(0u32.into(), b"scripted peer done");
                final_frame
            }
        });

        let initiator_end = tokio::time::timeout(TEST_TIMEOUT, async {
            let mut orch = orchestrator(
                &initiator_pool,
                "device-initiator",
                "device-responder",
                &initiator_host,
            );
            let conn = connector
                .connect(listener_addr, SYNC_ALPN)
                .await
                .expect("initiator connects");
            let (mut send, mut recv) = conn.open_bi().await.expect("bi-stream");

            let end = run_session(
                Role::Initiator,
                &mut orch,
                &mut send,
                &mut recv,
                None,
                SessionLimits::default(),
            )
            .await
            .expect("initiator drives to a terminal state");

            finish_session(end.spoke_last, &mut send, &conn, SessionLimits::default())
                .await
                .expect("initiator shuts its stream down");
            end
        })
        .await
        .expect("the session must not hang");

        assert!(
            initiator_end.spoke_last,
            "in the streaming flow the initiator sends the final SyncComplete, so it \
             is the side that must wait"
        );

        let final_frame = tokio::time::timeout(TEST_TIMEOUT, scripted_peer)
            .await
            .expect("the scripted peer must not hang")
            .expect("scripted peer does not panic")
            .expect("the initiator's final frame must reach the peer, not be dropped");
        assert!(
            matches!(final_frame, SyncMessage::SyncComplete { .. }),
            "expected the initiator's SyncComplete, got {final_frame:?}"
        );

        listener.close().await;
        connector.close().await;
    }

    /// A peer that connects and then says nothing must fail on the receive clock.
    ///
    /// Without [`SessionLimits::recv`] this hangs forever holding whatever the caller
    /// holds — in production, a responder permit and a per-peer lock. QUIC supplies no
    /// such bound of its own.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_silent_peer_trips_the_receive_bound_instead_of_hanging() {
        let (pool, _dir) = test_pool().await;
        let host = Arc::new(RecordingApplyHost::new());

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("listener binds");
        let listener_addr = listener.addr();
        let connector = lan_builder().bind().await.expect("connector binds");

        // Accept the stream and then never speak.
        let mute = tokio::spawn({
            let listener = listener.clone();
            async move {
                let conn = listener
                    .accept()
                    .await
                    .expect("inbound connection")
                    .await
                    .expect("handshake completes");
                let (_send, _recv) = conn.accept_bi().await.expect("bi-stream");
                tokio::time::sleep(TEST_TIMEOUT).await;
            }
        });

        let conn = connector
            .connect(listener_addr, SYNC_ALPN)
            .await
            .expect("connects");
        let (mut send, mut recv) = conn.open_bi().await.expect("bi-stream");
        let mut orch = orchestrator(&pool, "device-initiator", "device-responder", &host);

        let limits = SessionLimits {
            recv: Duration::from_millis(150),
            ..SessionLimits::default()
        };
        let err = tokio::time::timeout(
            TEST_TIMEOUT,
            run_session(
                Role::Initiator,
                &mut orch,
                &mut send,
                &mut recv,
                None,
                limits,
            ),
        )
        .await
        .expect("the receive bound must fire long before the test timeout")
        .expect_err("a silent peer must fail the session");

        assert!(
            err.to_string().contains("sent nothing"),
            "expected the receive bound to fire, got: {err}"
        );

        mute.abort();
        conn.close(0u32.into(), b"done");
        listener.close().await;
        connector.close().await;
    }

    /// A host whose fan-out, the last local work of a pull, says when it is reached
    /// and waits to be let go.
    #[derive(Debug)]
    struct HeldSave {
        host: RecordingApplyHost,
        reached: tokio::sync::Notify,
        let_go: tokio::sync::Semaphore,
    }

    #[async_trait::async_trait]
    impl ApplyHost for HeldSave {
        fn loro_state(&self) -> Arc<agaric_engine::loro::shared::LoroState> {
            self.host.loro_state()
        }
        async fn enqueue_inbound_sync_rebuilds(
            &self,
            changed: &[agaric_core::ulid::BlockId],
            purged: &[agaric_core::ulid::BlockId],
        ) -> Result<(), AppError> {
            self.reached.notify_one();
            self.let_go.acquire().await.expect("never closed").forget();
            self.host
                .enqueue_inbound_sync_rebuilds(changed, purged)
                .await
        }
        fn fire_pending_inbound_rebuild(&self) {
            self.host.fire_pending_inbound_rebuild();
        }
        async fn flush(&self) -> Result<(), AppError> {
            self.host.flush().await
        }
    }

    /// A first sync of a very large vault: the device that pulls saves for longer
    /// than any clock of the session. It is not cut while it saves, and the device
    /// it pulls from, which is sent nothing meanwhile, waits for it.
    ///
    /// One thread, so that the test can move the clock on: the save outlasts it
    /// without anybody waiting.
    #[tokio::test]
    async fn a_save_longer_than_the_receive_clock_ends_the_session_on_both_devices() {
        const BLOCK: &str = "01HZSAVE0BLKXXXXXXXXXXXXXX";
        /// Shorter than the 15 s after which iroh gives up a path it hears nothing on.
        const CLOCK: Duration = Duration::from_secs(10);
        let limits = SessionLimits {
            recv: CLOCK,
            ..SessionLimits::default()
        };
        let vault = agaric_engine::loro::doc_key::DocKey::vault();

        let responder_host = Arc::new(RecordingApplyHost::new());
        (responder_host.loro_state().registry)
            .for_doc(&vault, "device-responder")
            .expect("the responder's engine")
            .engine_mut()
            .apply_create_block(BLOCK, "content", "what the pull brings", None, 1)
            .expect("seed the block");
        let (responder_pool, _responder_dir) = test_pool().await;
        let (initiator_pool, _initiator_dir) = test_pool().await;

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("responder endpoint binds");
        let listener_addr = listener.addr();
        let connector = lan_builder()
            .bind()
            .await
            .expect("initiator endpoint binds");

        let responder = tokio::spawn({
            let listener = listener.clone();
            async move {
                let mut orch = orchestrator(
                    &responder_pool,
                    "device-responder",
                    "device-initiator",
                    &responder_host,
                );
                let conn = (listener.accept().await.expect("an inbound connection"))
                    .await
                    .expect("QUIC handshake completes");
                let (mut send, mut recv) = conn.accept_bi().await.expect("a bi-stream");
                let opening = recv_sync_message(&mut recv)
                    .await
                    .expect("the opening frame");
                let role = Role::Responder {
                    opening,
                    admitted_by_proof: false,
                };
                let end = run_session(role, &mut orch, &mut send, &mut recv, None, limits).await?;
                finish_session(end.spoke_last, &mut send, &conn, limits).await?;
                Ok::<_, AppError>(orch.is_succeeded())
            }
        });

        let saving = Arc::new(HeldSave {
            host: RecordingApplyHost::new(),
            reached: tokio::sync::Notify::new(),
            let_go: tokio::sync::Semaphore::new(0),
        });
        let initiator = tokio::spawn({
            let host: Arc<dyn ApplyHost> = saving.clone();
            let pool = initiator_pool.clone();
            async move {
                let mut orch = SyncOrchestrator::new(pool, "device-initiator".to_owned(), host)
                    .with_expected_remote_id("device-responder".to_owned());
                let conn = (connector.connect(listener_addr, SYNC_ALPN).await).expect("connects");
                let (mut send, mut recv) = conn.open_bi().await.expect("a bi-stream");
                let end = run_session(
                    Role::Initiator,
                    &mut orch,
                    &mut send,
                    &mut recv,
                    None,
                    limits,
                )
                .await?;
                finish_session(end.spoke_last, &mut send, &conn, limits).await?;
                Ok::<_, AppError>(orch.is_succeeded())
            }
        });

        tokio::time::timeout(TEST_TIMEOUT, saving.reached.notified())
            .await
            .expect("the pull reaches its save");
        tokio::time::pause();
        tokio::time::advance(CLOCK + Duration::from_secs(1)).await;
        tokio::time::resume();
        // A clock that ran out ends its session within this.
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            !initiator.is_finished(),
            "the device that pulls was cut while it saved: {:?}",
            initiator.await
        );
        assert!(
            !responder.is_finished(),
            "the device pulled from did not wait for the save: {:?}",
            responder.await
        );
        saving.let_go.add_permits(1);

        let ended =
            tokio::time::timeout(TEST_TIMEOUT, async { (initiator.await, responder.await) })
                .await
                .expect("the session must not hang");
        assert!(
            matches!(ended, (Ok(Ok(true)), Ok(Ok(true)))),
            "both devices complete the session, got {ended:?}"
        );
        let saved: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(BLOCK)
            .fetch_optional(&initiator_pool)
            .await
            .expect("read the row");
        assert_eq!(saved.as_deref(), Some("what the pull brings"));
        listener.close().await;
    }

    /// A cancelled session must stop at the next receive, not at the receive clock.
    ///
    /// Without the cancel hook a shutdown does not land until `limits.recv` expires,
    /// pinning the responder permit and the per-peer lock for the whole receive clock.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_cancelled_session_stops_without_waiting_for_the_receive_clock() {
        let (pool, _dir) = test_pool().await;
        let host = Arc::new(RecordingApplyHost::new());

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("listener binds");
        let listener_addr = listener.addr();
        let connector = lan_builder().bind().await.expect("connector binds");

        // Accepts, then never speaks — so the only way out is cancellation.
        let mute = tokio::spawn({
            let listener = listener.clone();
            async move {
                let conn = listener
                    .accept()
                    .await
                    .expect("inbound connection")
                    .await
                    .expect("handshake completes");
                let (_send, _recv) = conn.accept_bi().await.expect("bi-stream");
                tokio::time::sleep(TEST_TIMEOUT).await;
            }
        });

        let conn = connector
            .connect(listener_addr, SYNC_ALPN)
            .await
            .expect("connects");
        let (mut send, mut recv) = conn.open_bi().await.expect("bi-stream");
        let mut orch = orchestrator(&pool, "device-initiator", "device-responder", &host);

        // The daemon's shape: one shared `AtomicBool` that a user cancel sets and a
        // `CancelGuard` clears. Pre-set here so the first loop iteration observes it.
        let cancel = AtomicBool::new(true);

        // `recv` stays at its production 180 s. If cancellation is not consulted this
        // cannot finish inside the test budget, which is the point.
        let err = tokio::time::timeout(
            TEST_TIMEOUT,
            run_session(
                Role::Initiator,
                &mut orch,
                &mut send,
                &mut recv,
                Some(&cancel),
                SessionLimits::default(),
            ),
        )
        .await
        .expect("a cancelled session must not wait out the receive clock")
        .expect_err("a cancelled session must fail rather than proceed");

        assert!(
            err.to_string().contains("cancelled"),
            "expected the cancellation guard to fire, got: {err}"
        );

        mute.abort();
        conn.close(0u32.into(), b"done");
        listener.close().await;
        connector.close().await;
    }

    /// A cancel that arrives while the session waits on a silent peer ends that wait.
    /// The flag is clear when the receive starts, so a check made only before
    /// each receive never sees it and the session sits out the 180 s receive clock.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_cancel_during_a_receive_ends_it_without_waiting_for_the_peer() {
        let (pool, _dir) = test_pool().await;
        let host = Arc::new(RecordingApplyHost::new());

        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("listener binds");
        let listener_addr = listener.addr();
        let connector = lan_builder().bind().await.expect("connector binds");

        // Reads the opening frame, says so, then never answers: once it has said so the
        // initiator is past its send and waiting on its first receive.
        let (read_opening, opening_read) = tokio::sync::oneshot::channel();
        let mute = tokio::spawn({
            let listener = listener.clone();
            async move {
                let conn = listener
                    .accept()
                    .await
                    .expect("inbound connection")
                    .await
                    .expect("handshake completes");
                let (_send, mut recv) = conn.accept_bi().await.expect("bi-stream");
                recv_sync_message(&mut recv)
                    .await
                    .expect("the initiator's opening frame arrives");
                read_opening.send(()).expect("the test is waiting");
                tokio::time::sleep(TEST_TIMEOUT).await;
            }
        });

        let conn = connector
            .connect(listener_addr, SYNC_ALPN)
            .await
            .expect("connects");
        let (mut send, mut recv) = conn.open_bi().await.expect("bi-stream");
        let mut orch = orchestrator(&pool, "device-initiator", "device-responder", &host);
        let cancel = AtomicBool::new(false);

        let (outcome, ()) = tokio::time::timeout(TEST_TIMEOUT, async {
            tokio::join!(
                run_session(
                    Role::Initiator,
                    &mut orch,
                    &mut send,
                    &mut recv,
                    Some(&cancel),
                    SessionLimits::default(),
                ),
                async {
                    opening_read
                        .await
                        .expect("the peer reads the opening frame");
                    cancel.store(true, Ordering::SeqCst);
                },
            )
        })
        .await
        .expect("a cancel must end a receive the peer never answers");
        let err = outcome.expect_err("a cancelled session must fail rather than proceed");

        assert!(
            err.to_string().contains("session cancelled"),
            "expected the cancel to end the receive, got: {err}"
        );

        mute.abort();
        conn.close(0u32.into(), b"done");
        listener.close().await;
        connector.close().await;
    }

    /// The close-wait must be its own, shorter clock.
    ///
    /// Charging it to `limits.recv` would let a peer that vanishes without closing
    /// hold the session for `RECV_TIMEOUT` more. The assertion is on elapsed
    /// time because that is the property — the returned `PeerDidNotClose` is identical
    /// either way.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_peer_that_never_closes_costs_the_close_wait_not_the_receive_clock() {
        let listener = lan_builder()
            .alpns(vec![SYNC_ALPN.to_vec()])
            .bind()
            .await
            .expect("listener binds");
        let listener_addr = listener.addr();
        let connector = lan_builder().bind().await.expect("connector binds");

        // Holds the connection open and never closes it.
        let squatter = tokio::spawn({
            let listener = listener.clone();
            async move {
                let conn = listener
                    .accept()
                    .await
                    .expect("inbound connection")
                    .await
                    .expect("handshake completes");
                let (_send, _recv) = conn.accept_bi().await.expect("bi-stream");
                tokio::time::sleep(TEST_TIMEOUT).await;
            }
        });

        let conn = connector
            .connect(listener_addr, SYNC_ALPN)
            .await
            .expect("connects");
        let (mut send, _recv) = conn.open_bi().await.expect("bi-stream");

        let limits = SessionLimits {
            close_wait: Duration::from_millis(150),
            ..SessionLimits::default()
        };
        let started = tokio::time::Instant::now();
        let shutdown =
            tokio::time::timeout(TEST_TIMEOUT, finish_session(true, &mut send, &conn, limits))
                .await
                .expect("the close-wait must bound this")
                .expect("finishing the stream succeeds even when the peer never closes");
        let elapsed = started.elapsed();

        assert_eq!(
            shutdown,
            Shutdown::PeerDidNotClose,
            "the peer never closed, and that must be reported rather than raised"
        );
        // Deliberately NOT `elapsed < limits.recv`: the enclosing TEST_TIMEOUT already
        // guarantees that, so such an assertion cannot fail and the property this test
        // is named for would go uncovered. The bound here is tight enough that a
        // close-wait accidentally charged to a *plausible* wrong clock — the 10 s
        // production default, say — trips this assertion rather than the outer hang
        // detector.
        let ceiling = Duration::from_secs(5);
        assert!(
            elapsed < ceiling,
            "the close-wait must be its own clock: waited {elapsed:?} against a \
             {:?} budget, which is past the {ceiling:?} ceiling",
            limits.close_wait
        );

        squatter.abort();
        conn.close(0u32.into(), b"done");
        listener.close().await;
        connector.close().await;
    }

    /// A future edit that "rounds" either bound is a behaviour change to the session
    /// loop, and should have to say so here.
    #[test]
    fn default_limits_are_the_values_carried_from_the_old_transport() {
        let limits = SessionLimits::default();
        assert_eq!(
            limits.recv,
            Duration::from_secs(180),
            "carried from SyncConnection::RECV_TIMEOUT"
        );
        assert_eq!(
            limits.close_wait,
            Duration::from_secs(10),
            "the close-wait is its own, shorter clock — asserted as a literal, because \
             asserting equality with TLS_HANDSHAKE_TIMEOUT would let a tune made for \
             that constant's own (deleted) scope retune shutdown with every test green"
        );
        assert!(
            limits.close_wait < limits.recv,
            "a close-wait at or above the receive clock lets a peer that never closes \
             hold the session for that clock again"
        );
    }

    /// Only a deliberate application close proves the final frame was read.
    ///
    /// The tempting form is `Ok(_) => Clean`, and it lies in the case that matters: a
    /// peer killed before it reads the frame still emits CONNECTION_CLOSE when its
    /// endpoint drops, so `closed()` resolves well inside the wait and the session
    /// would be reported as cleanly shut down. These errors are constructed rather than
    /// provoked because a genuine reset or idle timeout between two loopback endpoints
    /// is not deterministically reachable from a test.
    /// The `Clean` half is deliberately not asserted here: constructing an
    /// `ApplicationClose` needs a `bytes::Bytes`, and `bytes` is not a dependency of
    /// this crate. It is covered for real instead —
    /// [`one_driver_carries_a_whole_session_for_both_roles`] asserts `Shutdown::Clean`
    /// after an actual peer `conn.close(..)`, which is the genuine article rather than
    /// a fixture. Between the two, both arms are exercised.
    #[test]
    fn a_connection_that_ends_without_an_application_close_is_not_clean() {
        for reason in [
            ConnectionError::TimedOut,
            ConnectionError::Reset,
            ConnectionError::LocallyClosed,
        ] {
            assert_eq!(
                classify_close(&reason),
                Shutdown::PeerVanished,
                "{reason:?} ends the connection without the peer saying it was done, so \
                 the final frame's fate is unknown and must not be reported as clean"
            );
        }
    }
}
