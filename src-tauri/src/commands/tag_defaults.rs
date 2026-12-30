//! The defaults a tag gives ([`agaric_store::op::TAG_DEFAULTS_KEY`]), written
//! as values on the blocks a user's write tags, in that write's transaction
//! and so in its undo.
//!
//! A command that can tag a block commits through
//! [`commit_with_tag_defaults`]. Import, sync, undo, a restore from the Trash,
//! duplicate, repair and boot's draft recovery do not: they bring blocks as
//! they are.
//!
//! A default is an ordinary write, so between devices the later write of its
//! key stands, over a value typed on the other one too.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::history::one_undo_cap;
use crate::db::CommandTx;
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::block_ops::{
    PropertyDeclaration, check_property_fields, property_declaration, set_property_value_in_tx,
    typed_property_args_for_registry_value,
};
use agaric_store::cache::TAG_REF_RE;
use agaric_store::op::{
    AddTagPayload, CreateBlockPayload, PropertyList, PropertyListItem, PropertyValueFields,
    RemoveTagPayload, TAG_DEFAULT_TODAY, is_plain_property_key,
};
use agaric_store::property_names::PropertyNames;

/// Commit `tx` once every block it tagged holds its tags' defaults: for each
/// key such a tag, or one its name nests under, both lists and gives a
/// default, where the block holds no value under it. The nearest tag's default
/// is the one written. A default its key's type no longer takes is left out,
/// and one under a name its space does not have.
///
/// # Errors
///
/// - [`AppError::Validation`] when the write and its defaults are more ops than
///   one undo reverts.
/// - Every error of [`CommandTx::commit_and_dispatch`].
pub(crate) async fn commit_with_tag_defaults(
    mut tx: CommandTx,
    materializer: &Materializer,
    device_id: &str,
) -> Result<(), AppError> {
    let given = Box::pin(write_defaults(&mut tx, materializer, device_id)).await?;
    tx.commit_and_dispatch(materializer).await?;
    materializer.change_feed().record_defaults(given);
    Ok(())
}

/// Write the defaults, and answer the blocks that got one.
async fn write_defaults(
    tx: &mut CommandTx,
    materializer: &Materializer,
    device_id: &str,
) -> Result<BTreeSet<String>, AppError> {
    let mut given = BTreeSet::new();
    let tagging = Tagging::of(tx)?;
    if tagging.blocks.is_empty() {
        return Ok(given);
    }
    let givers = load_givers(tx).await?;
    if givers.is_empty() {
        return Ok(given);
    }
    let writes = plan(tx, &tagging, &givers).await?;
    if writes.is_empty() {
        return Ok(given);
    }
    let ops = tx.pending_len() + writes.len();
    let cap = one_undo_cap();
    if ops > cap {
        return Err(AppError::validation(format!(
            "the write and its tags' defaults are {ops} changes, more than one undo can take \
             back (maximum is {cap})"
        )));
    }
    let mut declarations: HashMap<(String, String), Option<PropertyDeclaration>> = HashMap::new();
    for write in writes {
        if !is_plain_property_key(&write.key)
            && !PropertyNames::of_space(tx, Some(&write.space_id))
                .await?
                .holds(&write.key)
        {
            tracing::debug!(key = %write.key, "a tag's default names no property of its space");
            continue;
        }
        let slot = (write.space_id, write.key);
        if !declarations.contains_key(&slot) {
            let found = property_declaration(tx, Some(&slot.0), &slot.1).await?;
            declarations.insert(slot.clone(), found);
        }
        let declaration = declarations[&slot].clone();
        let (_, key) = slot;
        let value = default_value(&key, write.text, declaration.as_ref());
        if let Err(err) = check_property_fields(&key, value.clone(), declaration.as_ref()) {
            tracing::debug!(%key, error = %err, "a tag's default no longer fits its key");
            continue;
        }
        given.insert(write.block_id.clone());
        let (_, record) = Box::pin(set_property_value_in_tx(
            tx,
            materializer.loro_state(),
            device_id,
            write.block_id,
            &key,
            value,
            declaration,
        ))
        .await?;
        tx.enqueue_background(record);
    }
    Ok(given)
}

/// What a transaction did to blocks' tags.
#[derive(Default)]
struct Tagging {
    /// The blocks it may have tagged.
    blocks: BTreeSet<String>,
    created: HashSet<String>,
    /// `(block, tag)` pairs attached, and taken off.
    added: HashSet<(String, String)>,
    removed: HashSet<(String, String)>,
}

