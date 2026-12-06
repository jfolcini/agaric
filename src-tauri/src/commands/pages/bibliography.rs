//! Bibliography import command (#1454 tier a).
//!
//! `import_bibliography` turns a BibTeX or CSL-JSON file into one reference
//! page per entry, each carrying typed properties (`citation-key`,
//! `reference-type`, `authors`, `year`, `doi`, `url`, `journal`,
//! `abstract`). Parsing is pure and lives in [`agaric_engine::bibliography`]; this
//! module owns the transactional apply, mirroring `import_markdown_inner`'s
//! patterns (in-tx space validation, `CommandTx::begin_immediate`, chunked
//! commits, materializer dispatch).
//!
//! Authors-as-ref-pages is a documented follow-up and deliberately NOT in
//! scope here: `authors` is a list of text, one item per author (#6741).

use std::collections::{BTreeSet, HashMap, HashSet};

use serde::Serialize;
use specta::Type;
use sqlx::SqlitePool;
use tauri::State;
use tracing::instrument;

use crate::db::{CommandTx, WriteCtx};
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_engine::bibliography::{self, BibEntry, BibliographyFormat};
use agaric_store::op::{PropertyList, PropertyListItem, PropertyValueFields};
use agaric_store::space::SpaceId;

use super::super::*;
use crate::commands::tag_pages::import_tag_page_title;

/// #1454 — number of bibliography entries written into one import chunk
/// before the open transaction is committed (releasing the single SQLite
/// writer lock) and a fresh one is opened. Mirrors the
/// [`super::markdown::IMPORT_CHUNK_BLOCKS`] contract from #662 /
/// docs/architecture/operations.md (#2470): chunking bounds the writer-lock
/// *hold time*, and a chunk boundary only ever falls BETWEEN entries — an
/// entry's page block and all of its property ops always land in the same
/// transaction, so a partially-imported file is always a prefix of whole
/// entries. Entries are tiny (1 block + ≤ 9 property ops), so 200 entries
/// per chunk keeps typical bibliographies single-transaction while bounding
/// pathological multi-thousand-entry files.
///
/// `pub` so the chunk-boundary test — now in the `commands` integration-test
/// binary (#4499 phase 0d) — can size a multi-chunk import relative to the
/// threshold instead of hardcoding the number.
pub const IMPORT_BIB_CHUNK_ENTRIES: usize = 200;

/// The typed property definitions a bibliography import *prefers* for its
/// keys. A preference, not a guarantee: the space's existing shape
/// for a key always wins, and the import coerces its own values to that
/// shape instead (see [`declare_bib_property_defs`] for the two ways a key
/// can already have a shape, and why declaring over either would be
/// destructive).
const BIB_PROPERTY_DEFS: &[(&str, &str)] = &[
    ("citation-key", "text"),
    ("reference-type", "text"),
    ("title", "text"),
    (AUTHORS_KEY, "text"),
    ("year", "number"),
    ("doi", "text"),
    ("url", "text"),
    ("journal", "text"),
    ("abstract", "text"),
];

/// The one [`BIB_PROPERTY_DEFS`] key declared to hold a list (#6741): one
/// item per author, whose names carry their own commas. Under a space's own
/// definition of the key that holds one value, or none, the authors are one
/// text joined by `; `, as before lists.
const AUTHORS_KEY: &str = "authors";

/// Outcome of one `import_bibliography` call. Field shapes are part of the
/// agreed IPC contract — do not change.
#[derive(Debug, Clone, Serialize, Type)]
pub struct ImportBibliographyResult {
    /// Reference pages made durable by the import.
    pub pages_created: u64,
    /// Entries skipped by the dedup/idempotence rule (a page in the space
    /// already carries the entry's `citation-key`, or — fallback — the same
    /// non-empty `doi`), including duplicates within the imported file.
    pub entries_skipped: u64,
    /// Typed properties stamped onto the created pages (excluding the
    /// reserved `space` membership property).
    pub properties_set: u64,
    /// Non-fatal diagnostics: parser warnings (skipped directives, ignored
    /// fields, LaTeX kept literal, …) plus per-entry apply notices
    /// (dedup skips, title-collision renames, rejected property values).
    pub warnings: Vec<String>,
}

/// The page title ("citation display name") for one entry:
/// `"{first author family name} {year}"`, falling back to the citation key
/// when either half is missing.
fn citation_display_name(entry: &BibEntry) -> String {
    match (entry.first_author_family(), entry.year) {
        (Some(family), Some(year)) => format!("{family} {year}"),
        _ => entry.citation_key.clone(),
    }
}

