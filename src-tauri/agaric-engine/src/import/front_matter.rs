//! YAML front matter: its fence, scalars, flow and block sequences, and block scalars.

use super::*;
use agaric_core::text_utils::strip_yaml_quotes;

/// Excise a leading YAML frontmatter block from already-EOL-normalized
/// markdown and parse it into page-property pairs.
///
/// Returns the markdown with the fenced block removed; `frontmatter`,
/// `list_items` (real item boundaries for sequence-valued keys), `text` (the
/// lines no property can hold) and `warnings` are appended in place. Two fence
/// positions are accepted (see the call site): the very top of the file, or immediately after a single
/// leading `# Heading` line (Agaric's older export shape). In the latter case
/// the heading line is left in the returned body. An unterminated fence is
/// treated as plain content (returns the input unchanged, no properties), and
/// so is one whose text names no key.
pub(super) fn strip_frontmatter<'a>(
    normalized: &'a str,
    names: &PropertyNames,
    frontmatter: &mut Vec<(String, String)>,
    list_items: &mut std::collections::HashMap<String, Vec<String>>,
    text: &mut Vec<String>,
    warnings: &mut Vec<String>,
) -> std::borrow::Cow<'a, str> {
    use std::borrow::Cow;
    // Helper: given a slice that begins exactly at an opening `---` fence,
    // parse the fenced block and return the byte length consumed (through the
    // closing `\n---` and its line), or `None` if there is no closing fence.
    let parse_fence = |slice: &str,
                       frontmatter: &mut Vec<(String, String)>,
                       list_items: &mut std::collections::HashMap<String, Vec<String>>,
                       text: &mut Vec<String>,
                       warnings: &mut Vec<String>|
     -> Option<usize> {
        let (yaml, consumed) = foreign_front_matter_fence(slice, true, names)?;
        let (pairs, unread) = parse_frontmatter(yaml, names, list_items, warnings);
        frontmatter.extend(pairs);
        text.extend(unread);
        Some(consumed)
    };

    // Case 1: fence at the very top of the file.
    if normalized.starts_with("---") {
        if let Some(after_fence) = parse_fence(normalized, frontmatter, list_items, text, warnings)
            .and_then(|consumed| normalized.get(consumed..))
        {
            return Cow::Owned(after_fence.to_string());
        }
        return Cow::Borrowed(normalized);
    }

    // Case 2: a single leading `# Heading` line, then (optionally blank
    // lines) the fence — Agaric's older export shape. Find the heading line, scan
    // past blank lines, and if a fence opens there, excise it while keeping
    // the heading line + any following body.
    if normalized.starts_with("# ") {
        let heading_end = normalized.find('\n').map_or(normalized.len(), |n| n + 1);
        let (heading, rest) = normalized.split_at(heading_end);
        // Skip blank lines between the heading and a possible fence. The
        // blank lines between heading and fence (and any after the fence) are
        // immaterial — the line-based parser skips blanks.
        let trimmed_rest = rest.trim_start_matches('\n');
        if trimmed_rest.starts_with("---") {
            // Parse the candidate fence into SCRATCH buffers first.
            // A legitimate Logseq/Obsidian note can begin with an ATX heading
            // (`# Something`) of genuine content, then later carry a `---…---`
            // pair that is a thematic break / section divider, not page
            // frontmatter. Excising that pair as "frontmatter" would silently
            // delete content. We only treat the fenced block as frontmatter if
            // it yields at least one valid `key: value` pair — the exact shape
            // Agaric's older exports emitted when they wrote frontmatter (they
            // never emitted an empty fence). A `---…---` pair containing no
            // scalar pairs is left in place as content.
            let mut scratch_fm: Vec<(String, String)> = Vec::new();
            let mut scratch_list_items: std::collections::HashMap<String, Vec<String>> =
                std::collections::HashMap::new();
            let mut scratch_text: Vec<String> = Vec::new();
            let mut scratch_warn: Vec<String> = Vec::new();
            if let Some(after_fence) = parse_fence(
                trimmed_rest,
                &mut scratch_fm,
                &mut scratch_list_items,
                &mut scratch_text,
                &mut scratch_warn,
            )
            .and_then(|consumed| trimmed_rest.get(consumed..))
                && !scratch_fm.is_empty()
            {
                frontmatter.extend(scratch_fm);
                list_items.extend(scratch_list_items);
                text.extend(scratch_text);
                warnings.extend(scratch_warn);
                // Reassemble: heading line + the body after the fence.
                let mut out = String::with_capacity(heading.len() + after_fence.len());
                out.push_str(heading);
                out.push_str(after_fence);
                return Cow::Owned(out);
            }
        }
    }

    Cow::Borrowed(normalized)
}

