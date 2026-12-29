//! The import's data shapes: the parsed blocks and outputs, the import result and its anchors, the
//! progress payload and the dialect.

use super::*;

/// A parsed block from the import.
#[derive(Debug, Clone)]
pub struct ParsedBlock {
    pub content: String,
    pub depth: usize,
    /// The block's `key:: value` lines and the properties its markers stand
    /// for: `listStyle`, `todo_state` (a checkbox on every surface; a task
    /// keyword on import), the Tasks fields a checkbox task's line ends
    /// with on every surface, and on import `priority` as an Org
    /// letter (`A`–`C`) and the `scheduled_date` / `due_date` / `repeat` of a
    /// planning line. Later entries win.
    pub properties: Vec<(String, String)>,
    /// `true` when the block's source line(s) fell inside a fenced
    /// ```` ``` ```` code region. Set MINIMALLY: the parser does not change
    /// how blocks are split, it only flags blocks born inside a fence so the
    /// inline-tag pre-pass (`collect_inbound_tag_names` / `rewrite_inbound_tags`
    /// in `commands::pages::markdown`) can SKIP them, keeping `#tag`-looking
    /// text inside a code fence literal. Full code-fence import handling
    /// (preserving the fence delimiters, language hints, and verbatim
    /// multi-line bodies) is deliberately OUT of scope here and tracked as
    /// separate work; this flag is the smallest hook the tag-safety acceptance
    /// test needs.
    pub is_code: bool,
    /// The raw Obsidian block-anchor id (WITHOUT the leading `^`)
    /// when this block's assembled content ended in a trailing `^block-id`
    /// marker, stripped out of `content` by the post-parse pass
    /// `extract_block_anchors` (private, so not linked). `None` for the
    /// overwhelming majority of
    /// blocks (no trailing marker, or the marker sits on a code line).
    /// Consumed by `commands::pages::markdown` to resolve an
    /// Obsidian `[[Page#^block-id]]` / `[[#^block-id]]` wiki-link to the
    /// OWNING block (a real Agaric `((ULID))` block-ref) instead of only the
    /// page (#1282's fallback).
    pub block_anchor: Option<String>,
    /// The line the block starts on, counting from 1, in text read as a
    /// source buffer is (the buffer, a paste), so a refused save can name it.
    /// `None` otherwise: an import, an HTML paste.
    pub line: Option<usize>,
}

/// Outcome of importing one markdown file: the created page plus aggregate
/// counts and any non-fatal diagnostics, returned by
/// `agaric_lib::commands::pages::markdown::import_markdown_with_progress` and
/// surfaced to the import UI.
#[derive(Debug, Clone, Serialize, Type)]
pub struct ImportResult {
    /// Title of the page block the import created (derived from the filename
    /// or the file's leading heading).
    pub page_title: String,
    /// The page the import wrote into: the one it created, or the empty
    /// same-title page it adopted (#5160 D12).
    pub page_id: String,
    /// Number of content blocks made durable by the import.
    pub blocks_created: u64,
    /// Number of page-level properties stamped onto the created page (e.g.
    /// from YAML frontmatter).
    pub properties_set: u64,
    /// The imported blocks a Logseq `collapsed:: true` line folds (#5160
    /// D14). Collapse is a per-device layout, not a property, so the frontend
    /// folds them on the device that imported the page.
    pub collapsed: Vec<String>,
    /// Non-fatal diagnostics collected while importing. Carries both soft
    /// parse warnings (e.g. depth clamping, stripped `((block-ref))` tokens,
    /// ambiguous wiki-links left as plain text) and per-item skip notices
    /// (e.g. a frontmatter ref property that could not resolve to a page).
    /// Empty on a fully clean import. Surfaced to the user and logged at
    /// `warn!` on completion so a lossy import is never silent.
    pub warnings: Vec<String>,
    /// The blocks the file's anchors name: each Obsidian `^id` and Logseq
    /// `id::` uuid it carried.
    pub anchors: Vec<ImportAnchor>,
    /// On a folder import, the blocks still holding a reference into another
    /// note, which `link_import_anchors` links once every note is imported.
    pub deferred: Vec<String>,
    /// `Some` when the file merged into the page of its title, which held
    /// blocks, as an Edit as Markdown save writes it (#6277 decision 7): the
    /// ops that merge appended, the page's undo step, and `blocks_created`
    /// the blocks it added.
    pub merged: Option<Vec<agaric_store::op::OpRef>>,
}

/// A block an imported note's anchor names: its trailing Obsidian `^id`
/// (without the `^`) or its Logseq `id::` uuid, on the page `page_id`. A
/// folder import hands these to `link_import_anchors`, which links another
/// note's reference to the block.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ImportAnchor {
    pub page_id: String,
    pub anchor: String,
    pub block_id: String,
}

