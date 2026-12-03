//! Code fences, Markdown link destinations and tokens, and the attachment references a block's
//! content names.

use super::*;

/// A code fence's character and the length of its opening run (CommonMark
/// § 4.5). The renderer tracks fences with the same probes as the parser, so
/// the two sides agree on where code starts and ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FenceRun {
    pub(super) ch: u8,
    pub(super) len: usize,
}

/// The fence `text` opens: three or more backticks or tildes at its start. A
/// backtick fence's info string holds no backtick, so an inline code span is
/// not one.
pub fn fence_run(text: &str) -> Option<FenceRun> {
    let ch = *text.as_bytes().first()?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let info = text.trim_start_matches(char::from(ch));
    let len = text.len() - info.len();
    (len >= 3 && !(ch == b'`' && info.contains('`'))).then_some(FenceRun { ch, len })
}

/// Whether `line` closes `fence`: a run of its character at least as long,
/// alone on the line after any indentation.
pub fn closes_fence(line: &str, fence: FenceRun) -> bool {
    let trimmed = line.trim_start();
    let rest = trimmed.trim_start_matches(char::from(fence.ch));
    trimmed.len() - rest.len() >= fence.len && rest.trim().is_empty()
}

/// The fence `line` opens as the outline reading (`LogseqOrg`) reads it: at
/// the line's own text, or at the text of its bullet past the list marker(s)
/// and checkbox, so a list-styled code block (`- - ```sh`, `- 1. ```sh`) and a
/// task whose content is a code block (`- [ ] ```sh`) open one too.
pub fn fence_opener(line: &str) -> Option<FenceRun> {
    line_fence(line, ParseMode::Import)
}

/// [`fence_opener`] for a Document buffer, which reads one list marker and no
/// task keyword (#5691).
pub fn document_fence_opener(line: &str) -> Option<FenceRun> {
    line_fence(line, ParseMode::Document)
}

fn line_fence(line: &str, mode: ParseMode) -> Option<FenceRun> {
    let trimmed = line.trim_start();
    match bullet_marker(trimmed) {
        Some((marker, rest, _)) => fence_run(bullet_body(marker, bullet_text(rest), mode).text),
        None => fence_run(trimmed),
    }
}

/// One attachment reference detected in a block's content (#1925).
///
/// Produced by [`detect_attachment_refs`]. The importer uses `original_ref` (the
/// path the token names, e.g. `assets/img.png` or `![[diagram.png]]`'s inner
/// `diagram.png`) to match against the supplied [`VaultFile`] list, and `alt`
/// to preserve the alt text or link label in the rewritten `attachment:<id>`
/// token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentRef {
    /// An image's alt text or a link's label, kept in the rewritten token.
    /// An Obsidian embed's is its image size (`|300`, `|300x200`), else empty.
    pub alt: String,
    /// The path the token names, used to match a [`VaultFile`]: an embed's name
    /// as written, an image's destination without its `<…>` and percent-decoded
    /// (`<my image.png>` and `my%20image.png` both name `my image.png`).
    pub original_ref: String,
    /// The full matched token in the source (`![[diagram.png]]`,
    /// `![alt](assets/img.png "title")` or `[label](paper.pdf)`), so the
    /// rewrite can replace it byte-for-byte.
    pub full_match: String,
}

impl AttachmentRef {
    /// Whether the ref is a link `[label](file)` rather than an embed or an
    /// image: it is rewritten as a link whatever the file, and one naming no
    /// shipped file may point anywhere, so it is not missing.
    pub fn is_link(&self) -> bool {
        !self.full_match.starts_with('!')
    }
}

/// Obsidian embed `![[file.png]]` — group 1 is the inner ref (path or basename,
/// any run of chars that is neither `]`, `|`, nor newline), group 2 the
/// optional suffix after a `|`, or after the `\|` a GFM table cell escapes it
/// as. Non-greedy.
pub(super) static OBSIDIAN_EMBED_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!\[\[([^\]\|\n]+?)(?:\\?\|([^\]\n]*))?\]\]").expect("invalid obsidian-embed regex")
});

/// An embed suffix that sizes the image, `300` or `300x200`, in the grammar
/// `parseImageAlt` (`src/lib/image-alt-size.ts`) reads after an alt's `|`.
static EMBED_SIZE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[1-9]\d*(?:x\d+)?$").expect("invalid embed-size regex"));

/// The opening of a standard markdown image `![alt](` — group 1 is the alt
/// text — or of a link `[label](` — group 2 is the label, which holds no
/// bracket, so the image in `[![a](x.png)](doc.pdf)` is read and not the link.
/// [`link_destination`] reads the rest of the token.
static MARKDOWN_LINK_OPEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!\[([^\]\n]*)\]\(|\[([^\[\]\n]*)\]\(").expect("invalid markdown-link regex")
});

