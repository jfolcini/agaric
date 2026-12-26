//! Sync protocol orchestrator.
//!
//! Implements the core sync logic: head exchange, Loro-CRDT engine
//! sync, and peer-ref bookkeeping.  The transport layer is handled elsewhere
//! (`crate::transport`); this module operates purely on typed
//! [`SyncMessage`](crate::sync_protocol::SyncMessage) values.

// Sync wire types for Loro-based sync
// (`LoroSyncMessage::{Snapshot, Update}`).
pub mod loro_sync_types;

// `prepare_outgoing` + `apply_remote` helpers that build / consume
// the wire types.
mod carry_writes;
mod deferred_keep;
pub mod loro_sync;

// Durable quarantine for permanently-stuck write-ahead inbox slots.
pub mod loro_sync_quarantine;

// Cross-session aggregate of snapshot-fallback occurrences, surfaced through
// `StatusInfo`.
pub mod snapshot_fallback_metrics;

// Cross-session aggregate of audit op-log ingest deferrals, per-device stalls
// and ascending-seq precondition violations, surfaced through `StatusInfo`.
pub mod audit_ingest_metrics;

mod operations;
mod session_state_machine;
pub mod types;

// Property tests for the crate's pure decision functions (the two
// version-vector comparisons, the wire-batch partition, the persisted-bookmark
// codec). One file because every property scores against the same generated
// model.
#[cfg(test)]
mod protocol_proptest;

pub use operations::*;
pub use session_state_machine::SyncOrchestrator;
pub(crate) use session_state_machine::still_paired;
pub use types::*;

#[cfg(test)]
mod deferred_keep_tests;
#[cfg(test)]
mod latest_move_tests;
#[cfg(test)]
mod loro_sync_tests;
#[cfg(test)]
mod tests;
