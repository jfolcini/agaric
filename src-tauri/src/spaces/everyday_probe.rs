//! Scratch: the everyday probe with time, kills, the exchange of op logs and the upgrade.
//! Lives on this branch only; what proves useful moves into the project's test.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use super::bootstrap::SPACE_PERSONAL_ULID;
use super::tests::shared_rows;
use crate::commands as c;
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_core::ulid::{ActiveBlockId, BlockId};
use agaric_store::space::{SpaceId, SpaceScope};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Row {
    parent: Option<String>,
    text: String,
    space: Option<String>,
    trashed: Option<i64>,
    todo: Option<String>,
    props: BTreeMap<String, String>,
    tag: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Write {
    block: String,
    #[serde(serialize_with = "ser_slot", deserialize_with = "de_slot")]
    slot: Slot,
    value: String,
    /// The earlier writes on this slot that the writer had seen.
    over: HashSet<usize>,
    by: usize,
}
type Slot = &'static str;
fn slot_of(s: &str) -> &'static str {
    [
        "kind", "stage", "parent", "space", "todo", "tag", "trash", "+", "-",
    ]
    .into_iter()
    .find(|x| *x == s)
    .unwrap()
}
fn ser_slot<S: serde::Serializer>(s: &&'static str, to: S) -> Result<S::Ok, S::Error> {
    to.serialize_str(s)
}
fn de_slot<'de, D: serde::Deserializer<'de>>(from: D) -> Result<&'static str, D::Error> {
    Ok(slot_of(&String::deserialize(from)?))
}

const IDS: [&str; 3] = ["device-A", "device-B", "device-C"];
const KEYS: [&str; 2] = ["kind", "stage"];
const DAY: i64 = 86_400_000;

struct Device {
    pool: SqlitePool,
    mat: Materializer,
    id: &'static str,
    dir: PathBuf,
    /// Commits this process may still make before it is killed.
    left: Arc<AtomicI64>,
    died: Arc<tokio::sync::Notify>,
    clock: agaric_store::db::DeviceClock,
}

