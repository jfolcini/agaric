//! The line scan: lines into blocks with depth, their continuations, escapes and anchors, and the
//! depth clamp.

use super::*;

/// Maximum block-tree depth permitted by the import parser.  Blocks
/// nested below this level are flattened to this depth and a warning is
/// emitted.  This is a deliberately conservative, import-specific limit
/// that leaves room for the page-root offset the apply path adds.
///
/// #1918 — this MUST be `MAX_BLOCK_DEPTH - 1`, NOT `MAX_BLOCK_DEPTH`. The
/// apply path nests every imported block UNDER the created page block: an
/// import-depth-`D` block lands at absolute tree depth `D + 1` (the page is
/// the depth-0 root). `create_block_in_tx` enforces `parent_depth + 1 <=
/// MAX_BLOCK_DEPTH` (the app's `domain::block_ops` create path, against the
/// shared `agaric_store::block_descendants::MAX_BLOCK_DEPTH`), so a block clamped to import-depth
/// `MAX_BLOCK_DEPTH` would land at absolute depth `MAX_BLOCK_DEPTH + 1` and
/// be REJECTED — defeating the clamp's whole purpose (making deep imports
/// safe) and previously `?`-aborting the entire chunk. Clamping one level
/// shallower keeps the clamped block (plus the page-root offset) at-or-below
/// the create-path bound. The value still sits far under the recursive-CTE
/// depth bound of `depth < 100` enforced throughout the materialiser
/// (Invariant #9; see AGENTS.md "Recursive CTEs over `blocks`").
#[allow(clippy::cast_possible_truncation)] // MAX_BLOCK_DEPTH is a small positive constant; the cast cannot truncate.
pub(super) const MAX_IMPORT_DEPTH: usize =
    (agaric_store::block_descendants::MAX_BLOCK_DEPTH as usize) - 1;

/// A source code line with the escape [`needs_anchor_line_escape`] asks for,
/// if any, removed.
pub(super) fn unescape_code_line(text: &str) -> &str {
    text.strip_prefix('\\')
        .filter(|rest| needs_anchor_line_escape(rest))
        .unwrap_or(text)
}

/// A bullet's first line read into its markers and the block's own text.
pub(super) struct BulletBody<'a> {
    /// The `listStyle` the list marker(s) imply.
    list_style: Option<&'static str>,
    /// The `todo_state` of a checkbox after them (D6) or, on import, of a
    /// task keyword (D7).
    todo_state: Option<&'static str>,
    /// Whether a checkbox was written: only such a task line carries Tasks
    /// fields (#6277 D2).
    checkbox: bool,
    /// The `priority` letter of an Org `[#A]` cookie, on import (D7).
    priority: Option<&'static str>,
    pub(super) text: &'a str,
}

/// A bullet's text, after its `marker`, split into its markers and the block's
/// own text. On import an ordered outline marker (`1. `, `1) `) is the style;
/// after `-`, `+` or `*` a second marker may follow (`- - x`, `- 1. x`), then a
/// checkbox, a task keyword where no checkbox was written (`- TODO x`), and a
/// priority cookie after either (`- TODO [#A] x`). A Document buffer reads the
/// style off the one marker, `-` and `*` a bullet and `+` none, and a checkbox
/// after any marker is a task, which has no style (#5691 D2, D3).
pub(super) fn bullet_body<'a>(marker: &str, text: &'a str, mode: ParseMode) -> BulletBody<'a> {
    let ordered = marker.ends_with(['.', ')']);
    if mode == ParseMode::Document {
        let (todo_state, text) = split_block_task_marker(text);
        let list_style = if todo_state.is_some() || marker == "+" {
            None
        } else if ordered {
            Some(LIST_STYLE_ORDERED)
        } else {
            Some(LIST_STYLE_BULLET)
        };
        return BulletBody {
            list_style,
            todo_state,
            checkbox: todo_state.is_some(),
            priority: None,
            text,
        };
    }
    let (list_style, text) = if ordered {
        (Some(LIST_STYLE_ORDERED), text)
    } else {
        split_block_list_marker(text)
    };
    let (checkbox, text) = split_block_task_marker(text);
    let (todo_state, priority, text) = split_task_syntax(text, checkbox);
    BulletBody {
        list_style,
        todo_state,
        checkbox: checkbox.is_some(),
        priority,
        text,
    }
}

/// Counts of the lossy / silently-corrected transforms [`parse_block_lines`]
/// and the post-passes applied to a file. Each non-zero counter becomes one
/// aggregate line in [`ParseOutput::warnings`] so a reshaped import is
/// diagnosable rather than silent.
#[derive(Default)]
pub(super) struct LossyCounts {
    /// Blocks nested deeper than [`MAX_IMPORT_DEPTH`] and flattened to it.
    pub(super) clamped: usize,
    /// #682 — property lines that could not be attached to any owning
    /// ancestor block and were dropped.
    orphan_property: usize,
    /// #1568 — body-property lines whose key is reserved/exporter-managed
    /// (`FRONTMATTER_RESERVED_KEYS`, e.g. `space`). Such keys are
    /// column-backed / lifecycle-managed and would make `set_property_in_tx`
    /// return a Validation error, aborting the whole import chunk. We filter
    /// them here — exactly as the frontmatter path does (`parse_frontmatter`)
    /// — so a hand-crafted/untrusted body bullet like `space:: X` is skipped
    /// instead of failing an otherwise-valid import.
    reserved_property: usize,
    /// #1933 — `((uuid))` block references removed from content. Block-ref
    /// stripping is a lossy transform (the reference target vanishes) held to
    /// a lower observability bar than the other lossy transforms here;
    /// counting it surfaces an aggregate warning so an import that drops
    /// block-refs is diagnosable from the returned warnings / logs.
    pub(super) stripped_refs: usize,
    /// #5160 D7 — `SCHEDULED:` / `DEADLINE:` lines an import could not read in
    /// full and kept as text.
    unreadable_planning: usize,
    /// #6277 D2 — Tasks signifiers on a task line that were read as no field
    /// and kept as text.
    unreadable_task_fields: usize,
    /// #6032 N6 — Org warning periods and delays (`-3d`) dropped from planning
    /// lines read for their dates.
    warning_periods: usize,
    /// #5160 D14 — Logseq `:LOGBOOK:` drawers an import dropped.
    logbooks: usize,
    /// #5160 D5 — a source buffer's fences left open and closed before the
    /// next line carrying another block's id, each named.
    unclosed_fences: Vec<String>,
}

