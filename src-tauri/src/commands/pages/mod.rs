//! Pages command handlers.
//!
//! Split from the former monolithic `commands/pages.rs` into cohesive
//! feature submodules (behaviour-preserving verbatim move). Each submodule is
//! glob-re-exported so every `crate::commands::pages::<name>` path — the
//! `agaric_commands!` macro in `command_list.rs`, the `pub use pages::{…}` blocks in
//! `commands/mod.rs`, and the `tests/commands/*` suite — resolves exactly as
//! it did when this was a single file.

pub(crate) mod aliases;
pub mod bibliography;
pub mod inline_query_md;
pub(crate) mod links;
pub mod listing;
pub mod markdown;
pub(crate) mod markdown_yaml;
pub mod metadata;
pub mod opens;

// `markdown`'s seam modules name these by `super::super::` paths.
use super::{blocks, properties};

pub use aliases::*;
pub use bibliography::*;
pub use links::*;
pub use listing::*;
pub use markdown::*;
pub use metadata::*;
pub use opens::*;
