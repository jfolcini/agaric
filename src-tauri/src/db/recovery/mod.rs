//! Disaster recovery for a vault whose `blocks` table is gone, run by the pool
//! init around the migration step: `blocks_table` recreates the table,
//! `op_log_replay` fills it and its dependent tables from the local op log,
//! and `engine` reprojects the whole synced state over them from the Loro
//! snapshots.

mod blocks_table;
mod engine;
mod op_log_replay;

pub(crate) use blocks_table::ensure_blocks_table_exists;
pub(crate) use engine::{engine_reproject_pending, reproject_blocks_from_engine};
pub(crate) use op_log_replay::{
    recover_attachments_from_op_log, recover_derived_state_from_op_log,
};

// `db/tests.rs` and the two test modules below reach the helpers unqualified.
#[cfg(test)]
pub(crate) use {blocks_table::*, engine::*, op_log_replay::*};

#[cfg(test)]
mod kernel_parity_tests;
#[cfg(test)]
mod tests;