impl LossyCounts {
    /// Append one aggregate warning per non-zero counter, in the order the
    /// import summary has always listed them.
    pub(super) fn push_warnings(&self, warnings: &mut Vec<String>) {
        let Self {
            clamped,
            orphan_property,
            reserved_property,
            stripped_refs,
            unreadable_planning,
            unreadable_task_fields,
            warning_periods,
            logbooks,
            unclosed_fences,
        } = self;
        if *clamped > 0 {
            warnings.push(format!(
                "{clamped} block(s) exceeded maximum depth of {MAX_IMPORT_DEPTH} and were flattened"
            ));
        }
        if *orphan_property > 0 {
            warnings.push(format!(
                "{orphan_property} property line(s) had no owning block at or above their \
                 indentation and were dropped"
            ));
        }
        if *reserved_property > 0 {
            warnings.push(format!(
                "{reserved_property} reserved/exporter-managed property line(s) (e.g. `space`) \
                 were skipped during import"
            ));
        }
        if *stripped_refs > 0 {
            warnings.push(format!(
                "{stripped_refs} ((block-ref)) reference(s) were stripped from imported \
                 content and could not be preserved"
            ));
        }
        if *unreadable_planning > 0 {
            warnings.push(format!(
                "{unreadable_planning} SCHEDULED/DEADLINE line(s) could not be read and were \
                 kept as text"
            ));
        }
        if *unreadable_task_fields > 0 {
            warnings.push(format!(
                "{unreadable_task_fields} Tasks signifier(s) could not be read and were kept as text"
            ));
        }
        if *warning_periods > 0 {
            warnings.push(format!(
                "{warning_periods} SCHEDULED/DEADLINE warning period(s) or delay(s) were \
                 dropped; their dates were kept"
            ));
        }
        if *logbooks > 0 {
            warnings.push(format!(
                "{logbooks} Logseq :LOGBOOK: drawer(s) were dropped"
            ));
        }
        warnings.extend(unclosed_fences.iter().cloned());
    }
}

/// The list marker opening `trimmed`, the text after it and whether it is
/// ordered: `-`, `+`, `*`, or one to nine digits and `.` or `)`, followed by a
/// space, a tab or the end of the line (CommonMark § 5.2).
pub(super) fn bullet_marker(trimmed: &str) -> Option<(&str, &str, bool)> {
    let bytes = trimmed.as_bytes();
    let (len, ordered) = match bytes.first()? {
        b'-' | b'+' | b'*' => (1, false),
        b'0'..=b'9' => {
            let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
            if digits > 9 || !matches!(bytes.get(digits), Some(b'.' | b')')) {
                return None;
            }
            (digits + 1, true)
        }
        _ => return None,
    };
    let (marker, rest) = trimmed.split_at_checked(len)?;
    matches!(rest.as_bytes().first(), None | Some(b' ' | b'\t')).then_some((marker, rest, ordered))
}

/// A bullet line: a list marker, then its text or nothing.
pub(super) fn is_bullet_line(trimmed: &str) -> bool {
    bullet_marker(trimmed).is_some()
}

/// A bullet's text: `rest`, what follows its marker, past the one space or
/// tab after it. Further spacing is the text's (D18).
pub(super) fn bullet_text(rest: &str) -> &str {
    rest.strip_prefix([' ', '\t']).unwrap_or(rest)
}

/// The level of the ATX heading `trimmed` opens: one to six `#`, then a space,
/// a tab or the end of the line. `#tag` is not one.
pub(super) fn heading_level(trimmed: &str) -> Option<usize> {
    let level = trimmed.bytes().take_while(|&b| b == b'#').count();
    ((1..=6).contains(&level) && matches!(trimmed.as_bytes().get(level), None | Some(b' ' | b'\t')))
        .then_some(level)
}

/// A thematic break: three or more `-`, `*` or `_` and nothing else. It ends a
/// lazy continuation, as a heading or a fence does.
pub fn is_thematic_break(trimmed: &str) -> bool {
    let line = trimmed.trim_end();
    line.len() >= 3
        && line.bytes().next().is_some_and(|first| {
            matches!(first, b'-' | b'*' | b'_') && line.bytes().all(|b| b == first)
        })
}