/// The YAML of a front matter fence opening `slice`, and the bytes the fence
/// takes through its closing `---` line, or `None` when no `---` line closes
/// it.
pub fn front_matter_fence(slice: &str) -> Option<(&str, usize)> {
    let after_open = slice.strip_prefix("---")?;
    let (yaml, after_close) = after_open.split_once("\n---")?;
    // Through the rest of the closing line, its line break included, so what
    // follows starts clean.
    let rest = after_close.split_once('\n').map_or("", |(_, rest)| rest);
    Some((yaml, slice.len() - rest.len()))
}

/// [`front_matter_fence`] for text from outside Agaric, where two rules around
/// the page's own text look like one: `None` too when a line of the fence is
/// unread and none names a key. A name with spaces may be the start of a
/// sentence, so it counts as a key only when every line is read and
/// `spaced_names` says so: a paste, which drops front matter, does not.
pub fn foreign_front_matter_fence<'a>(
    slice: &'a str,
    spaced_names: bool,
    names: &PropertyNames,
) -> Option<(&'a str, usize)> {
    let (yaml, len) = front_matter_fence(slice)?;
    let (mut list_items, mut warnings) = (std::collections::HashMap::new(), Vec::new());
    let scan = scan_frontmatter(yaml, names, &mut list_items, &mut warnings, true);
    let all_read = scan.unread.is_none() && (spaced_names || !scan.named_with_spaces);
    (scan.named_a_key || all_read).then_some((yaml, len))
}

/// Parse a YAML inline flow sequence (`[a, b, "c, d"]`) into its individual
/// items, IN ORDER, item boundaries preserved. Items are
/// split on top-level commas (commas inside a quoted item do NOT split; a quote
/// opens one only at its start, so `O'Brien` is plain text), each item is
/// trimmed and unquoted via [`flow_item`], and empty items are dropped.
///
/// Callers that only need the canonical display/round-trip scalar (the same
/// shape an exported `aliases: a, b` would carry) join the returned items
/// with `", "` themselves — but a caller that needs the REAL item boundaries
/// (e.g. to write one row per alias/tag) must use the returned `Vec`
/// directly rather than re-splitting the joined scalar on `,`, which cannot
/// distinguish an item containing a literal comma (`"Beta, Inc"`) from two
/// separate items (`"Beta"`, `"Inc"`).
fn parse_flow_sequence_items(raw: &str) -> Vec<String> {
    let inner = raw
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(raw);
    let mut items: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_quote: Option<char> = None;
    let mut prev_backslash = false;
    for c in inner.chars() {
        match in_quote {
            Some(q) => {
                current.push(c);
                if c == q && !(q == '"' && prev_backslash) {
                    in_quote = None;
                }
                prev_backslash = q == '"' && c == '\\' && !prev_backslash;
            }
            None => match c {
                // At the item's start, or closing and reopening it, as the `''`
                // of a single-quoted item does.
                '"' | '\''
                    if current
                        .trim_start()
                        .chars()
                        .next()
                        .is_none_or(|first| first == c) =>
                {
                    in_quote = Some(c);
                    current.push(c);
                    prev_backslash = false;
                }
                ',' => {
                    let item = flow_item(&current);
                    if !item.is_empty() {
                        items.push(item);
                    }
                    current.clear();
                }
                _ => current.push(c),
            },
        }
    }
    let item = flow_item(&current);
    if !item.is_empty() {
        items.push(item);
    }
    items
}

