//! Disaster recovery for a vault whose `blocks` table is gone, run by the pool
//! init around the migration step: `blocks_table` recreates the table empty,
//! and `engine` reprojects the whole synced state into it from the saved Loro
//! engines.

mod blocks_table;
mod engine;

pub(crate) use blocks_table::ensure_blocks_table_exists;
pub(crate) use engine::{engine_reproject_pending, reproject_blocks_from_engine};

// `db/tests.rs` and the test module below reach the helpers unqualified.
#[cfg(test)]
pub(crate) use {blocks_table::*, engine::*};

#[cfg(test)]
mod tests;