/// A block the scan may still add lines or children to.
struct Open {
    /// Its index in the scanned blocks.
    index: usize,
    /// The column its line starts at.
    marker: usize,
    /// The column its text starts at: past the marker for a bullet, `marker`
    /// otherwise. A continuation line is dedented by it.
    content: usize,
    kind: Kind,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Bullet,
    Paragraph,
    /// A heading read outside any list item, with its level: it owns the
    /// blocks after it until the next heading of its level or higher (D16).
    Heading(usize),
    /// A fence, a thematic break, or a heading inside a list item or in a
    /// Document buffer: a block no line continues lazily and that owns only
    /// what is indented past it.
    Verbatim,
}

impl Open {
    /// The column a later block must start at to be inside this one.
    fn owns_from(&self) -> usize {
        match self.kind {
            Kind::Bullet => self.content,
            Kind::Heading(_) => self.marker,
            Kind::Paragraph | Kind::Verbatim => self.marker + 1,
        }
    }
}

/// An open code fence: its run, the column a line must reach to stay inside
/// the list item holding it (Import), and the line it opened on.
struct Fence {
    run: FenceRun,
    column: usize,
    line: usize,
}

/// The line scan's state: the blocks so far, whether each one's last line was
/// code (which decides whether a trailing `^id` on it is an anchor,
/// [`extract_block_anchors`]), the open blocks innermost last, the open fence,
/// and what separates the current line from the last non-blank one. A block
/// keeps its interior blank lines (#6032 N5): whether a blank line is interior
/// is known only at the next non-blank line, so `blank_run` holds them until a
/// continuation line takes them or another line drops them.
struct Scan<'a> {
    mode: ParseMode,
    /// Text from outside Agaric (an import or a paste): an unterminated fence
    /// ends with its list item, as CommonMark reads it (D5).
    foreign: bool,
    /// A file import, which reads a block's `attachments::` line ([`file_reads`]).
    file: bool,
    blocks: Vec<ParsedBlock>,
    ends_in_code: Vec<bool>,
    lossy: LossyCounts,
    open: Vec<Open>,
    fence: Option<Fence>,
    blank_run: Vec<&'a str>,
    after_blank: bool,
    /// The Logseq ids whose `((uuid))` references an import keeps.
    kept_refs: &'a std::collections::HashSet<String>,
    /// Inside a Logseq `:LOGBOOK:` drawer, which an import drops.
    in_logbook: bool,
    /// The number of the line being read.
    line: usize,
    /// The lines that carry a block's id when the ids travel beside a source
    /// buffer's text; `None` when they are written in it as anchors.
    id_lines: Option<&'a std::collections::HashSet<usize>>,
}

/// Scan already-normalized, frontmatter-free markdown into blocks, collecting
/// the lossy-transform counters [`parse_logseq_markdown`] turns into warnings.
///
/// One CommonMark-shaped block grammar for import, Edit as Markdown and paste
/// (#5160): a list marker starts a block, unless [`Scan::starts_item`] leaves
/// it in a paragraph, nested by the content column of the open blocks (a tab
/// is two columns); a heading is a block of its own and, outside a list, owns
/// what follows it; a line indented to a bullet's content column continues
/// it, and so does a line with no blank line before it that is not a heading,
/// a fence or a thematic break; consecutive plain lines are one paragraph
/// block; a fence is closed only by a run of its character at least as long,
/// and nothing inside it is a bullet, a heading or a property.
pub(super) fn parse_block_lines(
    normalized: &str,
    mode: ParseMode,
    (foreign, file): (bool, bool),
    kept_refs: &std::collections::HashSet<String>,
    id_lines: Option<&std::collections::HashSet<usize>>,
) -> (Vec<ParsedBlock>, Vec<bool>, LossyCounts) {
    let mut scan = Scan {
        mode,
        foreign,
        file,
        blocks: Vec::new(),
        ends_in_code: Vec::new(),
        lossy: LossyCounts::default(),
        open: Vec::new(),
        fence: None,
        blank_run: Vec::new(),
        after_blank: false,
        kept_refs,
        in_logbook: false,
        line: 0,
        id_lines,
    };
    for (index, line) in normalized.lines().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() {
            scan.blank_run.push(line);
            scan.after_blank = true;
            continue;
        }
        scan.read(line, trimmed, index + 1);
        scan.after_blank = false;
        scan.blank_run.clear();
    }
    (scan.blocks, scan.ends_in_code, scan.lossy)
}

impl<'a> Scan<'a> {
    /// Read one non-blank line, `number` in the buffer.
    fn read(&mut self, line: &'a str, trimmed: &str, number: usize) {
        self.line = number;
        let indent = indent_columns(line);
        self.end_fence_before(trimmed, indent, number);
        if let Some(fence) = self.fence.take() {
            // A source buffer writes the anchor of a block that ends in code
            // on a line of its own, which ends the fence; the anchor is text
            // until the post-pass reads it. Every other line is code.
            if self.mode != ParseMode::Import
                && self.id_lines.is_none()
                && ANCHOR_LINE_RE.is_match(trimmed)
            {
                self.append(line, false);
            } else {
                self.code_line(line, trimmed, fence);
            }
            return;
        }
        let item = bullet_marker(trimmed)
            .filter(|&(marker, rest, ordered)| self.starts_item(indent, marker, rest, ordered));
        if let Some((marker, rest, _)) = item {
            self.bullet(indent, marker, rest, number);
        } else if let Some(level) = heading_level(trimmed) {
            self.heading(trimmed, indent, level);
        } else if let Some((key, value)) = self.property_line(trimmed, indent) {
            self.attach_property(key, value, indent);
        } else if self.continues(trimmed, indent) {
            if self.mode == ParseMode::Import
                && (self.take_logbook_line(trimmed) || self.take_planning_line(trimmed))
            {
                return;
            }
            let fence = fence_run(trimmed);
            if let Some(run) = fence {
                let column = self.open.last().map_or(0, |top| top.content);
                self.fence = Some(Fence {
                    run,
                    column,
                    line: number,
                });
            }
            self.append(line, fence.is_some());
        } else {
            self.text_block(trimmed, indent, number);
        }
    }