/// Declare in `space_id` the [`BIB_PROPERTY_DEFS`] the space has no shape for
/// yet, and fold what was declared into `decls` (#4382).
///
/// `decls` arrives holding the `property_definitions` rows that already
/// exist in the space for the import's keys, read from `tx`. A key
/// already in `decls` is left alone — `INSERT OR IGNORE` would no-op anyway.
///
/// # Why an UNdeclared key can also be unsafe to declare
///
/// A `property_definitions` row is keyed by `(space_id, key)`, so declaring
/// one constrains every block in the space (#5841), not just the pages this
/// import creates. The dangerous case is a key with existing **values** and no
/// declaration — the ordinary state, since an undeclared key is fully
/// permissive: `validate_property_value` skips its type check when
/// `declaration` is `None`, so for a non-reserved key (none of the import's
/// keys is reserved) *any* of the five typed slots is accepted. `set_property`
/// and the MCP `set_property` tool both expose all five.
///
/// `year` is the severe example: a user keeping `"circa 1920"` has no
/// `year` row for `INSERT OR IGNORE` to ignore, so an unguarded import
/// would declare `year` as `number` for them, and:
///
///  1. every later text write to the key, on any block, is rejected;
///  2. every such value is one the type does not take, kept as text out of
///     `value_num` (#6206), so no number reader sees it;
///  3. the declaration cannot be removed while any `block_properties` row
///     references the key (`delete_property_def_inner`'s `COUNT(*)`), and
///     the remedy its error names — `set_property(value = None)` — is
///     itself rejected for a non-reserved key. Only deleting the property
///     from every affected block, discarding the values, exits.
///
/// The guard covers the `text` keys too, but for a *different*
/// reason, and the warning must not claim this one for them (#4395 review
/// note 2): declaring a key `text` does **not** reject later text edits —
/// a `text` declaration with a `value_text` payload passes step 4 cleanly,
/// and a Loro `Str` reprojects to `value_text` either way. What it does
/// reject is every later `value_num` / `value_date` / `value_bool` write
/// (step 4's `type_matches` for `"text"` admits only `value_text` and
/// `value_ref`) — and those rows are reachable, precisely because an
/// undeclared key accepts all five slots. Link 3 applies to them too: the
/// narrowing is one-way while any value under the key exists. Milder
/// than `year`, still not this import's decision to make.
///
/// So: **the space's existing shape for a key wins, declared or not.** An
/// in-use-but-undeclared key stays undeclared and this import's values for
/// it are coerced to that permissive shape, the same shape the user's
/// existing values already have. Declaring is the branch that can leave
/// the space internally inconsistent; this one cannot.
///
/// Reported through [`ImportBibliographyResult::warnings`] rather than
/// failing the import: a legitimate pre-existing use of `year` elsewhere
/// is no reason to refuse to import a bibliography.
async fn declare_bib_property_defs(
    tx: &mut CommandTx,
    ctx: &BibImportCtx<'_>,
    decls: &mut HashMap<String, (String, Option<String>, bool)>,
    warnings: &mut Vec<String>,
) -> Result<(), AppError> {
    let space_id = ctx.space_id;
    // Probe only the keys that are still undeclared — a declared key is
    // decided already. The probe and the INSERT share the caller's BEGIN
    // IMMEDIATE: a pre-flight on a separate connection would be a real
    // TOCTOU, since a concurrent write could create the very rows the probe
    // looked for and did not find.
    let undeclared: Vec<&str> = BIB_PROPERTY_DEFS
        .iter()
        .map(|(key, _)| *key)
        .filter(|key| !decls.contains_key(*key))
        .collect();
    if undeclared.is_empty() {
        return Ok(());
    }

    // ONE batched `json_each` probe (the established import idiom): which
    // of those keys any block of the space already holds a value under.
    // Deliberately does not filter `blocks.deleted_at`, because the blocking
    // COUNT(*) in `delete_property_def_inner` does not either — narrowing the
    // condition would let the trap back in through a soft-deleted block.
    let keys_json = serde_json::to_string(&undeclared)?;
    let in_use: HashSet<String> = sqlx::query_scalar!(
        r#"SELECT DISTINCT bp.key AS "key!: String"
           FROM block_properties bp
           JOIN blocks b ON b.id = bp.block_id
           WHERE bp.key IN (SELECT value FROM json_each(?1))
             AND b.space_id = ?2"#,
        keys_json,
        space_id,
    )
    .fetch_all(&mut ***tx)
    .await?
    .into_iter()
    .collect();

    for (key, value_type) in BIB_PROPERTY_DEFS {
        if decls.contains_key(*key) {
            continue;
        }
        if in_use.contains(*key) {
            tracing::info!(
                key = %key,
                preferred_type = %value_type,
                "import: leaving property key undeclared; blocks already hold values under it"
            );
            warnings.push(left_undeclared_warning(key, value_type));
            continue;
        }
        let multiple = *key == AUTHORS_KEY;
        let def = agaric_store::op::PropertyDefState {
            value_type: (*value_type).to_owned(),
            options: None,
            multiple,
            description: None,
        };
        let loro = ctx.materializer.loro_state();
        create_property_def_in_tx(tx, loro, ctx.device_id, space_id, key, def).await?;
        decls.insert(
            (*key).to_string(),
            ((*value_type).to_string(), None, multiple),
        );
    }

    Ok(())
}