/// One flow-sequence item, trimmed and unquoted. A double-quoted item also
/// loses the `\\` and `\"` escapes the exporter's `yaml_flow_item` writes;
/// any other backslash stays as written.
fn flow_item(raw: &str) -> String {
    let raw = raw.trim();
    let Some(inner) = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return strip_yaml_quotes(raw).to_string();
    };
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        match (c, chars.peek()) {
            ('\\', Some(&escaped @ ('\\' | '"'))) => {
                out.push(escaped);
                chars.next();
            }
            _ => out.push(c),
        }
    }
    out
}

/// One inline front-matter scalar, unquoted. A double-quoted value also loses
/// the `\\`, `\r` and `\n` escapes the exporter's `yaml_scalar_emit` writes;
/// any other backslash stays as written.
fn front_matter_scalar(raw: &str) -> String {
    let Some(inner) = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return strip_yaml_quotes(raw).to_string();
    };
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        let decoded = match (c, chars.peek()) {
            ('\\', Some('\\')) => '\\',
            ('\\', Some('r')) => '\r',
            ('\\', Some('n')) => '\n',
            _ => {
                out.push(c);
                continue;
            }
        };
        out.push(decoded);
        chars.next();
    }
    out
}

/// One open YAML block scalar. When a key line ends with a `|` / `>`
/// indicator, the subsequent MORE-INDENTED lines are continuation content
/// belonging to that key — valid YAML, NOT invalid top-level lines. They are
/// captured here, joined into a single scalar value, and committed on the
/// first line that dedents out of the block (or at end of input) by
/// [`FrontmatterScan::commit_block`]. Lifted to module scope (de-nested from
/// [`parse_frontmatter`]) for readability; kept private to this module.
struct BlockScalar {
    key: String,
    folded: bool,
    /// Indentation (in spaces) of the key line that opened the block.
    /// Continuation lines must be indented MORE than this.
    key_indent: usize,
    /// Indentation of the first continuation line — the block's content
    /// indentation, stripped uniformly from each captured line.
    content_indent: Option<usize>,
    lines: Vec<String>,
}

/// Leading-space count of a raw (untrimmed) line. Tabs are treated as a
/// single column; frontmatter is space-indented in practice (the exporter
/// emits spaces), and this is only used for relative indent comparisons.
fn frontmatter_indent_of(raw: &str) -> usize {
    raw.chars().take_while(|c| *c == ' ' || *c == '\t').count()
}

/// One open YAML block-style sequence: a `key:` line with no inline
/// value, followed by `- item` lines. Items are collected here and committed
/// as a single comma-joined scalar — the same canonical representation the
/// inline flow-sequence (`[a, b]`) path produces — so block-style and flow
/// `aliases:`/`tags:` both round-trip through single-value property storage.
struct PendingSeq {
    key: String,
    items: Vec<String>,
}

/// State threaded through the [`parse_frontmatter`] line scan: the parsed
/// pairs plus the de-dup set, the lines kept as text, and whichever multi-line
/// construct (block scalar, block sequence, entry kept as text) is currently
/// open. Grouped into
/// one value so each step of the scan is a method instead of a free function
/// taking eight `&mut` arguments.
pub(super) struct FrontmatterScan<'a> {
    pub(super) pairs: Vec<(String, String)>,
    seen: std::collections::HashSet<String>,
    list_items: &'a mut std::collections::HashMap<String, Vec<String>>,
    warnings: &'a mut Vec<String>,
    block: Option<BlockScalar>,
    pending_seq: Option<PendingSeq>,
    /// The lines no property can hold, which an import keeps as text.
    pub(super) text: Vec<String>,
    /// The indentation of the entry last kept as text, while its own list
    /// items and deeper lines may follow.
    text_entry: Option<usize>,
    /// The line being scanned, counted from 0.
    line: usize,
    /// The line each key was read from.
    pub(super) key_lines: std::collections::HashMap<String, usize>,
    /// The first line no page property is read from, and why, which a source
    /// buffer's save refuses.
    pub(super) unread: Option<(usize, String)>,
    /// Whether a line named a property key as it is, read or not.
    named_a_key: bool,
    /// Whether a line named one but for its spaces.
    named_with_spaces: bool,
    /// A file's front matter, which reads the [`FILE_KEYS`].
    file: bool,
    names: &'a PropertyNames,
}

