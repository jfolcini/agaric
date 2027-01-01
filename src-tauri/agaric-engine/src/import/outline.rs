//! The entry points: a file, a vault note, a buffer or a paste read into blocks, with their page
//! properties.

use super::*;

/// Parse a Logseq or Org file (`ImportDialect::LogseqOrg`) into a list of
/// blocks with depth, by the block grammar `parse_block_lines` describes as an
/// outline: one block per list item, heading,
/// paragraph and fence, nested by the content column, headings owning what
/// follows them. Logseq's continuation lines and `key:: value` property lines
/// attach to the block indentation says owns them; a property with no
/// owner is dropped with a warning. Leading YAML frontmatter, and Logseq's
/// `key:: value` lines before the first block, become page properties.
/// Logseq's bookkeeping is read (`read_logseq_bookkeeping`) and its
/// `:LOGBOOK:` drawers dropped, and a `((uuid))` reference to no block of the
/// file is stripped.
pub fn parse_logseq_markdown(content: &str) -> ParseOutput {
    parse_file(
        content,
        ImportDialect::LogseqOrg,
        false,
        PropertyNames::NONE,
    )
}

/// A file as an import into a space whose names are `names` reads it:
/// [`parse_markdown_file`]'s reading of a Markdown one, and of a Logseq or Org
/// one [`parse_vault_markdown`]'s as a note of a folder (`in_vault`) and
/// [`parse_logseq_markdown`]'s alone.
pub fn parse_file(
    content: &str,
    dialect: ImportDialect,
    in_vault: bool,
    names: &PropertyNames,
) -> ParseOutput {
    match dialect {
        ImportDialect::Markdown => parse_import(content, ParseMode::Document, false, names),
        ImportDialect::LogseqOrg => parse_import(content, ParseMode::Import, in_vault, names),
    }
}

/// [`parse_logseq_markdown`] for a note of a folder import: a `((uuid))`
/// reference to no block of the file is kept, for `link_import_anchors` to
/// link once the note naming it is imported.
pub fn parse_vault_markdown(content: &str) -> ParseOutput {
    parse_file(content, ImportDialect::LogseqOrg, true, PropertyNames::NONE)
}

/// A Markdown file as an import reads it: its blocks as a
/// paste reads text ([`parse_pasted_text`]), so a heading owns nothing, `- x`
/// is a bulleted block and a bare `TODO` is text, but with the front matter
/// and the `key:: value` lines before the first block the page's properties,
/// as [`parse_logseq_markdown`] reads them, and a trailing `^word` its
/// block's anchor, which an Obsidian link may name.
pub fn parse_markdown_file(content: &str) -> ParseOutput {
    parse_file(content, ImportDialect::Markdown, false, PropertyNames::NONE)
}

