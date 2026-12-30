//! A page's new render written over its file block by block (#5363 slice 2,
//! #6277 H2): [`splice`].
//!
//! A file can hold what Agaric would write differently but reads the same: a
//! user's `*` bullets, `1)` markers, 4-space indents, front matter keys in
//! their own order. A write keeps those bytes for every block the render did
//! not change, and takes the render's lines only for the blocks that differ.
//!
//! A file whose lines all end in CRLF keeps them on every line it is written.
//!
//! A file can also hold a block that does not read as its render at all, as
//! one written by another editor that Agaric reads in its own way. Given the
//! render the file was last written from, its `base`, a write keeps such a
//! block's lines too while its render is still what it was then: only a block
//! changed in Agaric since takes the render's lines.

use std::collections::HashMap;

use agaric_engine::import::{self, ParseOutput, ParsedBlock};
use agaric_store::property_names::PropertyNames;

/// `new`, a page's render with the id of the block starting on each of its
/// lines, written over `old`, the file as it stands with its own line ids:
/// the render's blocks in its order, each with `old`'s lines where `old` holds
/// that block as the render reads it, and the render's lines otherwise; the
/// front matter likewise. With `base`, the render `old` was written from
/// and its line ids, `old`'s lines are also kept for a block, or the front
/// matter, whose render `base` already held so. An id on a front matter line of
/// `old` is the block that holds those lines as text (`adopt::seed_line_ids`):
/// it is written only once it or the front matter changed, and the render's
/// front matter with it. Returns the text and its line ids. When the result
/// would not read back as the render does, block for block, but for those kept
/// by `base`, it is the render. `names` are those of the page's space.
pub fn splice(
    old: &str,
    old_ids: &[Option<String>],
    base: Option<(&str, &[Option<String>])>,
    new: &str,
    new_ids: &[Option<String>],
    names: &PropertyNames,
) -> (String, Vec<Option<String>>) {
    let rendered = || (new.to_owned(), new_ids.to_vec());
    let (Some(old), Some(new)) = (Laid::of(old, old_ids, names), Laid::of(new, new_ids, names))
    else {
        return rendered();
    };
    let base = base.and_then(|(text, ids)| Laid::of(text, ids, names));
    let base_by_id = base.as_ref().map_or_else(HashMap::new, Laid::by_id);
    // Whether the render of `segment`, a block of `new`, is what `base` held.
    let unchanged = |segment: &Segment| {
        let (Some(base), Some(id)) = (&base, segment.id.as_deref()) else {
            return false;
        };
        base_by_id
            .get(id)
            .is_some_and(|was| same_block(base, was, &new, segment))
    };
    let in_front = old_ids.iter().take(old.front_end).flatten().next();
    let in_front_unchanged = in_front.is_none_or(|id| {
        let block = |segment: &&Segment| segment.id.as_ref() == Some(id);
        (new.segments.iter().find(block)).is_some_and(&unchanged)
    });
    let front_unchanged = in_front_unchanged
        && base
            .as_ref()
            .is_some_and(|base| same_front(&base.parsed, &new.parsed));
    let in_front = in_front.filter(|_| front_unchanged);
    let by_id = old.by_id();
    let front = if front_unchanged || same_front(&old.parsed, &new.parsed) {
        &old.lines[..old.front_end]
    } else {
        &new.lines[..new.front_end]
    };
    let mut lines = front.to_vec();
    let mut ids = match in_front {
        Some(_) => old_ids[..old.front_end].to_vec(),
        None => vec![None; front.len()],
    };
    for segment in &new.segments {
        if in_front.is_some() && segment.id.as_ref() == in_front {
            continue;
        }
        let kept = segment
            .id
            .as_deref()
            .and_then(|id| by_id.get(id))
            .filter(|kept| unchanged(segment) || same_block(&old, kept, &new, segment));
        let body = match kept {
            Some(kept) => &old.lines[kept.start..kept.body_end],
            None => &new.lines[segment.start..segment.body_end],
        };
        ids.push(segment.id.clone());
        ids.resize(lines.len() + body.len(), None);
        lines.extend(body);
        lines.extend(&new.lines[segment.body_end..segment.end]);
        ids.resize(lines.len(), None);
    }
    let mut text = lines.join("\n");
    // A file whose every line ends in CRLF keeps its line ends: the render's
    // lines, which end in LF, take the file's.
    let crlf = old.lines.len() > 1
        && old.lines[..old.lines.len() - 1]
            .iter()
            .all(|line| line.ends_with('\r'));
    if crlf {
        text = text.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    match Laid::of(&text, &ids, names) {
        Some(written) if written.reads_as(&new, front_unchanged, in_front, &unchanged) => {
            (text, ids)
        }
        _ => rendered(),
    }
}

/// A text laid out by its blocks.
struct Laid<'a> {
    lines: Vec<&'a str>,
    /// The lines before the first block: the front matter.
    front_end: usize,
    segments: Vec<Segment>,
    parsed: ParseOutput,
}