/// The warning that `key`, preferred as `value_type`, is left undeclared
/// because blocks already hold values under it ([`declare_bib_property_defs`]).
/// The consequence of declaring differs by preferred type, and the warning has
/// to name the one the user would actually hit (#4395 review note 2). Every
/// key but `year` is `text`, for which "would reject every later text edit" is
/// simply false — see the type-specific paragraph in that function's docblock.
fn left_undeclared_warning(key: &str, value_type: &str) -> String {
    let consequence = if value_type == "text" {
        format!(
            "declaring it '{value_type}' would reject every later number, date or \
             boolean write to it — an undeclared key accepts all five value shapes — \
             and could not be removed again while any of those values exists"
        )
    } else {
        format!(
            "declaring it '{value_type}' would reject every later text edit of those \
             values, and drop the ones that are not valid '{value_type}' on the next \
             inbound sync"
        )
    };
    format!(
        "property '{key}' left undeclared: blocks in this space already hold values \
         under this key, and {consequence}; this import's '{key}' values are stored \
         as text"
    )
}

/// The per-import constants every entry write needs: the device appending the
/// ops, the target space, and the materializer whose Loro state the engine
/// applies ride on.
struct BibImportCtx<'a> {
    device_id: &'a str,
    space_id: &'a str,
    materializer: &'a Materializer,
}

/// Resolve the declared bibliography `format`, or auto-detect it from the
/// content when the caller declared none.
fn resolve_bibliography_format(
    format: Option<&str>,
    content: &str,
) -> Result<BibliographyFormat, AppError> {
    Ok(match format {
        Some("bibtex") => BibliographyFormat::Bibtex,
        Some("csl-json") => BibliographyFormat::CslJson,
        Some(other) => {
            return Err(AppError::validation(format!(
                "unknown bibliography format '{other}': must be 'bibtex' or 'csl-json'"
            )));
        }
        None => bibliography::detect_bibliography_format(content)?,
    })
}

/// Dedup pre-query (ONE batched query, not per-entry): every live page's
/// `citation-key` / `doi` text value in the target space. The caller keeps
/// accumulating the keys/DOIs written by the import into the two sets so
/// duplicates within the file dedup identically.
async fn fetch_existing_citation_keys_and_dois(
    tx: &mut CommandTx,
    space_id: &str,
) -> Result<(HashSet<String>, HashSet<String>), AppError> {
    let mut existing_keys: HashSet<String> = HashSet::new();
    let mut existing_dois: HashSet<String> = HashSet::new();
    {
        let rows = sqlx::query!(
            r#"SELECT p.key AS "key!: String", p.value_text AS "value_text!: String"
               FROM block_properties p
               JOIN blocks b ON b.id = p.block_id
               WHERE b.deleted_at IS NULL
                 AND b.space_id = ?1
                 AND p.key IN ('citation-key', 'doi')
                 AND p.value_text IS NOT NULL"#,
            space_id,
        )
        .fetch_all(&mut ***tx)
        .await?;
        for row in rows {
            if row.key == "citation-key" {
                existing_keys.insert(row.value_text);
            } else {
                existing_dois.insert(row.value_text);
            }
        }
    }
    Ok((existing_keys, existing_dois))
}

