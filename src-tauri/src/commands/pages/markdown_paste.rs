//! Writing parsed Markdown blocks into a page for paste, append and duplicate:
//! [`PasteInput`], [`PasteSplice`], [`copy_page_blocks_in_tx`],
//! [`copy_lines_to_next_occurrence_in_tx`],
//! [`append_markdown_in_tx`], the `*_resolving_names` writers,
//! [`resolve_pasted_names`] and [`create_parsed_blocks`].

use agaric_engine::materializer::LeftOutValue;

use super::*;
use crate::commands::tag_defaults::commit_with_tag_defaults;

/// Tells the frontend which values of a template a day or a meeting was made
/// without. The payload is a `Vec<LeftOutValue>`;
/// `src/hooks/useLeftOutNotices.ts` shows it.
pub const EVENT_VALUES_LEFT_OUT: &str = "template:values-left-out";

/// Emit [`EVENT_VALUES_LEFT_OUT`] to `app`'s listeners for each
/// copy `materializer` commits without a value of its template.
pub(crate) fn emit_left_out_values<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    materializer: &Materializer,
) {
    let app = app.clone();
    materializer.on_left_out(move |values| {
        crate::main_thread::emit(&app, EVENT_VALUES_LEFT_OUT, values.to_vec());
    });
}

/// Copy `source_page_id`'s blocks under `dest_page_id` as Duplicate copies a
/// subtree: rendered as a Document buffer and parsed back, so the copy
/// carries content with its raw refs, list markers, task states, dates and
/// custom properties, nesting included; a nested page is not copied. `expand`
/// rewrites each block's content before it is written, or drops the block
/// with `None`, its children taking its place. Every op rides the
/// caller's transaction, so the copy lands or rolls back with whatever the
/// caller writes, and one undo reverts both. Returns the created rows,
/// depth-first.
///
/// The copy refuses BEFORE its first insert, as `Ok(Err(why))`, when a
/// copied value doesn't read back from the buffer's grammar (a carriage return
/// in the text) or when the copy would append more ops than one undo
/// reverts: the caller's transaction holds nothing of the copy then, so the
/// caller may go on without it. The op count never falls short for the fresh
/// blocks the copy creates: the block, each property, and at most one stamp a
/// task state writes (`created_at` or `completed_at`).
///
/// A value whose key no longer admits it, such as text under a key that is a
/// reference now, is left out, and the user is told once the copy commits
/// ([`CommandTx::note_left_out`]).
///
/// # Errors
///
/// - [`AppError::NotFound`] — `source_page_id` is not a live page
/// - [`AppError::Validation`] — a copied block would be nested past
///   `MAX_BLOCK_DEPTH`
pub(crate) async fn copy_page_blocks_in_tx(
    tx: &mut CommandTx,
    materializer: &Materializer,
    device_id: &str,
    source_page_id: &str,
    dest_page_id: &str,
    expand: impl Fn(&str) -> Option<String>,
) -> Result<Result<Vec<BlockRow>, String>, AppError> {
    let data = load_page_export_data(tx, source_page_id, PageRead::Duplicate).await?;
    let mut source = String::new();
    let ids: Vec<String> =
        render_block_tree(&mut source, source_page_id, &data, RenderMode::DOCUMENT)
            .into_iter()
            .map(|(id, _)| id)
            .collect();
    if ids.is_empty() {
        return Ok(Ok(Vec::new()));
    }
    let Some(blocks) = read_copied(&source, &ids, &data) else {
        return Ok(Err(format!(
            "page '{source_page_id}' holds a value that cannot be copied"
        )));
    };
    let ops = tx.pending_len() + copy_op_count(&blocks);
    if let Err(e) = crate::commands::ensure_batch_within_cap("ops", ops) {
        return Ok(Err(e.to_string()));
    }
    let mut blocks = expand_or_drop(blocks, expand);
    let dest = BlockId::from_trusted(dest_page_id);
    let lines = copied_property_lines(tx, &dest, &data).await?;
    let left_out = leave_out_refused(tx, &dest, &lines, &mut blocks).await?;
    tx.note_left_out(left_out);
    Box::pin(create_parsed_blocks(
        tx,
        materializer,
        device_id,
        Some(dest_page_id.to_owned()),
        None,
        &blocks,
        &lines,
    ))
    .await
    .map(Ok)
}

/// The blocks `source`, a Document buffer rendered to be copied, reads back as,
/// or `None` unless they are the blocks `ids` of `data` it renders: a value the grammar
/// cannot carry, such as a carriage return in the text, reads back as extra
/// text or an extra block, and a copy is never mangled.
pub(super) fn read_copied(
    source: &str,
    ids: &[String],
    data: &PageExportData,
) -> Option<Vec<import::ParsedBlock>> {
    let blocks = import::parse_document_outline_of(source, &data.property_names).blocks;
    let anchors = blocks.iter().map(|b| b.block_anchor.as_deref());
    anchors
        .eq(ids.iter().map(|id| Some(id.as_str())))
        .then_some(blocks)
}

/// How a copy of blocks of `data` reads their property lines under
/// `block_id`: each list they held is written back, declared or not.
pub(super) async fn copied_property_lines(
    conn: &mut sqlx::SqliteConnection,
    block_id: &BlockId,
    data: &PageExportData,
) -> Result<PropertyLines, AppError> {
    let mut lines = PropertyLines::load_for_block(conn, block_id, PropertyWrite::Copy).await?;
    for (block, key, text) in held_lists(data) {
        lines.note_list(HeldBy::Block(Some(&block)), key, text);
    }
    Ok(lines)
}

/// At most how many ops [`create_parsed_blocks`] appends for `blocks`: each
/// block, each property, and the one stamp a task state writes.
fn copy_op_count(blocks: &[import::ParsedBlock]) -> usize {
    let ops = |b: &import::ParsedBlock| {
        1 + b.properties.len() + usize::from(parsed_todo_state(b).is_some())
    };
    blocks.iter().map(ops).sum()
}