/// What a person does on one device, with all it needs.
enum Cmd {
    Edit(BlockId, String, String),
    Set(BlockId, &'static str, String),
    Unset(BlockId, &'static str),
    Todo(BlockId, String),
    Tag(BlockId, BlockId),
    Untag(BlockId, BlockId),
    Add(BlockId, String),
    Trash(BlockId),
    Restore(BlockId, i64),
    Drag(BlockId, BlockId, i64),
    Purge(BlockId),
    Undo(Vec<agaric_store::op::OpRef>),
    Back(BlockId, i64),
    Draft(BlockId, String, String),
    Compact,
    Save,
}

fn active(b: &BlockId) -> ActiveBlockId {
    ActiveBlockId::from(b.to_string())
}

async fn open_pool(
    path: &Path,
    left: &Arc<AtomicI64>,
    died: &Arc<tokio::sync::Notify>,
) -> SqlitePool {
    compat::before_open(path).await;
    let pool = crate::db::init_pool(&path.join("notes.db")).await.unwrap();
    let mut all = Vec::new();
    for _ in 0..pool.options().get_max_connections() {
        all.push(pool.acquire().await.unwrap());
    }
    for conn in &mut all {
        let (left, died) = (left.clone(), died.clone());
        conn.lock_handle().await.unwrap().set_commit_hook(move || {
            let alive = left.fetch_sub(1, Ordering::SeqCst) > 0;
            if !alive {
                died.notify_one();
            }
            alive
        });
    }
    pool
}

/// The app's boot over `pool`.
async fn boot(pool: &SqlitePool, id: &str) -> Result<Materializer, AppError> {
    use agaric_engine::loro::{peer_epoch::load_peer_epoch, snapshot};
    let mat = Materializer::new(pool.clone());
    let registry = &mat.loro_state().registry;
    registry.set_peer_epoch(load_peer_epoch(pool).await?);
    snapshot::rehydrate_registry(pool, registry, id).await?;
    crate::recovery::reset_recovery_guard();
    let report = crate::recovery::recover_at_boot(pool, id, &mat, registry).await?;
    if report.replay_failed() {
        return Err(AppError::InvalidOperation(format!(
            "replay failed: {:?}",
            report.replay_errors
        )));
    }
    super::bootstrap::bootstrap_spaces(pool, id, &mat).await?;
    crate::repair::repair_unreachable_content_at_boot(pool, pool, id, &mat).await;
    crate::boot_cache_gating(pool.clone(), pool.clone(), mat.clone()).await;
    if !report.drafts_recovered.is_empty() {
        crate::recovery::refresh_caches_for_recovered_drafts(pool, &mat, &report.drafts_recovered)
            .await?;
    }
    mat.flush_background().await?;
    Ok(mat)
}

/// Run `f` until it ends or its process dies. `None` when it died.
async fn unless_killed<T>(
    died: &Arc<tokio::sync::Notify>,
    f: impl std::future::Future<Output = T>,
) -> Option<T> {
    tokio::select! {
        biased;
        () = died.notified() => None,
        t = f => Some(t),
    }
}

impl Device {
    async fn open(id: &'static str, dir: PathBuf) -> Self {
        std::fs::create_dir_all(&dir).unwrap();
        let left = Arc::new(AtomicI64::new(i64::MAX));
        let died = Arc::new(tokio::sync::Notify::new());
        let pool = open_pool(&dir, &left, &died).await;
        let mat = boot(&pool, id)
            .await
            .unwrap_or_else(|e| panic!("{id} does not start: {e}"));
        Self {
            pool,
            mat,
            id,
            dir,
            left,
            died,
            clock: agaric_store::db::DeviceClock {
                last_now: 1,
                ..Default::default()
            },
        }
    }

    /// The process is gone; what it had committed is on disk. A new one starts,
    /// killed itself after `cut` commits when given, and then one more.
    async fn die_and_start(&mut self, cut: Option<i64>) {
        self.left.store(0, Ordering::SeqCst);
        self.mat.shutdown();
        self.pool.close().await;
        self.clock = agaric_store::db::swap_device_clock(self.clock);
        self.clock.last_delete = 0;
        agaric_store::db::swap_device_clock(self.clock);
        if let Some(cut) = cut {
            let left = Arc::new(AtomicI64::new(i64::MAX));
            let died = Arc::new(tokio::sync::Notify::new());
            let pool = open_pool(&self.dir, &left, &died).await;
            left.store(cut, Ordering::SeqCst);
            let started = unless_killed(&died, boot(&pool, self.id)).await;
            if let Some(Ok(mat)) = started {
                mat.shutdown();
            }
            left.store(0, Ordering::SeqCst);
            pool.close().await;
        }
        self.left = Arc::new(AtomicI64::new(i64::MAX));
        self.died = Arc::new(tokio::sync::Notify::new());
        self.pool = open_pool(&self.dir, &self.left, &self.died).await;
        self.mat = boot(&self.pool, self.id)
            .await
            .unwrap_or_else(|e| panic!("{} does not start: {e}", self.id));
    }

    async fn cmd(&self, cmd: Cmd) -> Result<Option<BlockId>, AppError> {
        let (pool, me, mat) = (&self.pool, self.id, &self.mat);
        let mut made = None;
        match cmd {
            Cmd::Edit(b, base, text) => {
                c::edit_block_inner_with_base(pool, me, mat, b, text, Some(base))
                    .await
                    .map(drop)?;
            }
            Cmd::Set(b, key, v) => {
                c::set_property_inner(
                    pool,
                    me,
                    mat,
                    active(&b),
                    key.into(),
                    Some(v),
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .map(drop)?;
            }
            Cmd::Unset(b, key) => {
                c::delete_property_inner(pool, me, mat, active(&b), key.into())
                    .await
                    .map(drop)?;
            }
            Cmd::Todo(b, s) => {
                c::set_todo_state_inner(pool, me, mat, active(&b), Some(s))
                    .await
                    .map(drop)?;
            }
            Cmd::Tag(b, t) => c::add_tag_inner(pool, me, mat, b, t).await.map(drop)?,
            Cmd::Untag(b, t) => c::remove_tag_inner(pool, me, mat, b, t).await.map(drop)?,
            Cmd::Add(under, text) => {
                made = Some(
                    c::create_block_inner(pool, me, mat, "content".into(), text, Some(under), None)
                        .await?
                        .id,
                );
            }
            Cmd::Trash(b) => c::delete_block_inner(pool, me, mat, b).await.map(drop)?,
            Cmd::Restore(b, at) => {
                c::restore_block_inner(pool, me, mat, b, at)
                    .await
                    .map(drop)?;
            }
            Cmd::Drag(b, to, slot) => {
                c::move_block_inner(pool, me, mat, b, Some(to), slot)
                    .await
                    .map(drop)?;
            }
            Cmd::Purge(b) => c::purge_block_inner(pool, me, mat, b).await.map(drop)?,
            Cmd::Undo(ops) => c::undo_ops_inner(pool, me, mat, ops).await.map(drop)?,
            Cmd::Back(page, seq) => {
                c::restore_page_to_op_inner(pool, me, mat, page.to_string(), me.into(), seq)
                    .await
                    .map(drop)?;
            }
            Cmd::Draft(b, base, text) => compat::save_draft(pool, me, &b, &text, &base).await?,
            Cmd::Compact => compat::compact(pool, mat).await?,
            Cmd::Save => {
                agaric_engine::loro::snapshot::save_engines_and_advance_cursor(pool, mat).await;
            }
        }
        mat.flush_background().await?;
        Ok(made)
    }

    async fn space(&self, name: &str) -> BlockId {
        let s = c::create_space_inner(&self.pool, self.id, &self.mat, name.to_owned(), None)
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
        s
    }
    async fn page(&self, title: &str, space: &str) -> BlockId {
        let p = c::create_page_in_space_inner(
            &self.pool,
            self.id,
            &self.mat,
            None,
            title.to_owned(),
            space.to_owned(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        p
    }
    async fn tag_block(&self, name: &str, space: &str) -> BlockId {
        let tag = c::create_block_inner_with_space(
            &self.pool,
            self.id,
            &self.mat,
            "tag".into(),
            name.to_owned(),
            None,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(space)),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        tag.id
    }
    fn holders(&self, block: &BlockId) -> Vec<String> {
        self.mat
            .loro_state()
            .registry
            .spaces_containing(block.as_str())
            .into_iter()
            .map(|s| s.as_str().to_owned())
            .collect()
    }
    fn engine_view(&self, space: &str) -> Vec<String> {
        let mut guard = self
            .mat
            .loro_state()
            .registry
            .for_space(&SpaceId::from_trusted(space), self.id)
            .unwrap();
        let engine = guard.engine_mut();
        let mut live = engine.live_block_ids().unwrap();
        live.sort_unstable();
        live.iter()
            .map(|id| format!("{:?}", engine.read_block(id).unwrap()))
            .collect()
    }
}

/// One sync session in which `to` calls `from` and takes its news. It breaks off
/// after `cut` messages when given. Answers whether it completed.
async fn session(to: &Device, from: &Device, cut: Option<usize>) -> Result<bool, AppError> {
    use agaric_sync::sync_protocol::{SyncOrchestrator, SyncState};
    let make = |me: &Device, other: &Device| {
        SyncOrchestrator::new(me.pool.clone(), me.id.into(), Arc::new(me.mat.clone()))
            .with_expected_remote_id(other.id.into())
    };
    let (mut init, mut resp) = (make(to, from), make(from, to));
    let mut to_resp = std::collections::VecDeque::from([init.start().await?]);
    let mut to_init = std::collections::VecDeque::new();
    let mut got = 0;
    loop {
        let mut quiet = true;
        while let Some(m) = to_resp.pop_front() {
            quiet = false;
            to_init.extend(resp.handle_message(m).await?);
            while let Some(m) = resp.next_message() {
                to_init.push_back(m);
            }
        }
        while let Some(m) = to_init.pop_front() {
            if cut.is_some_and(|c| got >= c) {
                drop(init);
                to.mat.flush_inbound_rebuilds().await?;
                to.mat.flush_background().await?;
                return Ok(false);
            }
            got += 1;
            quiet = false;
            to_resp.extend(init.handle_message(m).await?);
            while let Some(m) = init.next_message() {
                to_resp.push_back(m);
            }
        }
        if quiet {
            break;
        }
    }
    let ends = (init.session().state.clone(), resp.session().state.clone());
    drop(init);
    drop(resp);
    match ends {
        (SyncState::Complete, SyncState::Complete) => {}
        (SyncState::ResetRequired, _) | (_, SyncState::ResetRequired) => {
            CATCHUPS.fetch_add(1, Ordering::Relaxed);
            compat::catch_up(to, from).await?;
        }
        other => return Err(AppError::InvalidOperation(format!("sync ended {other:?}"))),
    }
    to.mat.flush_inbound_rebuilds().await?;
    to.mat.flush_background().await?;
    Ok(true)
}
static CATCHUPS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A daily snapshot a device took, and what the book said then.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Backup {
    day: chrono::NaiveDate,
    seen: HashSet<usize>,
}

#[derive(Serialize, Deserialize)]
struct World {
    #[serde(skip)]
    devs: Vec<Device>,
    #[serde(skip)]
    _tmp: Option<tempfile::TempDir>,
    spaces: Vec<String>,
    tag: BlockId,
    pages: Vec<BlockId>,
    blocks: Vec<Option<BlockId>>,
    writes: Vec<Write>,
    seen: Vec<HashSet<usize>>,
    toks: HashMap<String, BTreeSet<char>>,
    erased: BTreeSet<char>,
    purged: HashSet<String>,
    thrown: BTreeSet<char>,
    thrown_values: HashSet<(String, String, String)>,
    either: BTreeSet<char>,
    did: Vec<Vec<(i64, i64)>>,
    done_to: Vec<i64>,
    covered: HashSet<String>,
    /// Writes a device gave up by going back to a backup, which no other device had.
    rewound: HashSet<usize>,
    /// Blocks given up in that way.
    gone: HashSet<String>,
    backups: Vec<Vec<Backup>>,
    /// The block and token of a draft the editor has not saved yet.
    drafts: Vec<Option<(String, char)>>,
    n: usize,
    /// Beside each entry of `did`, the rows before it, while nothing has come in since.
    #[serde(skip)]
    was: Vec<Vec<Option<BTreeMap<String, Row>>>>,
    #[serde(skip)]
    not_undone: BTreeMap<String, String>,
    /// Devices killed inside a command of their own, whose derived views the app
    /// does not promise (crdt-and-recovery.md § What's intentionally NOT crash-safe).
    #[serde(skip)]
    unindexed: BTreeSet<usize>,
    /// Blocks whose first property (`false`) or first tag (`true`) the last release
    /// wrote and did not sync: one written on another device after the update may
    /// hide it (session log 5263, "one device with a map in each form").
    #[serde(skip)]
    split: BTreeSet<(String, bool)>,
}

/// One step of a history, by index, so that a history can be replayed with
/// steps left out: a step that no longer applies is skipped.
#[derive(Clone, Debug, Serialize, Deserialize)]
enum Step {
    Insert {
        d: usize,
        b: usize,
        at: usize,
        tok: char,
    },
    Erase {
        d: usize,
        b: usize,
        tok: char,
    },
    Set {
        d: usize,
        b: usize,
        key: usize,
        v: String,
    },
    Unset {
        d: usize,
        b: usize,
        key: usize,
    },
    Todo {
        d: usize,
        b: usize,
        state: String,
    },
    Tag {
        d: usize,
        b: usize,
    },
    Add {
        d: usize,
        under: Target,
        new: usize,
        tok: char,
    },
    Trash {
        d: usize,
        what: Target,
    },
    Restore {
        d: usize,
        nth: usize,
    },
    Drag {
        d: usize,
        b: usize,
        page: usize,
        slot: i64,
    },
    Undo {
        d: usize,
    },
    Purge {
        d: usize,
    },
    /// Restore a page to how it was `nth` own steps ago.
    Back {
        d: usize,
        page: usize,
        nth: usize,
    },
    /// Typed, stored as a draft, not saved.
    Draft {
        d: usize,
        b: usize,
        tok: char,
    },
    /// Every op older than `keep` of the newest is past the retention window.
    Compact {
        d: usize,
        keep: i64,
    },
    Save {
        d: usize,
    },
    Clock {
        d: usize,
        ms: i64,
    },
    Backup {
        d: usize,
    },
    Rewind {
        d: usize,
        nth: usize,
    },
    Pull {
        to: usize,
        from: usize,
        cut: Option<usize>,
    },
    /// The app is killed after `after` commits of the step, or after its end; the
    /// start that follows is killed after `boot` commits when given.
    Kill {
        step: Box<Step>,
        after: i64,
        boot: Option<i64>,
    },
    /// `step` is taken while `to` syncs.
    While {
        to: usize,
        from: usize,
        step: Box<Step>,
    },
    Restart {
        d: usize,
        boot: Option<i64>,
    },
    /// Every device syncs with every other until all are level.
    Level,
    /// Every device is killed under the last release and starts under this build.
    Upgrade {
        kills: Vec<Option<i64>>,
    },
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
enum Target {
    Page(usize),
    Block(usize),
}

fn refused(e: &AppError) -> bool {
    matches!(
        e,
        AppError::Validation { .. }
            | AppError::InvalidOperation(_)
            | AppError::NotFound(_)
            | AppError::NonReversible { .. }
    )
}

/// What the book needs to note a step once it is done.
enum Note {
    Insert(String, char),
    Erase(String, char),
    Slot(String, &'static str, String),
    Add(usize, char, String),
    Trash(String),
    Restore,
    Diff,
    Purge,
    Draft(String, char),
    Nothing,
}

impl World {
    async fn row(&self, i: usize, id: &str) -> Option<Row> {
        let pool = &self.devs[i].pool;
        let row: Option<(
            Option<String>,
            String,
            Option<String>,
            Option<i64>,
            Option<String>,
        )> = sqlx::query_as(
            "SELECT parent_id, content, space_id, deleted_at, todo_state FROM blocks WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(pool)
        .await
        .unwrap();
        let (parent, text, space, trashed, todo) = row?;
        let props: Vec<(String, String)> = sqlx::query_as(
            "SELECT key, value_text FROM block_properties WHERE block_id = ? AND value_text IS NOT NULL",
        )
        .bind(id)
        .fetch_all(pool)
        .await
        .unwrap();
        let tag: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?)",
        )
        .bind(id)
        .bind(self.tag.as_str())
        .fetch_one(pool)
        .await
        .unwrap();
        let props = props.into_iter().collect();
        Some(Row {
            parent,
            text,
            space,
            trashed,
            todo,
            props,
            tag,
        })
    }

    async fn rows(&self, i: usize) -> BTreeMap<String, Row> {
        let mut out = BTreeMap::new();
        for id in self.pages.iter().chain(self.blocks.iter().flatten()) {
            if let Some(row) = self.row(i, id.as_str()).await {
                out.insert(id.to_string(), row);
            }
        }
        out
    }

    fn wrote(&mut self, i: usize, block: &str, slot: &'static str, value: String) {
        let over = self.seen[i]
            .iter()
            .copied()
            .filter(|w| self.writes[*w].block == block && self.writes[*w].slot == slot)
            .collect();
        self.seen[i].insert(self.writes.len());
        self.writes.push(Write {
            block: block.into(),
            slot,
            value,
            over,
            by: i,
        });
    }
    fn name(&self, id: &str) -> String {
        if let Some(n) = self.pages.iter().position(|p| p.as_str() == id) {
            return format!("page{n}");
        }
        if let Some(n) = self
            .blocks
            .iter()
            .position(|p| p.as_ref().is_some_and(|p| p.as_str() == id))
        {
            return format!("block{n}");
        }
        self.spaces
            .iter()
            .position(|p| p == id)
            .map_or_else(|| id.to_owned(), |n| format!("space{n}"))
    }

    fn target(&self, t: Target) -> Option<BlockId> {
        match t {
            Target::Page(p) => Some(self.pages[p].clone()),
            Target::Block(b) => self.blocks.get(b).cloned().flatten(),
        }
    }

    async fn choose(&mut self, i: usize, mode: &str, rng: &mut Rng) -> Option<Step> {
        let rows = self.rows(i).await;
        let live = |id: &BlockId| rows.get(id.as_str()).is_some_and(|r| r.trashed.is_none());
        let pages: Vec<usize> = (0..self.pages.len())
            .filter(|p| live(&self.pages[*p]))
            .collect();
        let blocks: Vec<usize> = (0..self.blocks.len())
            .filter(|b| self.blocks[*b].as_ref().is_some_and(live))
            .collect();
        if pages.is_empty() || blocks.is_empty() {
            return None;
        }
        self.n += 1;
        let n = self.n;
        let d = i;
        let tok = char::from_u32(0x4E00 + n as u32).unwrap();
        let b = blocks[rng.below(blocks.len())];
        let row = &rows[self.blocks[b].as_ref().unwrap().as_str()];
        let page = pages[rng.below(pages.len())];
        if mode.contains("back") && rng.below(14) == 0 {
            return Some(Step::Back {
                d,
                page,
                nth: 1 + rng.below(5),
            });
        }
        if mode.contains("draft") && rng.below(10) == 0 {
            return Some(Step::Draft { d, b, tok });
        }
        if mode.contains("undo") && rng.below(6) == 0 {
            return Some(Step::Undo { d });
        }
        Some(match rng.below(15) {
            0..=2 => Step::Insert {
                d,
                b,
                at: rng.below(row.text.chars().count() + 1),
                tok,
            },
            3 => {
                let text: Vec<char> = row.text.chars().collect();
                if text.len() < 2 {
                    return None;
                }
                Step::Erase {
                    d,
                    b,
                    tok: text[rng.below(text.len())],
                }
            }
            4 | 5 => Step::Set {
                d,
                b,
                key: rng.below(2),
                v: format!("v{n}"),
            },
            6 => Step::Unset {
                d,
                b,
                key: rng.below(2),
            },
            7 => Step::Todo {
                d,
                b,
                state: ["TODO", "DONE", "DOING"][rng.below(3)].into(),
            },
            8 => Step::Tag { d, b },
            9 => {
                let under = if rng.below(2) == 0 {
                    Target::Page(page)
                } else {
                    Target::Block(b)
                };
                Step::Add {
                    d,
                    under,
                    new: self.blocks.len(),
                    tok,
                }
            }
            10 if mode.contains("pages") && rng.below(3) == 0 => Step::Trash {
                d,
                what: Target::Page(page),
            },
            10 => Step::Trash {
                d,
                what: Target::Block(b),
            },
            11 | 12 if mode.contains("purge") && rng.below(2) == 0 => Step::Purge { d },
            11 | 12 => Step::Restore {
                d,
                nth: rng.below(3) / 2,
            },
            _ => Step::Drag {
                d,
                b,
                page,
                slot: rng.below(3) as i64,
            },
        })
    }

    fn device_of(step: &Step) -> usize {
        match step {
            Step::Insert { d, .. }
            | Step::Erase { d, .. }
            | Step::Set { d, .. }
            | Step::Unset { d, .. }
            | Step::Todo { d, .. }
            | Step::Tag { d, .. }
            | Step::Add { d, .. }
            | Step::Trash { d, .. }
            | Step::Restore { d, .. }
            | Step::Drag { d, .. }
            | Step::Undo { d }
            | Step::Purge { d }
            | Step::Back { d, .. }
            | Step::Draft { d, .. }
            | Step::Compact { d, .. }
            | Step::Save { d }
            | Step::Clock { d, .. }
            | Step::Backup { d }
            | Step::Rewind { d, .. }
            | Step::Restart { d, .. } => *d,
            Step::Pull { to, .. } | Step::While { to, .. } => *to,
            Step::Kill { step, .. } => Self::device_of(step),
            Step::Upgrade { .. } | Step::Level => 0,
        }
    }

    /// From here on the clock is `d`'s.
    fn on(&mut self, d: usize) {
        agaric_store::db::swap_device_clock(self.devs[d].clock);
    }
    fn off(&mut self, d: usize) {
        self.devs[d].clock = agaric_store::db::swap_device_clock(self.devs[d].clock);
        // `swap` put the old one back; it is replaced by the next `on`.
    }

    /// Run `step` where it applies. `false` when it did nothing.
    async fn run(&mut self, step: &Step) -> bool {
        if matches!(step, Step::Level) {
            for _ in 0..2 {
                for to in 0..self.devs.len() {
                    for from in (0..self.devs.len()).filter(|f| *f != to) {
                        Box::pin(self.run(&Step::Pull {
                            to,
                            from,
                            cut: None,
                        }))
                        .await;
                    }
                }
            }
            return true;
        }
        let d = Self::device_of(step);
        self.on(d);
        let did = self.run_on(d, step).await;
        if !matches!(step, Step::Clock { .. }) {
            self.off(d);
        }
        did
    }

    async fn run_on(&mut self, d: usize, step: &Step) -> bool {
        match step {
            Step::Pull { to, from, cut } => {
                let whole = session(&self.devs[*to], &self.devs[*from], *cut)
                    .await
                    .unwrap_or_else(|e| panic!("sync fails: {e}"));
                self.was[*to].fill(None);
                if whole {
                    let news = self.seen[*from].clone();
                    self.seen[*to].extend(news);
                }
                true
            }
            Step::Clock { d, ms } => {
                self.devs[*d].clock.offset_ms = *ms;
                self.devs[*d].clock.last_now = 1;
                true
            }
            Step::Restart { d, boot } => {
                self.restart(*d, *boot).await;
                true
            }
            Step::Backup { d } => {
                // Unsaved text in a backup is typed a second time by a restore.
                if self.drafts[*d].is_some() {
                    return false;
                }
                let dev = &self.devs[*d];
                agaric_engine::loro::snapshot::compact_when_due(&dev.pool, &dev.mat).await;
                let day = chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap()
                    + chrono::Days::new(self.backups[*d].len() as u64);
                assert!(
                    crate::db::daily_snapshot::take_daily_snapshot(&dev.dir.join("notes.db"), day)
                        .await
                        .unwrap()
                );
                let seen = self.seen[*d].clone();
                self.backups[*d].push(Backup { day, seen });
                true
            }
            Step::Rewind { d, nth } => self.rewind(*d, *nth).await,
            Step::Kill { step, after, boot } => {
                if let Step::Pull { to, from, cut } = &**step {
                    let dev = &self.devs[*to];
                    dev.left.store(*after, Ordering::SeqCst);
                    let ended =
                        unless_killed(&dev.died, session(dev, &self.devs[*from], *cut)).await;
                    // A session that ended is one the device knows of.
                    if let Some(Ok(true)) = ended {
                        let news = self.seen[*from].clone();
                        self.seen[*to].extend(news);
                    }
                    self.was[*to].fill(None);
                    self.restart(*to, *boot).await;
                    return true;
                }
                self.command(d, step, Some((*after, *boot)), None).await
            }
            Step::While { from, step, .. } => self.command(d, step, None, Some(*from)).await,
            Step::Upgrade { .. } => false,
            _ => self.command(d, step, None, None).await,
        }
    }

    async fn restart(&mut self, d: usize, boot: Option<i64>) {
        self.devs[d].die_and_start(boot).await;
        self.settle_draft(d).await;
        self.done_to[d] = self.last_op(d).await;
    }

    /// The start wrote the draft back, or its block is in the Trash or gone.
    async fn settle_draft(&mut self, d: usize) {
        if let Some((b, tok)) = self.drafts[d].take() {
            self.was[d].fill(None);
            // The start that wrote it back may have been killed ahead of the index.
            self.unindexed.insert(d);
            let row = self.row(d, &b).await;
            if row.is_none_or(|r| r.trashed.is_some()) {
                self.either.insert(tok);
            } else {
                self.wrote(d, &b, "+", tok.to_string());
            }
        }
    }

    /// Put `d`'s vault back to a backup, as Settings does.
    async fn rewind(&mut self, d: usize, nth: usize) -> bool {
        if self.backups[d].is_empty() {
            return false;
        }
        let at = self.backups[d].len() - 1 - nth.min(self.backups[d].len() - 1);
        let backup = self.backups[d][at].clone();
        let db = self.devs[d].dir.join("notes.db");
        crate::db::snapshot_restore::request_restore(&db, backup.day).unwrap();
        if let Some((_, tok)) = self.drafts[d].take() {
            self.either.insert(tok);
        }
        self.devs[d].die_and_start(None).await;
        let elsewhere: HashSet<usize> = (0..self.devs.len())
            .filter(|o| *o != d)
            .flat_map(|o| self.seen[o].iter().copied())
            .collect();
        let lost: Vec<usize> = (0..self.writes.len())
            .filter(|w| {
                self.seen[d].contains(w) && !backup.seen.contains(w) && !elsewhere.contains(w)
            })
            .collect();
        for w in lost {
            let write = &self.writes[w];
            if matches!(write.slot, "+" | "-") {
                self.either.extend(write.value.chars());
            }
            if write.slot == "parent" && write.over.is_empty() {
                self.gone.insert(write.block.clone());
            }
            self.rewound.insert(w);
        }
        self.seen[d] = backup.seen;
        self.did[d].clear();
        self.was[d].clear();
        self.done_to[d] = self.last_op(d).await;
        true
    }

    /// A person's own step on `d`. With `kill`, the app is killed during or after
    /// it; with `during`, the device syncs from that one at the same time.
    async fn command(
        &mut self,
        d: usize,
        step: &Step,
        kill: Option<(i64, Option<i64>)>,
        during: Option<usize>,
    ) -> bool {
        if let Step::Add { new, .. } = step {
            while self.blocks.len() <= *new {
                self.blocks.push(None);
            }
        }
        if kill.is_some() {
            self.unindexed.insert(d);
        }
        let before = self.rows(d).await;
        self.was[d].resize(self.did[d].len(), None);
        let then = match step {
            Step::Undo { .. } => self.was[d].last().cloned().flatten().map(|r| (r, None)),
            Step::Back { page, nth, .. } => self.did[d]
                .len()
                .checked_sub(*nth)
                .and_then(|at| self.was[d][at].clone())
                .map(|r| (r, Some(self.pages[*page].to_string()))),
            _ => None,
        };
        let Some((cmd, note)) = self.plan(d, step, &before).await else {
            return false;
        };
        if during.is_some() {
            self.was[d].fill(None);
        }
        // A save of the block takes the draft's place.
        if let (Some((b, tok)), Note::Insert(x, _) | Note::Erase(x, _)) = (&self.drafts[d], &note)
            && b == x
        {
            self.either.insert(*tok);
        }
        if matches!(note, Note::Diff | Note::Purge | Note::Draft(..))
            && let Some((_, tok)) = &self.drafts[d]
        {
            self.either.insert(*tok);
        }
        let dev = &self.devs[d];
        let before_op = self.done_to[d];
        // A sync may have brought the device's own old ops back since.
        let on_disk_op = self.last_op(d).await;
        let mut made = None;
        let ok;
        if let Some((after, boot)) = kill {
            dev.left.store(after, Ordering::SeqCst);
            let ended = unless_killed(&dev.died, dev.cmd(cmd)).await;
            if let Some(Ok(m)) = ended {
                made = m;
            }
            dev.left.store(0, Ordering::SeqCst);
            let on_disk = self.rows(d).await;
            let stored = self.has_draft(d).await;
            let committed = self.last_op(d).await > on_disk_op;
            if let Note::Draft(b, tok) = &note {
                if stored {
                    self.toks.entry(b.clone()).or_default().insert(*tok);
                    self.drafts[d] = Some((b.clone(), *tok));
                }
            }
            let had_draft = self.drafts[d].is_some();
            self.restart(d, boot).await;
            let booted = self.rows(d).await;
            if !had_draft {
                assert_eq!(on_disk, booted, "the start after a kill changed the rows");
            }
            if let Note::Draft(..) = note {
                return stored;
            }
            ok = committed;
        } else {
            let r = if let Some(from) = during {
                let (r, s) = tokio::join!(dev.cmd(cmd), session(dev, &self.devs[from], None));
                match s {
                    Ok(true) => {}
                    other => panic!("sync during a step: {other:?}"),
                }
                r
            } else {
                dev.cmd(cmd).await
            };
            match r {
                Ok(m) => {
                    made = m;
                    ok = true;
                }
                Err(e) => {
                    assert!(refused(&e), "{}: {step:?}: {e}", self.devs[d].id);
                    ok = false;
                }
            }
        }
        let last = self.last_op(d).await;
        if ok {
            let after = self.rows(d).await;
            if let Some((then, page)) = then
                && kill.is_none()
            {
                self.compare_undone(d, &then, &before, &after, page.as_deref());
            }
            self.note(d, note, made, &before, &after).await;
        }
        if let Some(from) = during {
            let news = self.seen[from].clone();
            self.seen[d].extend(news);
        }
        if ok && last > before_op && !matches!(step, Step::Undo { .. } | Step::Purge { .. }) {
            self.did[d].push((before_op + 1, last));
            let was = during.is_none().then(|| before.clone());
            self.was[d].resize(self.did[d].len() - 1, None);
            self.was[d].push(was);
        }
        self.done_to[d] = last;
        ok
    }

    async fn has_draft(&self, d: usize) -> bool {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM block_drafts)")
            .fetch_one(&self.devs[d].pool)
            .await
            .unwrap()
    }

    /// What `step` asks of the app, given what the device shows.
    async fn plan(
        &mut self,
        d: usize,
        step: &Step,
        rows: &BTreeMap<String, Row>,
    ) -> Option<(Cmd, Note)> {
        let live = |t: Target| {
            let id = self.target(t)?;
            let row = rows.get(id.as_str()).filter(|r| r.trashed.is_none())?;
            Some((id, row.clone()))
        };
        Some(match step {
            Step::Insert { b, at, tok, .. } => {
                let (id, row) = live(Target::Block(*b))?;
                let mut text: Vec<char> = row.text.chars().collect();
                text.insert((*at).min(text.len()), *tok);
                let note = Note::Insert(id.to_string(), *tok);
                (Cmd::Edit(id, row.text, text.into_iter().collect()), note)
            }
            Step::Draft { b, tok, .. } => {
                let (id, row) = live(Target::Block(*b))?;
                if self.drafts[d].is_some() {
                    return None;
                }
                let text = format!("{}{tok}", row.text);
                let note = Note::Draft(id.to_string(), *tok);
                (Cmd::Draft(id, row.text, text), note)
            }
            Step::Erase { b, tok, .. } => {
                let (id, row) = live(Target::Block(*b))?;
                if !row.text.contains(*tok) {
                    return None;
                }
                let text = row.text.replace(*tok, "");
                let note = Note::Erase(id.to_string(), *tok);
                (Cmd::Edit(id, row.text, text), note)
            }
            Step::Set { b, key, v, .. } => {
                let (id, _) = live(Target::Block(*b))?;
                let note = Note::Slot(id.to_string(), KEYS[*key], v.clone());
                (Cmd::Set(id, KEYS[*key], v.clone()), note)
            }
            Step::Unset { b, key, .. } => {
                let (id, row) = live(Target::Block(*b))?;
                row.props.get(KEYS[*key])?;
                let note = Note::Slot(id.to_string(), KEYS[*key], String::new());
                (Cmd::Unset(id, KEYS[*key]), note)
            }
            Step::Todo { b, state, .. } => {
                let (id, _) = live(Target::Block(*b))?;
                let note = Note::Slot(id.to_string(), "todo", state.clone());
                (Cmd::Todo(id, state.clone()), note)
            }
            Step::Tag { b, .. } => {
                let (id, row) = live(Target::Block(*b))?;
                let note = Note::Slot(id.to_string(), "tag", (!row.tag).to_string());
                let tag = self.tag.clone();
                self.row(d, tag.as_str()).await?;
                if row.tag {
                    (Cmd::Untag(id, tag), note)
                } else {
                    (Cmd::Tag(id, tag), note)
                }
            }
            Step::Add {
                under, new, tok, ..
            } => {
                let (id, _) = live(*under)?;
                let note = Note::Add(*new, *tok, id.to_string());
                (Cmd::Add(id, tok.to_string()), note)
            }
            Step::Trash { what, .. } => {
                let (id, _) = live(*what)?;
                let note = Note::Trash(id.to_string());
                (Cmd::Trash(id), note)
            }
            Step::Restore { nth, .. } => {
                let mut listed: Vec<(i64, &String)> = rows
                    .iter()
                    .filter_map(|(b, r)| {
                        let above = r
                            .parent
                            .as_ref()
                            .and_then(|p| rows.get(p))
                            .and_then(|p| p.trashed);
                        r.trashed.filter(|at| above != Some(*at)).map(|at| (at, b))
                    })
                    .collect();
                listed.sort_unstable();
                let last = listed.len().checked_sub(1)?;
                let (at, b) = listed[last - (*nth).min(last)];
                (Cmd::Restore(BlockId::from_trusted(b), at), Note::Restore)
            }
            Step::Drag { b, page, slot, .. } => {
                let (id, row) = live(Target::Block(*b))?;
                let (to, there) = live(Target::Page(*page))?;
                if there.space != row.space || row.parent.as_deref() == Some(to.as_str()) {
                    return None;
                }
                let note = Note::Slot(id.to_string(), "parent", to.to_string());
                (Cmd::Drag(id, to, *slot), note)
            }
            Step::Purge { .. } => {
                let root = rows
                    .iter()
                    .filter(|(_, r)| {
                        let above = r.parent.as_ref().and_then(|p| rows.get(p));
                        r.trashed.is_some() && above.is_none_or(|a| a.trashed.is_none())
                    })
                    .max_by_key(|(_, r)| r.trashed)?
                    .0;
                (Cmd::Purge(BlockId::from_trusted(root)), Note::Purge)
            }
            Step::Undo { .. } => {
                let (from, to) = self.did[d].pop()?;
                let ops = (from..=to)
                    .map(|seq| agaric_store::op::OpRef {
                        device_id: self.devs[d].id.into(),
                        seq,
                    })
                    .collect();
                (Cmd::Undo(ops), Note::Diff)
            }
            Step::Back { page, nth, .. } => {
                let (id, _) = live(Target::Page(*page))?;
                let at = self.did[d].len().checked_sub(*nth)?;
                (Cmd::Back(id, self.did[d][at].0 - 1), Note::Diff)
            }
            Step::Compact { keep, .. } => {
                compat::age_ops(&self.devs[d].pool, *keep).await;
                (Cmd::Compact, Note::Nothing)
            }
            Step::Save { .. } => (Cmd::Save, Note::Nothing),
            _ => return None,
        })
    }

    /// Enter into the book what a step that took effect wrote.
    async fn note(
        &mut self,
        d: usize,
        note: Note,
        made: Option<BlockId>,
        before: &BTreeMap<String, Row>,
        after: &BTreeMap<String, Row>,
    ) {
        match note {
            Note::Nothing => {}
            Note::Insert(b, tok) => {
                self.toks.entry(b.clone()).or_default().insert(tok);
                self.wrote(d, &b, "+", tok.to_string());
            }
            Note::Draft(b, tok) => {
                self.toks.entry(b.clone()).or_default().insert(tok);
                self.drafts[d] = Some((b, tok));
            }
            Note::Erase(b, tok) => {
                self.erased.insert(tok);
                self.wrote(d, &b, "-", tok.to_string());
            }
            Note::Slot(b, slot, v) => self.wrote(d, &b, slot, v),
            Note::Add(new, tok, under) => {
                let made = match made {
                    Some(made) => made,
                    // The app was killed before it could answer.
                    None => BlockId::from_trusted(
                        &sqlx::query_scalar::<_, String>("SELECT id FROM blocks WHERE content = ?")
                            .bind(tok.to_string())
                            .fetch_one(&self.devs[d].pool)
                            .await
                            .unwrap(),
                    ),
                };
                self.toks.entry(made.to_string()).or_default().insert(tok);
                self.wrote(d, made.as_str(), "parent", under);
                self.wrote(d, made.as_str(), "+", tok.to_string());
                self.blocks[new] = Some(made);
            }
            Note::Trash(b) => {
                let mut took = vec![b.clone()];
                let mut at = 0;
                while at < took.len() {
                    let below: Vec<String> = before
                        .iter()
                        .filter(|(_, r)| r.parent.as_deref() == Some(took[at].as_str()))
                        .map(|x| x.0.clone())
                        .collect();
                    took.extend(below);
                    at += 1;
                }
                self.covered.extend(took);
                self.wrote(d, &b, "trash", "trashed".into());
            }
            Note::Restore => {
                for (b, r) in before {
                    if r.trashed.is_some() && after.get(b).is_some_and(|r| r.trashed.is_none()) {
                        self.wrote(d, b, "trash", "live".into());
                    }
                }
            }
            Note::Purge => {
                for (b, r) in before.iter().filter(|(b, _)| !after.contains_key(*b)) {
                    self.purged.insert(b.clone());
                    self.thrown.extend(r.text.chars());
                    let mut shown = vec![
                        ("parent", r.parent.clone().unwrap_or_default()),
                        ("todo", r.todo.clone().unwrap_or_default()),
                        ("tag", r.tag.to_string()),
                    ];
                    shown.extend(KEYS.map(|k| (k, r.props.get(k).cloned().unwrap_or_default())));
                    self.thrown_values
                        .extend(shown.into_iter().map(|(s, v)| (b.clone(), s.to_owned(), v)));
                }
            }
            Note::Diff => self.note_diff(d, before, after),
        }
    }

    /// After an undo of the last step, or a page put back, the rows are those of then.
    fn compare_undone(
        &mut self,
        d: usize,
        then: &BTreeMap<String, Row>,
        before: &BTreeMap<String, Row>,
        after: &BTreeMap<String, Row>,
        page: Option<&str>,
    ) {
        let root = |rows: &BTreeMap<String, Row>, b: &str| {
            let mut at = b.to_owned();
            while let Some(p) = rows.get(&at).and_then(|r| r.parent.clone()) {
                at = p;
            }
            at
        };
        for (b, old) in then {
            let Some(new) = after.get(b) else { continue };
            if page.is_some_and(|p| root(then, b) != p || root(before, b) != p) {
                continue;
            }
            let plain = |r: &Row| Row {
                trashed: r.trashed.map(|_| 0),
                ..r.clone()
            };
            if plain(old) != plain(new) {
                self.not_undone.insert(
                    if page.is_some() {
                        "page not put back"
                    } else {
                        "not undone"
                    }
                    .into(),
                    format!(
                        "{} on {}: {:?} not {:?}",
                        self.name(b),
                        self.devs[d].id,
                        new,
                        old
                    ),
                );
            }
        }
    }

    /// What changed on the screen of `d` is what it wrote, knowing what it saw.
    fn note_diff(
        &mut self,
        d: usize,
        before: &BTreeMap<String, Row>,
        after: &BTreeMap<String, Row>,
    ) {
        for (b, new) in after {
            let Some(old) = before.get(b) else { continue };
            for t in old.text.chars().filter(|t| !new.text.contains(*t)) {
                self.erased.insert(t);
                self.wrote(d, b, "-", t.to_string());
            }
            for t in new.text.chars().filter(|t| !old.text.contains(*t)) {
                self.either.insert(t);
            }
            if old.parent != new.parent {
                self.wrote(d, b, "parent", new.parent.clone().unwrap_or_default());
            }
            if old.todo != new.todo {
                self.wrote(d, b, "todo", new.todo.clone().unwrap_or_default());
            }
            if old.tag != new.tag {
                self.wrote(d, b, "tag", new.tag.to_string());
            }
            for key in KEYS {
                let (o, n) = (old.props.get(key), new.props.get(key));
                if o != n {
                    self.wrote(d, b, key, n.cloned().unwrap_or_default());
                }
            }
            match (old.trashed, new.trashed) {
                (Some(_), None) => self.wrote(d, b, "trash", "live".into()),
                (None, Some(_)) => {
                    self.covered.insert(b.clone());
                    let above = new
                        .parent
                        .as_ref()
                        .and_then(|p| Some((before.get(p)?, after.get(p)?)));
                    if above.is_none_or(|(o, n)| !(o.trashed.is_none() && n.trashed.is_some())) {
                        self.wrote(d, b, "trash", "trashed".into());
                    }
                }
                _ => {}
            }
        }
    }

    async fn last_op(&self, d: usize) -> i64 {
        sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?")
            .bind(self.devs[d].id)
            .fetch_one(&self.devs[d].pool)
            .await
            .unwrap()
    }

    /// What was lost, and for each loss what is shown instead.
    async fn verdict(&self) -> BTreeMap<String, String> {
        let mut bad = self.not_undone.clone();
        let rows = self.rows(0).await;
        let mine = shared_rows(&self.devs[0].pool).await;
        for d in &self.devs[1..] {
            let theirs = shared_rows(&d.pool).await;
            if theirs != mine {
                let (x, y) = (format!("{mine:#?}"), format!("{theirs:#?}"));
                let first = x
                    .lines()
                    .zip(y.lines())
                    .position(|(a, b)| a != b)
                    .unwrap_or(0);
                let near = |t: &str| {
                    t.lines()
                        .skip(first.saturating_sub(4))
                        .take(9)
                        .map(str::trim)
                        .collect::<Vec<_>>()
                        .join(" ")
                };
                bad.insert(
                    "devices differ".into(),
                    format!("A: {} || {}: {}", near(&x), d.id, near(&y)),
                );
            }
            for s in &self.spaces {
                if d.engine_view(s) != self.devs[0].engine_view(s) {
                    bad.insert("documents differ".into(), self.name(s));
                }
            }
        }
        for b in self.pages.iter().chain(self.blocks.iter().flatten()) {
            if !rows.contains_key(b.as_str()) && self.purged.contains(b.as_str()) {
                if !self.devs[0].holders(b).is_empty() {
                    bad.insert("purged in the rows only".into(), self.name(b.as_str()));
                }
                continue;
            }
            if !rows.contains_key(b.as_str()) && self.gone.contains(b.as_str()) {
                continue;
            }
            if !rows.contains_key(b.as_str()) {
                bad.insert("block lost".into(), self.name(b.as_str()));
            }
            if self.devs[0].holders(b).len() != 1 {
                bad.insert("not in exactly one document".into(), self.name(b.as_str()));
            }
        }
        for (b, toks) in &self.toks {
            if !rows.contains_key(b) && self.gone.contains(b) {
                continue;
            }
            let Some(r) = rows.get(b) else {
                let kept = |t: &&char| {
                    !self.erased.contains(t) && !self.either.contains(t) && !self.thrown.contains(t)
                };
                if let Some(t) = toks.iter().find(kept) {
                    bad.insert(
                        "text lost to a purge".into(),
                        format!("{t} of {}", self.name(b)),
                    );
                }
                continue;
            };
            let shows = format!("{} reads {:?}", self.name(b), r.text);
            for t in toks {
                if self.either.contains(t) || self.thrown.contains(t) {
                    continue;
                }
                match (
                    self.erased.contains(t),
                    r.text.chars().filter(|c| c == t).count(),
                ) {
                    (false, 0) => {
                        bad.insert("text lost".into(), format!("{t} is gone: {shows}"));
                    }
                    (false, n) if n > 1 => {
                        bad.insert("text doubled".into(), format!("{t}: {shows}"));
                    }
                    (true, n) if n > 0 => {
                        bad.insert("deleted text back".into(), format!("{t}: {shows}"));
                    }
                    _ => {}
                }
            }
        }
        // The writes nobody replaced knowingly, per slot.
        let over: HashSet<usize> = self
            .writes
            .iter()
            .enumerate()
            .filter(|(n, _)| !self.rewound.contains(n))
            .flat_map(|(_, w)| w.over.iter().copied())
            .collect();
        let mut top: BTreeMap<(&str, &'static str), BTreeSet<&str>> = BTreeMap::new();
        let mut firm: HashSet<(&str, &'static str)> = HashSet::new();
        for (n, w) in self.writes.iter().enumerate() {
            if !over.contains(&n) {
                if !self.rewound.contains(&n) {
                    firm.insert((&w.block, w.slot));
                }
                top.entry((&w.block, w.slot)).or_default().insert(&w.value);
            }
        }
        for ((b, slot), ok) in top {
            if slot == "+" || slot == "-" || !firm.contains(&(b, slot)) {
                continue;
            }
            let Some(r) = rows.get(b) else {
                let unseen = ok.iter().any(|v| {
                    !self
                        .thrown_values
                        .contains(&(b.to_owned(), slot.to_owned(), (*v).to_owned()))
                });
                if unseen && !matches!(slot, "trash" | "space") {
                    bad.insert(
                        format!("{slot} lost to a purge"),
                        format!("{}: {ok:?}", self.name(b)),
                    );
                }
                continue;
            };
            // What a purge would have taken is kept under a page of its own in the Trash.
            if slot == "parent"
                && (self.purged.contains(b) || ok.iter().any(|v| self.purged.contains(*v)))
            {
                continue;
            }
            let now = match slot {
                "parent" => r.parent.clone().unwrap_or_default(),
                "space" => r.space.clone().unwrap_or_default(),
                "todo" => r.todo.clone().unwrap_or_default(),
                "tag" => r.tag.to_string(),
                "trash" => {
                    if ok.len() == 1 && ok.contains("trashed") && r.trashed.is_none() {
                        bad.insert("deleted block back".into(), self.name(b));
                    }
                    continue;
                }
                key => r.props.get(key).cloned().unwrap_or_default(),
            };
            if matches!(slot, "todo" | "tag" | "kind" | "stage")
                && std::env::var("PROBE_ALL").is_err()
                && self.split.contains(&(b.to_owned(), slot == "tag"))
            {
                continue;
            }
            // Ships as is: what a third device drags out of a purge ends in the Trash.
            if slot == "parent" && self.devs.len() > 2 && !now.is_empty() && self.name(&now) == now
            {
                continue;
            }
            if !ok.contains(now.as_str()) {
                let want: Vec<String> = ok.iter().map(|v| self.name(v)).collect();
                bad.insert(
                    format!("{slot} lost"),
                    format!("{}: {:?}, not {want:?}", self.name(b), self.name(&now)),
                );
            }
        }
        for (b, r) in &rows {
            let mut up = Some(b.clone());
            let mut touched = false;
            while let Some(x) = up {
                // A page no device made by hand is the one a purge leaves for what it had not seen.
                let made_by_a_purge = !self.purged.is_empty()
                    && !self
                        .pages
                        .iter()
                        .chain(self.blocks.iter().flatten())
                        .any(|k| k.as_str() == x);
                touched |= self.covered.contains(&x) || made_by_a_purge;
                up = rows.get(&x).and_then(|r| r.parent.clone());
            }
            if r.trashed.is_some() && !touched {
                bad.insert("live block in the Trash".into(), self.name(b));
            }
        }
        bad
    }
}

/// What differs between this build and the release the upgrade starts from.
mod compat {
    use super::*;
    pub(super) async fn before_open(path: &Path) {
        crate::db::snapshot_restore::restore_pending(&path.join("notes.db"))
            .await
            .unwrap();
    }
    pub(super) async fn save_draft(
        pool: &SqlitePool,
        me: &str,
        b: &BlockId,
        text: &str,
        base: &str,
    ) -> Result<(), AppError> {
        agaric_engine::draft::save_draft(pool, me, b.as_str(), text, Some(base)).await
    }
    pub(super) async fn compact(pool: &SqlitePool, mat: &Materializer) -> Result<(), AppError> {
        c::compaction::save_engines_then_compact(pool, mat, 90)
            .await
            .map(drop)
    }
    /// Every op but the newest `keep` was written 400 days ago.
    pub(super) async fn age_ops(pool: &SqlitePool, keep: i64) {
        let mut tx = pool.begin().await.unwrap();
        agaric_store::op_log::enable_op_log_mutation_bypass(&mut tx)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE op_log SET created_at = created_at - ?1 WHERE created_at > ?2 AND rowid NOT IN \
             (SELECT rowid FROM op_log WHERE is_replicated = 0 ORDER BY seq DESC LIMIT ?3)",
        )
        .bind(400 * DAY)
        .bind(chrono::Utc::now().timestamp_millis() - 200 * DAY)
        .bind(keep)
        .execute(&mut *tx)
        .await
        .unwrap();
        agaric_store::op_log::disable_op_log_mutation_bypass(&mut tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    pub(super) async fn catch_up(to: &Device, from: &Device) -> Result<(), AppError> {
        use agaric_sync::sync_protocol::loro_sync::{
            ApplyOutcome, apply_remote, prepare_outgoing_for_pool, sweep_deferred_purges_if_last,
        };
        let (mine, theirs) = (
            &to.mat.loro_state().registry,
            &from.mat.loro_state().registry,
        );
        for space in theirs.space_ids() {
            let Some(msg) =
                prepare_outgoing_for_pool(&from.pool, theirs, &space, from.id, None).await?
            else {
                continue;
            };
            match apply_remote(&to.pool, mine, to.id, msg).await? {
                ApplyOutcome::Imported { changed_blocks, .. } => {
                    to.mat
                        .enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
                        .await?;
                }
                other => return Err(AppError::InvalidOperation(format!("catch-up: {other:?}"))),
            }
        }
        let swept = sweep_deferred_purges_if_last(&to.pool, mine, to.id, None).await?;
        to.mat
            .enqueue_inbound_sync_rebuilds(&swept.changed, &swept.purged)
            .await
    }
}

async fn world(devices: usize, mode: &str, root: Option<PathBuf>) -> World {
    let tmp = root.is_none().then(|| tempfile::TempDir::new().unwrap());
    let root = root.unwrap_or_else(|| tmp.as_ref().unwrap().path().to_owned());
    let mut devs = Vec::new();
    for id in &IDS[..devices] {
        agaric_store::db::swap_device_clock(agaric_store::db::DeviceClock {
            last_now: 1,
            ..Default::default()
        });
        devs.push(Device::open(id, root.join(id)).await);
    }
    let third = devs[0].space("Third").await;
    let tag = devs[0].tag_block("tag", SPACE_PERSONAL_ULID).await;
    let mut w = World {
        devs,
        _tmp: tmp,
        spaces: vec![
            SPACE_PERSONAL_ULID.into(),
            super::bootstrap::SPACE_WORK_ULID.into(),
            third.to_string(),
        ],
        tag,
        pages: vec![],
        blocks: vec![],
        writes: vec![],
        seen: vec![HashSet::new(); devices],
        toks: HashMap::new(),
        erased: BTreeSet::new(),
        either: BTreeSet::new(),
        purged: HashSet::new(),
        thrown: BTreeSet::new(),
        thrown_values: HashSet::new(),
        did: vec![vec![]; devices],
        done_to: vec![0; devices],
        covered: HashSet::new(),
        rewound: HashSet::new(),
        gone: HashSet::new(),
        backups: vec![vec![]; devices],
        drafts: vec![None; devices],
        n: 0,
        was: vec![vec![]; devices],
        not_undone: BTreeMap::new(),
        unindexed: BTreeSet::new(),
        split: BTreeSet::new(),
    };
    for p in 0..2 {
        let page = w.devs[0]
            .page(&format!("Page {p}"), SPACE_PERSONAL_ULID)
            .await;
        w.pages.push(page.clone());
        w.wrote(0, page.as_str(), "space", SPACE_PERSONAL_ULID.into());
        for _ in 0..2 {
            w.n += 1;
            let tok = char::from_u32(0x4E00 + w.n as u32).unwrap();
            let b = w.devs[0]
                .cmd(Cmd::Add(page.clone(), tok.to_string()))
                .await
                .unwrap()
                .unwrap();
            w.toks.entry(b.to_string()).or_default().insert(tok);
            w.blocks.push(Some(b.clone()));
            w.wrote(0, b.as_str(), "parent", page.to_string());
            w.wrote(0, b.as_str(), "+", tok.to_string());
        }
    }
    for i in 0..devices {
        w.done_to[i] = w.last_op(i).await;
    }
    // With `late` the third device is paired only when it first syncs.
    let early = if mode.contains("late") {
        devices - 1
    } else {
        devices
    };
    for i in 1..early {
        for (to, from) in [(i, 0), (0, i)] {
            w.run(&Step::Pull {
                to,
                from,
                cut: None,
            })
            .await;
        }
    }
    w
}

/// What the app gets to in its own time: the owed rows of the retry queue, the daily
/// page-id backstop, and for `all` every rebuild there is.
async fn owed_work(dev: &Device, all: bool) {
    dev.mat.flush_background().await.unwrap();
    if all {
        sqlx::query("DELETE FROM app_settings WHERE key LIKE 'derivation.%'")
            .execute(&dev.pool)
            .await
            .unwrap();
        crate::boot_cache_gating(dev.pool.clone(), dev.pool.clone(), dev.mat.clone()).await;
        dev.mat
            .try_enqueue_background(crate::materializer::MaterializeTask::RebuildPagesCache)
            .unwrap();
    }
    crate::maintenance::enqueue_rebuild_page_ids(&dev.mat).unwrap();
    dev.mat.flush_background().await.unwrap();
    for _ in 0..3 {
        sqlx::query("UPDATE materializer_retry_queue SET next_attempt_at = 0")
            .execute(&dev.pool)
            .await
            .unwrap();
        crate::materializer::retry_queue::sweep_once(&dev.pool, &dev.pool, &dev.mat)
            .await
            .unwrap();
        dev.mat.flush_background().await.unwrap();
    }
    if all {
        dev.mat
            .try_enqueue_background(crate::materializer::MaterializeTask::RebuildPagesCacheCounts)
            .unwrap();
        dev.mat.flush_background().await.unwrap();
    }
}

async fn finish(mut w: World) -> BTreeMap<String, String> {
    let devices = w.devs.len();
    for d in 0..devices {
        if w.drafts[d].is_some() {
            w.run(&Step::Restart { d, boot: None }).await;
        }
    }
    for _ in 0..4 {
        for to in 0..devices {
            for from in (0..devices).filter(|f| *f != to) {
                w.run(&Step::Pull {
                    to,
                    from,
                    cut: None,
                })
                .await;
            }
        }
    }
    for (d, dev) in w.devs.iter().enumerate() {
        owed_work(dev, w.unindexed.contains(&d)).await;
    }
    let mut bad = w.verdict().await;
    let today = chrono::Local::now().date_naive();
    for d in &w.devs {
        let report = c::reconciliation::settled_reconciliation_report(&d.pool, &d.mat, None, today)
            .await
            .unwrap();
        for s in report.samples.unwrap_or_default() {
            if s.artefact == "pages_cache.last_edited_ms" {
                continue;
            }
            // Ships as is: what arrives in a page already in the Trash stays indexed.
            if matches!(&*s.artefact, "fts_blocks.row" | "block_tag_inherited.row")
                && s.expected.contains("tombstoned")
            {
                KNOWN.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            let what = format!(
                "{} on {}: {} is {}, not {}",
                s.artefact,
                d.id,
                w.name(&s.key),
                s.actual,
                s.expected
            );
            bad.insert(format!("check: {}", s.artefact), what);
        }
    }
    for d in &w.devs {
        d.mat.shutdown();
    }
    bad
}
fn block_on<T>(f: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(f)
}
/// Losses of `f`, with a panic as one kind of its own.
fn caught<T: Default>(
    f: impl FnOnce() -> (BTreeMap<String, String>, T),
) -> (BTreeMap<String, String>, T) {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|e| {
        let msg = e
            .downcast_ref::<String>()
            .cloned()
            .or_else(|| e.downcast_ref::<&str>().map(|s| (*s).to_owned()))
            .unwrap_or_default();
        let msg: String = msg.chars().take(110).collect();
        (
            BTreeMap::from([(format!("panic: {msg}"), String::new())]),
            T::default(),
        )
    })
}

/// 0: something is lost, or devices, rows and document differ. 1: a derived
/// table is out of date. 2: a value on a block another device deleted for good,
/// which today's rule gives up knowingly.
fn class(kind: &str) -> usize {
    if kind.starts_with("check: engine.") {
        0
    } else if kind.starts_with("check: ") {
        1
    } else if kind.ends_with("lost to a purge")
        && !kind.starts_with("text")
        && !kind.starts_with("tag")
    {
        2
    } else {
        0
    }
}
fn worst(bad: &BTreeMap<String, String>) -> usize {
    bad.keys().map(|k| class(k)).min().unwrap_or(3)
}

fn told(steps: &[Step]) -> String {
    let dev = |d: &usize| ["A", "B", "C"][*d];
    let t = |t: &Target| match t {
        Target::Page(p) => format!("page{p}"),
        Target::Block(b) => format!("block{b}"),
    };
    let start = |b: &Option<i64>| match b {
        Some(n) => format!(", that start is killed after {n} commits, started again"),
        None => ", started again".to_owned(),
    };
    steps
        .iter()
        .map(|s| match s {
            Step::Insert { d, b, tok, .. } => format!("{} types {tok} in block{b}", dev(d)),
            Step::Draft { d, b, tok } => format!("{} types {tok} in block{b}, not saved", dev(d)),
            Step::Erase { d, b, tok } => format!("{} erases {tok} in block{b}", dev(d)),
            Step::Set { d, b, key, v } => format!("{} sets {}={v} on block{b}", dev(d), KEYS[*key]),
            Step::Unset { d, b, key } => format!("{} removes {} from block{b}", dev(d), KEYS[*key]),
            Step::Todo { d, b, state } => format!("{} marks block{b} {state}", dev(d)),
            Step::Tag { d, b } => format!("{} toggles the tag on block{b}", dev(d)),
            Step::Add { d, under, new, .. } => {
                format!("{} adds block{new} under {}", dev(d), t(under))
            }
            Step::Trash { d, what } => format!("{} deletes {}", dev(d), t(what)),
            Step::Restore { d, nth } => format!("{} restores deletion {nth} from last", dev(d)),
            Step::Drag { d, b, page, .. } => format!("{} drags block{b} to page{page}", dev(d)),
            Step::Undo { d } => format!("{} undoes its last step", dev(d)),
            Step::Purge { d } => format!("{} deletes the last deleted for good", dev(d)),
            Step::Back { d, page, nth } => {
                format!("{} puts page{page} back to {nth} steps ago", dev(d))
            }
            Step::Compact { d, keep } => format!("{} compacts all but {keep} ops", dev(d)),
            Step::Save { d } => format!("{} saves its documents", dev(d)),
            Step::Clock { d, ms } => format!("{}'s clock is {}s off", dev(d), ms / 1000),
            Step::Backup { d } => format!("{} takes a backup", dev(d)),
            Step::Rewind { d, nth } => format!("{} goes back to backup {nth} from last", dev(d)),
            Step::Pull {
                to,
                from,
                cut: None,
            } => format!("{} syncs from {}", dev(to), dev(from)),
            Step::Pull {
                to,
                from,
                cut: Some(n),
            } => {
                format!(
                    "{} syncs from {}, broken off after {n} messages",
                    dev(to),
                    dev(from)
                )
            }
            Step::Kill { step, after, boot } => format!(
                "[{}], killed after {after} commits{}",
                told(std::slice::from_ref(step)),
                start(boot)
            ),
            Step::While { to, from, step } => format!(
                "[{}] while {} syncs from {}",
                told(std::slice::from_ref(step)),
                dev(to),
                dev(from)
            ),
            Step::Restart { d, boot } => format!("{} is killed{}", dev(d), start(boot)),
            Step::Level => "all sync".into(),
            Step::Upgrade { kills } => format!("ALL UPGRADE {kills:?}"),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

async fn history(seed: u64, devices: usize, mode: &str) -> (BTreeMap<String, String>, Vec<Step>) {
    let mut rng = Rng(seed);
    let mut steps = Vec::new();
    LAST.lock().unwrap().clear();
    let mut w = if mode.contains("upgrade") {
        let kills = (0..devices).map(|_| boot_kill(&mut rng)).collect();
        let Some((w, old)) = upgraded(devices, mode, Err(seed), &kills).await else {
            VOID.fetch_add(1, Ordering::Relaxed);
            return (BTreeMap::new(), steps);
        };
        steps = old;
        steps.push(Step::Upgrade { kills });
        LAST.lock().unwrap().clone_from(&steps);
        w
    } else {
        world(devices, mode, None).await
    };
    some(&mut w, &mut steps, &mut rng, devices, mode).await;
    (finish(w).await, steps)
}

static KNOWN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static VOID: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Devices the last release's build (`PROBE_OLD`) wrote and left, started under this
/// one. `None` when that build had lost something before the devices were level.
async fn upgraded(
    devices: usize,
    mode: &str,
    from: Result<&[Step], u64>,
    kills: &Vec<Option<i64>>,
) -> Option<(World, Vec<Step>)> {
    let tmp = tempfile::TempDir::new().unwrap();
    let mut old = std::process::Command::new(std::env::var_os("PROBE_OLD").unwrap());
    old.args([
        "--ignored",
        "--exact",
        "spaces::everyday_probe::everyday_old",
        "--test-threads=1",
    ])
    .env("OLD_OUT", tmp.path())
    .env(
        "OLD_WORLD",
        serde_json::to_string(&(devices, mode)).unwrap(),
    );
    match from {
        Ok(steps) => old.env("OLD_STEPS", serde_json::to_string(steps).unwrap()),
        Err(seed) => old.env("OLD_SEED", seed.to_string()),
    };
    let out = old.output().unwrap();
    assert!(
        out.status.success(),
        "OLD BUILD: {}",
        String::from_utf8_lossy(&out.stdout)
            .chars()
            .take(1500)
            .collect::<String>()
    );
    let json = std::fs::read_to_string(tmp.path().join("world.json")).ok()?;
    let mut w: World = serde_json::from_str(&json).unwrap();
    let steps =
        serde_json::from_str(&std::fs::read_to_string(tmp.path().join("steps.json")).unwrap())
            .unwrap();
    w.was = vec![vec![]; devices];
    for (n, x) in w.writes.iter().enumerate() {
        if !matches!(x.slot, "todo" | "tag" | "kind" | "stage") {
            continue;
        }
        let tag = x.slot == "tag";
        let met = |(m, y): (usize, &Write)| {
            y.block == x.block
                && (y.slot == "tag") == tag
                && matches!(y.slot, "todo" | "tag" | "kind" | "stage")
                && w.seen.iter().all(|s| s.contains(&m))
        };
        if !w.seen.iter().all(|s| s.contains(&n)) && !w.writes.iter().enumerate().any(met) {
            w.split.insert((x.block.clone(), tag));
        }
    }
    for (d, kill) in kills.iter().enumerate() {
        agaric_store::db::swap_device_clock(agaric_store::db::DeviceClock {
            last_now: 1,
            ..Default::default()
        });
        let dir = tmp.path().join(IDS[d]);
        if let Some(kill) = kill {
            first_start_killed(IDS[d], &dir, *kill).await;
        }
        w.devs.push(Device::open(IDS[d], dir).await);
        w.settle_draft(d).await;
        w.done_to[d] = w.last_op(d).await;
    }
    w._tmp = Some(tmp);
    Some((w, steps))
}

/// Killed after `after` commits of the first start, migrations not counted.
async fn first_start_killed(id: &str, dir: &Path, after: i64) {
    let left = Arc::new(AtomicI64::new(i64::MAX));
    let died = Arc::new(tokio::sync::Notify::new());
    let pool = open_pool(dir, &left, &died).await;
    left.store(after, Ordering::SeqCst);
    if let Some(Ok(mat)) = unless_killed(&died, boot(&pool, id)).await {
        mat.shutdown();
    }
    left.store(0, Ordering::SeqCst);
    pool.close().await;
}

/// The part of an upgrade history the last release's build lives: `OLD_SEED` or
/// `OLD_STEPS`. Leaves the devices' folders, the book and the steps in `OLD_OUT`.
#[test]
#[ignore = "scratch probe"]
fn everyday_old() {
    let out = PathBuf::from(std::env::var_os("OLD_OUT").unwrap());
    let (devices, mode): (usize, String) =
        serde_json::from_str(&std::env::var("OLD_WORLD").unwrap()).unwrap();
    let mode = mode
        .replace("backup", "")
        .replace("back", "")
        .replace("late", "");
    block_on(async {
        let mut w = world(devices, &mode, Some(out.clone())).await;
        let mut steps = Vec::new();
        let level = async |w: &mut World| {
            w.run(&Step::Level).await;
            w.verdict().await.is_empty()
        };
        if let Ok(json) = std::env::var("OLD_STEPS") {
            let given: Vec<Step> = serde_json::from_str(&json).unwrap();
            for s in given {
                if matches!(s, Step::Level) {
                    if !level(&mut w).await {
                        return;
                    }
                    steps.push(s);
                } else if w.run(&s).await {
                    steps.push(s);
                }
            }
            if !steps.iter().any(|s| matches!(s, Step::Level)) {
                return;
            }
        } else {
            let mut rng = Rng(std::env::var("OLD_SEED").unwrap().parse::<u64>().unwrap() ^ 0xA5A5);
            some(
                &mut w,
                &mut steps,
                &mut rng,
                devices,
                &format!("{mode}-whole"),
            )
            .await;
            if !level(&mut w).await {
                return;
            }
            steps.push(Step::Level);
            // What the last release wrote and did not sync.
            for d in 0..devices {
                for _ in 0..rng.below(6) {
                    if let Some(s) = w.choose(d, &mode, &mut rng).await {
                        take(&mut w, &mut steps, s).await;
                    }
                    if rng.below(6) == 0 {
                        take(&mut w, &mut steps, Step::Save { d }).await;
                    }
                }
            }
        }
        for d in &w.devs {
            d.left.store(0, Ordering::SeqCst);
            d.mat.shutdown();
            d.pool.close().await;
        }
        std::fs::write(
            out.join("steps.json"),
            serde_json::to_string(&steps).unwrap(),
        )
        .unwrap();
        std::fs::write(out.join("world.json"), serde_json::to_string(&w).unwrap()).unwrap();
    });
}

/// The steps taken so far, for a history that ends in a panic.
static LAST: std::sync::Mutex<Vec<Step>> = std::sync::Mutex::new(Vec::new());

async fn take(w: &mut World, steps: &mut Vec<Step>, step: Step) {
    LAST.lock().unwrap().push(step.clone());
    if w.run(&step).await {
        steps.push(step);
    } else {
        LAST.lock().unwrap().pop();
    }
}

fn boot_kill(rng: &mut Rng) -> Option<i64> {
    (rng.below(3) == 0).then(|| rng.below(9) as i64)
}

async fn some(w: &mut World, steps: &mut Vec<Step>, rng: &mut Rng, devices: usize, mode: &str) {
    let has = |m: &str| mode.contains(m);
    for _ in 0..1 + rng.below(4) {
        for i in 0..devices {
            for _ in 0..rng.below(4) {
                if has("clock") && rng.below(5) == 0 {
                    let hour = 3_600_000;
                    let ms = [
                        0,
                        60_000,
                        -60_000,
                        hour,
                        -hour,
                        DAY,
                        -DAY,
                        5 * hour,
                        -3 * DAY,
                    ][rng.below(9)];
                    take(w, steps, Step::Clock { d: i, ms }).await;
                }
                if let Some(mut step) = w.choose(i, mode, rng).await {
                    if has("kill") && rng.below(4) == 0 {
                        step = Step::Kill {
                            step: Box::new(step),
                            after: rng.below(10) as i64,
                            boot: boot_kill(rng),
                        };
                    } else if has("while")
                        && rng.below(4) == 0
                        && !matches!(
                            step,
                            Step::Draft { .. } | Step::Back { .. } | Step::Undo { .. }
                        )
                    {
                        let from = (i + 1 + rng.below(devices - 1)) % devices;
                        step = Step::While {
                            to: i,
                            from,
                            step: Box::new(step),
                        };
                    }
                    take(w, steps, step).await;
                }
                if has("restart") && rng.below(6) == 0 {
                    if rng.below(2) == 0 {
                        take(w, steps, Step::Save { d: i }).await;
                    }
                    let boot = if has("kill") { boot_kill(rng) } else { None };
                    take(w, steps, Step::Restart { d: i, boot }).await;
                }
                if has("compact") && rng.below(6) == 0 {
                    take(
                        w,
                        steps,
                        Step::Compact {
                            d: i,
                            keep: rng.below(6) as i64,
                        },
                    )
                    .await;
                }
                if has("backup") && rng.below(6) == 0 {
                    take(w, steps, Step::Backup { d: i }).await;
                }
                if has("backup") && rng.below(8) == 0 {
                    take(
                        w,
                        steps,
                        Step::Rewind {
                            d: i,
                            nth: rng.below(2),
                        },
                    )
                    .await;
                }
            }
        }
        for _ in 0..rng.below(3) {
            let to = rng.below(devices);
            let from = (to + 1 + rng.below(devices - 1)) % devices;
            let cut = (!has("whole") && rng.below(3) == 0).then(|| rng.below(5));
            let mut step = Step::Pull { to, from, cut };
            if has("kill") && rng.below(3) == 0 {
                step = Step::Kill {
                    step: Box::new(step),
                    after: rng.below(24) as i64,
                    boot: boot_kill(rng),
                };
            }
            take(w, steps, step).await;
        }
    }
}

async fn replay(
    devices: usize,
    mode: &str,
    steps: &[Step],
) -> (BTreeMap<String, String>, Vec<Step>) {
    let at = steps.iter().position(|s| matches!(s, Step::Upgrade { .. }));
    let mut ran = Vec::new();
    let mut w = match at {
        Some(at) => {
            let Step::Upgrade { kills } = &steps[at] else {
                unreachable!()
            };
            let Some((w, _)) = upgraded(devices, mode, Ok(&steps[..at]), kills).await else {
                return (BTreeMap::new(), ran);
            };
            ran.extend_from_slice(&steps[..=at]);
            w
        }
        // A history shortened to one that never upgrades is another one.
        None if mode.contains("upgrade") => return (BTreeMap::new(), ran),
        None => world(devices, mode, None).await,
    };
    for s in &steps[at.map_or(0, |a| a + 1)..] {
        if w.run(s).await {
            ran.push(s.clone());
        }
    }
    (finish(w).await, ran)
}

/// Leave out steps while the history still loses something.
fn shrink(
    devices: usize,
    mode: &str,
    mut steps: Vec<Step>,
) -> (BTreeMap<String, String>, Vec<Step>) {
    let mut last = caught(|| block_on(replay(devices, mode, &steps))).0;
    if last.is_empty() {
        return (last, steps);
    }
    let level = worst(&last);
    let kinds: BTreeSet<String> = last.keys().filter(|k| class(k) == level).cloned().collect();
    loop {
        let before = steps.len();
        let mut i = steps.len();
        while i > 0 {
            i -= 1;
            let mut fewer = steps.clone();
            fewer.remove(i);
            let bad = caught(|| block_on(replay(devices, mode, &fewer))).0;
            if bad.keys().any(|k| kinds.contains(k)) {
                (last, steps) = (bad, fewer);
            }
        }
        // A kill or a break that need not be there.
        for i in 0..steps.len() {
            let plain = match &steps[i] {
                Step::Kill { step, .. } | Step::While { step, .. } => Some((**step).clone()),
                Step::Pull {
                    to,
                    from,
                    cut: Some(_),
                } => Some(Step::Pull {
                    to: *to,
                    from: *from,
                    cut: None,
                }),
                _ => None,
            };
            let Some(plain) = plain else { continue };
            let mut simpler = steps.clone();
            simpler[i] = plain;
            let bad = caught(|| block_on(replay(devices, mode, &simpler))).0;
            if bad.keys().any(|k| kinds.contains(k)) {
                (last, steps) = (bad, simpler);
            }
        }
        if steps.len() == before {
            return (last, steps);
        }
    }
}

/// PROBE="<devices> <mode> <histories> <first seed>", PROBE_SHRINK=n shortens the
/// first n failures. Modes: -pages -purge -restart -undo -whole as before; -kill, -clock,
/// -compact, -backup, -draft, -back, -while, -late.
#[test]
#[ignore = "scratch probe"]
fn everyday_probe() {
    if std::env::var_os("PROBE_LOG").is_some() {
        let _ = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::WARN)
            .with_ansi(false)
            .try_init();
    }
    if let Ok(json) = std::env::var("PROBE_STEPS") {
        let (devices, mode): (usize, String) =
            serde_json::from_str(&std::env::var("PROBE_WORLD").unwrap()).unwrap();
        let steps: Vec<Step> = serde_json::from_str(&json).unwrap();
        println!(
            "REPLAY {} => {:#?}",
            told(&steps),
            block_on(replay(devices, &mode, &steps)).0
        );
        return;
    }
    let cfg = std::env::var("PROBE").unwrap();
    let a: Vec<&str> = cfg.split(' ').collect();
    let (devices, mode, n, first): (usize, &str, u64, u64) = (
        a[0].parse().unwrap(),
        a[1],
        a[2].parse().unwrap(),
        a[3].parse().unwrap(),
    );
    let to_shrink: usize = std::env::var("PROBE_SHRINK").map_or(0, |x| x.parse().unwrap());
    std::panic::set_hook(Box::new(|_| {}));
    let (mut kinds, mut seeds) = (BTreeMap::<String, usize>::new(), Vec::new());
    let mut classes = [0_usize; 4];
    let only: usize = std::env::var("PROBE_CLASS").map_or(2, |x| x.parse().unwrap());
    let t = std::time::Instant::now();
    for seed in first..first + n {
        let (bad, mut steps) = caught(|| block_on(history(seed, devices, mode)));
        classes[worst(&bad)] += 1;
        if bad.is_empty() {
            continue;
        }
        if steps.is_empty() {
            steps.clone_from(&LAST.lock().unwrap());
        }
        let level = worst(&bad);
        println!(
            "SEED {seed} class {level}: {:?}",
            bad.iter()
                .filter(|(k, _)| class(k) == level)
                .collect::<Vec<_>>()
        );
        if level > only {
            continue;
        }
        seeds.push(seed);
        for k in bad.keys() {
            *kinds.entry(k.clone()).or_default() += 1;
        }
        if seeds.len() <= to_shrink {
            let (bad, steps) = shrink(devices, mode, steps);
            println!(
                "SHRUNK seed {seed} to {} steps: {}. => {bad:?}",
                steps.len(),
                told(&steps)
            );
            println!("STEPS {}", serde_json::to_string(&steps).unwrap());
        }
    }
    println!(
        "PROBE void {} trashed-row-indexed {} devices={devices} mode={mode} histories={n} from={first}: something lost or unequal {}, only a derived table stale {}, only a value on a purged block {}, catch-ups {}, {:.0}s",
        VOID.load(Ordering::Relaxed),
        KNOWN.load(Ordering::Relaxed),
        classes[0],
        classes[1],
        classes[2],
        CATCHUPS.load(Ordering::Relaxed),
        t.elapsed().as_secs_f64()
    );
    for (k, v) in kinds {
        println!("   {k}: {v}");
    }
    println!("   failing seeds: {:?}", &seeds[..seeds.len().min(40)]);
}