/// Title-collision pre-query (ONE batched `json_each` lookup, the established
/// import idiom): which candidate titles — base display name or its
/// `(citation-key)`-suffixed variant — already exist as live page titles in
/// this space. The caller then also accumulates the titles assigned during the
/// import so within-import collisions disambiguate.
async fn fetch_taken_page_titles(
    tx: &mut CommandTx,
    space_id: &str,
    entries: &[BibEntry],
) -> Result<HashSet<String>, AppError> {
    Ok({
        let candidates: BTreeSet<String> = entries
            .iter()
            .flat_map(|e| {
                let base = citation_display_name(e);
                let suffixed = format!("{base} ({})", e.citation_key);
                [base, suffixed]
            })
            .collect();
        let candidates: Vec<&String> = candidates.iter().collect();
        let names_json = serde_json::to_string(&candidates)?;
        let rows = sqlx::query!(
            r#"SELECT content AS "content!: String"
               FROM blocks
               WHERE block_type = 'page'
                 AND deleted_at IS NULL
                 AND space_id = ?1
                 AND content IN (SELECT value FROM json_each(?2))"#,
            space_id,
            names_json,
        )
        .fetch_all(&mut ***tx)
        .await?;
        rows.into_iter().map(|r| r.content).collect()
    })
}

/// Batched property-declaration lookup (#1921 idiom): every import key's
/// winning `(value_type, options)` in one round-trip, so the entry loop drives
/// `set_property_in_tx_with_declaration` from the map instead of paying a
/// per-key lookup for every entry.
///
/// #4382: this doubles as the pre-flight input for `declare_bib_property_defs`,
/// which runs in the SAME transaction and adds the definitions it decides are
/// safe to create back into the map.
async fn fetch_bib_property_declarations(
    tx: &mut CommandTx,
    space_id: &str,
) -> Result<HashMap<String, (String, Option<String>, bool)>, AppError> {
    Ok({
        let keys: Vec<&str> = BIB_PROPERTY_DEFS.iter().map(|(k, _)| *k).collect();
        let keys_json = serde_json::to_string(&keys)?;
        let rows = sqlx::query!(
            r#"SELECT key AS "key!", value_type, options, multiple AS "multiple: bool"
               FROM property_definitions
               WHERE space_id = ?2 AND key IN (SELECT value FROM json_each(?1))"#,
            keys_json,
            space_id,
        )
        .fetch_all(&mut ***tx)
        .await?;
        rows.into_iter()
            .map(|r| (r.key, (r.value_type, r.options, r.multiple)))
            .collect()
    })
}

/// Commit the open chunk and open the next one (#662 / #2470 writer-lock
/// contract). Called only BETWEEN entries, so an entry's page and properties
/// always share one transaction; chunks already committed stay durable when a
/// later one fails.
async fn flush_bib_chunk(
    tx: CommandTx,
    pool: &SqlitePool,
    materializer: &Materializer,
    chunks_committed: u64,
    pages_created: u64,
) -> Result<CommandTx, AppError> {
    tx.commit_and_dispatch(materializer).await.map_err(|e| {
        tracing::error!(
            chunks_committed,
            pages_created,
            error = %e,
            "import: bibliography chunk commit failed; committed chunks remain durable"
        );
        e
    })?;
    let mut next = CommandTx::begin_immediate(pool, "import_bibliography").await?;
    // #2604 — re-arm rollback for the new per-chunk tx.
    next.arm_engine_rollback(materializer.loro_state());
    Ok(next)
}

/// The entry's DOI, trimmed, or `None` when it is absent or blank.
fn normalized_doi(entry: &BibEntry) -> Option<&str> {
    entry
        .doi
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
}

/// The skip warning for an entry whose citation key — or, fallback, non-empty
/// DOI — is already present (a pre-existing page, or an earlier entry of this
/// same import), or `None` when the entry is new.
fn duplicate_entry_warning(
    entry: &BibEntry,
    entry_doi: Option<&str>,
    existing_keys: &HashSet<String>,
    existing_dois: &HashSet<String>,
) -> Option<String> {
    if existing_keys.contains(&entry.citation_key) {
        return Some(format!(
            "entry '{}' skipped: a page in this space already carries this citation-key",
            entry.citation_key
        ));
    }
    if let Some(doi) = entry_doi
        && existing_dois.contains(doi)
    {
        return Some(format!(
            "entry '{}' skipped: a page in this space already carries doi '{doi}'",
            entry.citation_key
        ));
    }
    None
}