/// Copy the lines under the repeating task `task_id` under `next_id`, its next
/// occurrence, as Duplicate copies a subtree, with every task among them open
/// again, each due and scheduled date moved as far as the task's own, and the
/// tags attached to a line. A nested page is not copied.
///
/// A line that repeats starts a series of its own: of the occurrences it made
/// among these lines only the newest is copied, on the first one's date, which
/// is as far from the task's as it was before the line moved on by itself.
///
/// Answers `Ok(Err(why))`, before the first insert, when the lines cannot be
/// copied exactly or are too many for one undo.
///
/// # Errors
///
/// Returns [`AppError`] if a query or a write fails.
pub(crate) async fn copy_lines_to_next_occurrence_in_tx(
    tx: &mut CommandTx,
    materializer: &Materializer,
    device_id: &str,
    task_id: &str,
    next_id: &BlockId,
) -> Result<Result<(), String>, AppError> {
    let task = sqlx::query!(
        r#"SELECT t.page_id AS "page_id: BlockId",
                  CAST(julianday(COALESCE(n.due_date, n.scheduled_date))
                       - julianday(COALESCE(t.due_date, t.scheduled_date)) AS INTEGER)
                      AS "days: i64",
                  EXISTS (SELECT 1 FROM blocks c
                          WHERE c.parent_id = t.id AND c.deleted_at IS NULL
                            AND c.block_type != 'page') AS "has_lines!: bool"
           FROM blocks t JOIN blocks n ON n.id = ?2
           WHERE t.id = ?1"#,
        task_id,
        next_id,
    )
    .fetch_one(&mut ***tx)
    .await?;
    let Some(page_id) = task.page_id.filter(|_| task.has_lines) else {
        return Ok(Ok(()));
    };
    let data = load_page_export_data(tx, page_id.as_str(), PageRead::Duplicate).await?;
    let (source, ids) = render_lines_under(&data, task_id);
    let Some(mut blocks) = read_copied(&source, &ids, &data) else {
        return Ok(Err("a line holds a value that cannot be copied".to_owned()));
    };
    keep_newest_occurrences(&mut blocks, &repeating_series(tx, &ids).await?);
    reopen_and_move(&mut blocks, task.days.unwrap_or_default());
    let lines = copied_property_lines(tx, &page_id, &data).await?;
    if let Err(why) = check_copied_properties(tx, &page_id, &lines, &blocks).await? {
        return Ok(Err(why));
    }
    let tagged = live_tag_counts(tx, &blocks).await?;
    let ops = tx.pending_len() + copy_op_count(&blocks) + tagged.values().sum::<usize>();
    if let Err(e) = crate::commands::ensure_batch_within_cap("ops", ops) {
        return Ok(Err(e.to_string()));
    }
    let next = Some(next_id.as_str().to_owned());
    let created = Box::pin(create_parsed_blocks(
        tx,
        materializer,
        device_id,
        next,
        None,
        &blocks,
        &lines,
    ))
    .await?;
    let loro = materializer.loro_state();
    let mut ops = Vec::new();
    for (line, copy) in blocks.iter().zip(&created) {
        let from = line.block_anchor.as_deref().unwrap_or_default();
        if tagged.contains_key(from) {
            agaric_engine::recurrence::copy_tags(tx, loro, device_id, &copy.id, from, &mut ops)
                .await?;
        }
    }
    for op in ops {
        tx.enqueue_background(op);
    }
    Ok(Ok(()))
}

/// The series each repeating block of `ids` belongs to ([`next_occurrences`]
/// names it alike): the ids of each series' blocks among them, oldest first.
///
/// [`next_occurrences`]: agaric_engine::recurrence::next_occurrences
async fn repeating_series(
    conn: &mut sqlx::SqliteConnection,
    ids: &[String],
) -> Result<Vec<Vec<String>>, AppError> {
    let ids_json = serde_json::to_string(ids)?;
    let rows = sqlx::query!(
        r#"SELECT line.block_id AS "id!: String",
                  COALESCE(origin.value_text, line.block_id) AS "series!: String"
           FROM block_properties line
           LEFT JOIN block_properties origin
             ON origin.block_id = line.block_id AND origin.key = 'repeat-origin'
           WHERE line.key = 'repeat' AND line.block_id IN (SELECT value FROM json_each(?))
           ORDER BY line.block_id"#,
        ids_json,
    )
    .fetch_all(conn)
    .await?;
    let mut series: HashMap<String, Vec<String>> = HashMap::new();
    for row in rows {
        series.entry(row.series).or_default().push(row.id);
    }
    Ok(series.into_values().collect())
}

/// Drop from `blocks` every occurrence of a series but its newest, each with
/// the lines under it unless the newest is one of them, and put the newest on
/// the dates of the oldest.
fn keep_newest_occurrences(blocks: &mut Vec<import::ParsedBlock>, series: &[Vec<String>]) {
    let find = |blocks: &[import::ParsedBlock], id: &str| {
        let is_it = |b: &import::ParsedBlock| b.block_anchor.as_deref() == Some(id);
        blocks.iter().position(is_it)
    };
    for occurrences in series {
        let first = occurrences.first().and_then(|id| find(blocks, id));
        let newest = occurrences.last().and_then(|id| find(blocks, id));
        let (Some(first), Some(newest)) = (first, newest) else {
            continue;
        };
        let dates = blocks[first].properties.clone();
        for (key, value) in &mut blocks[newest].properties {
            if is_task_date(key)
                && let Some((_, date)) = dates.iter().find(|(held, _)| held == key)
            {
                value.clone_from(date);
            }
        }
    }
    for (newest, older) in series.iter().filter_map(|ids| ids.split_last()) {
        for id in older {
            let Some(at) = find(blocks, id) else { continue };
            let depth = blocks[at].depth;
            let under = blocks[at + 1..].iter().take_while(|b| b.depth > depth);
            let end = at + 1 + under.count();
            if find(&blocks[at..end], newest).is_none() {
                blocks.drain(at..end);
            }
        }
    }
}

fn is_task_date(key: &str) -> bool {
    matches!(key, "due_date" | "scheduled_date")
}