/// A link's `<…>` destination, after any spaces — group 1 is the destination.
static ANGLE_DESTINATION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[^\S\n]*<([^<>\n]*)>").expect("invalid angle-destination regex")
});

/// A link's title after its destination: spaces, then `"…"`, `'…'` or `(…)`.
static LINK_TITLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"^[^\S\n]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\))"#).expect("invalid link-title regex")
});

/// A link's closing `)`, after any spaces.
static LINK_CLOSE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[^\S\n]*\)").expect("invalid link-close regex"));

/// The destination of the markdown image or link whose text after `![alt](`
/// or `[label](` is `rest`, and the length of `rest` through its closing `)`,
/// read as CommonMark reads a link destination
/// (<https://spec.commonmark.org/0.31.2/#link-destination>): a `<…>` one
/// holding no `<`, `>` or line break, or a bare one running to whitespace with
/// its parentheses balanced (`a(1).png`), then an optional title. `None` when
/// `rest` closes no image or link, as `my image.png)` does: a bare destination
/// ends at the space and `image.png` is no title. Backslash escapes are not
/// read.
fn link_destination(rest: &str) -> Option<(&str, usize)> {
    let (destination, mut after) = if let Some(caps) = ANGLE_DESTINATION_RE.captures(rest) {
        let whole = caps.get(0).expect("group 0 present");
        (
            caps.get(1).expect("group 1 present").as_str(),
            rest.get(whole.end()..)?,
        )
    } else {
        let bare = rest.trim_start_matches(|c: char| c.is_whitespace() && c != '\n');
        let mut depth = 0_usize;
        bare.find(|c: char| match c {
            '(' => {
                depth += 1;
                false
            }
            ')' if depth == 0 => true,
            ')' => {
                depth -= 1;
                false
            }
            _ => c.is_whitespace(),
        })
        .and_then(|len| bare.split_at_checked(len))
        .unwrap_or((bare, ""))
    };
    if let Some(title) = LINK_TITLE_RE.find(after) {
        after = after.get(title.end()..)?;
    }
    let close = LINK_CLOSE_RE.find(after)?;
    Some((destination, rest.len() - after.len() + close.end()))
}

/// A markdown image `![alt](destination)` or link `[text](destination)` of a
/// text, as [`markdown_link_tokens`] reads it.
pub struct MarkdownLinkToken<'a> {
    /// The byte range of the whole token.
    pub start: usize,
    pub end: usize,
    pub is_image: bool,
    /// The alt text of an image, the label of a link.
    pub text: &'a str,
    /// The raw destination, neither trimmed nor percent-decoded.
    pub destination: &'a str,
}

/// Every markdown image and link of `content`, in source order, read by
/// `MARKDOWN_LINK_OPEN_RE` and `link_destination`. Tokens in code and
/// escaped ones are included: what skips them is the caller's to say.
pub fn markdown_link_tokens(content: &str) -> impl Iterator<Item = MarkdownLinkToken<'_>> {
    let mut from = 0;
    std::iter::from_fn(move || {
        while let Some(cap) = MARKDOWN_LINK_OPEN_RE.captures_at(content, from) {
            let open = cap.get(0).expect("group 0 present");
            from = open.end();
            let Some((destination, len)) = content.get(from..).and_then(link_destination) else {
                continue;
            };
            from += len;
            let (is_image, text) = match cap.get(1) {
                Some(alt) => (true, alt),
                None => (false, cap.get(2).expect("group 2 present")),
            };
            return Some(MarkdownLinkToken {
                start: open.start(),
                end: from,
                is_image,
                text: text.as_str(),
                destination,
            });
        }
        None
    })
}

/// `true` when `reference` is one this import must NOT try to ingest as a vault
/// attachment (#1925): an absolute URL (`http://`, `https://`, `data:`), a
/// protocol-relative `//host` URL, or an already-canonical `attachment:<id>`
/// ref. Such refs are left verbatim in the content.
fn is_skippable_attachment_ref(reference: &str) -> bool {
    let r = reference.trim();
    r.starts_with("http://")
        || r.starts_with("https://")
        || r.starts_with("data:")
        || r.starts_with("//")
        || r.starts_with("attachment:")
}

/// The extensions a folder import reads as notes (`NOTE_EXTENSIONS` in
/// `src/lib/import-attachments.ts`): a link to one is a page link.
pub const NOTE_EXTENSIONS: [&str; 5] = ["md", "markdown", "mdx", "txt", "org"];

/// URL scheme at the start of a link destination (`mailto:`, `ftp:`).
pub static URL_SCHEME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9+.-]*:").expect("invalid url-scheme regex"));