impl<'a> FrontmatterScan<'a> {
    fn new(
        list_items: &'a mut std::collections::HashMap<String, Vec<String>>,
        warnings: &'a mut Vec<String>,
        file: bool,
        names: &'a PropertyNames,
    ) -> Self {
        Self {
            pairs: Vec::new(),
            seen: std::collections::HashSet::new(),
            list_items,
            warnings,
            block: None,
            pending_seq: None,
            text: Vec::new(),
            text_entry: None,
            line: 0,
            key_lines: std::collections::HashMap::new(),
            unread: None,
            named_a_key: false,
            named_with_spaces: false,
            file,
            names,
        }
    }

    /// Note the line being scanned as one no page property is read from.
    fn note_unread(&mut self, why: String) {
        self.unread.get_or_insert((self.line, why));
    }

    /// Keep `line`, untrimmed `raw`, as text: `why` is what it is instead of a
    /// property. The lines that belong to it follow it
    /// ([`Self::absorb_text_line`]).
    fn keep_as_text(&mut self, line: &str, raw: &str, why: &str) {
        self.note_unread(format!("`{line}` {why}"));
        self.warnings
            .push(format!("front matter `{line}` was kept as text: it {why}"));
        self.text.push(line.to_string());
        self.text_entry = Some(frontmatter_indent_of(raw));
    }

    /// Append the untrimmed `raw` to the entry kept as text before it when it
    /// is one of its list items or indented below it.
    fn absorb_text_line(&mut self, raw: &str) -> bool {
        let line = raw.trim();
        let belongs = self
            .text_entry
            .is_some_and(|indent| is_sequence_item(line) || frontmatter_indent_of(raw) > indent);
        if belongs {
            self.text.push(raw.trim_end().to_string());
        } else {
            self.text_entry = None;
        }
        belongs
    }

    /// Commit `key`'s value into `pairs`. A key keeps its FIRST value: a later
    /// one is kept as text, with a warning. Returns whether it was the first.
    fn commit(&mut self, key: String, value: String) -> bool {
        if self.seen.insert(key.clone()) {
            self.pairs.push((key, value));
            return true;
        }
        let kept = if value.is_empty() {
            ""
        } else {
            self.text.push(format!("{key}: {value}"));
            ", and the other as text"
        };
        self.warnings.push(format!(
            "frontmatter key '{key}' appears more than once; keeping the first value{kept}"
        ));
        false
    }

    /// Commit a finished block scalar, joining its captured continuation
    /// lines. Literal (`|`) joins with newlines; folded (`>`) joins with
    /// spaces. Chomping (`-`/`+`) is accepted at parse time but has no effect on
    /// the joined value: it is never given a trailing newline (we never append
    /// one), so clip/keep/strip all yield the same newline-free text.
    fn commit_block(&mut self, b: BlockScalar) {
        let joined = b.lines.join(if b.folded { " " } else { "\n" });
        self.commit(b.key, joined);
    }

    /// Commit a finished block-style sequence, joining its items into a
    /// comma-separated scalar. A sequence with no items (`key:` with nothing
    /// following) commits as an empty scalar. The unjoined items are ALSO
    /// recorded into `list_items` so a consumer needing exact item boundaries
    /// (an item may itself contain a literal comma) doesn't have to re-split
    /// the lossy joined scalar.
    fn commit_seq(&mut self, seq: PendingSeq) {
        let joined = seq.items.join(", ");
        if self.commit(seq.key.clone(), joined) && !seq.items.is_empty() {
            self.list_items.insert(seq.key, seq.items);
        }
    }