/// `text` less a leading byte order mark, which some editors and clients
/// write: left in, it is text, and front matter after it is not read.
fn without_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// A file read in `mode`, its leading front matter and `key:: value` lines the
/// page's: the outline reading of [`parse_logseq_markdown`], keeping every
/// `((uuid))` reference when `keep_refs`, or the Document reading of
/// [`parse_markdown_file`].
fn parse_import(
    content: &str,
    mode: ParseMode,
    keep_refs: bool,
    names: &PropertyNames,
) -> ParseOutput {
    // Normalize line endings BEFORE any other parsing. The frontmatter strip
    // below uses `find("\n---")`, which is fragile against CRLF (works only
    // because `\n---` is a substring of `\r\n---`) and outright broken for
    // CR-only files (classic Mac), where no `\n` exists at all and the entire
    // frontmatter would otherwise be retained as block content. Doing this
    // first also lets `body.lines()` and the indent calculation see clean
    // Lines without stray `\r` characters.
    // Tabs stay: `indent_columns` reads one to its tab stop, and a fence keeps
    // its lines verbatim.
    let normalized = without_bom(content)
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    // Capture + parse a leading YAML frontmatter block. The exporter
    // (`export_page_markdown_inner`) emits page properties as scalar
    // `key: value` lines between a `---` fence pair, so the importer strips
    // the block AND parses it into `(key, value)` pairs that the apply path
    // stamps back onto the page block (discarding it would be an
    // export↔import asymmetry).
    //
    // The fence may appear in two positions:
    //   1. At the very top of the file (the conventional Markdown / Logseq
    //      frontmatter position, and Agaric's own export's), or
    //   2. Immediately after a leading `# Heading` line — the shape Agaric's
    //      older exports wrote (`# Title\n\n---\n…\n---\n\n`), which keep
    //      importing.
    // In case 2 the heading line is preserved in `body` (it becomes a
    // depth-0 content block exactly as before); only the fenced block is
    // excised. An unclosed `---` is treated as plain content (no
    // frontmatter), matching the prior strip behaviour.
    let mut frontmatter_warnings: Vec<String> = Vec::new();
    let mut frontmatter: Vec<(String, String)> = Vec::new();
    let mut frontmatter_list_items: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let mut frontmatter_text: Vec<String> = Vec::new();
    let normalized = strip_frontmatter(
        &normalized,
        names,
        &mut frontmatter,
        &mut frontmatter_list_items,
        &mut frontmatter_text,
        &mut frontmatter_warnings,
    );

    let body = strip_leading_properties(&normalized, names, |_, key, value| {
        if !push_page_property(key, value, &mut frontmatter, &mut frontmatter_list_items) {
            let (line, warning) = reserved_page_property(key, value);
            frontmatter_text.push(line);
            frontmatter_warnings.push(warning);
        }
    });

    let mut warnings = frontmatter_warnings;
    let reading = Reading {
        mode,
        foreign: true,
        file: true,
        id_lines: None,
        names,
    };
    let mut blocks = parse_outline(body, reading, keep_refs, &mut warnings);
    let collapsed = match mode {
        ParseMode::Import => read_logseq_bookkeeping(&mut blocks),
        ParseMode::Document => Vec::new(),
    };

    ParseOutput {
        blocks,
        frontmatter,
        frontmatter_list_items,
        frontmatter_text,
        frontmatter_lines: std::collections::HashMap::new(),
        frontmatter_refusal: None,
        collapsed,
        warnings,
    }
}

/// Logseq's page properties: the `key:: value` lines before the
/// first block, blank lines between them included, each handed to `read` with
/// its line's index. Returns the text after them. A bullet is the first block,
/// even one reading `- :: value`, whose `-` is a valid key.
fn strip_leading_properties<'a>(
    body: &'a str,
    names: &PropertyNames,
    mut read: impl FnMut(usize, &str, &str),
) -> &'a str {
    let mut rest = body;
    let mut index = 0;
    while !rest.is_empty() {
        let (line, after) = rest.split_once('\n').unwrap_or((rest, ""));
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            let Some((key, value)) = split_property_line(trimmed, names)
                .filter(|(_, value)| !value.trim().is_empty())
                .filter(|_| bullet_marker(trimmed).is_none())
            else {
                break;
            };
            read(index, key, value.trim());
        }
        rest = after;
        index += 1;
    }
    rest
}

/// Append one Logseq page property to the front matter, as YAML's pairs are
/// ([`strip_leading_properties`]). `alias` names the page's aliases and `tags`
/// its tags, each a list ([`logseq_list_items`]). Returns whether it was one: a
/// reserved key is not, as front matter filters it.
fn push_page_property(
    key: &str,
    value: &str,
    frontmatter: &mut Vec<(String, String)>,
    list_items: &mut std::collections::HashMap<String, Vec<String>>,
) -> bool {
    if is_reserved_line_key(key) {
        return false;
    }
    let list_key = match fold_property_key(key).as_str() {
        "alias" | "aliases" => "aliases",
        "tags" => "tags",
        _ => {
            frontmatter.push((key.to_string(), value.to_string()));
            return true;
        }
    };
    let items = logseq_list_items(value);
    frontmatter.push((list_key.to_string(), items.join(", ")));
    list_items.insert(list_key.to_string(), items);
    true
}

