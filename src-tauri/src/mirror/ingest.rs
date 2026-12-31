//! Reading an edit made to a page's file outside Agaric into the page (#5363
//! slice 2, #6277 H2): [`ingest`].
//!
//! The file is read as Edit as Markdown reads a buffer saved over a page that
//! changed meanwhile: each line takes the id its `^ID` anchor gives, or else
//! the id of the block it pairs with in the text last written that is closest
//! to the file ([`pair_unanchored_lines`]), and [`apply_page_source_inner`]
//! saves it with `merge`, against the page's buffer as that text was written
//! from, so what Agaric changed since is folded in, not undone. It is one
//! command, so one undo reverts it; one the op cap refuses leaves the page and
//! the file alone.

use std::collections::HashSet;
use std::sync::Arc;

use serde::Serialize;
use sqlx::SqlitePool;

use agaric_core::error::{AppError, ValidationCode};
use agaric_core::word_diff::equal_pairs;
use agaric_engine::import::front_matter_fence;
use agaric_store::op::OpRef;
use agaric_store::property_names::PropertyNames;

use super::assets::{self, Links};
use super::failure::FailureReason;
use super::splice::splice;
use super::store::{PageState, Shadow};
use crate::commands::pages::{
    PageFile, PageSourceReport, SourceSaveFlags, anchor_free_kept, apply_page_source_inner,
    create_page_from_source_inner, get_page_file_inner, pair_unanchored_lines,
};
use crate::commands::{
    WithOps, capture_op_refs, delete_block_inner, edit_block_inner, move_blocks_to_space_inner,
    undo_ops_inner,
};
use crate::materializer::Materializer;
use agaric_core::ulid::BlockId;

/// The event an ingest emits: the ops it appended, for the page's undo, and
/// what it wrote.
pub const EVENT_MIRROR_INGESTED: &str = "mirror:ingested";

/// What a change made outside Agaric did to its page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IngestKind {
    /// The file's edit was read into the page ([`ingest`]).
    Edited,
    /// A new file was read onto a new page ([`create`]).
    Created,
    /// The page followed its file's rename or move ([`rename`]).
    Renamed,
    /// The page moved to the Trash, its file deleted ([`trash()`]).
    Trashed,
}

/// Typed by hand in `useMirrorIngestEvents.ts`: the bindings carry commands,
/// not event payloads.
#[derive(Debug, Clone, Serialize)]
pub struct MirrorIngested {
    pub kind: IngestKind,
    pub page_id: String,
    pub path: String,
    pub op_refs: Vec<OpRef>,
    pub report: PageSourceReport,
}

/// What the mirror needs to write a file's edit into its page.
#[derive(Clone)]
pub struct Ingest {
    /// The write pool.
    pub pool: SqlitePool,
    pub materializer: Materializer,
    pub notify: Arc<dyn Fn(MirrorIngested) + Send + Sync>,
    /// Told the space folders that hold reading back, each time they change
    /// ([`super::MirrorState::hold_mass_change`]); none once the hold ends.
    pub notify_held: Arc<dyn Fn(Vec<String>) + Send + Sync>,
    /// Told why the mirror is paused, each time that changes; none once it
    /// writes again.
    pub notify_paused: Arc<dyn Fn(Option<super::Pause>) + Send + Sync>,
}

impl Ingest {
    /// The app's: each ingest is sent to the webview as
    /// [`EVENT_MIRROR_INGESTED`], and its page as changed; the folders that
    /// hold reading back as [`super::EVENT_MIRROR_HELD`], and a pause as
    /// [`super::EVENT_MIRROR_PAUSED`].
    pub fn for_app<R: tauri::Runtime>(
        handle: tauri::AppHandle<R>,
        pool: SqlitePool,
        materializer: Materializer,
    ) -> Self {
        use crate::mcp::view_notify::{TauriViewChangeEmitter, ViewChangeEmitter};
        let held = handle.clone();
        let paused = handle.clone();
        let notify = move |event: MirrorIngested| {
            let page_id = event.page_id.clone();
            crate::main_thread::emit(&handle, EVENT_MIRROR_INGESTED, event);
            TauriViewChangeEmitter::new(handle.clone()).emit_blocks_changed(vec![page_id]);
        };
        Self {
            pool,
            materializer,
            notify: Arc::new(notify),
            notify_held: Arc::new(move |folders: Vec<String>| {
                crate::main_thread::emit(&held, super::EVENT_MIRROR_HELD, folders);
            }),
            notify_paused: Arc::new(move |pause: Option<super::Pause>| {
                crate::main_thread::emit(&paused, super::EVENT_MIRROR_PAUSED, pause);
            }),
        }
    }
}