/// Page title = citation display name, disambiguated with the citation key on
/// a collision with a title already taken in this space or by this import.
fn disambiguated_page_title(
    entry: &BibEntry,
    used_titles: &HashSet<String>,
    warnings: &mut Vec<String>,
) -> String {
    let base_title = citation_display_name(entry);
    if used_titles.contains(&base_title) {
        let disambiguated = format!("{base_title} ({})", entry.citation_key);
        warnings.push(format!(
            "entry '{}': page title '{base_title}' already exists; \
             using '{disambiguated}'",
            entry.citation_key
        ));
        disambiguated
    } else {
        base_title
    }
}

/// Create one entry's reference page and stamp its `space` ref property inside
/// the caller's chunk transaction, returning the new page id. A title under
/// `Tag/` brings its tag first ([`import_tag_page_title`]).
///
/// `Ok(None)` means the entry was skipped with a warning: a per-entry
/// Validation rejection (e.g. an absurdly long title exceeding the content cap)
/// degrades to skip-and-warn — mirroring the #1918 recoverable-failure contract
/// — instead of aborting the whole import. No writes but that tag have landed
/// for the entry at that point.
async fn create_reference_page_in_tx(
    tx: &mut CommandTx,
    ctx: &BibImportCtx<'_>,
    entry: &BibEntry,
    title: &str,
    warnings: &mut Vec<String>,
) -> Result<Option<String>, AppError> {
    let title = import_tag_page_title(
        tx,
        ctx.device_id,
        ctx.materializer,
        ctx.space_id,
        title,
        warnings,
    );
    let title = Box::pin(title).await?;
    let (page, page_op) = match create_block_in_tx(
        tx,
        ctx.materializer.loro_state(),
        ctx.device_id,
        "page".into(),
        title,
        None,
        None,
        // #2849 PR2: server-generated id.
        None,
    )
    .await
    {
        Ok(created) => created,
        Err(AppError::Validation { message, .. }) => {
            warnings.push(format!(
                "entry '{}' skipped: could not create page ({message})",
                entry.citation_key
            ));
            return Ok(None);
        }
        Err(e) => return Err(e),
    };
    tx.enqueue_background(page_op);
    let page_id = page.id.clone().into_string();

    // Stamp the `space` ref property — same op order as
    // `create_page_in_space_inner` (create → set) so a sync peer never
    // observes the page without its space membership. Not dispatched: a fresh
    // block has nothing to re-scope (#5275, the `space` arm of
    // `push_property_op_invalidations`).
    let (_page_block, space_op) = set_property_in_tx(
        tx,
        ctx.materializer.loro_state(),
        ctx.device_id,
        page_id.clone(),
        "space",
        None,
        None,
        None,
        Some(ctx.space_id.to_string()),
        None,
    )
    .await?;
    tx.enqueue_without_dispatch(space_op);
    Ok(Some(page_id))
}

/// The item type of the space's definition of [`AUTHORS_KEY`], when it holds
/// a list.
fn authors_list_type(decls: &HashMap<String, (String, Option<String>, bool)>) -> Option<&str> {
    let (value_type, _, multiple) = decls.get(AUTHORS_KEY)?;
    multiple.then_some(value_type.as_str())
}

/// Write `authors`, one entry's authors, as the list of `value_type` items
/// [`AUTHORS_KEY`] holds, returning how many properties landed: one, or none
/// when the definition refuses the list, with a warning.
async fn set_entry_authors_in_tx(
    tx: &mut CommandTx,
    ctx: &BibImportCtx<'_>,
    entry: &BibEntry,
    page_id: &str,
    (value_type, authors): (&str, PropertyList),
    warnings: &mut Vec<String>,
) -> Result<u64, AppError> {
    let declaration = Some(agaric_engine::block_ops::PropertyDeclaration {
        value_type: value_type.to_owned(),
        options: None,
        multiple: true,
    });
    let value = PropertyValueFields {
        value_list: Some(authors),
        ..Default::default()
    };
    match agaric_engine::block_ops::set_property_value_in_tx(
        tx,
        ctx.materializer.loro_state(),
        ctx.device_id,
        page_id.to_string(),
        AUTHORS_KEY,
        value,
        declaration,
    )
    .await
    {
        Ok((_block, prop_op)) => {
            tx.enqueue_background(prop_op);
            Ok(1)
        }
        Err(AppError::Validation { message, .. }) => {
            warnings.push(format!(
                "entry '{}': property '{AUTHORS_KEY}' was rejected ({message}); skipped",
                entry.citation_key
            ));
            Ok(0)
        }
        Err(e) => Err(e),
    }
}