/// A Logseq page property under a reserved key as the text an import keeps it
/// in, and the warning that says so.
fn reserved_page_property(key: &str, value: &str) -> (String, String) {
    let line = format!("{key}: {value}");
    let warning = format!("front matter `{line}` was kept as text: it {RESERVED_NAME}");
    (line, warning)
}

/// The page names of a Logseq list value, `a, [[B, Inc]], #c`: split on the
/// commas outside `[[…]]`, each less a leading `#` and the `[[ ]]` around it.
fn logseq_list_items(value: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut depth = 0usize;
    let mut item = String::new();
    for c in value.chars().chain([',']) {
        match c {
            ',' if depth == 0 => {
                let name = item.trim();
                let name = name.strip_prefix('#').unwrap_or(name);
                let name = name
                    .strip_prefix("[[")
                    .and_then(|inner| inner.strip_suffix("]]"))
                    .unwrap_or(name)
                    .trim();
                if !name.is_empty() {
                    items.push(name.to_string());
                }
                item.clear();
                continue;
            }
            '[' => depth += 1,
            ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        item.push(c);
    }
    items
}

/// Read Logseq's bookkeeping lines on import, each consumed: an
/// `id:: <uuid>` is its block's anchor, so a `((uuid))` in the file resolves
/// to the block, unless the block ends in an `^id` of its own; `heading::
/// true` makes the block a heading one level below its outline level, as
/// Logseq renders it, and `heading:: N` one of level N; `collapsed:: true`
/// folds the block and `collapsed:: false` is the default. A value Logseq does
/// not write stays a property. Returns the indices of the folded blocks.
fn read_logseq_bookkeeping(blocks: &mut [ParsedBlock]) -> Vec<usize> {
    let mut collapsed = Vec::new();
    for (index, block) in blocks.iter_mut().enumerate() {
        let mut folded = false;
        let mut properties = std::mem::take(&mut block.properties);
        properties.retain(|(key, value)| !take_bookkeeping_line(block, key, value, &mut folded));
        block.properties = properties;
        if folded {
            collapsed.push(index);
        }
    }
    collapsed
}

/// Apply one Logseq bookkeeping line to `block` ([`read_logseq_bookkeeping`]),
/// returning whether it was one.
fn take_bookkeeping_line(
    block: &mut ParsedBlock,
    key: &str,
    value: &str,
    folded: &mut bool,
) -> bool {
    match (fold_property_key(key).as_str(), value) {
        ("id", uuid) if block.block_anchor.is_none() && LOGSEQ_ID_RE.is_match(uuid) => {
            block.block_anchor = Some(uuid.to_ascii_lowercase());
        }
        ("collapsed", "true") => *folded = true,
        ("collapsed", "false") => {}
        ("heading", level) if !block.is_code => {
            let level = match level {
                "true" => (block.depth + 2).min(6),
                _ => match level.parse::<usize>() {
                    Ok(level @ 1..=6) => level,
                    _ => return false,
                },
            };
            if heading_level(&block.content).is_none() {
                block.content = format!("{} {}", "#".repeat(level), block.content);
            }
        }
        _ => return false,
    }
    true
}

/// The Logseq block ids `blocks` carry as `id:: <uuid>` lines, lowercased,
/// but on a block ending in an `^id` of its own: that is its anchor
/// ([`take_bookkeeping_line`]), so a reference to the `id::` names no block.
fn logseq_ids(blocks: &[ParsedBlock], ends_in_code: &[bool]) -> std::collections::HashSet<String> {
    blocks
        .iter()
        .zip(ends_in_code)
        .filter(|&(block, &code)| code || strip_written_anchor_marker(&block.content).1.is_none())
        .flat_map(|(block, _)| &block.properties)
        .filter(|(key, value)| fold_property_key(key) == "id" && LOGSEQ_ID_RE.is_match(value))
        .map(|(_, value)| value.to_ascii_lowercase())
        .collect()
}

/// Parse a page's buffer, in the Document dialect, back into the
/// blocks it was rendered from. Where [`parse_logseq_markdown`] normalises a
/// file from another tool, this keeps what the renderer wrote: `((ULID))`
/// refs, spacing and the indentation of continuation lines. A blank line
/// separates blocks, and a line with no list marker is a block of its own, a
/// paragraph, whose lines run to the next blank line. Neighbouring list lines
/// need no blank line, and nest by indentation. `-` and `*` mark a bullet
/// block, `N.` and `N)` a numbered one, a checkbox after any marker a task
/// (`- [ ] x`), which has no list style, and `+` a block with none, which is
/// how a plain block under another block is written. A heading, a fence and a
/// thematic break start a block of their own wherever they stand outside a
/// fence, under a paragraph with no blank line too, as CommonMark reads them
///; a heading or a break is a block of one line, and owns
/// nothing. A line holding only `\` is an empty block, or inside a block
/// an empty line. The buffer opens with the page's properties
/// (`read_page_properties`). A block nested past the import depth limit is not
/// flattened: a save refuses it where an import would reshape it.
pub fn parse_document_outline(content: &str) -> ParseOutput {
    parse_document_outline_of(content, PropertyNames::NONE)
}

/// [`parse_document_outline`] for a page of a space whose names are `names`.
pub fn parse_document_outline_of(content: &str, names: &PropertyNames) -> ParseOutput {
    source_outline(content, false, false, None, names)
}

/// [`parse_document_outline`] for a buffer whose block ids travel beside the
/// text: `id_lines` are the lines, counted from 1, that carry one.
/// No `^ID` is read as an anchor, and a fence never crosses a line that
/// carries an id: one left open ends before it, with a warning.
pub fn parse_document_text(
    content: &str,
    id_lines: &std::collections::HashSet<usize>,
    names: &PropertyNames,
) -> ParseOutput {
    source_outline(content, false, false, Some(id_lines), names)
}

/// A Document buffer, reading text from outside Agaric when `foreign`:
/// flattened past [`MAX_IMPORT_DEPTH`] as an import is, an unterminated fence
/// ending with its list item as CommonMark reads it, and a block's
/// `attachments::` line as a file's when `file`.
fn source_outline(
    content: &str,
    foreign: bool,
    file: bool,
    id_lines: Option<&std::collections::HashSet<usize>>,
    names: &PropertyNames,
) -> ParseOutput {
    let normalized = without_bom(content)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut output = ParseOutput {
        blocks: Vec::new(),
        frontmatter: Vec::new(),
        frontmatter_list_items: std::collections::HashMap::new(),
        frontmatter_text: Vec::new(),
        frontmatter_lines: std::collections::HashMap::new(),
        frontmatter_refusal: None,
        collapsed: Vec::new(),
        warnings: Vec::new(),
    };
    let body = if foreign {
        normalized
    } else {
        read_page_properties(&normalized, names, &mut output)
    };
    let reading = Reading {
        mode: ParseMode::Document,
        foreign,
        file,
        id_lines,
        names,
    };
    output.blocks = parse_outline(&body, reading, false, &mut output.warnings);
    output
}

/// The page properties a source buffer opens with, read into
/// `output` as an import reads them: YAML front matter at its very top, then
/// Logseq `key:: value` lines, whose values read as a block's do
/// ([`read_source_property_value`]). Each key is known by its line, counted
/// from 1, and the first line no page property is read from is named in
/// `output.frontmatter_refusal`: a page has no block to keep it in as text. A
/// merge makes one, of `output.frontmatter_text`.
/// Returns the buffer with their lines left blank, so a block after them
/// names its line in the buffer.
fn read_page_properties(
    normalized: &str,
    names: &PropertyNames,
    output: &mut ParseOutput,
) -> String {
    let mut refusal = None;
    // The front matter's lines, and the text after them.
    let mut front = ("", normalized);
    if let Some((yaml, split)) = front_matter_fence(normalized)
        .and_then(|(yaml, len)| Some((yaml, normalized.split_at_checked(len)?)))
    {
        let scan = scan_frontmatter(
            yaml,
            names,
            &mut output.frontmatter_list_items,
            &mut output.warnings,
            false,
        );
        output.frontmatter = scan.pairs;
        output.frontmatter_text = scan.text;
        let lines = scan.key_lines.into_iter();
        output.frontmatter_lines = lines.map(|(key, line)| (key, line + 1)).collect();
        refusal = scan.unread.map(|(line, why)| (line + 1, why));
        front = split;
    } else if normalized.lines().next() == Some("---") {
        let why = "the front matter this `---` opens has no closing `---`";
        refusal = Some((1, why.to_string()));
    }
    let (head, body) = front;
    let first = head.matches('\n').count() + 1;
    let rest = strip_leading_properties(body, names, |index, key, value| {
        let line = first + index;
        let fm = &mut output.frontmatter;
        let value = read_source_property_value(value);
        let why = if !push_page_property(key, &value, fm, &mut output.frontmatter_list_items) {
            let (text, warning) = reserved_page_property(key, &value);
            output.frontmatter_text.push(text);
            output.warnings.push(warning);
            format!("`{key}` is kept by the app, not the front matter")
        } else {
            let (stored, _) = fm.last().expect("a page property was pushed");
            if !output.frontmatter_lines.contains_key(stored) {
                output.frontmatter_lines.insert(stored.clone(), line);
                return;
            }
            format!("`{stored}` is written twice")
        };
        refusal.get_or_insert((line, why));
    });
    output.frontmatter_refusal = refusal;
    // `rest` ends `normalized`, so the lines read are the ones it lacks.
    let read_lines = normalized.matches('\n').count() - rest.matches('\n').count();
    format!("{}{rest}", "\n".repeat(read_lines))
}

/// Clipboard text as blocks: read as a Document buffer is, so
/// text copied out of Agaric, which writes that dialect, pastes back as it
/// was, but flattened past the import depth limit as an import is, with no
/// page properties, and with a trailing ` ^word` that is not a block id kept
/// as text. `- x` and `* x` are bulleted blocks, `1. x` a numbered one, `+ x`
/// a plain one and `- [ ] x` a task. One grammar for every
/// paste: a README or an LLM answer gives the blocks its headings,
/// paragraphs, list items and fences are.
pub fn parse_pasted_text(text: &str) -> Vec<ParsedBlock> {
    read_pasted_text(text, PropertyNames::NONE).blocks
}

/// [`parse_pasted_text`] with the warnings of what it read lossily, such as a
/// Tasks signifier it kept as text. A front matter block at byte 0,
/// which a page copy opens with, is no block, with one warning; its
/// lines stay blank, so a block after it names its own line. `names` are those
/// of the space it is pasted into.
pub fn read_pasted_text(text: &str, names: &PropertyNames) -> ParseOutput {
    read_clipboard(text, names, false)
}

/// [`read_pasted_text`] for blocks copied in Agaric, whose `attachments::`
/// lines name their files: each is a property of its block.
pub fn read_copied_blocks(text: &str, names: &PropertyNames) -> ParseOutput {
    read_clipboard(text, names, true)
}

fn read_clipboard(text: &str, names: &PropertyNames, file: bool) -> ParseOutput {
    // The front matter fence and its line count are measured on the normalized text,
    // so this runs before `source_outline`, whose own pass then finds nothing to do.
    let normalized = without_bom(text).replace("\r\n", "\n").replace('\r', "\n");
    let front = foreign_front_matter_fence(&normalized, false, names)
        .and_then(|(_, len)| normalized.split_at_checked(len));
    let pasted_front = front.is_some();
    let body = match front {
        Some((head, rest)) => format!("{}{rest}", "\n".repeat(head.matches('\n').count())),
        None => normalized,
    };
    let mut output = source_outline(&body, true, file, None, names);
    output.blocks.iter_mut().for_each(restore_text_anchor);
    if pasted_front {
        let why = "the front matter the text opens with is a page's, so it was not pasted";
        output.warnings.push(why.to_string());
    }
    output
}

/// A block holding `content` as it comes, at `depth`. Like an imported block,
/// it is code when a line of it opens a fence.
pub fn verbatim_block(content: String, depth: usize) -> ParsedBlock {
    ParsedBlock {
        is_code: content.lines().any(|line| fence_opener(line).is_some()),
        content,
        depth,
        properties: Vec::new(),
        block_anchor: None,
        line: None,
    }
}

/// `content` less a leading byte order mark and its `# {title}` line, the
/// first line or the first after a leading front matter: Agaric's own export
/// writes the page title as one, after the front matter or, in an
/// older export, before it, and an import derives the title from the file
/// name, so the line would come back as a block repeating it. Any
/// other line is kept.
pub fn strip_title_heading<'a>(content: &'a str, title: &str) -> std::borrow::Cow<'a, str> {
    let content = without_bom(content);
    let (front, body) = content.split_at(front_matter_fence(content).map_or(0, |(_, end)| end));
    let body = if front.is_empty() {
        body
    } else {
        body.trim_start_matches(['\r', '\n'])
    };
    let (first, rest) = body.split_once('\n').unwrap_or((body, ""));
    let heading = first.strip_suffix('\r').unwrap_or(first);
    match heading.strip_prefix("# ") {
        // The blank lines after it go too, so frontmatter is still leading.
        Some(text) if text.trim() == title => {
            let rest = rest.trim_start_matches(['\r', '\n']);
            if front.is_empty() {
                rest.into()
            } else {
                format!("{front}{rest}").into()
            }
        }
        _ => content.into(),
    }
}