    /// Close an open fence the line ends without a closing fence (D5): in
    /// foreign text, a line left of the fence's column has left the list item
    /// that holds it (CommonMark); in a source buffer, a line carrying a
    /// block's id starts that block, and the save warns, naming the fence.
    fn end_fence_before(&mut self, trimmed: &str, indent: usize, number: usize) {
        let Some(fence) = &self.fence else {
            return;
        };
        if self.foreign && indent < fence.column {
            self.fence = None;
        } else if self.mode != ParseMode::Import && self.carries_id(trimmed, number) {
            let run =
                String::from_utf8(vec![fence.run.ch; fence.run.len]).expect("a fence run is ASCII");
            self.lossy.unclosed_fences.push(format!(
                "the {run} code fence opened on line {} is not closed; it ends before the block \
                 on line {number}",
                fence.line
            ));
            self.fence = None;
        }
    }

    /// Whether line `number` of a source buffer carries a block's id: beside
    /// the text, or written in it as a bullet ending in its `^ID`.
    fn carries_id(&self, trimmed: &str, number: usize) -> bool {
        match self.id_lines {
            Some(lines) => lines.contains(&number),
            None => is_bullet_line(trimmed) && TRAILING_ANCHOR_RE.is_match(trimmed),
        }
    }

    /// Read a Logseq/Org planning line continuing the innermost open block
    /// (D7): `SCHEDULED: <date>` and `DEADLINE: <date>` become its scheduled
    /// and due dates, a repeater its `repeat`. A line the grammar cannot read
    /// in full stays text, counted for one warning, as are the warning periods
    /// a read line drops.
    fn take_planning_line(&mut self, trimmed: &str) -> bool {
        if !is_planning_line(trimmed) {
            return false;
        }
        let mut dropped = 0;
        let Some(mut properties) = parse_planning_line(trimmed, &mut dropped) else {
            self.lossy.unreadable_planning += 1;
            return false;
        };
        let top = self
            .open
            .last()
            .expect("a continuation line has an open block")
            .index;
        let block = &mut self.blocks[top];
        let repeat = |properties: &[(String, String)]| {
            properties
                .iter()
                .find(|(key, _)| key == "repeat")
                .map(|(_, rule)| rule.clone())
        };
        // A block repeats one way, as on one line: another rule is refused.
        if let Some(known) = repeat(&block.properties) {
            if repeat(&properties).is_some_and(|rule| rule != known) {
                self.lossy.unreadable_planning += 1;
                return false;
            }
            properties.retain(|(key, _)| key != "repeat");
        }
        block.properties.extend(properties);
        self.lossy.warning_periods += dropped;
        true
    }

    /// Drop a Logseq `:LOGBOOK:` drawer continuing the innermost open block
    /// (#5160 D14), Logseq's clock history, through its `:END:` line; the next
    /// block ends one left open. Counted for one warning.
    fn take_logbook_line(&mut self, trimmed: &str) -> bool {
        let line = trimmed.trim_end();
        if self.in_logbook {
            self.in_logbook = line != ":END:";
            return true;
        }
        if line != ":LOGBOOK:" {
            return false;
        }
        self.in_logbook = true;
        self.lossy.logbooks += 1;
        true
    }

    /// A line inside `fence`: code of the block that opened it, and the fence
    /// stays open unless the line closes it.
    fn code_line(&mut self, line: &'a str, trimmed: &str, fence: Fence) {
        self.append(line, true);
        if !closes_fence(trimmed, fence.run) {
            self.fence = Some(fence);
        }
    }

    /// Whether a list marker of `len` bytes starts an item. On a line that
    /// would continue the innermost open block's paragraph
    /// ([`Scan::continues_paragraph`]), an ordered item does only when it has
    /// text and is numbered 1, and a bullet only when it has text or sits
    /// inside an item (CommonMark § 5.2, save that Agaric's own export and
    /// clipboard write an empty child as a bare `-` at its parent's content
    /// column, which must read back as the block it was, and a Document buffer
    /// an empty `1.` there too). So wrapped prose keeps a line that opens with
    /// `42.`, inside a list item as well as outside one.
    fn starts_item(&self, indent: usize, marker: &str, rest: &str, ordered: bool) -> bool {
        if !self.continues_paragraph(indent) {
            return true;
        }
        let has_text = !rest.trim().is_empty();
        let in_item = self.open.iter().any(|open| open.kind == Kind::Bullet);
        if ordered {
            (has_text || (self.mode == ParseMode::Document && in_item))
                && marker.strip_suffix(['.', ')']).map(str::parse::<u32>) == Some(Ok(1))
        } else {
            has_text || in_item
        }
    }