/// The typed properties one entry contributes, as flat `(key, value)` strings,
/// the authors joined by `; `, which a key that holds a list takes as its
/// items instead ([`set_entry_authors_in_tx`]).
fn entry_property_values(entry: &BibEntry) -> Vec<(&'static str, String)> {
    let mut props: Vec<(&str, String)> = vec![
        ("citation-key", entry.citation_key.clone()),
        ("reference-type", entry.entry_type.clone()),
    ];
    if !entry.authors.is_empty() {
        props.push((AUTHORS_KEY, entry.authors.join("; ")));
    }
    if let Some(year) = entry.year {
        props.push(("year", year.to_string()));
    }
    for (key, value) in [
        ("title", &entry.title),
        ("doi", &entry.doi),
        ("url", &entry.url),
        ("journal", &entry.journal),
        ("abstract", &entry.abstract_text),
    ] {
        if let Some(v) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            props.push((key, v.to_string()));
        }
    }
    props
}

/// Write one entry's typed properties, returning how many landed.
///
/// Values are flat strings; the coercion into the right `block_properties`
/// column follows the WINNING declaration in `decls`
/// (`typed_property_args_for_registry_value`), so a pre-existing user
/// declaration (e.g. `year` as text) still imports cleanly instead of failing
/// validation — and so does a key `declare_bib_property_defs` left deliberately
/// undeclared (#4382), which has no entry in `decls` and routes to `value_text`.
async fn set_entry_properties_in_tx(
    tx: &mut CommandTx,
    ctx: &BibImportCtx<'_>,
    entry: &BibEntry,
    page_id: &str,
    decls: &HashMap<String, (String, Option<String>, bool)>,
    warnings: &mut Vec<String>,
) -> Result<u64, AppError> {
    let mut properties_set: u64 = 0;
    let list_type = authors_list_type(decls);
    let props = entry_property_values(entry);
    for (key, value) in props {
        if let Some(value_type) = list_type.filter(|_| key == AUTHORS_KEY) {
            let items = entry.authors.iter().cloned().map(PropertyListItem::Text);
            let authors = (value_type, PropertyList(items.collect()));
            properties_set +=
                set_entry_authors_in_tx(tx, ctx, entry, page_id, authors, warnings).await?;
            continue;
        }
        let (value_type, options, multiple) = match decls.get(key) {
            Some((t, o, m)) => (Some(t.clone()), o.clone(), *m),
            None => (None, None, false),
        };
        let (value_text, value_num, value_date, value_ref, value_bool) =
            agaric_engine::block_ops::typed_property_args_for_registry_value(
                key,
                value,
                value_type.as_deref(),
            );
        let declaration = value_type.map(|vt| agaric_engine::block_ops::PropertyDeclaration {
            value_type: vt,
            options,
            multiple,
        });
        match agaric_engine::block_ops::set_property_in_tx_with_declaration(
            tx,
            ctx.materializer.loro_state(),
            ctx.device_id,
            page_id.to_string(),
            key,
            value_text,
            value_num,
            value_date,
            value_ref,
            value_bool,
            declaration,
        )
        .await
        {
            Ok((_block, prop_op)) => {
                tx.enqueue_background(prop_op);
                properties_set += 1;
            }
            // A value the (possibly user-owned) declaration rejects —
            // e.g. a select-typed key whose options exclude the value —
            // skips THIS property with a warning rather than aborting
            // the import. `validate_property_value` runs before any
            // write, so the tx is untouched by the rejection.
            Err(AppError::Validation { message, .. }) => {
                warnings.push(format!(
                    "entry '{}': property '{key}' was rejected ({message}); skipped",
                    entry.citation_key
                ));
            }
            Err(e) => return Err(e),
        }
    }
    Ok(properties_set)
}

/// Log the import's diagnostics and totals, and build its result.
fn bib_import_result(
    pages_created: u64,
    entries_skipped: u64,
    properties_set: u64,
    chunks_committed: u64,
    warnings: Vec<String>,
) -> ImportBibliographyResult {
    if !warnings.is_empty() {
        tracing::warn!(
            count = warnings.len(),
            warnings = ?warnings,
            "bibliography import produced diagnostics"
        );
    }
    tracing::info!(
        pages_created,
        entries_skipped,
        properties_set,
        warnings = warnings.len(),
        chunks_committed = chunks_committed + 1,
        "import: completed bibliography import"
    );

    ImportBibliographyResult {
        pages_created,
        entries_skipped,
        properties_set,
        warnings,
    }
}