/// Whether a link to the decoded `destination` may name a file the import
/// attaches: not a `#fragment`, nor a URL with a scheme, nor a note.
fn links_a_file(destination: &str) -> bool {
    let name = destination
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(destination);
    let names_note = name
        .rsplit_once('.')
        .is_some_and(|(_, ext)| NOTE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()));
    !destination.starts_with('#') && !URL_SCHEME_RE.is_match(destination) && !names_note
}

/// Detect attachment references in one block's `content` (#1925).
///
/// Handles four inbound shapes, mirroring the tag/wiki-link detection style in
/// `commands::pages::markdown`:
///   * Obsidian embed — `![[file.png]]` (a `|300` size kept as the alt, any
///     other `|display` suffix dropped),
///   * standard markdown image — `![alt](relative/path.png)`, its destination
///     read by `link_destination` and percent-decoded,
///   * Logseq/relative asset paths captured by the markdown-image form above
///     (`![alt](assets/...)`),
///   * a link to a file — `[label](paper.pdf)`, read as an image is.
///
/// SKIPS, leaving the token verbatim:
///   * absolute / protocol-relative URLs and `data:` URIs,
///   * already-canonical `attachment:<id>` refs,
///   * a link to a `#fragment`, to a URL with a scheme (`mailto:`) or to a
///     note (`links_a_file`),
///   * any ref inside an inline-code span (`` `...` ``); the CALLER skips whole
///     `is_code` fenced blocks before calling this (mirroring the #1924
///     inline-tag pre-pass), so this function need not re-check `is_code`.
///
/// Returns every Obsidian embed first (in source order), then every markdown
/// image and link (in source order) — **not** overall source order (#3675).
/// The embed scan runs to completion over the whole document before the image
/// scan starts and nothing sorts afterwards, so an image that appears *before*
/// an embed still comes back second.
///
/// That grouping is a scan artefact rather than a contract, and this docstring
/// used to promise plain source order instead. The promise was the wrong half:
/// nothing depends on the ordering. The sole production caller
/// (`commands::pages::markdown::insert_blocks`) forwards the refs to an
/// order-independent read-count tally (`ingest_read_counts`, which folds them
/// into a `HashMap`) and to a rewrite that replaces each ref's OWN
/// [`AttachmentRef::full_match`] token via `str::replacen`, so which row is
/// visited first cannot change the rewritten content. [`AttachmentRef`] also
/// carries no source offset, so a caller could not re-sort by position even if
/// it wanted to. Pinned by `tests_attachment_ref_order_3675` at the bottom of
/// this file — do not start relying on the order without first making it a real
/// contract (merge the two scans, or sort by match start).
///
/// The inline-code skip reuses the same single-backtick pairing the importer's
/// #1924 helpers use.
pub fn detect_attachment_refs(content: &str, code_spans: &[(usize, usize)]) -> Vec<AttachmentRef> {
    let in_code = |pos: usize| code_spans.iter().any(|&(s, e)| pos >= s && pos < e);
    let mut refs: Vec<AttachmentRef> = Vec::new();

    // Obsidian embeds first. Their `![[...]]` shape cannot also match the
    // markdown-image regex (which requires `(` after `]`), so the two scans do
    // not double-count.
    for cap in OBSIDIAN_EMBED_RE.captures_iter(content) {
        let whole = cap.get(0).expect("group 0 present");
        if in_code(whole.start()) {
            continue;
        }
        let inner = cap[1].trim();
        if inner.is_empty() || is_skippable_attachment_ref(inner) {
            continue;
        }
        // A suffix that is no size is Obsidian's display text, which Agaric
        // has no place for.
        let alt = match cap.get(2) {
            Some(size) if EMBED_SIZE_RE.is_match(size.as_str()) => format!("|{}", size.as_str()),
            _ => String::new(),
        };
        refs.push(AttachmentRef {
            alt,
            original_ref: inner.to_string(),
            full_match: whole.as_str().to_string(),
        });
    }

    // Standard markdown images and links.
    for token in markdown_link_tokens(content) {
        if in_code(token.start) {
            continue;
        }
        let url = token.destination.trim();
        if url.is_empty() || is_skippable_attachment_ref(url) {
            continue;
        }
        let original_ref = percent_decode(url);
        if !token.is_image && !links_a_file(&original_ref) {
            continue;
        }
        let Some(full_match) = content.get(token.start..token.end) else {
            continue;
        };
        refs.push(AttachmentRef {
            alt: token.text.to_string(),
            original_ref,
            full_match: full_match.to_string(),
        });
    }

    refs
}

/// Whether the token at byte `pos` of `content` is escaped: an odd run of
/// backslashes before it makes it text, an even run is literal backslashes
/// before a token (#5160 N3).
pub fn is_escaped(content: &str, pos: usize) -> bool {
    content.as_bytes()[..pos]
        .iter()
        .rev()
        .take_while(|&&b| b == b'\\')
        .count()
        % 2
        == 1
}