    /// Whether a line at `indent` would continue the innermost open block's
    /// paragraph, and not lazily: the block's last line is prose, no blank
    /// line separates them, and the line is not left of the innermost open
    /// item's content column. A marker left of that column has left the item,
    /// so `- a\n-\n- b` is three items.
    fn continues_paragraph(&self, indent: usize) -> bool {
        let Some(top) = self.open.last() else {
            return false;
        };
        matches!(top.kind, Kind::Bullet | Kind::Paragraph)
            && !self.ends_in_code[top.index]
            && !self.after_blank
            && indent >= self.item_column()
    }

    /// The content column of the innermost open item, or 0 outside any list.
    fn item_column(&self) -> usize {
        self.open
            .iter()
            .rev()
            .find(|open| open.kind == Kind::Bullet)
            .map_or(0, |item| item.content)
    }

    /// A bullet: a block under the innermost open block whose text starts at
    /// or left of its marker (S7). The marker(s) become its `listStyle`
    /// (#4552), a checkbox or, on import, a task keyword its `todo_state`, an
    /// Org `[#A]` its `priority` ([`bullet_body`]), the Tasks fields a
    /// checkbox task's line ends with its dates, priority and rule
    /// ([`split_task_fields`]), and a fence its text opens is its own.
    fn bullet(&mut self, indent: usize, marker: &str, rest: &str, number: usize) {
        let body = bullet_body(marker, bullet_text(rest), self.mode);
        let mut properties: Vec<(String, String)> = [
            (LIST_STYLE_KEY, body.list_style),
            ("todo_state", body.todo_state),
            ("priority", body.priority),
        ]
        .into_iter()
        .filter_map(|(key, value)| Some((key.to_string(), value?.to_string())))
        .collect();
        let fence = fence_run(body.text);
        let text = if body.checkbox {
            let read = split_task_fields(body.text, body.todo_state == Some("DONE"));
            self.lossy.unreadable_task_fields += read.unread;
            properties.extend(read.fields);
            read.text
        } else {
            body.text.to_string()
        };
        self.pop_to(indent, None);
        let content = indent + marker.len() + 1;
        self.push_block(
            &text,
            properties,
            fence.is_some(),
            indent,
            content,
            Kind::Bullet,
        );
        if let Some(run) = fence {
            self.fence = Some(Fence {
                run,
                column: content,
                line: number,
            });
        }
    }

    /// A heading line is always a block of its own. Outside a list it owns what
    /// follows it until the next heading of its level or higher; inside a list
    /// item it owns nothing, so Agaric's own `- ` output reads back unchanged
    /// (D16), and in a Document buffer it owns nothing either (#5691 D7).
    fn heading(&mut self, trimmed: &str, indent: usize, level: usize) {
        self.pop_to(indent, Some(level));
        let kind = if self.mode == ParseMode::Document
            || self.open.iter().any(|open| open.kind == Kind::Bullet)
        {
            Kind::Verbatim
        } else {
            Kind::Heading(level)
        };
        self.push_block(trimmed, Vec::new(), false, indent, indent, kind);
    }

    /// A line that starts a block of its own without a marker: a paragraph, or
    /// a fence or thematic break, nested by its indentation like a bullet. A
    /// fence it opens stays inside the list item holding it, if any: a line
    /// left of that item's content column ends both. In a Document buffer a
    /// fence is a paragraph's, which the lines after its closing fence
    /// continue, and any other paragraph's first line may carry an escape
    /// ([`needs_bare_line_escape`]).
    fn text_block(&mut self, trimmed: &str, indent: usize, number: usize) {
        self.pop_to(indent, None);
        let fence = fence_run(trimmed);
        let (text, kind) = if is_thematic_break(trimmed) {
            (trimmed, Kind::Verbatim)
        } else if self.mode == ParseMode::Document {
            (unescape_bare_line(trimmed), Kind::Paragraph)
        } else if fence.is_some() {
            (trimmed, Kind::Verbatim)
        } else {
            (trimmed, Kind::Paragraph)
        };
        let column = self.item_column();
        self.push_block(text, Vec::new(), fence.is_some(), indent, indent, kind);
        if let Some(run) = fence {
            self.fence = Some(Fence {
                run,
                column,
                line: number,
            });
        }
    }

    /// Close the open blocks a new block at `indent` is not inside: those
    /// whose text starts right of it and, for a heading of `level`, the
    /// headings of that level or deeper.
    fn pop_to(&mut self, indent: usize, level: Option<usize>) {
        while let Some(top) = self.open.last() {
            let outranked =
                matches!((top.kind, level), (Kind::Heading(above), Some(level)) if above >= level);
            if top.owns_from() > indent || outranked {
                self.open.pop();
            } else {
                break;
            }
        }
    }

    /// Push a block at the open depth and open it. On import `((uuid))` block
    /// references are stripped from prose (counted); code and a source buffer
    /// keep the text as written.
    fn push_block(
        &mut self,
        text: &str,
        properties: Vec<(String, String)>,
        is_code: bool,
        marker: usize,
        content: usize,
        kind: Kind,
    ) {
        let (cleaned, removed) = clean_text(text, self.mode, is_code, self.kept_refs);
        self.lossy.stripped_refs += removed;
        self.in_logbook = false;
        self.blocks.push(ParsedBlock {
            content: cleaned,
            depth: self.open.len(),
            // A body `listStyle:: value` line further down the file is
            // appended AFTER this seed and therefore wins — an explicit
            // property line overrides the marker, not the other way round.
            properties,
            is_code,
            block_anchor: None,
            line: (self.mode != ParseMode::Import).then_some(self.line),
        });
        self.ends_in_code.push(is_code);
        self.open.push(Open {
            index: self.blocks.len() - 1,
            marker,
            content,
            kind,
        });
    }

