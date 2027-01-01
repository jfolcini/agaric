//! The files a copy of blocks brings, pasted or duplicated. Each copy gets an
//! attachment of its own that shares the source's bytes, which the file cleanup
//! keeps while any attachment names them, so each block's files go and stay on
//! their own.

use std::sync::LazyLock;

use regex::Regex;

use super::*;
use crate::commands::attachments::{new_attachment_id, write_attachment_in_tx};
use agaric_store::op::AddAttachmentPayload;

/// A link of an `attachments::` line, as `scoped_attachment_links` writes it.
static FILE_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[([^\[\]]*)\]\(attachment:([0-9A-Za-z]+)\)").expect("valid file link regex")
});

/// An attachment as a block's text names it.
static FILE_REF: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"attachment:([0-9A-Za-z]+)").expect("valid file ref regex"));

/// A file a copied block's `attachments::` line names.
pub(super) struct NamedFile {
    name: String,
    id: String,
}

/// Take the `attachments::` lines off `blocks`: the files each block names.
pub(super) fn take_file_lines(blocks: &mut [import::ParsedBlock]) -> Vec<Vec<NamedFile>> {
    let take = |block: &mut import::ParsedBlock| {
        block
            .properties
            .extract_if(.., |(key, _)| is_attachments_key(key))
            .flat_map(|(_, value)| {
                FILE_LINK
                    .captures_iter(&value)
                    .map(|link| NamedFile {
                        name: link[1].to_owned(),
                        id: link[2].to_owned(),
                    })
                    .collect::<Vec<_>>()
            })
            .collect()
    };
    blocks.iter_mut().map(take).collect()
}

/// The files of each block of a copy, each with the id its copy gets.
pub(super) struct CopiedFiles(Vec<Vec<(String, AttachmentRow)>>);

impl CopiedFiles {
    /// The files `named` for each block, and a warning for each that is gone.
    pub(super) async fn named(
        conn: &mut sqlx::SqliteConnection,
        named: Vec<Vec<NamedFile>>,
    ) -> Result<(Self, Vec<String>), AppError> {
        let ids: Vec<&str> = named.iter().flatten().map(|file| &*file.id).collect();
        let held: HashMap<String, AttachmentRow> = load_files(conn, &ids)
            .await?
            .into_iter()
            .map(|row| (row.id.to_string(), row))
            .collect();
        let mut gone = Vec::new();
        let mut find = |NamedFile { name, id }: NamedFile| {
            let file = held.get(&id).cloned();
            if file.is_none() {
                gone.push(format!(
                    "`{name}` was not pasted: it has been removed since the copy"
                ));
            }
            file.map(|file| (new_attachment_id(), file))
        };
        let files = named
            .into_iter()
            .map(|files| files.into_iter().filter_map(&mut find).collect())
            .collect();
        Ok((Self(files), gone))
    }

    /// The files attached to the block each of `blocks` is a copy of.
    pub(super) async fn attached_to(
        conn: &mut sqlx::SqliteConnection,
        blocks: &[import::ParsedBlock],
    ) -> Result<Self, AppError> {
        let sources: Vec<&str> = blocks
            .iter()
            .map(|block| block.block_anchor.as_deref().unwrap_or_default())
            .collect();
        let mut of_source: HashMap<String, Vec<(String, AttachmentRow)>> = HashMap::new();
        for row in load_files(conn, &sources).await? {
            let files = of_source.entry(row.block_id.to_string()).or_default();
            files.push((new_attachment_id(), row));
        }
        let files = sources
            .iter()
            .map(|source| of_source.remove(*source).unwrap_or_default());
        Ok(Self(files.collect()))
    }

    /// Name in `blocks` the copy of each file they name, in their text or as the
    /// PDF a highlight is in, so that a copy shows its own.
    pub(super) fn name_copies(&self, blocks: &mut [import::ParsedBlock]) {
        let copy_of: HashMap<&str, &str> = self
            .0
            .iter()
            .flatten()
            .map(|(copy, source)| (source.id.as_str(), copy.as_str()))
            .collect();
        if copy_of.is_empty() {
            return;
        }
        for block in blocks {
            let named = FILE_REF.replace_all(&block.content, |named: &regex::Captures<'_>| {
                let id = copy_of.get(&named[1]).copied();
                format!("attachment:{}", id.unwrap_or(&named[1]))
            });
            block.content = named.into_owned();
            for (key, value) in &mut block.properties {
                if key == "pdf_attachment"
                    && let Some(copy) = copy_of.get(value.as_str())
                {
                    (*copy).clone_into(value);
                }
            }
        }
    }

    /// Attach each block's files to the one of `rows` written for it.
    pub(super) async fn attach_in_tx(
        self,
        tx: &mut CommandTx,
        materializer: &Materializer,
        device_id: &str,
        rows: &[BlockRow],
    ) -> Result<(), AppError> {
        for (row, files) in rows.iter().zip(self.0) {
            for (copy, source) in files {
                let payload = AddAttachmentPayload {
                    attachment_id: BlockId::from_trusted(&copy),
                    block_id: row.id.clone(),
                    mime_type: source.mime_type,
                    filename: source.filename,
                    size_bytes: source.size_bytes,
                    fs_path: source.fs_path,
                    content_hash: source.content_hash,
                };
                let now = crate::db::now_ms();
                write_attachment_in_tx(tx, materializer, device_id, payload, now).await?;
            }
        }
        crate::commands::ensure_batch_within_cap("ops", tx.pending_len())
    }
}

/// The attachments with one of `ids`, and those of the blocks with one, in the
/// order a block lists them.
async fn load_files(
    conn: &mut sqlx::SqliteConnection,
    ids: &[&str],
) -> Result<Vec<AttachmentRow>, AppError> {
    let ids_json = serde_json::to_string(ids)?;
    let rows = sqlx::query_as!(
        AttachmentRow,
        r#"SELECT id AS "id!: BlockId", block_id AS "block_id!: BlockId", mime_type, filename,
                  size_bytes, fs_path, created_at, content_hash
             FROM attachments
            WHERE id IN (SELECT value FROM json_each(?1))
               OR block_id IN (SELECT value FROM json_each(?1))
            ORDER BY created_at, id"#,
        ids_json,
    )
    .fetch_all(conn)
    .await?;
    Ok(rows)
}