impl Tagging {
    fn of(tx: &CommandTx) -> Result<Self, AppError> {
        let mut it = Self::default();
        for record in tx.pending_records() {
            match record.op_type.as_str() {
                "create_block" => {
                    let op: CreateBlockPayload = serde_json::from_str(&record.payload)?;
                    let id = op.block_id.into_string();
                    if TAG_REF_RE.is_match(&op.content) {
                        it.blocks.insert(id.clone());
                    }
                    it.created.insert(id);
                }
                "add_tag" => {
                    let op: AddTagPayload = serde_json::from_str(&record.payload)?;
                    it.blocks.insert(op.block_id.as_str().to_owned());
                    it.added
                        .insert((op.block_id.into_string(), op.tag_id.into_string()));
                }
                "remove_tag" => {
                    let op: RemoveTagPayload = serde_json::from_str(&record.payload)?;
                    it.removed
                        .insert((op.block_id.into_string(), op.tag_id.into_string()));
                }
                _ => {}
            }
        }
        it.blocks.extend(tx.texts_before().keys().cloned());
        Ok(it)
    }

    /// The tags `block` had before the transaction and those it has now.
    fn before_and_now(
        &self,
        block: &TaggedBlock,
        text_before: Option<&String>,
        text_moved: Option<&String>,
    ) -> (HashSet<String>, HashSet<String>) {
        let attached: Vec<String> = serde_json::from_str(&block.attached).unwrap_or_default();
        let pair = |tag: &String| (block.id.clone(), tag.clone());
        let mut before = if self.created.contains(&block.id) {
            HashSet::new()
        } else {
            let mut before = inline_tags(text_before.unwrap_or(&block.content));
            before.extend(
                attached
                    .iter()
                    .filter(|tag| !self.added.contains(&pair(tag)))
                    .cloned(),
            );
            before.extend(
                self.removed
                    .iter()
                    .filter(|(id, _)| *id == block.id)
                    .map(|(_, tag)| tag.clone()),
            );
            before
        };
        before.extend(text_moved.map_or_default(|text| inline_tags(text)));
        let mut now = inline_tags(&block.content);
        now.extend(attached);
        (before, now)
    }
}

fn inline_tags(text: &str) -> HashSet<String> {
    TAG_REF_RE
        .captures_iter(text)
        .map(|found| found[1].to_owned())
        .collect()
}

/// A tag that gives defaults, with those of the keys it lists.
struct Giver {
    id: String,
    name: String,
    space_id: String,
    defaults: BTreeMap<String, String>,
}

impl Giver {
    /// Whether a block carrying the tag `id`, named `name`, gets this one's:
    /// it is that tag, or that tag's name nests under its own.
    fn gives_to(&self, tag: &TagName) -> bool {
        let (own, name) = (self.name.as_bytes(), tag.name.as_bytes());
        self.id == tag.id
            || (self.space_id == tag.space_id
                && name.get(own.len()) == Some(&b'/')
                && name[..own.len()].eq_ignore_ascii_case(own))
    }
}

/// The live tags that give a default, the most deeply nested first.
async fn load_givers(tx: &mut CommandTx) -> Result<Vec<Giver>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT t.id, t.content AS "name!", t.space_id AS "space_id!",
                  d.value_text AS "defaults!", l.value_list AS "listed!: PropertyList"
           FROM block_properties d
           JOIN blocks t ON t.id = d.block_id AND t.block_type = 'tag' AND t.deleted_at IS NULL
           JOIN block_properties l ON l.block_id = t.id AND l.key = 'tag_properties'
           WHERE d.key = 'tag_defaults' AND d.value_text IS NOT NULL
             AND l.value_list IS NOT NULL AND t.content IS NOT NULL AND t.space_id IS NOT NULL
           ORDER BY length(t.content) DESC, t.content, t.id"#,
    )
    .fetch_all(&mut ***tx)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let mut defaults: BTreeMap<String, String> =
                serde_json::from_str(&row.defaults).ok()?;
            defaults.retain(|key, _| {
                row.listed
                    .0
                    .iter()
                    .any(|item| matches!(item, PropertyListItem::Text(listed) if listed == key))
            });
            Some(Giver {
                id: row.id,
                name: row.name,
                space_id: row.space_id,
                defaults,
            })
        })
        .collect())
}

/// A block the transaction may have tagged; `attached` and `held` are JSON
/// arrays of its attached tags' ids and its property keys.
struct TaggedBlock {
    id: String,
    content: String,
    attached: String,
    held: String,
}

struct TagName {
    id: String,
    name: String,
    space_id: String,
}