/// Why a file was not ingested.
#[derive(Debug)]
pub enum NotIngested {
    /// No text written for the page can be its base: the file stays as it
    /// is, listed as diverged.
    NoBase,
    /// The file or the save was refused, and why: the page is unchanged.
    Refused(FailureReason),
}

/// An ingested file as it is to be written back: the file with the anchors
/// the page now needs added or dropped and every other block's lines kept,
/// its line ids, and the page's buffer from the same read.
pub struct Ingested {
    /// `None` when the page could not be read back after the save: the file
    /// is left for the next pass.
    pub shadow: Option<Shadow>,
    pub event: MirrorIngested,
}

/// The file's text as it is read: UTF-8, a leading BOM dropped, line ends
/// LF. Refused when it is not UTF-8, or holds nothing, as a file emptied mid
/// save does, which would otherwise delete every block.
pub fn file_text(bytes: &[u8]) -> Result<String, NotIngested> {
    let text =
        std::str::from_utf8(bytes).map_err(|_| NotIngested::Refused(FailureReason::NotUtf8))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.trim().is_empty() {
        return Err(NotIngested::Refused(FailureReason::Empty));
    }
    Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
}

/// Write `bytes`, the page's file at `path` as edited outside Agaric, into
/// the page, whose file was last written as `state`'s texts and renders now
/// as `render`, which links attachments as `links` does. A link to a copy is
/// saved as its attachment's ([`assets::delocalize`]).
#[allow(clippy::too_many_arguments)]
pub async fn ingest(
    read_pool: &SqlitePool,
    ingest: &Ingest,
    device_id: &str,
    page_id: &str,
    path: &str,
    state: &PageState,
    bytes: &[u8],
    render: &PageFile,
    links: &Links,
) -> Result<Ingested, NotIngested> {
    let refused = |e: AppError| NotIngested::Refused(e.into());
    let text = file_text(bytes)?;
    let shadow = closest(&state.shadows, &text).ok_or(NotIngested::NoBase)?;
    // A text written before ingests kept no buffer: the page's own serves
    // while the page still renders as that text.
    let base = match &shadow.buffer {
        Some(buffer) => buffer.clone(),
        None if shadow.text == render.text => render.buffer.clone(),
        None => return Err(NotIngested::NoBase),
    };
    let names = &render.property_names;
    let (edited, anchors, kept) = anchor_free_kept(&text, names);
    let known: HashSet<&str> = shadow
        .line_ids
        .iter()
        .chain(&render.line_ids)
        .flatten()
        .map(String::as_str)
        .collect();
    let anchors = only(anchors, &known);
    let (written, written_ids) = free_of(&shadow.text, &shadow.line_ids, names);
    let mut line_ids = pair_unanchored_lines(&written, &written_ids, &edited, &anchors, names);
    let in_front = in_front_matter(&written, &written_ids)
        .filter(|id| front_lines(&edited) > 0 && !line_ids.contains(&Some((*id).clone())));
    if let Some(id) = in_front {
        line_ids[0] = Some(id.clone());
    }
    let source = assets::delocalize(read_pool, &edited)
        .await
        .map_err(refused)?;
    let saved = capture_op_refs(Box::pin(apply_page_source_inner(
        &ingest.pool,
        device_id,
        &ingest.materializer,
        page_id,
        source,
        base,
        SourceSaveFlags {
            merge: true,
            front_block: true,
            line_ids: line_ids.clone(),
        },
    )))
    .await
    .map_err(refused)?;
    let WithOps {
        inner: report,
        op_refs,
    } = saved;
    let event = MirrorIngested {
        kind: IngestKind::Edited,
        page_id: page_id.to_owned(),
        path: path.to_owned(),
        op_refs,
        report,
    };
    // The ops are in: from here a failure still reports them.
    let shadow = rendered_back(
        read_pool,
        page_id,
        (&text, &edited, &kept, &line_ids),
        in_front.and_then(|_| shadow.base()),
        links,
    )
    .await;
    Ok(Ingested { shadow, event })
}