/// A block's lines: from its first, `start`, to `body_end`, its last line
/// that is not blank, plus one; the blank lines after it run to `end`, the
/// next block's first.
struct Segment {
    id: Option<String>,
    block: ParsedBlock,
    start: usize,
    body_end: usize,
    end: usize,
}

impl<'a> Laid<'a> {
    /// `None` when the ids are not one per line or a block has no line, so
    /// nothing can be kept from the text.
    fn of(text: &'a str, line_ids: &[Option<String>], names: &PropertyNames) -> Option<Self> {
        let lines: Vec<&str> = text.split('\n').collect();
        if line_ids.len() != lines.len() {
            return None;
        }
        let mut parsed = import::parse_document_outline_of(text, names);
        let starts: Vec<usize> = parsed
            .blocks
            .iter()
            .map(|block| block.line?.checked_sub(1))
            .collect::<Option<_>>()?;
        if starts.windows(2).any(|pair| pair[0] >= pair[1])
            || starts.last().is_some_and(|&last| last >= lines.len())
        {
            return None;
        }
        let blocks = std::mem::take(&mut parsed.blocks);
        let segments = blocks
            .into_iter()
            .zip(&starts)
            .enumerate()
            .map(|(k, (block, &start))| {
                let end = starts.get(k + 1).copied().unwrap_or(lines.len());
                let mut body_end = end;
                while body_end > start + 1 && lines[body_end - 1].trim().is_empty() {
                    body_end -= 1;
                }
                Segment {
                    id: line_ids[start].clone(),
                    block,
                    start,
                    body_end,
                    end,
                }
            })
            .collect();
        Some(Self {
            front_end: starts.first().copied().unwrap_or(lines.len()),
            lines,
            segments,
            parsed,
        })
    }

    /// Each block by its id, the first of two that share one.
    fn by_id(&self) -> HashMap<&str, &Segment> {
        (self.segments.iter().rev())
            .filter_map(|segment| Some((segment.id.as_deref()?, segment)))
            .collect()
    }

    /// Whether this reads as `other` does: the same front matter and the
    /// same blocks, each under the same id, in the same order; the front
    /// matter when `front_kept`, and a block of `other` that is `kept`, may
    /// read otherwise, a kept block at the same depth, and this lacks the block
    /// `in_front`.
    fn reads_as(
        &self,
        other: &Laid,
        front_kept: bool,
        in_front: Option<&String>,
        kept: &dyn Fn(&Segment) -> bool,
    ) -> bool {
        let others: Vec<&Segment> = (other.segments.iter())
            .filter(|segment| in_front.is_none() || segment.id.as_ref() != in_front)
            .collect();
        (front_kept || same_front(&self.parsed, &other.parsed))
            && self.segments.len() == others.len()
            && self.segments.iter().zip(others).all(|(a, b)| {
                a.id == b.id
                    && a.block.depth == b.block.depth
                    && (kept(b) || same_block(self, a, other, b))
            })
    }
}

/// Whether two texts' front matter reads the same, its keys in any order: a
/// property has no place among the others, and an editor may write them in
/// its own.
fn same_front(a: &ParseOutput, b: &ParseOutput) -> bool {
    let sorted = |text: &ParseOutput| {
        let mut keys = text.frontmatter.clone();
        keys.sort_unstable();
        keys
    };
    sorted(a) == sorted(b)
        && a.frontmatter_list_items == b.frontmatter_list_items
        && a.frontmatter_refusal.is_none()
        && b.frontmatter_refusal.is_none()
}

/// Whether two blocks read the same, list number included: a number the
/// render changed is written, though the reader ignores it.
fn same_block(a_text: &Laid, a: &Segment, b_text: &Laid, b: &Segment) -> bool {
    let (x, y) = (&a.block, &b.block);
    x.content == y.content
        && x.depth == y.depth
        && x.properties == y.properties
        && x.is_code == y.is_code
        && x.block_anchor == y.block_anchor
        && list_number(a_text.lines[a.start]) == list_number(b_text.lines[b.start])
}

/// The number an ordered list item's line starts with.
fn list_number(line: &str) -> Option<&str> {
    let rest = line.trim_start();
    let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    rest.strip_suffix(after)
        .filter(|digits| !digits.is_empty() && after.starts_with(['.', ')']))
}

#[cfg(test)]
#[path = "splice_tests.rs"]
mod tests;