/// Write every parsed entry as a reference page, in the chunked IMMEDIATE
/// transactions the #662 / #2470 writer-lock contract asks for.
async fn import_bib_entries(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    entries: &[BibEntry],
    space_id: &str,
    mut warnings: Vec<String>,
) -> Result<ImportBibliographyResult, AppError> {
    // --- Chunked IMMEDIATE transactions (#662 pattern) ---
    let mut tx = CommandTx::begin_immediate(pool, "import_bibliography").await?;
    // #2604 — rollback-safe engine apply (rewind on tx abort). Re-armed per
    // chunk by `flush_bib_chunk`.
    tx.arm_engine_rollback(materializer.loro_state());

    crate::commands::spaces::require_live_space_in_tx(&mut tx, space_id).await?;

    let (mut existing_keys, mut existing_dois) =
        fetch_existing_citation_keys_and_dois(&mut tx, space_id).await?;
    let mut used_titles = fetch_taken_page_titles(&mut tx, space_id, entries).await?;
    let mut decls = fetch_bib_property_declarations(&mut tx, space_id).await?;

    let ctx = BibImportCtx {
        device_id,
        space_id,
        materializer,
    };
    // #4382 — declare the import's typed property definitions, but only for
    // keys the space has no shape for yet. In the same transaction as the
    // read above, so the check and the write cannot be split.
    declare_bib_property_defs(&mut tx, &ctx, &mut decls, &mut warnings).await?;

    // KNOWN WINDOW (#4395 review note 5), recorded rather than fixed here.
    // `decls` is read once, in this first chunk, and a SKIPPED key stays
    // absent from it for the whole import. A `create_property_def` for that
    // key landing between two chunk commits would therefore leave the later
    // chunks passing `declaration: None` — skipping validation and writing
    // `value_text` under, say, a fresh `number` declaration. Needs a
    // >`IMPORT_BIB_CHUNK_ENTRIES` import racing an explicit declaration, so
    // it is narrow; not re-reading `decls` per chunk is deliberate (#1921's
    // one-lookup idiom).
    //
    // It is also not worth fixing independently, because its
    // precondition IS the gap this PR does not close: a key is absent from
    // `decls` only when it was skipped, and it is skipped only when it is
    // already in use — so the racing `create_property_def` is itself
    // declaring a type over in-use values, the very #4382 trap, on a path
    // that still has no guard. Giving `create_property_def_inner` the same
    // in-use probe closes this window as a side effect, since the racing
    // declaration would then be refused for exactly the keys that can be
    // missing from `decls`. Tracked in #4399, not separately.

    let mut pages_created: u64 = 0;
    let mut entries_skipped: u64 = 0;
    let mut properties_set: u64 = 0;
    let mut chunk_entries: usize = 0;
    let mut chunks_committed: u64 = 0;

    for entry in entries {
        // #662-style chunk flush — only ever BETWEEN entries, so an entry's
        // page + properties always share one transaction.
        if chunk_entries >= IMPORT_BIB_CHUNK_ENTRIES {
            tx = flush_bib_chunk(tx, pool, materializer, chunks_committed, pages_created).await?;
            chunks_committed += 1;
            chunk_entries = 0;
        }

        let entry_doi = normalized_doi(entry);
        if let Some(warning) =
            duplicate_entry_warning(entry, entry_doi, &existing_keys, &existing_dois)
        {
            entries_skipped += 1;
            warnings.push(warning);
            continue;
        }

        let title = disambiguated_page_title(entry, &used_titles, &mut warnings);
        let Some(page_id) =
            create_reference_page_in_tx(&mut tx, &ctx, entry, &title, &mut warnings).await?
        else {
            entries_skipped += 1;
            continue;
        };
        used_titles.insert(title);

        properties_set +=
            set_entry_properties_in_tx(&mut tx, &ctx, entry, &page_id, &decls, &mut warnings)
                .await?;

        existing_keys.insert(entry.citation_key.clone());
        if let Some(doi) = entry_doi {
            existing_dois.insert(doi.to_string());
        }
        pages_created += 1;
        chunk_entries += 1;
    }

    tx.commit_and_dispatch(materializer).await?;

    Ok(bib_import_result(
        pages_created,
        entries_skipped,
        properties_set,
        chunks_committed,
        warnings,
    ))
}

