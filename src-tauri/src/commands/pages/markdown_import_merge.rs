//! Importing a file whose title names a page that holds blocks (#6277
//! decision 7): [`ImportFile`], [`MergeRule`], [`import_target`],
//! [`merge_into_page`], and the read the import dialog lists those pages
//! through, [`list_import_merges`].

use agaric_core::tag_norm::name_key;

use super::*;
use crate::commands::blocks::crud::remove_deleted_fts;
use crate::commands::spaces::{PageNameHolder, SpacePageNames};
use crate::commands::tag_pages::import_tag_page_naming;

/// A file an import places ([`create_import_page`]): the space it lands in,
/// the title it imports as, its text, and whether it may merge.
pub(super) struct ImportFile<'a> {
    pub(super) space_id: &'a str,
    pub(super) title: &'a str,
    pub(super) content: &'a str,
    pub(super) rule: MergeRule<'a>,
    /// The titles of the notes of a folder pick, this file's among them;
    /// empty for any other import.
    pub(super) notes: &'a [String],
    /// The files sent with the file, which a merge maps onto the page's own.
    pub(super) vault_files: &'a [VaultFile],
    /// A folder's note: the paths of the pick's notes.
    pub(super) vault_notes: Option<&'a [String]>,
    /// The names beyond a to z the space has.
    pub(super) property_names: &'a PropertyNames,
}

/// The page an import writes its file into, open in `tx`: the page it
/// created, titled `title`, or the empty page of the file's title it
/// adopted, with how its property lines read.
pub(super) struct OpenPage {
    pub(super) tx: CommandTx,
    pub(super) page_id: String,
    pub(super) title: String,
    pub(super) lines: PropertyLines,
}

/// Where an import writes its file ([`create_import_page`]).
pub(super) enum ImportPage {
    /// Into this page.
    Write(Box<OpenPage>),
    /// The file merged into the page of its title, which held blocks.
    Merged(Box<MergedPage>),
}

/// A merge's save, and what the file says that the save did not read.
pub(super) struct MergedPage {
    pub(super) page_id: String,
    pub(super) title: String,
    pub(super) saved: WithOps<PageSourceReport>,
    pub(super) source: MergeSource,
    /// Whether the file is a Logseq note of a folder, whose `((uuid))` may
    /// name a block of another of its notes.
    pub(super) defers: bool,
}

/// Whether a file merges into the page of its title that holds blocks.
#[derive(Clone, Copy)]
pub(super) struct MergeRule<'a> {
    /// Whether the import reads the file as an outline, a Logseq or Org
    /// file, which merges as its render ([`render_outline`]).
    pub(super) outline: bool,
    /// The pages earlier files of the import's run created or merged into:
    /// two notes of one title in a run are two pages.
    run_pages: &'a [String],
}

impl<'a> MergeRule<'a> {
    /// The rule for a file read in `dialect`, after the files of its run that
    /// wrote `run_pages`.
    pub(super) fn new(dialect: ImportDialect, run_pages: &'a [String]) -> Self {
        Self {
            outline: dialect == ImportDialect::LogseqOrg,
            run_pages,
        }
    }

    fn merges(&self, page_id: &str) -> bool {
        !self.run_pages.iter().any(|id| id == page_id)
    }
}

/// The page a file's title names in a space ([`title_pages`]).
struct TitlePage {
    id: String,
    title: String,
    has_blocks: bool,
    /// Whether it holds more than its title and the one empty line a page opened
    /// and left starts with: a block with something in it, or a property, tag or
    /// alias of its own, which a merge would drop too.
    has_content: bool,
}