    /// Whether a line that starts no block continues the innermost open block:
    /// it is indented to a bullet's content column, or it follows the block's
    /// last line with no blank line between (lazily) and is not a fence or a
    /// thematic break. In a Document buffer a fence or a break is not
    /// continued at a bullet's content column either: it starts a block of
    /// its own wherever it stands, as a heading does (#5691 D1 as amended). A
    /// heading, a fence and a break are never continued.
    fn continues(&self, trimmed: &str, indent: usize) -> bool {
        let Some(top) = self.open.last() else {
            return false;
        };
        let own_block = fence_run(trimmed).is_some() || is_thematic_break(trimmed);
        match top.kind {
            Kind::Bullet if indent >= top.content => !own_block || self.mode != ParseMode::Document,
            Kind::Bullet | Kind::Paragraph => !self.after_blank && !own_block,
            Kind::Heading(_) | Kind::Verbatim => false,
        }
    }

    /// Fold `line`, and the interior blank lines before it, into the innermost
    /// open block, less the indentation up to its content column: an import
    /// normalises prose and keeps code as written; a source buffer keeps every
    /// byte.
    fn append(&mut self, line: &'a str, is_code: bool) {
        let top = self
            .open
            .last()
            .expect("a continuation line has an open block");
        let (index, width) = (top.index, top.content);
        let block = &mut self.blocks[index];
        match self.mode {
            ParseMode::Import => {
                self.lossy.stripped_refs += append_continuation_line(
                    block,
                    &self.blank_run,
                    line,
                    is_code,
                    width,
                    self.kept_refs,
                );
            }
            ParseMode::Document => {
                append_source_line(block, &self.blank_run, line, is_code, width, self.mode);
            }
        }
        self.ends_in_code[index] = is_code;
    }

    /// The key and value of `trimmed` when it is a `key:: value` line `mode`
    /// reads as a property: the key is one `op::validate_set_property` accepts
    /// (`^[A-Za-z0-9_-]{1,64}$`, I-Core-10), so a `:: ` mid-sentence is
    /// content. In a buffer or a paste a line the save would not store — a
    /// reserved key, or no block at or left of its indentation — is what the
    /// user typed: content. An import reads it as a property and drops it with a
    /// warning. A line with no value (`key::`, `key:: `) clears the property
    /// in the page's own buffer (#5160 P7); anywhere else it is text, as the
    /// block editor reads it.
    fn property_line<'l>(&self, trimmed: &'l str, indent: usize) -> Option<(&'l str, &'l str)> {
        let (key, value) = split_property_line(trimmed)?;
        let stored = !self.reserved(key) && self.owner_at(indent).is_some();
        if value.trim().is_empty() {
            let clears = self.mode != ParseMode::Import && !self.foreign && stored;
            return clears.then_some((key, ""));
        }
        (self.mode == ParseMode::Import || stored).then_some((key, value))
    }

    /// Whether a block's `key::` line is the app's: a reserved key but one a
    /// file reads ([`file_reads`]).
    fn reserved(&self, key: &str) -> bool {
        is_reserved_line_key(key) && !(self.file && file_reads(key, false))
    }

    /// The block a `key:: value` line at `indent` belongs to (#682): the
    /// innermost open block starting at or left of it. Logseq writes a
    /// property line indented under (or level with) its owning bullet.
    fn owner_at(&self, indent: usize) -> Option<usize> {
        self.open
            .iter()
            .rev()
            .find(|open| open.marker <= indent)
            .map(|open| open.index)
    }

    /// Attach a `key:: value` body property to the block that indentation says
    /// owns it. Reserved keys and properties with no owning block are dropped
    /// and counted ([`Scan::property_line`] hands an import such a line, never
    /// a source buffer). The value may be quoted, as every writer quotes one
    /// its line cannot carry ([`read_source_property_value`], #6277 A2).
    fn attach_property(&mut self, key: &str, value: &str, indent: usize) {
        let key = key.trim().to_string();
        let value = read_source_property_value(value);
        // #1568: a reserved body property is dropped, never written, and the
        // surrounding good content imports, as the frontmatter path does.
        if self.reserved(&key) {
            tracing::debug!(
                key = %key,
                "skipping reserved/column-backed body property during import (#1568)"
            );
            self.lossy.reserved_property += 1;
            return;
        }
        match self.owner_at(indent) {
            Some(owner) => self.blocks[owner].properties.push((key, value)),
            None => self.lossy.orphan_property += 1,
        }
    }
}

/// A line's text as its block keeps it, and how many `((uuid))` references
/// were stripped: an import normalises prose ([`strip_block_refs_counted`],
/// keeping the references to `kept_refs`); code, and a source buffer, keep it
/// as written.
fn clean_text(
    text: &str,
    mode: ParseMode,
    line_is_code: bool,
    kept_refs: &std::collections::HashSet<String>,
) -> (String, usize) {
    match mode {
        ParseMode::Import if !line_is_code => strip_block_refs_counted(text, kept_refs),
        ParseMode::Import | ParseMode::Document => (text.to_string(), 0),
    }
}