    /// While a block scalar is open, a MORE-INDENTED (or blank) line is
    /// continuation content and must NOT be mis-counted as invalid: capture it
    /// and report `true`. A line indented at-or-below the opening key ends the
    /// block — it is committed here and `false` is reported so the caller
    /// re-processes the line as an ordinary frontmatter line.
    fn absorb_block_scalar_line(&mut self, raw: &str) -> bool {
        let Some(b) = self.block.as_mut() else {
            return false;
        };
        let raw_indent = frontmatter_indent_of(raw);
        let is_blank = raw.trim().is_empty();
        // Blank lines inside a block are part of the scalar (a blank line
        // is only a terminator at-or-below the key indent — but a blank
        // line carries no indent, so treat it as continuation while the
        // block is open).
        if is_blank || raw_indent > b.key_indent {
            let content_indent = *b.content_indent.get_or_insert(raw_indent);
            // Strip the uniform block indentation; a line shorter than the
            // content indent (a blank line) strips to nothing.
            b.lines.push(raw.chars().skip(content_indent).collect());
            return true;
        }
        let finished = self.block.take().expect("block present");
        self.commit_block(finished);
        false
    }

    /// Append a `- item` block-sequence element to the open sequence, so
    /// block-style `aliases:` / `tags:` round-trip exactly as the inline
    /// `[a, b]` form does. A `- item` with NO open sequence (a stray bullet)
    /// is kept as text. A bare `-` (empty element) is a
    /// no-op element.
    fn absorb_sequence_item(&mut self, line: &str, raw: &str) {
        let Some(seq) = self.pending_seq.as_mut() else {
            self.keep_as_text(line, raw, "is a list item under no key");
            return;
        };
        let item = strip_yaml_quotes(line.strip_prefix("- ").unwrap_or("").trim());
        if !item.is_empty() {
            seq.items.push(item.to_string());
        }
    }