/// The page each of `titles` names in `space_id` as a file's title (#5160
/// D12): the live page whose title is it under `name_key`, the lowest id
/// where several are, never one holding it as an alias, which names a page
/// of another title.
async fn title_pages(
    conn: &mut sqlx::SqliteConnection,
    space_id: &str,
    titles: &[String],
) -> Result<Vec<Option<TitlePage>>, AppError> {
    let matches = snapshot_page_link_matches(conn, space_id, titles).await?;
    let ids: Vec<Option<&String>> = titles
        .iter()
        .map(|title| matches.folded.get(&name_key(title)))
        .collect();
    let ids_json = serde_json::to_string(&ids.iter().flatten().collect::<Vec<_>>())?;
    // A block is empty by the rule `list_trash` leaves one out by.
    let with_blocks: HashMap<String, bool> = sqlx::query!(
        r#"SELECT b.parent_id AS "id!: String",
                  MAX(TRIM(COALESCE(b.content, ''), char(9, 10, 13, 32)) <> ''
                      OR COALESCE(b.todo_state, b.priority, b.due_date, b.scheduled_date) IS NOT NULL
                      OR EXISTS (SELECT 1 FROM blocks c
                                 WHERE c.parent_id = b.id AND c.deleted_at IS NULL)
                      OR EXISTS (SELECT 1 FROM attachments a WHERE a.block_id = b.id)
                      OR COALESCE(p.todo_state, p.priority, p.due_date, p.scheduled_date) IS NOT NULL
                      OR EXISTS (SELECT 1 FROM block_properties bp WHERE bp.block_id IN (b.id, p.id))
                      OR EXISTS (SELECT 1 FROM block_tags bt WHERE bt.block_id IN (b.id, p.id))
                      OR EXISTS (SELECT 1 FROM page_aliases pa WHERE pa.page_id = p.id)
                  ) AS "has_content!: bool"
           FROM blocks b
           JOIN blocks p ON p.id = b.parent_id
           WHERE b.parent_id IN (SELECT value FROM json_each(?1)) AND b.deleted_at IS NULL
           GROUP BY b.parent_id"#,
        ids_json,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|row| (row.id, row.has_content))
    .collect();
    Ok(ids
        .into_iter()
        .map(|id| {
            id.map(|id| TitlePage {
                id: id.clone(),
                title: matches.titles[id].clone(),
                has_blocks: with_blocks.contains_key(id),
                has_content: with_blocks.get(id).copied().unwrap_or(false),
            })
        })
        .collect())
}

/// What an import does with the page of its file's title ([`import_target`]).
pub(super) enum ImportTarget {
    /// Create a page titled this.
    Create(String),
    /// Write into `page_id`, titled `title`, which has no blocks.
    Adopt { page_id: String, title: String },
    /// Merge into `page_id`, titled `title`.
    Merge { page_id: String, title: String },
}

/// What `file` does with the page of its title in its space. It adopts one
/// with no blocks (the placeholder a `[[link]]` in an earlier file created),
/// so the links to it resolve. It merges into one with blocks, unless an
/// earlier file of its run wrote that page: the file is then the first
/// `Title (n)` none of them wrote, by the same rule, so the notes of one title
/// that made `Title` and `Title (2)` update both when they are imported again.
/// With no page of that title, it is a new page of it.
pub(super) async fn import_target(
    conn: &mut sqlx::SqliteConnection,
    file: &ImportFile<'_>,
    warnings: &mut Vec<String>,
) -> Result<ImportTarget, AppError> {
    let (space_id, title, rule) = (file.space_id, file.title, &file.rule);
    let titled = async |conn: &mut sqlx::SqliteConnection, title: &str| {
        let page = title_pages(conn, space_id, &[title.to_owned()]).await?;
        Ok::<_, AppError>(match page.into_iter().next().flatten() {
            None => Some(ImportTarget::Create(title.to_owned())),
            Some(page) if !page.has_blocks => Some(ImportTarget::Adopt {
                page_id: page.id,
                title: title.to_owned(),
            }),
            Some(page) if rule.merges(&page.id) => Some(ImportTarget::Merge {
                page_id: page.id,
                title: page.title,
            }),
            Some(_) => None,
        })
    };
    if let Some(target) = titled(&mut *conn, title).await? {
        return Ok(target);
    }
    let names = SpacePageNames::read(conn, space_id).await?;
    let numbered = numbered_title(&names, title, |page_id, _| {
        page_id.is_some_and(|id| !rule.merges(id))
    });
    let target = titled(conn, &numbered).await?.ok_or_else(|| {
        AppError::Internal(format!("the page '{numbered}' was written by this import"))
    })?;
    warnings.push(format!(
        "an earlier file of this import wrote the page '{title}'; the file was imported as \
         '{numbered}'"
    ));
    Ok(target)
}