/// Open every task of `blocks` again and move each due and scheduled date by
/// `days`.
fn reopen_and_move(blocks: &mut [import::ParsedBlock], days: i64) {
    for block in blocks {
        block.properties.retain(|(key, _)| key != "completed_at");
        for (key, value) in &mut block.properties {
            if key == "todo_state" {
                "TODO".clone_into(value);
            } else if is_task_date(key)
                && let Ok(date) = value.parse::<chrono::NaiveDate>()
            {
                *value = (date + chrono::TimeDelta::days(days)).to_string();
            }
        }
    }
}

/// Why the copy of a property of `blocks`, on the page `page_id`, would be
/// refused, if one would: a value its key's definition no longer admits, a
/// reference to a block that has moved to another space, or a date moved past
/// the last one.
pub(super) async fn check_copied_properties(
    conn: &mut sqlx::SqliteConnection,
    page_id: &BlockId,
    lines: &PropertyLines,
    blocks: &[import::ParsedBlock],
) -> Result<Result<(), String>, AppError> {
    for block in blocks {
        for (key, value) in &block.properties {
            if let Err(why) = check_copied_property(conn, page_id, lines, block, key, value).await?
            {
                return Ok(Err(why));
            }
        }
    }
    Ok(Ok(()))
}

/// [`check_copied_properties`] for the value `value` of `block` under `key`.
async fn check_copied_property(
    conn: &mut sqlx::SqliteConnection,
    page_id: &BlockId,
    lines: &PropertyLines,
    block: &import::ParsedBlock,
    key: &str,
    value: &str,
) -> Result<Result<(), String>, AppError> {
    let held_by = HeldBy::Block(block.block_anchor.as_deref());
    let value = match lines.read(held_by, key, value) {
        Ok(value) => value,
        Err(why) => return Ok(Err(format!("`{key}` {why}"))),
    };
    let declaration = lines.declaration(key);
    match agaric_engine::block_ops::check_property_write(
        conn,
        page_id.as_str(),
        key,
        value,
        declaration.as_ref(),
    )
    .await
    {
        Ok(()) => Ok(Ok(())),
        Err(AppError::Validation { message, .. }) => Ok(Err(message)),
        Err(e) => Err(e),
    }
}

/// Take each value [`check_copied_properties`] would refuse off `blocks`, of a
/// list only the items refused, and answer what was taken, a reference by its
/// target's text.
async fn leave_out_refused(
    conn: &mut sqlx::SqliteConnection,
    page_id: &BlockId,
    lines: &PropertyLines,
    blocks: &mut [import::ParsedBlock],
) -> Result<Vec<LeftOutValue>, AppError> {
    let mut left_out = Vec::new();
    for block in blocks {
        let mut kept = Vec::with_capacity(block.properties.len());
        for (key, value) in std::mem::take(&mut block.properties) {
            let Err(why) = check_copied_property(conn, page_id, lines, block, &key, &value).await?
            else {
                kept.push((key, value));
                continue;
            };
            tracing::warn!(key, why, "a copied value is left out");
            let mut refused = vec![value];
            if lines.declaration(&key).is_some_and(|d| d.multiple) {
                let mut taken = Vec::new();
                for item in import::property_list_items(&refused.remove(0)) {
                    let alone = import::write_property_list(std::slice::from_ref(&item));
                    match check_copied_property(conn, page_id, lines, block, &key, &alone).await? {
                        Ok(()) => taken.push(item),
                        Err(_) => refused.push(item),
                    }
                }
                if !taken.is_empty() {
                    kept.push((key.clone(), import::write_property_list(&taken)));
                }
            }
            for value in refused {
                let target = sqlx::query_scalar!(
                    r#"SELECT content AS "content!: String" FROM blocks
                       WHERE id = ? AND content IS NOT NULL"#,
                    value,
                )
                .fetch_optional(&mut *conn)
                .await?;
                left_out.push(LeftOutValue {
                    key: key.clone(),
                    value: target.unwrap_or(value),
                });
            }
        }
        block.properties = kept;
    }
    Ok(left_out)
}

/// How many live tags each tagged block of `blocks` holds, by the id it was
/// copied from.
async fn live_tag_counts(
    conn: &mut sqlx::SqliteConnection,
    blocks: &[import::ParsedBlock],
) -> Result<HashMap<String, usize>, AppError> {
    let ids: Vec<&str> = blocks
        .iter()
        .filter_map(|b| b.block_anchor.as_deref())
        .collect();
    let ids_json = serde_json::to_string(&ids)?;
    let rows = sqlx::query_scalar!(
        r#"SELECT bt.block_id AS "id!: String" FROM block_tags bt
           JOIN blocks t ON t.id = bt.tag_id AND t.deleted_at IS NULL
           WHERE bt.block_id IN (SELECT value FROM json_each(?))"#,
        ids_json,
    )
    .fetch_all(conn)
    .await?;
    let mut counts = HashMap::new();
    for id in rows {
        *counts.entry(id).or_default() += 1;
    }
    Ok(counts)
}

/// `blocks` with each content rewritten by `expand`, and each block it answers
/// `None` for dropped, its descendants lifted one level into its place.
fn expand_or_drop(
    blocks: Vec<import::ParsedBlock>,
    expand: impl Fn(&str) -> Option<String>,
) -> Vec<import::ParsedBlock> {
    // The source depths of the dropped blocks the current block sits under.
    let mut dropped: Vec<usize> = Vec::new();
    let mut kept = Vec::with_capacity(blocks.len());
    for mut block in blocks {
        while dropped.last().is_some_and(|&depth| block.depth <= depth) {
            dropped.pop();
        }
        match expand(&block.content) {
            Some(content) => {
                block.content = content;
                block.depth -= dropped.len();
                kept.push(block);
            }
            None => dropped.push(block.depth),
        }
    }
    kept
}

/// What a paste carries.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PasteInput {
    /// Clipboard text, an HTML paste's written as Document text (#6277 E5).
    Text { text: String },
    /// Blocks copied or cut in Agaric, as the Document text of
    /// `get_blocks_source`: one alone never joins a line. `cut` names
    /// the blocks a cut took away, in document order: while all of them are in
    /// the Trash the paste brings those very blocks, and copies otherwise.
    Blocks { text: String, cut: Vec<BlockId> },
}

