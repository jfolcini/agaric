//! Which Loro document holds a space's blocks.
//!
//! [`doc_of`] is the one answer, and its type is not [`SpaceId`], so a space
//! cannot be passed where a document is meant. One document holds every space:
//! the space is a value on the page (`engine::space`).

use agaric_store::space::SpaceId;
use serde::{Deserialize, Serialize};
use std::fmt;

/// Names one Loro document: the key of its engine in the registry, of its
/// saved rows (`loro_doc_state`, `loro_doc_delta`, `loro_sync_inbox`,
/// `loro_sync_quarantine`, whose column is called `space_id`) and of its part
/// of a sync.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct DocKey(String);

/// The key of the vault's document. No space has it as its id, so the rows of
/// the documents kept per space before it are told apart.
const VAULT: &str = "VAULT";

/// The document that holds the blocks of `space`, its own block included.
pub fn doc_of(_space: &SpaceId) -> DocKey {
    DocKey::vault()
}

impl DocKey {
    /// The one document.
    pub fn vault() -> Self {
        Self(VAULT.to_owned())
    }

    /// A key read back from a saved row or a peer's message.
    pub fn from_stored(key: &str) -> Self {
        Self(key.to_owned())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for DocKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}