/// The block an adopted file's front matter lines are text in, which stands on
/// a line of that front matter, where the save and [`splice`] look for it.
fn in_front_matter<'a>(text: &str, line_ids: &'a [Option<String>]) -> Option<&'a String> {
    line_ids.iter().take(front_lines(text)).flatten().next()
}

/// How many lines of `text` are its front matter.
fn front_lines(text: &str) -> usize {
    let front = front_matter_fence(text).and_then(|(_, len)| text.get(..len));
    front.map_or(0, |front| front.matches('\n').count())
}

/// Read `bytes`, a new file at `path` that no page owns, onto a new page of
/// `space_id` titled `title` (#5363 slice 3a): the page is created and its
/// blocks saved over its empty buffer in one transaction
/// ([`create_page_from_source_inner`]), as Edit as Markdown saves a buffer,
/// so the file is read in the dialect the mirror writes and every line is a
/// new block, an anchor naming no block of the page as any other. Returns
/// the page and the file to write back, the event carrying the ops, so one
/// undo removes the page. A title the space already holds is refused, and so
/// is a save the op cap or the grammar refuses, which leaves no page. A link
/// to a copy is saved as its attachment's, and the file written back links
/// attachments as `links` does.
#[allow(clippy::too_many_arguments)]
pub async fn create(
    read_pool: &SqlitePool,
    ingest: &Ingest,
    device_id: &str,
    space_id: &str,
    title: &str,
    path: &str,
    bytes: &[u8],
    links: &Links,
) -> Result<(String, Ingested), NotIngested> {
    let refused = |e: AppError| NotIngested::Refused(e.into());
    let text = file_text(bytes)?;
    let names = property_names(read_pool, space_id).await.map_err(refused)?;
    let (edited, _, kept) = anchor_free_kept(&text, &names);
    let line_ids = vec![None; edited.split('\n').count()];
    let source = assets::delocalize(read_pool, &edited)
        .await
        .map_err(refused)?;
    let created = capture_op_refs(Box::pin(create_page_from_source_inner(
        &ingest.pool,
        device_id,
        &ingest.materializer,
        space_id,
        title,
        source,
        line_ids.clone(),
    )))
    .await
    .map_err(refused)?;
    let Some((page, report)) = created.inner else {
        return Err(NotIngested::Refused(FailureReason::TitleTaken {
            title: title.to_owned(),
        }));
    };
    let page_id = page.into_string();
    let event = MirrorIngested {
        kind: IngestKind::Created,
        page_id: page_id.clone(),
        path: path.to_owned(),
        op_refs: created.op_refs,
        report,
    };
    let shadow = rendered_back(
        read_pool,
        &page_id,
        (&text, &edited, &kept, &line_ids),
        None,
        links,
    )
    .await;
    Ok((page_id, Ingested { shadow, event }))
}

async fn property_names(pool: &SqlitePool, space_id: &str) -> Result<PropertyNames, AppError> {
    PropertyNames::of_space(&mut *pool.acquire().await?, Some(space_id)).await
}

/// The block ids that end a line of `bytes`, a file, as an anchor does; none
/// when it cannot be read. Read line by line, not as blocks: which space's
/// property lines may follow an anchor is not known here.
pub fn anchors(bytes: &[u8]) -> Vec<String> {
    let anchor = |line: &str| {
        let (before, word) = line.trim_end().rsplit_once('^')?;
        let starts = before.is_empty() || before.ends_with(char::is_whitespace);
        let id = BlockId::from_string(word).ok().filter(|_| starts)?;
        Some(id.into_string())
    };
    file_text(bytes).map_or_else(
        |_| Vec::new(),
        |text| text.lines().filter_map(anchor).collect(),
    )
}