impl PasteInput {
    /// The blocks the input holds, read for a space whose names are `names`,
    /// and the warnings of reading them.
    pub(super) fn blocks(&self, names: &PropertyNames) -> (Vec<import::ParsedBlock>, Vec<String>) {
        let read = match self {
            Self::Text { text } => import::read_pasted_text(text, names),
            Self::Blocks { text, .. } => import::read_copied_blocks(text, names),
        };
        (read.blocks, read.warnings)
    }
}

/// Reply of [`paste_blocks`], in the envelope [`CreatedBlocks`] uses.
#[derive(Debug, Clone, Serialize, Type)]
pub struct PastedBlocks {
    /// The pages and tags the paste created, then the pasted blocks in
    /// document order.
    pub blocks: Vec<BlockRow>,
    /// Each property line the paste kept as text and each name it left as
    /// text, named (#5160 D11).
    pub warnings: Vec<String>,
}

/// A paste into the anchor block's text (#5160 D4): its content before and
/// after the cursor, with any selection already cut out.
#[derive(Debug, Clone, Deserialize, Type)]
pub struct PasteSplice {
    pub before: String,
    pub after: String,
    /// The whole content with the selection cut out, for a paste over a
    /// selection that leaves the block its own text.
    #[serde(default)]
    pub remaining: Option<String>,
}

/// Where a paste into a block's text goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Landing {
    /// Into the text: the first block after `before`, `after` ending the last.
    InText,
    /// The empty block becomes the first block.
    InPlace,
    /// Before the block, with the caret at the start of its text.
    Above,
    Below,
}

/// The block a paste is made at, its place among its siblings, and where the
/// pasted blocks go from it.
pub(super) struct PasteAt {
    pub(super) anchor: BlockRow,
    pub(super) slot: i64,
    pub(super) landing: Landing,
}

impl PasteAt {
    /// Read the live content block `anchor_id`; any other is refused.
    pub(super) async fn anchor_in_tx(
        tx: &mut CommandTx,
        anchor_id: &BlockId,
        landing: Landing,
    ) -> Result<Self, AppError> {
        let anchor =
            agaric_engine::block_ops::fetch_live_block_in_tx(tx, anchor_id.as_str()).await?;
        if anchor.block_type != "content" {
            return Err(AppError::validation(format!(
                "blocks can only be pasted after a content block, not a '{}'",
                anchor.block_type
            )));
        }
        let siblings = super::super::blocks::move_ops::ordered_live_children(
            tx,
            anchor.parent_id.as_ref().map(BlockId::as_str),
        )
        .await?;
        let slot = siblings.iter().position(|id| id == anchor_id.as_str());
        Ok(Self {
            slot: i64::try_from(slot.unwrap_or(siblings.len())).expect("a Vec index fits in i64"),
            anchor,
            landing,
        })
    }
}

impl PasteSplice {
    /// Where `blocks` go. One plain paragraph goes into the text wherever the
    /// caret is, and several split the line it is in the middle of; anything
    /// else, and blocks pasted `whole`, takes the place of an empty block, goes
    /// above a line at its start and below it otherwise, and the line stays as
    /// it is.
    pub(super) fn landing(&self, blocks: &[import::ParsedBlock], whole: bool) -> Landing {
        let (starts, ends) = (is_bare_marker(&self.before), self.after.is_empty());
        if !whole && (blocks.len() == 1 || !(starts || ends)) {
            let mut joined = blocks.to_vec();
            self.write_inline(&mut joined);
            if joined.iter().all(is_paragraph) {
                return Landing::InText;
            }
        }
        match (starts, ends) {
            (true, true) => Landing::InPlace,
            (true, false) => Landing::Above,
            (false, _) => Landing::Below,
        }
    }

    /// Write the blocks that text stands beside as they read among it
    /// ([`inline_joined`]): before their names are read, as an embed is no link
    /// after that, and again in [`Self::join`], as that reads a comment as a
    /// callout.
    pub(super) fn write_inline(&self, blocks: &mut [import::ParsedBlock]) {
        if !self.before.is_empty()
            && let Some(first) = blocks.first_mut()
        {
            inline_joined(first);
        }
        if !self.after.is_empty()
            && let Some(last) = blocks.last_mut()
        {
            inline_joined(last);
        }
    }

    /// Join `blocks` into the text as a text editor does.
    pub(super) fn join(&self, blocks: &mut [import::ParsedBlock]) {
        self.write_inline(blocks);
        if let Some(last) = blocks.last_mut() {
            last.content.push_str(&self.after);
        }
        if let Some(first) = blocks.first_mut() {
            first.content.insert_str(0, &self.before);
        }
    }
}

/// Whether `before`, the text before the caret, is none, or only the marker of
/// a heading or a quote.
fn is_bare_marker(before: &str) -> bool {
    let marker = before.trim();
    marker.is_empty()
        || marker == ">"
        || import::heading_level(marker).is_some_and(|n| n == marker.len())
}

/// A top-level block of plain text: no list item, task, heading, quote, table,
/// code, display math or rule, and no property line.
fn is_paragraph(block: &import::ParsedBlock) -> bool {
    let text = block.content.as_str();
    block.depth == 0
        && block.properties.is_empty()
        && !block.is_code
        && !text.starts_with(['>', '|'])
        && !text.starts_with("$$")
        && import::heading_level(text).is_none()
        && !import::is_thematic_break(text)
}

/// Write `block` as it reads among text: a comment read as a callout as the
/// comment, each Obsidian note embed as the link
/// ([`import::link_obsidian_note_embeds`]), and display math of one line as
/// inline math ([`display_math_as_inline`]).
fn inline_joined(block: &mut import::ParsedBlock) {
    if let Some(comment) = import::callout_as_comment(&block.content) {
        block.content = comment;
    }
    if !block.is_code {
        block.content = import::link_obsidian_note_embeds(&block.content, import::embed_names_note);
    }
    if let Some(math) = display_math_as_inline(&import::normalize_foreign_inline(&block.content)) {
        block.content = math;
        block.is_code = false;
    }
}

