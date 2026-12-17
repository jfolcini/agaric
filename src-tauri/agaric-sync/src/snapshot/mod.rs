//! Op-log compaction: purge ops past the retention window.
//!
//! # No snapshot blob
//!
//! Compaction writes no dump of the derived SQL tables (`blocks`,
//! `block_tags`, `block_properties`, …). Such a dump would duplicate the
//! DERIVED view rather than `loro_doc_state` — the merge truth `db::recovery`
//! reprojects that view from — and building it buffers the whole vault in
//! memory, against Android's ~24 MB release heap.
//!
//! What is here is the purge. The `compaction_watermark` table (migration
//! 0116) is not written or read; it stays because migrations
//! are append-only.
//!
//! The purge is worth its keep: `op_log` costs ~303 B/op against a materially
//! smaller Loro copy of the same edits, so it is the dominant term in vault
//! growth.

mod create;

pub use create::{DEFAULT_RETENTION_DAYS, collect_frontier, compact_op_log};

// Repatriated from the app crate.
#[cfg(test)]
mod tests;