/// The first `Title (n)`, from 2, that no page holds as an alias and no earlier
/// file of the run wrote, as `written` tells from the page holding it and the
/// title itself.
fn numbered_title(
    names: &SpacePageNames,
    title: &str,
    written: impl Fn(Option<&str>, &str) -> bool,
) -> String {
    let base = title.trim();
    (2_u64..)
        .map(|n| format!("{base} ({n})"))
        .find(|numbered| match names.holder(numbered, None) {
            Some(PageNameHolder::Alias(_)) => false,
            Some(PageNameHolder::Title(id)) => !written(Some(&id), numbered),
            None => !written(None, numbered),
        })
        .expect("a run has fewer files than numbers")
}

/// Merge `file` into the page `page_id` as an Edit as Markdown save writes
/// its buffer: the page is rendered as its buffer, each
/// line of the file gets the id of the block it pairs with, by its anchor
/// where that names a block of the page and else by
/// [`pair_unanchored_lines`], and [`open_page_source`] saves the file
/// over the buffer, as one transaction and so one undo, which the op cap
/// refuses as it refuses any save. The file's `# Title` line is its title, as
/// on import, and the file is read as [`merge_source`] reads it; a file read
/// as an outline is its `outline` render. A value its property refuses is kept
/// as text, as an import keeps it. Returns the save's report and the
/// ops it appended, and what the save did not read.
pub(super) async fn merge_into_page(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    page_id: &str,
    file: &ImportFile<'_>,
    outline: Option<&OutlineRender>,
) -> Result<(WithOps<PageSourceReport>, MergeSource), AppError> {
    let buffer = get_page_buffer_inner(pool, page_id).await?;
    let held = held_files(&mut *pool.acquire().await?, page_id).await?;
    let vault = MergeVault {
        files: file.vault_files,
        dir: import::title_folder(file.title),
        notes: file.vault_notes.map(vault_note_titles),
    };
    // An anchor naming no block of the page carries no identity here: the
    // line pairs by its text, as an unanchored one does, and its files are
    // that new block's.
    let own: HashSet<&str> = buffer
        .line_ids
        .iter()
        .flatten()
        .map(String::as_str)
        .collect();
    let content = outline.map_or(file.content, |outline| outline.text.as_str());
    let stripped = import::strip_title_heading(content, file.title);
    let mut source = merge_source(&stripped, &vault, &held, &own, file.property_names);
    let names = file.property_names;
    let (text, mut anchors) = anchor_free(&source.text, names);
    let placeholders = outline.map(|_| anchors.clone());
    for anchor in &mut anchors {
        if anchor.as_deref().is_some_and(|id| !own.contains(id)) {
            *anchor = None;
        }
    }
    let (text, named) = strip_named_anchors(&text, names);
    let mut line_ids =
        pair_unanchored_lines(&buffer.text, &buffer.line_ids, &text, &anchors, names);
    let mut text = text;
    if !named.is_empty() {
        // The links to a name are refs to its block once its line has paired,
        // and the lines holding them pair again as refs.
        let (linked, fresh) = link_named_anchors(&text, file.title, &named, &line_ids, names);
        line_ids = pair_unanchored_lines(&buffer.text, &buffer.line_ids, &linked, &anchors, names);
        (text, source.named) = (linked, fresh);
    }
    if let (Some(outline), Some(placeholders)) = (outline, &placeholders) {
        // A block's placeholder is the id of the block its line paired with,
        // and the lines holding refs to it pair again as refs.
        let (linked, fresh, marked) =
            link_outline_ids(&text, placeholders, &line_ids, &outline.marked, names);
        line_ids = pair_unanchored_lines(&buffer.text, &buffer.line_ids, &linked, &anchors, names);
        text = linked;
        source.named.extend(fresh);
        source.marked = marked;
    }
    let flags = SourceSaveFlags {
        merge: false,
        front_block: false,
        line_ids,
    };
    let saved = capture_op_refs(Box::pin(async {
        let (tx, report, deletes) = open_page_source(
            pool,
            device_id,
            materializer,
            page_id,
            text,
            buffer.source,
            flags,
            Some(file),
        )
        .await?;
        // Not `commit_with_tag_defaults`: a block the file tags gets no default.
        tx.commit_and_dispatch(materializer).await?;
        remove_deleted_fts(pool, &deletes).await;
        Ok(report)
    }))
    .await?;
    Ok((saved, source))
}