/// `content` as inline math when it is a `$$` block of one line of LaTeX, for
/// a block joined to text: mid-text a `$$` line opens no block, so the
/// editor would show both fences as text. A digit first is braced, as import
/// writes `\(2x\)`, since `$2` reads as currency. LaTeX of several lines stays
/// a `$$` block: joined onto one line, a `%` comment on any line but the last
/// would swallow the lines after it.
fn display_math_as_inline(content: &str) -> Option<String> {
    let latex = content.strip_prefix("$$\n")?.strip_suffix("\n$$")?.trim();
    if latex.is_empty() || latex.contains(['\n', '$']) {
        return None;
    }
    Some(if latex.starts_with(|c: char| c.is_ascii_digit()) {
        format!("${{{latex}}}$")
    } else {
        format!("${latex}$")
    })
}

/// [`append_markdown_inner`] inside the caller's rollback-armed transaction,
/// for a caller that writes the parent in the same transaction (MCP
/// `capture`).
pub(crate) async fn append_markdown_in_tx(
    mut tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
    parent_id: &BlockId,
    markdown: &str,
    index: Option<i64>,
) -> Result<(CommandTx, PastedBlocks), AppError> {
    let parent =
        agaric_engine::block_ops::fetch_live_block_in_tx(&mut tx, parent_id.as_str()).await?;
    let names = PropertyNames::of_block(&mut tx, parent_id).await?;
    let import::ParseOutput {
        mut blocks,
        warnings: read_warnings,
        ..
    } = import::read_pasted_text(markdown, &names);
    if blocks.is_empty() {
        return Err(AppError::validation("there is nothing to append".into()));
    }
    let (mut tx, lines, warnings, mut created) = Box::pin(read_pasted_blocks(
        tx,
        materializer,
        device_id,
        &parent,
        &mut blocks,
    ))
    .await?;
    let appended = Box::pin(create_parsed_blocks(
        &mut tx,
        materializer,
        device_id,
        Some(parent_id.as_str().to_owned()),
        index,
        &blocks,
        &lines,
    ))
    .await?;
    created.extend(appended);
    Ok((
        tx,
        PastedBlocks {
            blocks: created,
            warnings: [read_warnings, warnings].concat(),
        },
    ))
}

/// A content block holding `content` appended under `parent_id` at the 0-based
/// `index`, or at the end with none, as one transaction (MCP `append_block`,
/// #5397). Its `[[Name]]` and `#name` are resolved in the parent's space as a
/// paste resolves them, creating the page or tag no name there matches; the
/// rest stays as written. Returns the block and the warnings the name pass
/// gave (a dropped anchor or label).
pub(crate) async fn append_block_resolving_names(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    parent_id: &BlockId,
    content: String,
    index: Option<i64>,
) -> Result<(BlockRow, Vec<String>), AppError> {
    let mut tx = CommandTx::begin_immediate(pool, "append_block").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    let (tx, block, warnings) = Box::pin(append_block_resolving_names_in_tx(
        tx,
        materializer,
        device_id,
        parent_id,
        content,
        index,
    ))
    .await?;
    commit_with_tag_defaults(tx, materializer, device_id).await?;
    Ok((block, warnings))
}

/// [`append_block_resolving_names`] inside the caller's rollback-armed
/// transaction (MCP `batch`).
pub(crate) async fn append_block_resolving_names_in_tx(
    tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
    parent_id: &BlockId,
    content: String,
    index: Option<i64>,
) -> Result<(CommandTx, BlockRow, Vec<String>), AppError> {
    let (mut tx, content, warnings) = Box::pin(resolve_block_names(
        tx,
        materializer,
        device_id,
        parent_id,
        content,
    ))
    .await?;
    let (block, op) = create_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        "content".into(),
        content,
        Some(parent_id.as_str().to_owned()),
        index,
        None,
    )
    .await?;
    tx.enqueue_background(op);
    Ok((tx, block, warnings))
}

/// Replace `block_id`'s content, as one transaction (MCP
/// `update_block_content`). A content block's `[[Name]]` and `#name`
/// are resolved as [`append_block_resolving_names`] resolves them; a page's
/// title and a tag's name are kept as written. Returns the block and the
/// warnings the name pass gave.
///
/// `base` is the text the agent read. A block that holds another text by now
/// is not written ([`refuse_a_block_changed_since`]); with `None` the block is
/// overwritten whatever it holds.
pub(crate) async fn edit_block_resolving_names(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: &BlockId,
    content: String,
    base: Option<String>,
) -> Result<(BlockRow, Vec<String>), AppError> {
    let mut tx = CommandTx::begin_immediate(pool, "edit_block").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    let (tx, row, warnings) = Box::pin(edit_block_resolving_names_in_tx(
        tx,
        materializer,
        device_id,
        block_id,
        content,
        base,
    ))
    .await?;
    commit_with_tag_defaults(tx, materializer, device_id).await?;
    Ok((row, warnings))
}

/// [`edit_block_resolving_names`] inside the caller's rollback-armed
/// transaction (MCP `batch`).
pub(crate) async fn edit_block_resolving_names_in_tx(
    mut tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
    block_id: &BlockId,
    content: String,
    base: Option<String>,
) -> Result<(CommandTx, BlockRow, Vec<String>), AppError> {
    // A missing or deleted block is left to `edit_block_in_tx`, which refuses
    // it as the edit always has.
    let block = agaric_engine::block_ops::fetch_live_block_in_tx(&mut tx, block_id.as_str()).await;
    let is_content = matches!(&block, Ok(block) if block.block_type == "content");
    if let (Some(base), Ok(block)) = (base, block) {
        refuse_a_block_changed_since(&mut tx, block, &base).await?;
    }
    let (mut tx, content, warnings) = if is_content {
        Box::pin(resolve_block_names(
            tx,
            materializer,
            device_id,
            block_id,
            content,
        ))
        .await?
    } else {
        (tx, content, Vec::new())
    };
    let row = super::super::blocks::crud::edit_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block_id.as_str().to_owned(),
        content,
        None,
    )
    .await?;
    Ok((tx, row, warnings))
}

