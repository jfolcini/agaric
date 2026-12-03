//! The markdown block grammar (#5160): one CommonMark-shaped reading of text
//! into blocks with depth, shared by file import, Edit as Markdown and paste.

use agaric_core::base64_bytes::Base64Bytes;
use agaric_core::ulid::BlockId;
use regex::Regex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::borrow::Cow;
use std::sync::LazyLock;

mod block_lines;
mod block_refs;
mod fences_links;
mod foreign_inline;
mod front_matter;
mod outline;
mod properties;
mod task_syntax;
mod types;
mod vault;

pub use block_lines::*;
pub use block_refs::*;
pub use fences_links::*;
pub use foreign_inline::*;
pub use front_matter::*;
pub use outline::*;
pub use properties::*;
pub use task_syntax::*;
pub use types::*;
pub use vault::*;

#[cfg(test)]
mod tests;

/// Line-ending normalization in front of the YAML
/// frontmatter strip. The strip uses `find("\n---")`, so CRLF and lone-CR
/// inputs must be normalized to LF first. Tests live in their own module
/// (per the review note) to keep the regression surface explicit.
#[cfg(test)]
mod tests_l9;

/// Line soup for the grammar properties (#5160): outline lines as people type
/// and paste them. Bullets of every marker, checkboxes, headings, quotes,
/// `key:: value` lines, trailing `^words` (some shaped like block ids), three-
/// and four-backtick and `~~~` fences and prose, indented with spaces, tabs and
/// NBSP, and ended by `\n`, `\r\n` or `\r`. No line opens front matter, which
/// has its own tests. The no-silent-loss property below and the app crate's
/// buffer render→read fixpoint both read it.
#[cfg(any(test, feature = "test-util"))]
pub mod line_soup;

#[cfg(test)]
mod parse_proptest;

/// #3675 — the ordering [`detect_attachment_refs`] actually returns.
///
/// Its docstring promised plain source order, which the two-pass scan does not
/// deliver: the Obsidian-embed sweep runs to completion before the
/// markdown-image sweep and nothing sorts afterwards. The caller survey on the
/// issue found no consumer of the ordering — `insert_blocks` feeds the refs to
/// a `HashMap` tally and to a `str::replacen` rewrite keyed on each ref's own
/// `full_match`, and [`AttachmentRef`] carries no source offset — so the
/// DOCSTRING was corrected and the scan order left alone.
///
/// These tests pin the behaviour the corrected docstring now describes, so the
/// two halves cannot drift apart again silently. Own module (like `tests_l9`
/// above) to keep the regression surface explicit.
#[cfg(test)]
mod tests_attachment_ref_order_3675;

/// #6052 — `conformance/attachment-refs.vectors.json`, which
/// `import-attachments.test.ts` reads for the TypeScript pre-scan.
#[cfg(test)]
mod tests_attachment_ref_vectors_6052;

/// #4552 slice 4 — the importer half of the `listStyle` markdown round trip.
///
/// The exporter writes a block's list-ness as a marker BETWEEN the outline
/// bullet and the text (`- - foo`, `- 1. foo`), and backslash-escapes a plain
/// block whose text merely looks like one (`- \- foo`). These tests pin the
/// consuming half: the marker becomes a `listStyle` property and leaves
/// `blocks.content` bare, the escape is reversed, and the literal ordinal is
/// discarded.
#[cfg(test)]
mod tests_list_style_4552;

/// #5140 — the buffer's reading of the grammar, in the Document dialect
/// (#5691). The app crate's render→read proptests are the oracle for the whole
/// buffer; these pin each rule on its own.
#[cfg(test)]
mod tests_source_outline_5140;

#[cfg(test)]
mod tests_pasted_text_5140;

/// The block grammar (#5160 Phase 2a): one CommonMark-shaped reading for the
/// three text parsers. Each test is a probe input from the structure review,
/// named after it.
#[cfg(test)]
mod tests_block_grammar_5160;

/// Logseq/Org task syntax, read by the outline reading alone (`LogseqOrg`,
/// #5160 D7, #6277 decision 1): the keyword
/// map, the `[#A]` priority cookie, `SCHEDULED:` / `DEADLINE:` planning lines
/// and their repeater.
#[cfg(test)]
mod tests_task_syntax_5160;

/// The line probes the grammar and the renderer share (#5160): the escape set
/// for continuation and code lines, the fence runs, and the title heading an
/// import drops.
#[cfg(test)]
mod tests_line_probes_5160;

/// #6033 S6 — Logseq's image size map read into the alt's `|W` / `|WxH`.
#[cfg(test)]
mod tests_logseq_image_sizes;

/// Obsidian's stored embed syntax (https://obsidian.md/help/embeds) read into
/// Agaric's `{{embed …}}` block, and the Logseq references a folder import
/// links once every note exists.
#[cfg(test)]
mod tests_obsidian_embeds;

/// #6033 S4 — [`normalize_foreign_inline`]: Logseq's highlight and LaTeX's math
/// in Agaric's form, and everything Agaric writes itself left as it is.
#[cfg(test)]
mod tests_foreign_inline_6033;

/// Logseq's and Org's `#+BEGIN_X` … `#+END_X` blocks in a block's text, read
/// into Agaric's callout and quote.
#[cfg(test)]
mod tests_org_blocks;

/// The Document dialect's reading of the markers its writer never writes
/// (#5691 D2, D3): `*` is a bullet as `-` is, `N)` a numbered block as `N.` is,
/// `+` a block with no list style, and a checkbox after any of them a task,
/// which has no list style.
#[cfg(test)]
mod tests_document_dialect_5691;

#[cfg(test)]
mod tests_property_list_6741;

/// #6751 — an Obsidian `%%…%%` comment that is a whole block reads as a
/// `comment` callout; one inside text stays text.
#[cfg(test)]
mod tests_comment_callout;