/// Import a bibliography file as reference pages with typed properties.
///
/// `format` is `"bibtex"`, `"csl-json"`, or `None` to auto-detect from the
/// first non-whitespace character (`@` → BibTeX, `[` / `{` → CSL-JSON).
///
/// # Idempotence / dedup (#1454 acceptance)
///
/// An entry is skipped (counted in `entries_skipped`, with a warning) when
/// a live page in the target space already carries a `citation-key`
/// property equal to the entry's key, or — fallback — the same non-empty
/// `doi`. The existing keys/DOIs are fetched in ONE batched pre-query, and
/// the running sets also cover duplicates within the imported file itself,
/// so re-importing the same file is a no-op.
///
/// # Title collisions
///
/// The page title is the citation display name (`"{family} {year}"` or the
/// citation key). On a collision — within the import or with an existing
/// page in the space — the title becomes `"{name} ({citation_key})"`.
///
/// # Chunked transactions
///
/// Like `import_markdown_inner` (#662), the import is a *sequence* of
/// `BEGIN IMMEDIATE` transactions flushed every
/// [`IMPORT_BIB_CHUNK_ENTRIES`] entries, bounding the writer-lock hold time
/// per the #2470 contract (docs/architecture/operations.md). A chunk
/// boundary never splits an entry, so an interrupted import leaves a prefix
/// of complete reference pages; imports of ≤ one chunk keep whole-file
/// atomicity.
#[instrument(skip(pool, device_id, materializer, content), fields(space = %space_id), err(level = "info"))]
pub async fn import_bibliography_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    content: String,
    format: Option<String>,
    space_id: String,
) -> Result<ImportBibliographyResult, AppError> {
    // Normalize ULID to uppercase per AGENTS.md invariant #8 — mirrors
    // `import_markdown_with_progress` (raw String args from MCP tools /
    // scripted imports must never land a case-mismatched space ref).
    let space_id = space_id.to_ascii_uppercase();

    let format = resolve_bibliography_format(format.as_deref(), &content)?;
    let parsed = bibliography::parse_bibliography(&content, format)?;
    let mut warnings = parsed.warnings;
    let entries = parsed.entries;

    tracing::info!(
        entries = entries.len(),
        parse_warnings = warnings.len(),
        "import: starting bibliography import"
    );

    if entries.is_empty() {
        // Non-empty input that yielded nothing importable (e.g. only
        // `@comment`/`@string` directives). Nothing to write — surface the
        // parse warnings instead of opening a transaction.
        warnings.push("no importable bibliography entries found".to_string());
        return Ok(ImportBibliographyResult {
            pages_created: 0,
            entries_skipped: 0,
            properties_set: 0,
            warnings,
        });
    }

    // NOTE (#4382): the typed property definitions are NOT declared here.
    // Declaring a key constrains every block of the space, so the decision
    // needs the same transaction as the check that guards it — see `declare_bib_property_defs`, called from
    // inside the first chunk's `BEGIN IMMEDIATE` in `import_bib_entries`.
    import_bib_entries(pool, device_id, materializer, &entries, &space_id, warnings).await
}

/// Tauri command: import a BibTeX / CSL-JSON bibliography into `space_id`
/// as reference pages. Delegates to [`import_bibliography_inner`].
///
/// `format` is `"bibtex"`, `"csl-json"`, or `null` to auto-detect. No
/// progress channel in v1 — entries are tiny and the import chunk-commits
/// every [`IMPORT_BIB_CHUNK_ENTRIES`] entries (#2470 writer-lock contract).
#[tauri::command]
#[specta::specta]
pub async fn import_bibliography(
    ctx: State<'_, WriteCtx>,
    content: String,
    format: Option<String>,
    space_id: SpaceId,
) -> Result<ImportBibliographyResult, AppError> {
    // b2 (#2248): required-target-space commands take the `SpaceId` newtype
    // at the wire boundary; reject a malformed id before it reaches the
    // in-transaction space-existence check with an opaque error.
    space_id.validate_shape()?;
    import_bibliography_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        content,
        format,
        space_id.into_string(),
    )
    .await
    .map_err(sanitize_internal_error)
}