/// Fold a continuation line into the block it belongs to (#682), appended
/// (newline-joined) to the owning block's content, as Logseq stores a
/// multi-line bullet body. Returns how many `((uuid))` references were
/// stripped from it. A code line is kept as written, less the indentation up
/// to `width`, its block's content column. The blank lines before it, which
/// the scan held in `blank_run`, are interior to the block once it has text
/// (#6032 N5): kept the same way before code, and empty before prose.
fn append_continuation_line(
    last: &mut ParsedBlock,
    blank_run: &[&str],
    line: &str,
    line_is_code: bool,
    width: usize,
    kept_refs: &std::collections::HashSet<String>,
) -> usize {
    let (cleaned, removed) = if line_is_code {
        (dedent(line, width).to_string(), 0)
    } else {
        strip_block_refs_counted(
            unescape_continuation(line.trim_start(), ParseMode::Import),
            kept_refs,
        )
    };
    // #1924 — a continuation line inside a fence makes the owning block code
    // (e.g. the fenced body lines that follow a `- ```rust` bullet, and the
    // closing ```` ``` ```` delimiter line). Once a block is flagged code it
    // stays code.
    if line_is_code {
        last.is_code = true;
    }
    if !cleaned.is_empty() {
        if !last.content.is_empty() {
            for blank in blank_run {
                last.content.push('\n');
                last.content.push_str(if line_is_code {
                    dedent(blank, width)
                } else {
                    ""
                });
            }
            last.content.push('\n');
        }
        last.content.push_str(&cleaned);
    }
    removed
}

/// A source buffer's continuation line (#5140): only the indentation up to its
/// block's content column, `width`, is removed, so code keeps its indentation
/// and prose its spacing. The blank lines before it are interior to the block
/// and are kept the same way.
fn append_source_line(
    last: &mut ParsedBlock,
    blank_run: &[&str],
    line: &str,
    line_is_code: bool,
    width: usize,
    mode: ParseMode,
) {
    for blank in blank_run {
        last.content.push('\n');
        last.content.push_str(dedent(blank, width));
    }
    last.content.push('\n');
    let text = dedent(line, width);
    last.content.push_str(if line_is_code {
        unescape_code_line(text)
    } else {
        unescape_continuation(text, mode)
    });
    if line_is_code {
        last.is_code = true;
    }
}

/// `line` less its leading spaces and tabs that start before column `width`.
fn dedent(line: &str, width: usize) -> &str {
    let mut columns = 0;
    line.trim_start_matches(|c: char| {
        if columns >= width {
            return false;
        }
        columns = match c {
            ' ' => columns + 1,
            '\t' => past_tab(columns),
            _ => return false,
        };
        true
    })
}

/// The column a tab at `columns` reaches: the next multiple of four, as
/// CommonMark's tab stops put it, so a tab-indented outline nests as other
/// tools read it (decision 2, #6277).
fn past_tab(columns: usize) -> usize {
    columns - columns % 4 + 4
}

/// The columns `line`'s indentation spans: its UTF-8 bytes, a tab reaching the
/// next tab stop.
fn indent_columns(line: &str) -> usize {
    let indent = line.chars().take_while(|c| c.is_whitespace());
    indent.fold(0, |columns, c| {
        if c == '\t' {
            past_tab(columns)
        } else {
            columns + c.len_utf8()
        }
    })
}

/// `true` when `line`, written as a block's continuation line, would read as
/// something else: a bullet, a heading or a `key:: value` property. The
/// renderer backslash-escapes such a line and `unescape_continuation` reverses
/// it (#2716). Leading whitespace and backslashes are looked past, so the
/// escape is injective: `\- x` is escaped again rather than losing its
/// backslash on the way back.
pub(super) fn continuation_line_is_ambiguous(line: &str) -> bool {
    let body = line.trim_start_matches(|c: char| c.is_whitespace() || c == '\\');
    is_bullet_line(body) || heading_level(body).is_some() || line_is_property_shaped(body)
}

/// `true` when `line`, a continuation line, reads as a `SCHEDULED:` /
/// `DEADLINE:` planning line under the outline reading (D7), which removes the
/// backslash Agaric's old export wrote before one, as with
/// [`needs_task_syntax_escape`]. The Document reading reads none. Injective as
/// [`continuation_line_is_ambiguous`] is.
pub(super) fn needs_planning_line_escape(line: &str) -> bool {
    is_planning_line(line.trim_start_matches(|c: char| c.is_whitespace() || c == '\\'))
}

/// `true` when a Document buffer must backslash-escape `line`, a line inside
/// a block, so it does not read as a blank line, which would end the block or
/// be dropped: it holds nothing but whitespace and backslashes. A line holding
/// only `\` is an interior blank line (#5691 D4). Injective as
/// `continuation_line_is_ambiguous` is.
pub fn needs_blank_line_escape(line: &str) -> bool {
    line.trim_start_matches(|c: char| c.is_whitespace() || c == '\\')
        .is_empty()
}

/// `true` when a Document buffer must backslash-escape `line`, a line inside a
/// block and outside a fence, so it reads back as that line of the block: it
/// would read as blank ([`needs_blank_line_escape`]), as a list item or a
/// property (`continuation_line_is_ambiguous`), or as a heading, a fence or
/// a thematic break, each of which starts a block of its own (#5691 D1 as
/// amended). Injective as `continuation_line_is_ambiguous` is.
pub fn needs_document_line_escape(line: &str) -> bool {
    let body = line.trim_start_matches(|c: char| c.is_whitespace() || c == '\\');
    needs_blank_line_escape(line)
        || continuation_line_is_ambiguous(line)
        || fence_run(body).is_some()
        || opens_one_line_block(body)
}