/// Refuse the edit an agent made from `base` when `block` holds another text:
/// the user typed, or a sync or another agent wrote, after the agent read it,
/// or `base` is not the block's whole content. The error gives the text it
/// holds, as the read tools write it ([`name_refs_on`]), which is also how
/// `base` is read. The stored text passes too: a write tool's result and
/// `search` with offsets give that.
async fn refuse_a_block_changed_since(
    conn: &mut sqlx::SqliteConnection,
    block: BlockRow,
    base: &str,
) -> Result<(), AppError> {
    let mut held = block.content.unwrap_or_default();
    if held == base {
        return Ok(());
    }
    if block.block_type == "content"
        && let Some(space) = agaric_store::space::resolve_block_space(&mut *conn, &block.id).await?
    {
        name_refs_on(conn, space.as_str(), vec![&mut held]).await?;
    }
    if held == base {
        return Ok(());
    }
    Err(AppError::validation_coded(
        agaric_core::error::ValidationCode::RequiresRefresh,
        format!(
            "block '{}' does not hold the text given as `base`, so nothing was written. It holds:\n{held}",
            block.id
        ),
    ))
}

/// `content`, one block's text, with the names it writes resolved in
/// `anchor`'s space by [`resolve_pasted_names`], and the warnings it gave.
async fn resolve_block_names(
    tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
    anchor: &BlockId,
    content: String,
) -> Result<(CommandTx, String, Vec<String>), AppError> {
    let mut blocks = [import::verbatim_block(content, 0)];
    let mut warnings = Vec::new();
    let (tx, _created) = Box::pin(resolve_pasted_names(
        tx,
        materializer,
        device_id,
        anchor,
        &mut blocks,
        &mut warnings,
    ))
    .await?;
    let [block] = blocks;
    Ok((tx, block.content, warnings))
}

/// Read the property lines of `blocks` and resolve the names they write, in
/// `placement`'s space: the lines, the warnings naming what stayed text, and
/// the pages and tags created.
pub(super) async fn read_pasted_blocks(
    mut tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
    placement: &BlockRow,
    blocks: &mut [import::ParsedBlock],
) -> Result<(CommandTx, PropertyLines, Vec<String>, Vec<BlockRow>), AppError> {
    let (lines, mut warnings) = read_pasted_properties(&mut tx, placement, blocks).await?;
    // Boxed for the reason `duplicate_block_inner` gives.
    let (tx, created) = Box::pin(resolve_pasted_names(
        tx,
        materializer,
        device_id,
        &placement.id,
        blocks,
        &mut warnings,
    ))
    .await?;
    Ok((tx, lines, warnings, created))
}

/// Read the property lines of `blocks`, pasted after `anchor`, in its space:
/// each key canonical, and each value a definition refuses
/// kept as text, named in the returned warnings.
async fn read_pasted_properties(
    tx: &mut CommandTx,
    anchor: &BlockRow,
    blocks: &mut [import::ParsedBlock],
) -> Result<(PropertyLines, Vec<String>), AppError> {
    let space = agaric_store::space::resolve_block_space(&mut ***tx, &anchor.id).await?;
    let mut lines = PropertyLines::load(
        tx,
        space.as_ref().map(SpaceId::as_str),
        PropertyWrite::Paste,
    )
    .await?;
    let values = blocks.iter().flat_map(|block| &block.properties);
    lines
        .resolve_refs(tx, space.as_ref().map(SpaceId::as_str), values)
        .await?;
    let mut warnings = Vec::new();
    lines.keep_refused_as_text(blocks, &mut warnings);
    Ok((lines, warnings))
}

/// Bring the blocks a cut took away, `cut`, to `at`, with what is under them:
/// restored, then moved. `None` unless every one is in the Trash. Something above
/// them that had to come back with them goes to the Trash again, and so does the
/// anchor whose place they take, unless it has children. Returns the moved content
/// blocks in document order, and what the caller repairs once it has committed.
pub(super) async fn move_cut_blocks_in_tx(
    tx: &mut CommandTx,
    materializer: &Materializer,
    device_id: &str,
    cut: &[BlockId],
    at: &PasteAt,
) -> Result<Option<(Vec<BlockRow>, CutMoved)>, AppError> {
    use super::super::blocks::{crud, move_ops};
    let Some(restored) = crud::restore_in_tx(tx, device_id, materializer, cut).await? else {
        return Ok(None);
    };
    let state = materializer.loro_state();
    // Not `at.slot`: something above a cut block can be back among the anchor's siblings.
    let parent = at.anchor.parent_id.as_ref().map(BlockId::as_str);
    let siblings = move_ops::ordered_live_children(tx, parent).await?;
    let slot = siblings
        .iter()
        .take_while(|id| id.as_str() != at.anchor.id.as_str())
        .filter(|id| !cut.iter().any(|moved| moved.as_str() == id.as_str()))
        .count();
    move_ops::move_blocks_batch_in_tx(
        tx,
        state,
        device_id,
        cut.to_vec(),
        at.anchor.parent_id.clone(),
        i64::try_from(slot).expect("a Vec index fits in i64")
            + i64::from(at.landing == Landing::Below),
    )
    .await?;
    let cut_json = serde_json::to_string(cut)?;
    let restored_json = serde_json::to_string(&restored)?;
    let mut gone = sqlx::query_scalar!(
        r#"WITH restored(id) AS (SELECT value FROM json_each(?1))
           SELECT id AS "id!: String" FROM blocks
            WHERE id IN (SELECT id FROM restored)
              AND id NOT IN (SELECT value FROM json_each(?2))
              AND (parent_id IS NULL OR parent_id NOT IN (SELECT id FROM restored))"#,
        restored_json,
        cut_json,
    )
    .fetch_all(&mut ***tx)
    .await?;
    let anchor_id = at.anchor.id.as_str();
    if at.landing == Landing::InPlace
        && move_ops::ordered_live_children(tx, Some(anchor_id))
            .await?
            .is_empty()
    {
        gone.push(anchor_id.to_owned());
    }
    let mut deleted = Vec::with_capacity(gone.len());
    for id in gone {
        deleted.push(crud::delete_block_in_tx(tx, state, device_id, id).await?);
    }
    // Only the names that stay: a page above that went back to the Trash holds none.
    let taken: HashSet<&str> = deleted
        .iter()
        .flat_map(|gone| gone.effects.deleted_cohort.iter().map(String::as_str))
        .collect();
    let kept: Vec<&String> = restored
        .iter()
        .filter(|id| !taken.contains(id.as_str()))
        .collect();
    crud::reject_taken_names(tx, &kept).await?;
    let rows = live_content_under_in_tx(tx, &cut_json).await?;
    Ok(Some((rows, CutMoved { restored, deleted })))
}