/// The readings of the block grammar. Import normalises a file written by
/// another tool; Document reads back the buffer Edit as Markdown renders, and
/// must return exactly the tree it was rendered from. A paste reads as
/// Document does.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ParseMode {
    Import,
    Document,
}

/// How a text is read into blocks.
#[derive(Clone, Copy)]
pub(super) struct Reading<'a> {
    pub(super) mode: ParseMode,
    /// Text from outside Agaric: an import or a paste, not the page's own
    /// buffer.
    pub(super) foreign: bool,
    pub(super) file: bool,
    pub(super) id_lines: Option<&'a std::collections::HashSet<usize>>,
    /// The names beyond a to z the text's space has.
    pub(super) names: &'a PropertyNames,
}

/// The block scan every mode shares: lines into blocks, then anchors, unless
/// the ids travel beside the text on `id_lines`, then, for `foreign` text, the
/// depth clamp, appending
/// one warning per lossy transform to `warnings`. An import keeps every
/// `((uuid))` reference when `keep_refs` ([`read_blocks`]).
fn parse_outline(
    normalized: &str,
    reading: Reading<'_>,
    keep_refs: bool,
    warnings: &mut Vec<String>,
) -> Vec<ParsedBlock> {
    let (mut blocks, ends_in_code, mut lossy) = read_blocks(normalized, reading, keep_refs);
    if reading.id_lines.is_none() {
        extract_block_anchors(&mut blocks, &ends_in_code, reading.mode);
    }
    if reading.foreign {
        lossy.clamped = clamp_block_depths(&mut blocks);
    }
    lossy.push_warnings(warnings);
    blocks
}

/// [`parse_block_lines`], which on import strips each `((uuid))` reference
/// but one naming a block of the text by its Logseq `id::` line,
/// or every one when `keep_refs`. The line may come after the reference, so a
/// text holding both is read twice.
fn read_blocks(
    normalized: &str,
    reading: Reading<'_>,
    keep_refs: bool,
) -> (Vec<ParsedBlock>, Vec<bool>, LossyCounts) {
    let none = std::collections::HashSet::new();
    let read = parse_block_lines(normalized, reading, &none);
    let ids = if keep_refs {
        LOGSEQ_BLOCK_REF_RE
            .find_iter(normalized)
            .map(|found| logseq_ref_uuid(&found))
            .collect()
    } else {
        logseq_ids(&read.0, &read.1)
    };
    if read.2.stripped_refs == 0 || ids.is_empty() {
        return read;
    }
    parse_block_lines(normalized, reading, &ids)
}
