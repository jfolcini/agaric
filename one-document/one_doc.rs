//! Scratch prototype: one document for the whole vault (when `ONE_DOC` is set).
//! A page's space is a register on the page; a block's space is its page's.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU8, Ordering};

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::space::SpaceId;

use super::engine::PropertyValue;
use super::registry::LoroEngineRegistry;

pub fn one_doc() -> bool {
    match MODE.load(Ordering::Relaxed) {
        0 => {
            let on = std::env::var_os("ONE_DOC").is_some();
            set_one_doc(on);
            on
        }
        mode => mode == 2,
    }
}
static MODE: AtomicU8 = AtomicU8::new(0);
pub fn set_one_doc(on: bool) {
    MODE.store(if on { 2 } else { 1 }, Ordering::Relaxed);
}

/// The writer `peer` had in the document of `space`, in the joined document.
fn joined_peer(peer: u64, space: &str) -> u64 {
    // FNV-1a and a final mix: any fixed function of both will do.
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for b in peer.to_le_bytes().iter().chain(space.as_bytes()) {
        h = (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3);
    }
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
    (h ^ (h >> 33)).min(u64::MAX - 2)
}
/// Joined writer id to the space it wrote in. The product would keep this in
/// the document's own meta map; every device computes the same entries.
static WROTE_IN: Mutex<Option<HashMap<u64, String>>> = Mutex::new(None);
/// Where the maps of a block are, once found: its node may be gone when a purge clears them.
static MAPS_OF: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// The name of root map `base` for a block whose node `creator` made.
pub fn root_name(base: &str, block_id: &str, creator: Option<u64>) -> String {
    if !one_doc() {
        return base.to_owned();
    }
    let mut known = MAPS_OF.lock().unwrap();
    let known = known.get_or_insert_default();
    let home = match creator {
        Some(peer) => {
            let home = wrote_in(peer);
            match &home {
                Some(space) => known.insert(block_id.to_owned(), space.clone()),
                None => known.remove(block_id),
            };
            home
        }
        None => known.get(block_id).cloned(),
    };
    home.map_or_else(|| base.to_owned(), |space| format!("{base}@{space}"))
}
/// Every name `base` can have.
pub fn root_names(base: &str) -> Vec<String> {
    let mut names = vec![base.to_owned()];
    if one_doc() {
        let spaces: std::collections::BTreeSet<String> =
            WROTE_IN.lock().unwrap().iter().flat_map(HashMap::values).cloned().collect();
        names.extend(spaces.iter().map(|space| format!("{base}@{space}")));
    }
    names
}
const PER_BLOCK: [&str; 4] = ["block_properties", "block_tags", "page_aliases", "block_attachments"];
/// The name of a container of `space`'s document in the joined one.
fn renamed(id: &loro::ContainerID, space: &str) -> loro::ContainerID {
    let loro::ContainerID::Root { name, container_type } = id else { return id.clone() };
    let mut name = name.to_string();
    for base in PER_BLOCK {
        if name == base {
            name = format!("{base}@{space}");
        } else if let Some(rest) = name.strip_prefix(&format!("\u{1F91D}:${base}>")) {
            name = format!("\u{1F91D}:${base}@{space}>{rest}");
        }
    }
    loro::ContainerID::Root { name: name.into(), container_type: *container_type }
}
fn wrote_in(peer: u64) -> Option<String> {
    WROTE_IN.lock().unwrap().as_ref().and_then(|m| m.get(&peer).cloned())
}

/// The space of a page that has no register of its own.
fn home(creator: Option<u64>) -> Option<String> {
    creator.and_then(wrote_in).or_else(|| Some(crate::spaces::SPACE_PERSONAL_ULID.to_owned()))
}

/// What a conversion did, for the probe's report.
#[derive(Debug, Default)]
pub struct Joined {
    pub blocks: usize,
    /// Blocks whose properties or tags read otherwise after the join.
    pub written_over: usize,
}