/// The live content blocks `ids_json` names and what is under them, in document order.
async fn live_content_under_in_tx(
    tx: &mut CommandTx,
    ids_json: &str,
) -> Result<Vec<BlockRow>, AppError> {
    let rows = sqlx::query_as!(
        BlockRow,
        r#"WITH RECURSIVE moved(id, path, depth) AS (
               SELECT value, printf('%020d', key), 0 FROM json_each(?1)
               UNION ALL
               SELECT b.id, m.path || '/' || printf('%020d', b.position) || b.id, m.depth + 1
                 FROM blocks b JOIN moved m ON b.parent_id = m.id
                WHERE b.deleted_at IS NULL AND m.depth < 100
           )
           SELECT b.id AS "id!: BlockId", b.block_type AS "block_type!", b.content,
                  b.parent_id AS "parent_id: BlockId", b.position, b.deleted_at,
                  b.todo_state, b.priority, b.due_date, b.scheduled_date,
                  b.page_id AS "page_id: BlockId"
             FROM moved JOIN blocks b ON b.id = moved.id
            WHERE b.block_type = 'content'
            ORDER BY moved.path"#,
        ids_json,
    )
    .fetch_all(&mut ***tx)
    .await?;
    Ok(rows)
}

/// What [`move_cut_blocks_in_tx`] restored and deleted, whose links and search
/// rows are repaired after the commit.
pub(super) struct CutMoved {
    pub(super) restored: Vec<String>,
    pub(super) deleted: Vec<super::super::blocks::crud::DeleteInTx>,
}

/// Write the first of `blocks` into the anchor: its content and
/// properties, with the task stamps its state change implies, and its children
/// after the anchor's own. Returns the anchor, then those children: one row for
/// each block it took.
pub(super) async fn splice_into_anchor(
    tx: &mut CommandTx,
    materializer: &Materializer,
    lines: &PropertyLines,
    device_id: &str,
    anchor_id: &BlockId,
    blocks: &[import::ParsedBlock],
) -> Result<Vec<BlockRow>, AppError> {
    let (first, rest) = blocks.split_first().expect("a paste holds a block");
    let id = anchor_id.as_str();
    let loro = materializer.loro_state();
    let prior = super::super::properties::resolve_prior_task_states_batch(
        tx,
        std::slice::from_ref(anchor_id),
    )
    .await?
    .remove(id)
    .unwrap_or_default();
    let anchor = super::super::blocks::crud::edit_block_in_tx(
        tx,
        loro,
        device_id,
        id.to_owned(),
        first.content.clone(),
        None,
    )
    .await?;
    let held_by = HeldBy::Block(first.block_anchor.as_deref());
    apply_block_properties(
        tx,
        materializer,
        device_id,
        id,
        held_by,
        &first.properties,
        lines,
    )
    .await?;
    if let Some(state) = stamped_todo_state(first) {
        super::super::properties::write_todo_timestamp_transitions_in_tx(
            tx,
            loro,
            device_id,
            id,
            &prior,
            Some(state),
        )
        .await?;
    }
    crate::commands::ensure_batch_within_cap("ops", tx.pending_len())?;
    let children = rest.iter().take_while(|b| b.depth > first.depth).count();
    let mut rows = vec![anchor];
    rows.extend(
        Box::pin(create_parsed_blocks(
            tx,
            materializer,
            device_id,
            Some(id.to_owned()),
            None,
            &rest[..children],
            lines,
        ))
        .await?,
    );
    Ok(rows)
}

/// Write the note embeds, foreign highlight and math of `blocks` in Agaric's
/// form ([`normalize_foreign_forms`]), then resolve the page links and tags they
/// write as names in `anchor`'s space, creating what no name there matches,
/// and write each block's content with their ids, once each ref to another
/// space is written as the text it shows ([`write_foreign_refs_as_text`]).
/// Returns the pages and tags created; a dropped anchor or label is named in
/// `warnings`. With no space, every name stays text.
async fn resolve_pasted_names(
    mut tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
    anchor: &BlockId,
    blocks: &mut [import::ParsedBlock],
    warnings: &mut Vec<String>,
) -> Result<(CommandTx, Vec<BlockRow>), AppError> {
    normalize_foreign_forms(blocks, import::embed_names_note);
    let Some(space) = agaric_store::space::resolve_block_space(&mut **tx, anchor).await? else {
        return Ok((tx, Vec::new()));
    };
    write_foreign_refs_as_text(&mut tx, &space, anchor, blocks, warnings).await?;
    let mut names = NameCtx {
        materializer,
        device_id,
        space_id: space.as_str(),
        file_page: None,
        defer_anchors: false,
        warnings,
        created: Vec::new(),
    };
    let (tx, links) = resolve_inbound_page_links(&mut names, tx, blocks).await?;
    warn_dropped_labels(names.warnings, links.dropped_labels);
    let (tx, _, tag_tokens, _) = resolve_inbound_tags(&mut names, tx, blocks).await?;
    for block in blocks.iter_mut() {
        block.content =
            rewrite_block_content_for_import(block, &links.page_links, &links.titles, &tag_tokens);
    }
    Ok((tx, names.created))
}