    /// Parse one ordinary frontmatter line — a `key: value` scalar, a
    /// block-scalar header, a flow sequence/mapping, or the `key:` that opens
    /// a block sequence. `raw` is the untrimmed line, needed for the
    /// block-scalar key indent.
    fn parse_entry_line(&mut self, line: &str, raw: &str) {
        let Some((key_raw, value_raw)) = line.split_once(':') else {
            // No colon: not a `key: value` scalar (e.g. a stray scalar or
            // malformed line).
            self.keep_as_text(line, raw, "is not a `key: value` line");
            return;
        };
        // A name's spaces are hyphens: `Reading time` is `Reading-time`.
        let spaced = key_raw.trim().contains(char::is_whitespace);
        let name = key_raw.split_whitespace().collect::<Vec<_>>().join("-");
        // Obsidian's older singular keys name the page's aliases and tags.
        let key = match name.as_str() {
            "alias" => "aliases",
            "tag" => "tags",
            key => key,
        };
        let Some(key) = self.names.key(key) else {
            self.keep_as_text(line, raw, UNREADABLE_NAME);
            return;
        };
        self.named_a_key |= !spaced;
        self.named_with_spaces |= spaced;
        if is_reserved_line_key(key) && !(self.file && file_reads(key, true)) {
            self.note_unread(format!("`{key}` is kept by the app, not the front matter"));
            self.keep_as_text(line, raw, RESERVED_NAME);
            return;
        }
        if self.key_lines.contains_key(key) {
            self.note_unread(format!("`{key}` is written twice"));
        } else {
            self.key_lines.insert(key.to_string(), self.line);
        }
        let value_trimmed = value_raw.trim();
        // Block-scalar indicator: `key: |`, `key: >`, with optional
        // chomping (`-`/`+`) and/or a one-digit indentation indicator, e.g.
        // `|-`, `>+`, `|2`, `>2-`. The subsequent more-indented lines are the
        // value and must not be mis-counted as invalid. Open a block instead
        // of treating the (empty) inline value as a scalar.
        if let Some(spec) = parse_block_scalar_indicator(value_trimmed) {
            self.block = Some(BlockScalar {
                key: key.to_string(),
                folded: spec.folded,
                key_indent: frontmatter_indent_of(raw),
                content_indent: None,
                lines: Vec::new(),
            });
            return;
        }
        // Inline flow-sequence syntax (`[a, b]`). The exporter writes
        // `aliases: [..]` / `tags: [..]` as YAML flow sequences, so dropping
        // them would silently lose every exported alias/tag on re-import.
        // Committed exactly like a block-style sequence: the
        // items join into a single canonical scalar (`a, b`) — the SAME shape
        // a re-export of the resulting text property would emit — so the value
        // round-trips through the existing single-value property storage
        // (`set_property_in_tx` stamps one row per key; duplicate keys would
        // collapse under its INSERT-OR-REPLACE, so multiple pairs are NOT a
        // viable representation — one joined value is). A flow MAPPING
        // (`{a: b}`) has no single sensible scalar projection and is kept
        // as text.
        if value_trimmed.starts_with('[') && value_trimmed.ends_with(']') {
            self.commit_seq(PendingSeq {
                key: key.to_string(),
                items: parse_flow_sequence_items(value_trimmed),
            });
            return;
        }
        if value_trimmed.starts_with('{') && value_trimmed.ends_with('}') {
            self.keep_as_text(line, raw, "is a mapping, which a property cannot hold");
            return;
        }

        let value = front_matter_scalar(value_trimmed);
        // An empty inline value (`key:`) may be the header of a block-style
        // sequence whose `- item` elements follow on subsequent lines.
        // Open a pending sequence keyed on this line; `absorb_sequence_item`
        // appends to it, and the next non-sequence line (or end of input)
        // commits it. A `key:` with no following `- item` lines commits as an
        // empty scalar (unchanged behaviour).
        if value.is_empty() {
            self.pending_seq = Some(PendingSeq {
                key: key.to_string(),
                items: Vec::new(),
            });
            return;
        }
        self.commit(key.to_string(), value);
    }

    /// Flush whatever is still open at end of input.
    fn finish(&mut self) {
        if let Some(b) = self.block.take() {
            self.commit_block(b);
        }
        if let Some(seq) = self.pending_seq.take() {
            self.commit_seq(seq);
        }
    }
}

/// Why a page property under a reserved key is text.
pub(super) const RESERVED_NAME: &str = "names a property the app keeps for itself";

/// Why a front matter line whose name no property key can be is text.
const UNREADABLE_NAME: &str =
    "has a name that is not 1 to 64 of the letters a to z, digits, `-` and `_`";

/// Whether the trimmed `line` is a YAML block-sequence element.
fn is_sequence_item(line: &str) -> bool {
    line.starts_with("- ") || line == "-"
}

/// Parse a leading YAML frontmatter block into page-property pairs, and the
/// lines no property can hold.
///
/// This is a deliberately HAND-ROLLED parser over a fixed YAML *subset* — not
/// a general YAML implementation — chosen to avoid pulling in a YAML crate for
/// the narrow round-trip the exporter produces. The supported (parsed) grammar
/// is frozen as:
///   * top-level `key: value` scalars (split on the FIRST `:` only), the
///     spaces inside a key read as hyphens;
///   * single- or double-quoted scalar values (one matching layer stripped);
///   * inline flow sequences `key: [a, b]` (joined to a comma-separated
///     scalar; quoted items split on top-level commas only);
///   * block-style sequences (`key:` then `- item` lines, joined identically);
///   * block scalars `key: |` / `key: >` with optional chomping (`-`/`+`) and
///     a one-digit indent indicator (`|2`, `>2-`, …) — literal blocks join
///     with newlines, folded blocks with spaces.
///
/// Explicitly REJECTED shapes are kept as text, each with a warning naming it:
/// stray block-sequence items `- item` with no owning `key:`, inline flow MAPPINGS `{a: b}`, nested maps, and anchors/aliases (`&a`/`*a`,
/// which fail the `key: value` scalar test), and reserved/exporter-managed keys
/// (see [`FRONTMATTER_RESERVED_KEYS`]). Duplicate keys
/// keep the FIRST value, warn, and keep the others as text.
pub(super) fn parse_frontmatter(
    yaml: &str,
    names: &PropertyNames,
    list_items: &mut std::collections::HashMap<String, Vec<String>>,
    warnings: &mut Vec<String>,
) -> (Vec<(String, String)>, Vec<String>) {
    let scan = scan_frontmatter(yaml, names, list_items, warnings, true);
    (scan.pairs, scan.text)
}