/// Whether `body` opens a line a Document buffer reads as a block of one line,
/// which no later line continues: a heading or a thematic break (#5691 D1 as
/// amended). A break is told here by its opening run, three or more `-`, `*`
/// or `_` then whitespace or the end, wider than [`is_thematic_break`], so
/// that the ` ^ID` a buffer writes after a block's last line does not change
/// which lines are escaped.
fn opens_one_line_block(body: &str) -> bool {
    let after_rule = body
        .chars()
        .next()
        .filter(|first| matches!(first, '-' | '*' | '_'))
        .map_or(body, |first| body.trim_start_matches(first));
    let rule = body.len() - after_rule.len();
    heading_level(body).is_some()
        || (rule >= 3 && after_rule.chars().next().is_none_or(char::is_whitespace))
}

/// `true` when a Document buffer must backslash-escape `text`, the first line
/// of a block written with no marker, so it reads back as that text with the
/// lines that follow it, if `followed`: it is empty, which a line holding only
/// `\` stands for (#5691 D4), opens with whitespace, which would nest it,
/// reads as a list item or a `key:: value` line, or opens a block of one line
/// (`opens_one_line_block`) that lines follow. It looks past a leading run
/// of backslashes, as [`needs_list_marker_escape`] does, so the escape is
/// injective: past one, a heading or a break is escaped, followed or not.
pub fn needs_bare_line_escape(text: &str, followed: bool) -> bool {
    let body = text.trim_start_matches('\\');
    body.is_empty()
        || body.starts_with(char::is_whitespace)
        || is_bullet_line(body)
        || line_is_property_shaped(body)
        || (opens_one_line_block(body) && (followed || body.len() < text.len()))
}

/// A Document block's first line, written with no marker, with the escape
/// [`needs_bare_line_escape`] asks for, if any, removed.
fn unescape_bare_line(text: &str) -> &str {
    text.strip_prefix('\\')
        .filter(|rest| needs_bare_line_escape(rest, true))
        .unwrap_or(text)
}

/// A continuation line's text with the renderer's escape, if any, removed:
/// one leading `\` whose payload is [`continuation_line_is_ambiguous`], on
/// import also [`needs_planning_line_escape`], or in a Document buffer
/// [`needs_document_line_escape`]. An ordinary line that begins with `\` (a
/// LaTeX command, say) is kept verbatim. The renderer anchors the `\` before
/// the line's own leading whitespace, so an indented ambiguous line reaches
/// here as `\<ws><token>` and the payload is matched on its trimmed shape.
fn unescape_continuation(text: &str, mode: ParseMode) -> &str {
    match text.strip_prefix('\\') {
        Some(rest)
            if match mode {
                ParseMode::Import => {
                    continuation_line_is_ambiguous(rest) || needs_planning_line_escape(rest)
                }
                ParseMode::Document => needs_document_line_escape(rest),
            } =>
        {
            rest
        }
        _ => text,
    }
}

/// #2510 — strip a trailing Obsidian block-anchor marker (`^block-id`) off
/// each block's now-FULLY-assembled content, recording it in
/// [`ParsedBlock::block_anchor`]. Runs as a POST-pass over the scanned blocks
/// (not inline during the line-by-line scan) because the marker sits at the
/// end of the WHOLE block, and a block's content is only fully assembled once
/// every continuation line (#682) has been appended to it. A block whose last
/// content line was code is skipped: a `^something` on a fence line or inside
/// a fence is code, not an Obsidian anchor. That is why the exporter puts a
/// code block's anchor on its own line after the closing fence.
pub(super) fn extract_block_anchors(
    blocks: &mut [ParsedBlock],
    ends_in_code: &[bool],
    mode: ParseMode,
) {
    for (block, &ends_in_code) in blocks.iter_mut().zip(ends_in_code) {
        if ends_in_code {
            continue;
        }
        let strip = match mode {
            ParseMode::Import => strip_block_anchor_marker,
            ParseMode::Document => strip_written_anchor_marker,
        };
        if let (stripped, Some(anchor)) = strip(&block.content) {
            block.content = stripped;
            block.block_anchor = Some(anchor);
        }
    }
}

/// Put a trailing ` ^word` whose word is not a block id back into the block's
/// text: it names no block, so it is what the user wrote. The parse took the
/// whitespace around it, so a tab or line break before it comes back as a
/// space, and whitespace after it is lost. A block id stays the anchor, read
/// uppercase as ids are stored (invariant 8), so a lowercase `^id` names the
/// block it spells (#5160 X3).
pub fn restore_text_anchor(block: &mut ParsedBlock) {
    let Some(word) = block.block_anchor.take() else {
        return;
    };
    if let Ok(id) = BlockId::from_string(word.as_str()) {
        block.block_anchor = Some(id.into_string());
        return;
    }
    let separator = if block.content.is_empty() { "" } else { " " };
    block.content = format!("{}{separator}^{word}", block.content);
}

/// Clamp depth to [`MAX_IMPORT_DEPTH`] (flattening deeper blocks) and return
/// how many blocks were clamped.
pub(super) fn clamp_block_depths(blocks: &mut [ParsedBlock]) -> usize {
    let mut clamped = 0;
    for block in blocks {
        if block.depth > MAX_IMPORT_DEPTH {
            block.depth = MAX_IMPORT_DEPTH;
            clamped += 1;
        }
    }
    clamped
}
