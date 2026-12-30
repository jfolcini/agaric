//! Spaces.
//!
//! A "space" is a top-level page block marked with `is_space = "true"` that
//! partitions user content into independent contexts (e.g. "Personal",
//! "Work"). Every non-space page carries a `space` ref property pointing at
//! the space block it belongs to.
//!
//! This module owns the boot-time bootstrap that seeds the two default
//! spaces (Personal + Work) with deterministic reserved ULIDs in a vault that
//! holds no space, and places any page without a space in the default one.
//!
//! The seeded ULIDs are hard-coded Crockford-base32 strings so every device
//! converges on the same space block via the materializer's
//! `INSERT OR IGNORE` — op hashes differ per-device (device_id is part of
//! the hash preimage) but the derived-state row converges on the ULID.

pub mod bootstrap;
pub mod placement;

pub use bootstrap::{
    SPACE_PERSONAL_DEFAULT_ACCENT, SPACE_PERSONAL_ULID, SPACE_WORK_DEFAULT_ACCENT, SPACE_WORK_ULID,
    bootstrap_spaces, place_space_less_blocks,
};
pub use placement::SpacePlacementSink;

#[cfg(any(test, feature = "test-util"))]
pub use bootstrap::bootstrap_spaces_for_test;

#[cfg(test)]
mod attachment_handover_tests;
#[cfg(test)]
mod block_move_across_spaces_tests;
#[cfg(test)]
mod carried_to_the_new_space_tests;
#[cfg(test)]
mod everyday_history_tests;
#[cfg(test)]
mod kept_at_a_purge_tests;
#[cfg(test)]
mod merged_day_tests;
#[cfg(test)]
mod move_sync_proptest;
#[cfg(test)]
mod names_beyond_a_z_tests;
#[cfg(test)]
mod one_document_tests;
#[cfg(test)]
mod session_save_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod trashed_tag_name_tests;
#[cfg(test)]
mod travels_with_a_page_tests;
#[cfg(test)]
mod two_device_first_write_tests;
#[cfg(test)]
mod two_device_move_proptest;
#[cfg(test)]
mod two_device_move_tests;
#[cfg(test)]
mod undo_in_trash_tests;
#[cfg(test)]
mod undo_keeps_moved_block_tests;
#[cfg(test)]
mod undo_keeps_their_text_tests;
