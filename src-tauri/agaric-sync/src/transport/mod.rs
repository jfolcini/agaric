//! QUIC transport for peer sync, built on iroh.
//!
//! iroh supplies identity, address lookup and bulk transfer that plain `quinn` would
//! leave to us.
//!
//! # LAN-only is a posture, not a default
//!
//! Agaric syncs peer-to-peer with **no centralized servers**. iroh does not default
//! to that — it defaults to n0's relays and n0's DNS-based address lookup. Worse,
//! the preset whose name reads like our requirement, `presets::N0DisableRelay`,
//! disables only the relay and leaves all three n0 address-lookup services running,
//! so an endpoint built from it still publishes this device's addresses to a third
//! party on every start.
//!
//! [`endpoint::lan_only`](crate::transport::endpoint::lan_only) is the configuration
//! that actually holds, and [`endpoint`](crate::transport::endpoint)'s test module is
//! the guard that proves it still holds after an iroh
//! upgrade. That guard is the reason this module carries tests that look paranoid:
//! the failure mode it defends against is silent, and it is one `cargo update` away.

pub mod endpoint;

/// [`SyncMessage`](crate::sync_protocol::SyncMessage) framing over a QUIC bi-stream.
pub mod session;

/// Bulk byte transfer (attachment files) over a QUIC bi-stream.
/// See the module docs for why there is no chunk loop and why the receive cap belongs
/// to the caller.
pub mod bulk;

/// Driving a [`SyncOrchestrator`](crate::sync_protocol::SyncOrchestrator) to a terminal
/// state over a bi-stream. One loop for both roles.
pub mod driver;

/// The endpoint service: owns the LAN-only endpoint, admits inbound peers under a
/// concurrency cap, and hands out accepted sessions for a caller to drive. It does not
/// drive them — see [`driver`] for that.
pub mod service;

/// Would traffic to a given peer leave by the interface this endpoint bound?
///
/// A connected-UDP-socket route probe — no packets, two syscalls — that
/// distinguishes "the peer is asleep" from "a tunnel is swallowing the LAN", the
/// two states that produce byte-identical dial timeouts.
pub mod egress_probe;

/// This device's long-lived iroh secret key, and its persistence.
///
/// Separate from [`endpoint`] because the key outlives any one endpoint and, unlike
/// everything else here, is a thing on disk: `peer_refs.endpoint_id` is only a pin if
/// the key behind it survives a restart.
pub mod identity;

/// A live QUIC bi-stream between two loopback endpoints, for tests.
///
/// Gated rather than `#[cfg(test)]` so the app crate's own sync tests — which live
/// across a crate boundary — can build on it.
#[cfg(any(test, feature = "test-util"))]
pub mod test_support;

pub use bulk::{BULK_COPY_BYTES, recv_bulk, send_bulk};
pub use driver::{Role, SessionEnd, SessionLimits, Shutdown, finish_session, run_session};
pub use endpoint::{RecordingResolver, is_publicly_routable, lan_only};
pub use identity::get_or_create_endpoint_secret;
/// This device's iroh secret key type, re-exported so the app crate can thread one
/// through boot without taking a direct `iroh` dependency — the whole point of
/// `agaric-sync` owning the transport.
pub use iroh::SecretKey;
pub use service::{AdmittedConnection, InboundSession, SYNC_ALPN, ServiceBindError, SyncService};
pub use session::{MAX_FRAME_SIZE, recv_sync_message, send_sync_message};
pub use session::{RECV_TIMEOUT, recv_sync_message_within};
#[cfg(any(test, feature = "test-util"))]
pub use test_support::{QuicPair, ServiceHarness, TestSide, quic_pair};