/// Give `page_id`, whose file was renamed to `path` outside Agaric, the
/// place that path names (#5363 slice 3): moved to `space_id` with no
/// property loss acknowledged, then titled `title`, each only when it
/// differs. Refused, with the page as it was, when either is: a loss to
/// acknowledge or a title the space holds. The event carries both commands'
/// ops, so one undo puts the page back.
pub async fn rename(
    read_pool: &SqlitePool,
    ingest: &Ingest,
    device_id: &str,
    page_id: &str,
    space_id: &str,
    title: &str,
    path: &str,
) -> Result<MirrorIngested, FailureReason> {
    let page = BlockId::from_trusted(page_id);
    let now = sqlx::query!("SELECT content, space_id FROM blocks WHERE id = ?", page_id)
        .fetch_one(read_pool)
        .await
        .map_err(AppError::from)?;
    let mut op_refs = Vec::new();
    if now.space_id.as_deref() != Some(space_id) {
        let moved = capture_op_refs(Box::pin(move_blocks_to_space_inner(
            &ingest.pool,
            device_id,
            &ingest.materializer,
            vec![page.clone()],
            space_id.to_owned(),
            &[],
        )))
        .await
        .map_err(|e| refused_title(e, now.content.as_deref().unwrap_or_default()))?;
        op_refs = moved.op_refs;
    }
    if now.content.as_deref() != Some(title) {
        let renamed = capture_op_refs(Box::pin(edit_block_inner(
            &ingest.pool,
            device_id,
            &ingest.materializer,
            page,
            title.to_owned(),
        )))
        .await;
        match renamed {
            Ok(renamed) => op_refs.extend(renamed.op_refs),
            Err(e) => {
                if let Err(back) =
                    undo_ops_inner(&ingest.pool, device_id, &ingest.materializer, op_refs).await
                {
                    tracing::warn!(page_id, error = %back, "cannot move back a page whose rename was refused");
                }
                return Err(refused_title(e, title));
            }
        }
    }
    Ok(MirrorIngested {
        kind: IngestKind::Renamed,
        page_id: page_id.to_owned(),
        path: path.to_owned(),
        op_refs,
        report: PageSourceReport::default(),
    })
}

/// `e`, which refused a page titled `title`.
fn refused_title(e: AppError, title: &str) -> FailureReason {
    if e.validation_code() == Some(ValidationCode::DuplicatePageTitle) {
        return FailureReason::TitleTaken {
            title: title.to_owned(),
        };
    }
    e.into()
}

/// Move `page_id` to the Trash, its file at `path` deleted outside Agaric
/// (#5363 slice 3): a soft delete, so it can be restored, one undo step.
pub async fn trash(
    ingest: &Ingest,
    device_id: &str,
    page_id: &str,
    path: &str,
) -> Result<MirrorIngested, FailureReason> {
    let page = BlockId::from_trusted(page_id);
    let deleted = capture_op_refs(Box::pin(delete_block_inner(
        &ingest.pool,
        device_id,
        &ingest.materializer,
        page,
    )))
    .await?;
    Ok(MirrorIngested {
        kind: IngestKind::Trashed,
        page_id: page_id.to_owned(),
        path: path.to_owned(),
        op_refs: deleted.op_refs,
        report: PageSourceReport::default(),
    })
}

/// The file read, `(text, edited, kept, saved_ids)` as [`write_back`] takes
/// them, written back over the page's render after its save, linking
/// attachments as `links` does; `None` when the page cannot be rendered, and
/// the file is left for the next pass. `before` as [`write_back`] takes it.
async fn rendered_back(
    read_pool: &SqlitePool,
    page_id: &str,
    (text, edited, kept, saved_ids): (&str, &str, &[usize], &[Option<String>]),
    base: Option<(&str, &[Option<String>])>,
    links: &Links,
) -> Option<Shadow> {
    match get_page_file_inner(read_pool, page_id).await {
        Ok(now) => Some(write_back(
            text,
            edited,
            kept,
            saved_ids,
            base,
            &links.localize(now),
        )),
        Err(e) => {
            tracing::warn!(page_id, error = %e, "cannot render a page after its file was read");
            None
        }
    }
}