/// [`parse_frontmatter`]'s scan, finished, so a source buffer can read which
/// line each key came from and which line no key did; `file` reads a file's
/// front matter, a buffer's otherwise.
pub(super) fn scan_frontmatter<'a>(
    yaml: &str,
    names: &'a PropertyNames,
    list_items: &'a mut std::collections::HashMap<String, Vec<String>>,
    warnings: &'a mut Vec<String>,
    file: bool,
) -> FrontmatterScan<'a> {
    let mut scan = FrontmatterScan::new(list_items, warnings, file, names);
    for (index, raw) in yaml.lines().enumerate() {
        scan.line = index;
        if scan.absorb_block_scalar_line(raw) {
            continue;
        }
        let line = raw.trim();
        if line.is_empty() || scan.absorb_text_line(raw) || line.starts_with('#') {
            continue;
        }
        // A bare `- item` line is a YAML block-sequence element belonging to a
        // preceding `key:` with no inline value.
        if is_sequence_item(line) {
            scan.absorb_sequence_item(line, raw);
            continue;
        }
        // Any non-sequence line ends an open block-style sequence: commit it
        // before processing this line as an ordinary frontmatter entry.
        if let Some(seq) = scan.pending_seq.take() {
            scan.commit_seq(seq);
        }
        scan.parse_entry_line(line, raw);
    }
    scan.finish();
    scan
}

/// Parsed YAML block-scalar header: the `|` / `>` indicator after a
/// `key:`, with optional chomping and indentation indicators.
pub(super) struct BlockScalarSpec {
    /// `true` for a folded block (`>`); `false` for a literal block (`|`).
    pub(super) folded: bool,
}

/// Recognise a YAML block-scalar indicator as the inline value of a `key:`
/// line. Accepts `|`, `>`, optionally followed (in either order, per the YAML
/// spec) by a chomping indicator (`-`/`+`) and/or a single indentation digit
/// (`1`–`9`), e.g. `|`, `>-`, `|+`, `|2`, `>2-`. A trailing line comment
/// (`# …`) is tolerated. Returns `None` for any other value (a normal scalar).
///
/// The chomping indicator is ACCEPTED (so `|-`/`>+`/`|2` still parse as block
/// scalars) but DISCARDED: the captured value is always joined without a
/// trailing newline, so clip/keep/strip would yield identical text — there is
/// nothing for the bool to influence.
pub(super) fn parse_block_scalar_indicator(value: &str) -> Option<BlockScalarSpec> {
    // Drop a trailing comment so `| # literal block` still parses.
    let head = match value.split_once('#') {
        Some((before, _)) => before.trim_end(),
        None => value,
    };
    let mut chars = head.chars();
    let folded = match chars.next()? {
        '|' => false,
        '>' => true,
        _ => return None,
    };
    for c in chars {
        match c {
            '-' | '+' => {}   // chomping indicator — accepted, discarded
            '1'..='9' => {}   // explicit indentation indicator — accepted
            _ => return None, // anything else: not a block-scalar header
        }
    }
    Some(BlockScalarSpec { folded })
}