/// The [`ImportResult`] of a merge into `page_id`, titled `title`, after its
/// `Complete` event.
pub(super) fn merged_result(
    progress: Option<&dyn ImportProgressSink>,
    page_id: String,
    title: String,
    merged: WithOps<PageSourceReport>,
) -> ImportResult {
    let WithOps {
        inner: report,
        op_refs,
    } = merged;
    let (blocks_created, properties_set) = (report.created.into(), report.properties_set.into());
    if let Some(sink) = progress {
        sink.emit(ImportProgressUpdate::Complete {
            page_title: title.clone(),
            blocks_created,
            properties_set,
        });
    }
    tracing::info!(
        page = %title,
        blocks_created,
        edited = report.edited,
        deleted = report.deleted,
        warnings = report.warnings.len(),
        "import: merged into the page of its title"
    );
    ImportResult {
        page_title: title,
        page_id,
        blocks_created,
        properties_set,
        collapsed: Vec::new(),
        warnings: report.warnings,
        anchors: Vec::new(),
        deferred: Vec::new(),
        merged: Some(op_refs),
    }
}

/// A page an import merges a file into (#6277 decision 7).
#[derive(Debug, Clone, Serialize, Type)]
pub struct ImportMerge {
    pub page_id: String,
    pub title: String,
}

/// The pages of `space_id` that importing `filenames`, each a Markdown file
/// sent with no vault, merges into, as the import dialog lists them: the page
/// each file's title names that holds content, once each, in the order the
/// files name them, and for a second file of one title the `Title (n)` that
/// `import_target` takes it to. A page with nothing but empty blocks loses
/// nothing to a merge.
///
/// # Errors
///
/// [`AppError::Database`] when the read fails.
#[instrument(skip(pool, filenames), err(level = "info"))]
pub async fn list_import_merges_inner(
    pool: &SqlitePool,
    space_id: &str,
    filenames: Vec<String>,
) -> Result<Vec<ImportMerge>, AppError> {
    let mut tx = pool.begin().await?;
    let names = SpacePageNames::read(&mut tx, space_id).await?;
    let mut titles = Vec::with_capacity(filenames.len());
    let mut written = HashSet::new();
    for name in filenames {
        let title = import_title(Some(name));
        // A spaced name under `Tag/` imports under its dashed title.
        let naming = import_tag_page_naming(&mut tx, space_id, &title).await?;
        let mut title = naming.map_or(title, |(_, title)| title);
        if !written.insert(name_key(&title)) {
            title = numbered_title(&names, &title, |_, title| {
                written.contains(&name_key(title))
            });
            written.insert(name_key(&title));
        }
        titles.push(title);
    }
    let pages = title_pages(&mut tx, space_id, &titles).await?;
    tx.commit().await?;
    let mut listed = HashSet::new();
    Ok(pages
        .into_iter()
        .flatten()
        .filter(|page| page.has_content && listed.insert(page.id.clone()))
        .map(|page| ImportMerge {
            page_id: page.id,
            title: page.title,
        })
        .collect())
}

/// Tauri command: the pages an import of `filenames` merges into. Delegates to
/// [`list_import_merges_inner`].
#[tauri::command]
pub async fn list_import_merges(
    read_pool: State<'_, ReadPool>,
    space_id: SpaceId,
    filenames: Vec<String>,
) -> Result<Vec<ImportMerge>, AppError> {
    space_id.validate_shape()?;
    list_import_merges_inner(&read_pool.0, space_id.as_str(), filenames)
        .await
        .map_err(sanitize_internal_error)
}