/// The file `text` (`edited` its anchor-free form, `kept` the line of `text`
/// each of its lines is, `saved_ids` the ids it was saved with) spliced with
/// `now`, the page's render after the save: the blocks the save created get
/// their ids by pairing against the render, and only the blocks the render
/// writes differently, an anchor added or dropped, take its lines. With
/// `base`, the render the file was last written from, given for a file whose
/// front matter holds lines a block has as text, what renders as it did keeps
/// the file's lines, those among them.
fn write_back(
    text: &str,
    edited: &str,
    kept: &[usize],
    saved_ids: &[Option<String>],
    base: Option<(&str, &[Option<String>])>,
    now: &PageFile,
) -> Shadow {
    let (rendered, rendered_ids) = free_of(&now.text, &now.line_ids, &now.property_names);
    let live: HashSet<&str> = now.line_ids.iter().flatten().map(String::as_str).collect();
    let saved = only(saved_ids.to_vec(), &live);
    let paired = pair_unanchored_lines(
        &rendered,
        &rendered_ids,
        edited,
        &saved,
        &now.property_names,
    );
    let mut ids = vec![None; text.split('\n').count()];
    for (line, id) in kept.iter().zip(paired) {
        if let Some(slot) = ids.get_mut(*line) {
            *slot = id;
        }
    }
    let (text, line_ids) = splice(
        text,
        &ids,
        base,
        &now.text,
        &now.line_ids,
        &now.property_names,
    );
    Shadow {
        text,
        line_ids,
        buffer: Some(now.buffer.clone()),
        render: Some(super::store::Render::of(now)),
    }
}

/// `ids` with every id `known` does not hold dropped.
fn only(mut ids: Vec<Option<String>>, known: &HashSet<&str>) -> Vec<Option<String>> {
    for id in &mut ids {
        if id.as_deref().is_some_and(|id| !known.contains(id)) {
            *id = None;
        }
    }
    ids
}

/// A text written by the mirror as its anchor-free text, with the ids of its
/// lines carried onto the lines they were kept as.
fn free_of(
    text: &str,
    line_ids: &[Option<String>],
    names: &PropertyNames,
) -> (String, Vec<Option<String>>) {
    let (free, _, kept) = anchor_free_kept(text, names);
    let ids = kept
        .iter()
        .map(|&line| line_ids.get(line).cloned().flatten())
        .collect();
    (free, ids)
}

/// The text written that leaves the fewest of `text`'s lines unexplained,
/// then of those the one that would lose the fewest lines, the newest of
/// equals: the base of an editor that kept an older text open, whose save
/// reads as undoing what Agaric wrote since against any newer one. Deleting
/// lines from the newest text cannot make an older text the base by being
/// shorter, which would undo the deletes and add the kept lines again; and a
/// stale save that only deletes keeps the older base, so a block Agaric added
/// since is kept, not read as deleted. A line of the newest text that the file
/// has with more words in it ([`grows_into`]) is not lost: against an older
/// text without the line, it would turn up twice. A line only an older text
/// holds is, or a line typed in two goes and then corrected outside would be
/// read as a change of its first half. Blank lines are left out: every text
/// shares them, so they would make a file's line that only the newest text
/// holds tie with an older text's.
fn closest<'a>(shadows: &'a [Shadow], text: &str) -> Option<&'a Shadow> {
    fn content(text: &str) -> Vec<&str> {
        text.split('\n')
            .filter(|line| !line.trim().is_empty())
            .collect()
    }
    let lines = content(text);
    let newest = content(&shadows.last()?.text);
    shadows.iter().rev().min_by_key(|shadow| {
        let written = content(&shadow.text);
        let (kept, explained): (HashSet<usize>, HashSet<usize>) =
            equal_pairs(&written, &lines).into_iter().unzip();
        let mut new: Vec<usize> = (0..lines.len())
            .filter(|i| !explained.contains(i))
            .collect();
        let unexplained = new.len();
        let mut lost = 0;
        for old in (0..written.len()).filter(|i| !kept.contains(i)) {
            let grown = |&line: &usize| {
                newest.contains(&written[old]) && grows_into(written[old], lines[line])
            };
            match new.iter().position(grown) {
                Some(at) => {
                    new.remove(at);
                }
                None => lost += 1,
            }
        }
        (unexplained, lost)
    })
}

/// Whether `new` is `old` with words put in at one place, list bullets aside.
/// Likeness is not enough: an editor with an older text open can add "call
/// Bob" where Agaric added "call Ana", and one would be taken for the other.
fn grows_into(old: &str, new: &str) -> bool {
    fn words(line: &str) -> Vec<&str> {
        line.trim_start_matches(|c: char| c.is_whitespace() || "-*+".contains(c))
            .split_whitespace()
            .collect()
    }
    let (old, new) = (words(old), words(new));
    let start = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let end = old
        .iter()
        .rev()
        .zip(new.iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    !old.is_empty() && new.len() >= old.len() && start + end >= old.len()
}

#[cfg(test)]
#[path = "ingest_tests.rs"]
mod tests;