/// Output of [`parse_logseq_markdown`]: parsed blocks plus any warnings
/// generated during parsing (e.g. depth clamping).
#[derive(Debug, Clone)]
pub struct ParseOutput {
    pub blocks: Vec<ParsedBlock>,
    /// Page-level properties parsed from a leading YAML frontmatter block.
    /// These are the scalar `key: value` pairs Agaric's own
    /// markdown export emits between the leading `---` fences, ready to be
    /// stamped onto the imported page block as page properties (mirroring
    /// the export → import round-trip). Internal/reserved keys
    /// (see `FRONTMATTER_RESERVED_KEYS`) are filtered out here so they are
    /// never re-imported. Logseq's page properties, the `key:: value` lines
    /// before the first block, join them. Empty when the file has
    /// neither.
    pub frontmatter: Vec<(String, String)>,
    /// For frontmatter keys whose value arrived as a genuine multi-item YAML
    /// sequence — an inline flow sequence (`key: [a, "b, c"]`) or a
    /// block-style sequence (`key:` / `- item` lines) — the exact parsed
    /// items, in order, BEFORE they are comma-joined into the `frontmatter`
    /// scalar above. `frontmatter`'s joined form is lossy when an
    /// item itself contains a literal comma (`["Beta, Inc"]` and `["a",
    /// "b"]` both join to `"Beta, Inc, a, b"`-shaped strings that a naive
    /// re-split on every comma cannot tell apart); consumers that need exact
    /// item boundaries — e.g. the `aliases`/`tags` import interception —
    /// must read the key here instead of re-splitting the scalar. A key with
    /// no entry here either has no frontmatter value or arrived as a plain
    /// (non-sequence) scalar.
    pub frontmatter_list_items: std::collections::HashMap<String, Vec<String>>,
    /// The front matter lines of a file no property can hold, which the import
    /// keeps as text at the top of the page.
    pub frontmatter_text: Vec<String>,
    /// Read for a source buffer only: the buffer line, counted
    /// from 1, each `frontmatter` key was read from.
    pub frontmatter_lines: std::collections::HashMap<String, usize>,
    /// Read for a source buffer only: its first front matter line no page
    /// property is read from, and why, which a save refuses.
    pub frontmatter_refusal: Option<(usize, String)>,
    /// The indices of the blocks a Logseq `collapsed:: true` line folds.
    /// Collapse is a per-device layout rather than a property,
    /// so the import hands them to the frontend.
    pub collapsed: Vec<usize>,
    pub warnings: Vec<String>,
}

/// Streaming progress payload for a single `import_markdown` call (#128).
///
/// Carried over a Tauri `Channel<ImportProgressUpdate>` so a long import
/// can render a per-block progress bar instead of a bare spinner. The
/// enum is `Serialize` + `Type` only (no `Deserialize`) — like
/// `sync_events::SyncProgressUpdate`, it is a one-way
/// backend→frontend payload. Frontend consumers switch on `kind` and read
/// the variant-specific fields.
///
/// Emission contract (see `import_markdown_inner`): exactly one
/// [`Started`](ImportProgressUpdate::Started) before any block is written,
/// one [`Progress`](ImportProgressUpdate::Progress) per block created, and
/// exactly one [`Complete`](ImportProgressUpdate::Complete) — but ONLY
/// after the enclosing transaction commits. A failed import emits
/// `Started` + zero-or-more `Progress` and then NO `Complete` (the command
/// returns `Err`), so a consumer that never sees `Complete` must treat the
/// import as failed.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportProgressUpdate {
    /// Emitted once, before the first block is created. `blocks_total` is
    /// the parser's block count, so the UI can render a determinate bar
    /// from the very first event. May be 0 for an empty / headings-only
    /// file.
    Started {
        /// Title derived from the filename (or the fallback).
        page_title: String,
        /// Total blocks the parser produced for this file.
        blocks_total: u64,
    },
    /// Emitted after each block is created inside the transaction.
    /// `blocks_done` counts up to `blocks_total`.
    Progress { blocks_done: u64, blocks_total: u64 },
    /// Emitted once, AFTER the transaction commits successfully. Mirrors
    /// the returned [`ImportResult`] counts so a consumer can render the
    /// final state from the channel alone.
    Complete {
        page_title: String,
        blocks_created: u64,
        properties_set: u64,
    },
}

// NOTE: the `ImportProgressSink` trait and its `tauri::ipc::Channel<…>`
// production impl stay in the `agaric` app crate (`crate::import`, an app-side
// shim that re-exports this module). The trait is a Tauri-integration seam, not
// part of the query-free parser — no function here consumes it — and keeping
// its `impl … for tauri::ipc::Channel` app-side avoids giving `agaric-engine` a
// `tauri` dependency (orphan rule: the trait is app-local there). See
// `src-tauri/src/import.rs`.

/// Which reading a file import's source is for (#6277 E1), as its front end
/// tells: a Logseq graph or an `.org` file is `LogseqOrg`, read as an outline
/// ([`parse_logseq_markdown`]), everything else `Markdown`, read as paste and
/// Edit as Markdown read text ([`parse_markdown_file`], decision 1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
pub enum ImportDialect {
    Markdown,
    LogseqOrg,
}