struct DefaultWrite {
    block_id: String,
    space_id: String,
    key: String,
    text: String,
}

/// The defaults to write, of the blocks a tag's values are set on
/// (`tag_properties`' set without the journal template: every new
/// day copies its blocks, a default included).
async fn plan(
    tx: &mut CommandTx,
    tagging: &Tagging,
    givers: &[Giver],
) -> Result<Vec<DefaultWrite>, AppError> {
    let ids = serde_json::to_string(&tagging.blocks)?;
    let blocks = sqlx::query_as!(
        TaggedBlock,
        r#"SELECT b.id AS "id!", COALESCE(b.content, '') AS "content!: String",
                  (SELECT json_group_array(bt.tag_id) FROM block_tags bt
                   WHERE bt.block_id = b.id) AS "attached!: String",
                  (SELECT json_group_array(h.key) FROM block_properties h
                   WHERE h.block_id = b.id) AS "held!: String"
           FROM json_each(?1) j JOIN blocks b ON b.id = j.value
           WHERE b.block_type IN ('page', 'content') AND b.deleted_at IS NULL
             AND b.space_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM block_properties tp
                             WHERE tp.block_id = b.page_id
                               AND tp.key IN ('template', 'journal-template')
                               AND tp.value_text = 'true')
             AND NOT EXISTS (SELECT 1 FROM block_properties sv
                             WHERE sv.block_id = b.id AND sv.key = 'saved_view')
             AND COALESCE(b.content, '') NOT GLOB '{{query *}}'
           ORDER BY b.id"#,
        ids,
    )
    .fetch_all(&mut ***tx)
    .await?;
    let (texts_before, texts_moved) = (tx.texts_before(), tx.texts_moved());
    let changed: Vec<_> = blocks
        .into_iter()
        .filter_map(|block| {
            let (before, now) = tagging.before_and_now(
                &block,
                texts_before.get(&block.id),
                texts_moved.get(&block.id),
            );
            (!now.is_subset(&before)).then_some((block, before, now))
        })
        .collect();
    let tags: BTreeSet<&String> = changed
        .iter()
        .flat_map(|(_, before, now)| before.union(now))
        .collect();
    let names = load_tag_names(tx, &serde_json::to_string(&tags)?).await?;
    let mut writes = Vec::new();
    for (block, before, now) in changed {
        let mut held: HashSet<String> = serde_json::from_str(&block.held)?;
        let gives = |giver: &Giver, tags: &HashSet<String>| {
            tags.iter()
                .any(|id| names.get(id).is_some_and(|tag| giver.gives_to(tag)))
        };
        for giver in givers {
            // A parent's defaults were given with the first of its nested tags.
            if !gives(giver, &now) || gives(giver, &before) {
                continue;
            }
            for (key, text) in &giver.defaults {
                if held.insert(key.clone()) {
                    writes.push(DefaultWrite {
                        block_id: block.id.clone(),
                        space_id: giver.space_id.clone(),
                        key: key.clone(),
                        text: text.clone(),
                    });
                }
            }
        }
    }
    Ok(writes)
}

async fn load_tag_names(
    tx: &mut CommandTx,
    ids_json: &str,
) -> Result<HashMap<String, TagName>, AppError> {
    Ok(sqlx::query_as!(
        TagName,
        r#"SELECT t.id AS "id!", t.content AS "name!", t.space_id AS "space_id!"
           FROM json_each(?1) j JOIN blocks t ON t.id = j.value
           WHERE t.block_type = 'tag' AND t.deleted_at IS NULL
             AND t.content IS NOT NULL AND t.space_id IS NOT NULL"#,
        ids_json,
    )
    .fetch_all(&mut ***tx)
    .await?
    .into_iter()
    .map(|tag| (tag.id.clone(), tag))
    .collect())
}

/// The value the default `text` writes under `key`.
fn default_value(
    key: &str,
    text: String,
    declaration: Option<&PropertyDeclaration>,
) -> PropertyValueFields {
    let value_type = declaration.map(|decl| decl.value_type.as_str());
    let text = if value_type == Some("date") && text == TAG_DEFAULT_TODAY {
        chrono::Local::now().format("%Y-%m-%d").to_string()
    } else {
        text
    };
    let (value_text, value_num, value_date, value_ref, value_bool) =
        typed_property_args_for_registry_value(key, text, value_type);
    PropertyValueFields {
        value_text,
        value_num,
        value_date,
        value_ref: value_ref.map(BlockId::from),
        value_bool,
        value_list: None,
    }
}