/// Join the documents of all spaces into one: every operation of every
/// document, under a writer id that is a function of the old id and the space.
/// Two devices that do this alone hold the same operations under the same ids.
pub fn join(
    registry: &LoroEngineRegistry,
    device_id: &str,
    epoch: u64,
) -> Result<(super::engine::LoroEngine, Joined), AppError> {
    let bad = |e: String| AppError::validation(format!("join: {e}"));
    let mut one = super::engine::LoroEngine::with_peer_id_epoch(device_id, epoch)?;
    let docs = registry.doc_handles();
    for (space, doc) in &docs {
        doc.commit();
        let mut json = doc
            .export_json_updates(&loro::VersionVector::default(), &doc.oplog_vv())
            .map_err(|e| bad(e.to_string()))?;
        let mut names = WROTE_IN.lock().unwrap();
        for peer in json.peers.as_mut().expect("compressed") {
            *peer = joined_peer(*peer, space.as_str());
            names.get_or_insert_default().insert(*peer, space.as_str().to_owned());
        }
        for op in json.changes.iter_mut().flat_map(|c| &mut c.ops) {
            let new = renamed(&op.container, space.as_str());
            if let loro::JsonOpContent::Map(loro::JsonMapOp::Insert { key, value }) = &mut op.content
                && let Some(kind) = loro_common::parse_mergeable_marker(&op.container, key, value)
            {
                *value = loro_common::mergeable_marker(&new, key, kind);
            }
            op.container = new;
        }
        drop(names);
        let status = one.doc_handle().import_json_updates(json).map_err(|e| bad(e.to_string()))?;
        if status.pending.is_some() {
            return Err(bad(format!("pending {:?}", status.pending)));
        }
    }
    one.rebuild_index_after_import();
    // Nothing written in one old document can meet what another holds, so the
    // join shows what they showed: counted, not written.
    let mut done = Joined::default();
    for (space, _) in &docs {
        registry.with_engine(space, device_id, |e| {
            for id in e.live_blocks_preorder() {
                let id = id.as_str();
                done.blocks += 1;
                let today = (e.read_all_properties_typed(id)?, e.read_tags(id)?);
                set_one_doc(true);
                let now = (one.read_all_properties_typed(id), one.read_tags(id));
                set_one_doc(false);
                done.written_over += usize::from(today != (now.0?, now.1?));
            }
            Ok::<_, AppError>(())
        })??;
    }
    Ok((one, done))
}

/// The document that holds the blocks of `space`.
pub fn doc_of(space: &SpaceId) -> SpaceId {
    if one_doc() {
        SpaceId::from_trusted(crate::spaces::SPACE_PERSONAL_ULID)
    } else {
        space.clone()
    }
}

/// Write each row's `space_id` from the document. Returns the blocks that changed.
pub async fn derive_spaces(
    conn: &mut sqlx::SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    doc: &SpaceId,
) -> Result<Vec<BlockId>, AppError> {
    if !one_doc() {
        return Ok(Vec::new());
    }
    let want = registry.with_engine(doc, device_id, |e| {
        let mut space_of: HashMap<String, Option<String>> = HashMap::new();
        let mut out: Vec<(String, Option<String>)> = Vec::new();
        for id in e.live_blocks_preorder() {
            let id = id.into_string();
            let space = match e.read_property_typed(&id, "space")? {
                Some(PropertyValue::Str(space)) => Some(space),
                _ => match e.read_parent(&id)? {
                    Some(p) => space_of.get(&p).cloned().flatten(),
                    None => home(e.creator(&id)),
                },
            };
            space_of.insert(id.clone(), space.clone());
            out.push((id, space));
        }
        Ok::<_, AppError>(out)
    })??;
    let changed: Vec<String> = sqlx::query_scalar(
        "UPDATE blocks SET space_id = w.space \
         FROM (SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS space \
               FROM json_each(?1)) AS w \
         WHERE blocks.id = w.id AND blocks.space_id IS NOT w.space \
           AND NOT EXISTS (SELECT 1 FROM spaces WHERE id = blocks.id) \
           AND (w.space IS NULL OR EXISTS (SELECT 1 FROM spaces WHERE id = w.space)) \
         RETURNING blocks.id",
    )
    .bind(serde_json::to_string(&want)?)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<&str> = changed.iter().map(String::as_str).collect();
    agaric_store::cache::sync_pages_cache_space_ids(&mut *conn, &ids).await?;
    Ok(changed.iter().map(|id| BlockId::from_trusted(id)).collect())
}

/// The space of `block_id` as the document has it, `None` where it holds no such block.
pub fn space_in_doc(registry: &LoroEngineRegistry, device_id: &str, block_id: &str) -> Option<String> {
    if registry.spaces_containing(block_id).is_empty() {
        return None;
    }
    let doc = doc_of(&SpaceId::from_trusted(block_id));
    registry
        .with_engine(&doc, device_id, |e| {
            let mut at = Some(block_id.to_owned());
            while let Some(id) = at {
                if let Ok(Some(PropertyValue::Str(space))) = e.read_property_typed(&id, "space") {
                    return Some(space);
                }
                at = match e.read_parent(&id).ok().flatten() {
                    Some(p) => Some(p),
                    None => return home(e.creator(&id)),
                };
            }
            None
        })
        .ok()
        .flatten()
}