/// The `todo_state` whose stamps writing a parsed block takes: none for a done
/// task that brings its `completed_at`, a Tasks `✅` date, which is
/// the stamp a move into DONE would write as today.
fn stamped_todo_state(block: &import::ParsedBlock) -> Option<&str> {
    let completed = block
        .properties
        .iter()
        .any(|(key, _)| key == "completed_at");
    parsed_todo_state(block).filter(|state| !(completed && *state == "DONE"))
}

/// Write each raw `[[ULID]]`, `#[ULID]` and `((ULID))` of `blocks` that the
/// create would refuse, its target being in another space than `space`, as
/// the text its chip shows, with one warning counting them: a link
/// as `[[Title]]` and a tag as `#name`, which the paste then resolves in
/// `space` as any name, and a block ref as its target's first line. That line
/// may hold refs of its own, so the pass repeats over what it wrote: a link or
/// tag is written as its name each time it is met, a block ref only in one
/// pass, so a block ref met again stays, and the create refuses it.
async fn write_foreign_refs_as_text(
    tx: &mut CommandTx,
    space: &SpaceId,
    anchor: &BlockId,
    blocks: &mut [import::ParsedBlock],
    warnings: &mut Vec<String>,
) -> Result<(), AppError> {
    use agaric_store::cross_space_validation::foreign_content_refs;
    let mut shown: HashMap<String, String> = HashMap::new();
    let mut expanded: HashSet<String> = HashSet::new();
    loop {
        let all: Vec<&str> = blocks.iter().map(|block| block.content.as_str()).collect();
        let ids = foreign_content_refs(tx, space, &all.join("\n"), anchor.as_str()).await?;
        if ids.is_empty() {
            break;
        }
        let fresh: Vec<String> = ids
            .into_iter()
            .map(|(id, _)| id)
            .filter(|id| !shown.contains_key(id))
            .collect();
        shown.extend(
            load_live_blocks(tx, &fresh)
                .await?
                .into_iter()
                .map(|(id, _, content)| {
                    let first = content.as_deref().unwrap_or_default().lines().next();
                    (id, first.unwrap_or_default().to_owned())
                }),
        );
        let newly = write_shown_text(blocks, &shown, &expanded);
        if fresh.is_empty() && newly.is_empty() {
            break;
        }
        expanded.extend(newly);
    }
    if !shown.is_empty() {
        warnings.push(format!(
            "references to {} target(s) in another space were written as the text they \
             show: a block cannot reference another space",
            shown.len()
        ));
    }
    Ok(())
}

/// Write each `[[ULID]]` and `#[ULID]` of `blocks` whose target `shown` holds
/// as its name, and each such `((ULID))` as its first line unless an earlier
/// pass wrote it (`expanded`). Returns the block refs written.
fn write_shown_text(
    blocks: &mut [import::ParsedBlock],
    shown: &HashMap<String, String>,
    expanded: &HashSet<String>,
) -> HashSet<String> {
    let mut written = HashSet::new();
    for block in blocks.iter_mut() {
        let named = humanise_tag_and_page_refs(&block.content, shown, shown);
        block.content = agaric_store::cache::BLOCK_REF_RE
            .replace_all(&named, |caps: &regex::Captures<'_>| {
                match shown.get(&caps[1]).filter(|_| !expanded.contains(&caps[1])) {
                    Some(line) => {
                        written.insert(caps[1].to_owned());
                        line.clone()
                    }
                    None => caps[0].to_owned(),
                }
            })
            .into_owned();
    }
    written
}

/// The `todo_state` a parsed block carries, from its checkbox or a property
/// line.
fn parsed_todo_state(block: &import::ParsedBlock) -> Option<&str> {
    block
        .properties
        .iter()
        .rev()
        .find(|(key, _)| key == "todo_state")
        .map(|(_, value)| value.as_str())
}

/// Create parsed blocks: the k-th depth-0 block at `index + k` among
/// `parent_id`'s children, each deeper block appended under its parsed parent.
/// A block's properties and task stamp are written right after it, so its ops
/// stay together in the log. Refused, and so rolled back, the moment the
/// transaction holds more ops than one undo reverts. The sibling groups it
/// adds to are re-ranked by the transaction's next `flush_creates`
/// ([`CommandTx::create_block`]).
pub(super) async fn create_parsed_blocks(
    tx: &mut CommandTx,
    materializer: &Materializer,
    device_id: &str,
    parent_id: Option<String>,
    index: Option<i64>,
    blocks: &[import::ParsedBlock],
    lines: &PropertyLines,
) -> Result<Vec<BlockRow>, AppError> {
    let mut created = Vec::with_capacity(blocks.len());
    let mut open: Vec<(usize, String)> = Vec::new();
    let mut top_level: i64 = 0;
    for block in blocks {
        while open.last().is_some_and(|(depth, _)| *depth >= block.depth) {
            open.pop();
        }
        let (parent, slot) = if let Some((_, id)) = open.last() {
            (Some(id.clone()), None)
        } else {
            let slot = index.map(|i| i.saturating_add(top_level));
            top_level += 1;
            (parent_id.clone(), slot)
        };
        let (row, op) = tx
            .create_block(
                materializer.loro_state(),
                device_id,
                "content".into(),
                block.content.clone(),
                parent,
                slot,
                None,
                None,
            )
            .await?;
        tx.enqueue_background(op);
        let id = row.id.clone().into_string();
        let held_by = HeldBy::Block(block.block_anchor.as_deref());
        apply_block_properties(
            tx,
            materializer,
            device_id,
            &id,
            held_by,
            &block.properties,
            lines,
        )
        .await?;
        if let Some(state) = stamped_todo_state(block) {
            super::super::properties::write_todo_timestamp_transitions_in_tx(
                tx,
                materializer.loro_state(),
                device_id,
                &id,
                &super::super::properties::PriorTaskState::default(),
                Some(state),
            )
            .await?;
        }
        crate::commands::ensure_batch_within_cap("ops", tx.pending_len())?;
        open.push((block.depth, id));
        created.push(row);
    }
    Ok(created)
}
