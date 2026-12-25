//! Two devices that each move pages between three spaces, and write on them,
//! end with the same notes however their moves interleave with their pulls.
//!
//! Each round runs a script on A and one on B, neither having seen the
//! other's. B may then import some of A's docs in a pull that is cut off, and
//! the devices may pull from each other, the spaces' docs in a random order.
//! After a last few pulls both ways, each page and its blocks are in one
//! space's doc, once, on both devices; its row is filed in that space; rows
//! and docs are equal across the devices; and the integrity check finds no
//! block held twice.
//!
//! Where A only moves the pages and B only writes on them, B's pages also read
//! as B left them after every complete pull, whatever space they are in:
//! nothing B did is lost. A pull cut off after the new space's doc shows A's
//! copy until the next one, so what B then writes is checked by itself.

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use tokio::runtime::Runtime;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::deferred_purges;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use super::two_device_trash_steps::{TrashStep, a_purge, a_trash_step};
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;

// Each case builds two vaults and runs the real commands and import path.
const CASES: u32 = 48;
pub(super) const SPACES: usize = 3;
const PAGES: usize = 2;
const KEYS: [&str; 2] = ["kind", "stage"];

/// `block` counts through the blocks the device shows, `under` through its
/// pages and then those blocks.
#[derive(Debug, Clone)]
pub(super) enum Op {
    Move {
        page: usize,
        to: usize,
    },
    Edit {
        block: usize,
    },
    Add {
        under: usize,
    },
    /// To another place on its page, or under a block of either, when the
    /// device files both in one space.
    Drag {
        block: usize,
        under: usize,
        slot: i64,
    },
    Set {
        block: usize,
        key: usize,
    },
    /// Where the block shows the key.
    Unset {
        block: usize,
        key: usize,
    },
    Task {
        block: usize,
        done: bool,
    },
    /// Added, or taken off where the block has it.
    Tag {
        block: usize,
    },
    Trash {
        block: usize,
    },
    /// The block the device put in the Trash last.
    Restore,
    /// The device's last op it has not undone.
    Undo,
    InTrash(TrashStep),
}

#[derive(Debug, Clone)]
struct Round {
    on_a: Vec<Op>,
    on_b: Vec<Op>,
    /// The docs B imports in a pull that is cut off, and what it writes then.
    cut_off: Option<(Vec<usize>, Vec<Op>)>,
    /// Whether A pulls first, whether both then do, and the order the pulls
    /// import the spaces' docs in; `None` when the devices do not meet this
    /// round.
    pull: Option<(bool, bool, Vec<usize>)>,
}

pub(super) fn a_move() -> impl Strategy<Value = Op> {
    (0..PAGES, 0..SPACES).prop_map(|(page, to)| Op::Move { page, to })
}

pub(super) fn a_write() -> impl Strategy<Value = Op> {
    let block = || 0..6_usize;
    prop_oneof![
        3 => block().prop_map(|block| Op::Edit { block }),
        3 => block().prop_map(|under| Op::Add { under }),
        4 => (block(), block(), 0..3_i64)
            .prop_map(|(block, under, slot)| Op::Drag { block, under, slot }),
        2 => (block(), 0..KEYS.len()).prop_map(|(block, key)| Op::Set { block, key }),
        1 => (block(), 0..KEYS.len()).prop_map(|(block, key)| Op::Unset { block, key }),
        1 => (block(), any::<bool>()).prop_map(|(block, done)| Op::Task { block, done }),
        2 => block().prop_map(|block| Op::Tag { block }),
        2 => block().prop_map(|block| Op::Trash { block }),
        1 => Just(Op::Restore),
    ]
}

pub(super) fn a_move_or_a_write() -> impl Strategy<Value = Op> {
    prop_oneof![4 => a_move(), 4 => a_write(), 1 => Just(Op::Undo)]
}

fn a_write_or_a_trash_step() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => a_write(),
        2 => (0..6_usize).prop_map(|block| Op::Trash { block }),
        1 => Just(Op::Undo),
        5 => a_trash_step().prop_map(Op::InTrash),
    ]
}

fn a_move_or_a_trash_step() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => a_move(),
        7 => a_write_or_a_trash_step(),
        1 => a_purge().prop_map(Op::InTrash),
    ]
}

fn round<A, B>(on_a: impl Fn() -> A, on_b: impl Fn() -> B) -> impl Strategy<Value = Round>
where
    A: Strategy<Value = Op>,
    B: Strategy<Value = Op>,
{
    let docs = || Just((0..SPACES).collect::<Vec<_>>()).prop_shuffle();
    let cut_off = (docs(), 1..SPACES, prop::collection::vec(on_b(), 0..=2)).prop_map(
        |(mut docs, imported, then)| {
            docs.truncate(imported);
            (docs, then)
        },
    );
    (
        prop::collection::vec(on_a(), 0..=2),
        prop::collection::vec(on_b(), 0..=3),
        prop::option::weighted(0.3, cut_off),
        prop::option::weighted(0.6, (any::<bool>(), prop::bool::weighted(0.8), docs())),
    )
        .prop_map(|(on_a, on_b, cut_off, pull)| Round {
            on_a,
            on_b,
            cut_off,
            pull,
        })
}

#[derive(Clone)]
pub(super) struct Notes {
    pub(super) pages: Vec<BlockId>,
    pub(super) blocks: Vec<BlockId>,
    pub(super) tag: BlockId,
    /// Counts the ops, so each text and value is written once.
    pub(super) ops: usize,
    /// The last op of each device before the first round.
    pub(super) before: HashMap<&'static str, i64>,
    /// What was last written of each block's text, properties, task state, tag
    /// and place: `(block, column or key)` to value.
    pub(super) written: Values,
    replaced: Replaced,
    /// The parent each device last gave a block of its own, and whether it left
    /// it in the Trash.
    pub(super) left_at: HashMap<String, (String, bool)>,
    /// The devices that dragged a block: another's block beside it has no
    /// place of its own among the others then.
    pub(super) dragged: Vec<&'static str>,
    /// The one device that writes on each block; empty when all do on any.
    pub(super) writer: HashMap<BlockId, &'static str>,
}

/// The texts and property values a device has written over, each its own. None
/// may be what the devices end with: whoever wrote over it had seen it.
#[derive(Clone, Default)]
struct Replaced {
    values: HashSet<(BlockId, &'static str, String)>,
    /// What each device wrote last.
    last: HashMap<(&'static str, BlockId, &'static str), String>,
    /// Deleted for good on a device: another one's copy can come back with its
    /// page.
    purged: HashSet<BlockId>,
}

impl Replaced {
    fn note(&mut self, dev: &'static str, shown: &Values, written: &Values) {
        for ((block, slot), value) in written {
            if *slot != "text" && !KEYS.contains(slot) {
                continue;
            }
            let last = self.last.remove(&(dev, block.clone(), *slot));
            let shown = shown.get(&(block.clone(), *slot)).cloned().flatten();
            for old in last.into_iter().chain(shown) {
                self.values.insert((block.clone(), *slot, old));
            }
            if let Some(value) = value {
                self.values.remove(&(block.clone(), *slot, value.clone()));
                self.last.insert((dev, block.clone(), *slot), value.clone());
            }
        }
    }
}

pub(super) type Values = HashMap<(BlockId, &'static str), Option<String>>;

/// The blocks a device has, live or in its Trash, and the space of each.
struct Shown {
    live: Vec<(BlockId, Option<String>)>,
    trashed: Vec<(BlockId, i64)>,
}

impl Notes {
    /// The pages of `a`, two blocks on each, before any other device has them.
    pub(super) async fn on(a: &Device) -> Self {
        let mut notes = Notes {
            pages: Vec::new(),
            blocks: Vec::new(),
            tag: a.tag_block("tag", SPACE_PERSONAL_ULID).await,
            ops: 0,
            before: HashMap::new(),
            written: HashMap::new(),
            replaced: Replaced::default(),
            left_at: HashMap::new(),
            dragged: Vec::new(),
            writer: HashMap::new(),
        };
        for n in 0..PAGES {
            let page = a.page(&format!("Page {n}"), SPACE_PERSONAL_ULID).await;
            for text in ["first", "second"] {
                notes.blocks.push(a.block(&page, text).await);
            }
            notes.pages.push(page);
        }
        // What no device writes again must stay too.
        for block in &notes.blocks {
            a.set(block, KEYS[0], "as met").await;
            a.add_tag(block, &notes.tag).await;
            let (set, tag) = ("as met".to_owned(), notes.tag.to_string());
            notes.written.insert((block.clone(), KEYS[0]), Some(set));
            notes.written.insert((block.clone(), "tag"), Some(tag));
        }
        notes
    }

    /// `dev` can undo what it does from now on, and nothing before.
    pub(super) async fn starts(&mut self, dev: &Device) {
        let last = dev.last_op().await;
        self.before.insert(dev.id, last);
    }

    pub(super) fn may_write(&self, dev: &Device, block: &BlockId) -> bool {
        self.writer
            .get(block)
            .is_none_or(|writer| *writer == dev.id)
    }

    async fn shown(&self, dev: &Device) -> Shown {
        let mut shown = Shown {
            live: Vec::new(),
            trashed: Vec::new(),
        };
        let own = self.blocks.iter();
        for block in own.filter(|block| self.may_write(dev, block)) {
            let row: Option<(Option<String>, Option<i64>)> =
                sqlx::query_as("SELECT space_id, deleted_at FROM blocks WHERE id = ?")
                    .bind(block.as_str())
                    .fetch_optional(&dev.pool)
                    .await
                    .unwrap();
            match row {
                Some((space, None)) => shown.live.push((block.clone(), space)),
                Some((_, Some(at))) => shown.trashed.push((block.clone(), at)),
                None => {}
            }
        }
        shown.trashed.sort_by_key(|(_, at)| *at);
        shown
    }

    pub(super) async fn run(&mut self, dev: &Device, spaces: &[&str], op: &Op) {
        let head = dev.last_op().await;
        let shown = self.texts_and_values(dev).await;
        let were_in = self.where_each_is(dev).await;
        self.run_op(dev, spaces, op).await;
        let written = self.writes_after(dev, head).await;
        self.replaced.note(dev.id, &shown, &written);
        for (slot, now) in self.where_each_is(dev).await {
            if dev.under_trashed(&slot.0).await {
                // It goes where that goes.
                self.written.remove(&slot);
            } else if now.as_deref() == Some("the page") && were_in.get(&slot) != Some(&now) {
                // It came out of the Trash with what the op names.
                self.written.insert(slot, now);
            }
        }
        for (slot, parent) in &written {
            if let ((block, "under"), Some(parent)) = (slot, parent) {
                self.forget_the_drag_around(block, parent);
            }
        }
        self.written.extend(written);
        for block in &self.blocks {
            if dev.row(block).await.is_none() {
                self.replaced.purged.insert(block.clone());
            }
        }
    }

    /// `block` went under `parent`, which a drag this device did not show just
    /// then had put under `block`: the two would be a ring, and the later stands.
    fn forget_the_drag_around(&mut self, block: &BlockId, parent: &str) {
        let mut above = parent.to_owned();
        for _ in 0..self.blocks.len() {
            let slot = (BlockId::from_trusted(&above), "under");
            match self.written.get(&slot).cloned().flatten() {
                Some(next) if next == block.as_str() => {
                    self.written.remove(&slot);
                    return;
                }
                Some(next) => above = next,
                None => return,
            }
        }
    }

    async fn where_each_is(&self, dev: &Device) -> Values {
        let blocks = self.pages.iter().chain(&self.blocks);
        let slots: Vec<_> = blocks.map(|block| (block.clone(), "in")).collect();
        dev.values(slots.iter()).await
    }

    async fn texts_and_values(&self, dev: &Device) -> Values {
        let slots: Vec<(BlockId, &str)> = self
            .blocks
            .iter()
            .flat_map(|block| {
                let slots = ["text"].into_iter().chain(KEYS);
                slots.map(|slot| (block.clone(), slot))
            })
            .collect();
        dev.values(slots.iter()).await
    }

    /// No text or property value on `dev` is one a device had written over.
    async fn assert_nothing_replaced_is_back(&self, dev: &Device) {
        for ((block, slot), value) in self.texts_and_values(dev).await {
            if let Some(value) = value
                && !self.replaced.purged.contains(&block)
            {
                let back = self.replaced.values.contains(&(block, slot, value.clone()));
                assert!(!back, "{}: {slot} {value:?} was written over", dev.id);
            }
        }
    }

    async fn run_op(&mut self, dev: &Device, spaces: &[&str], op: &Op) {
        self.ops += 1;
        let text = format!("{} op {}", dev.id, self.ops);
        let Shown { live, trashed } = self.shown(dev).await;
        let picked = |n: usize| live.get(n % live.len().max(1));
        let mut targets = Vec::new();
        for page in &self.pages {
            if !dev.trashed_or_purged(page).await {
                let space = dev.row(page).await.and_then(|(_, space)| space);
                targets.push((page.clone(), space));
            }
        }
        targets.extend(live.iter().cloned());
        if let Op::InTrash(step) = op {
            let shown: Vec<BlockId> = live.into_iter().map(|(block, _)| block).collect();
            return step
                .run(dev, self.before[dev.id], &self.pages, &shown)
                .await;
        }
        if targets.is_empty() {
            return;
        }
        match *op {
            Op::Move { page, to } => {
                let page = &self.pages[page];
                if !dev.trashed_or_purged(page).await {
                    dev.move_page(page, spaces[to]).await;
                }
            }
            Op::Add { under } => {
                let (under, _) = &targets[under % targets.len()];
                let block = dev.block(under, &text).await;
                if !self.writer.is_empty() {
                    self.writer.insert(block.clone(), dev.id);
                }
                self.blocks.push(block);
            }
            Op::Restore => {
                if let Some((block, at)) = trashed.last() {
                    dev.restore(block, *at).await;
                }
            }
            Op::Drag { block, under, slot } => {
                let Some((block, from)) = picked(block) else {
                    return;
                };
                let (under, to) = &targets[under % targets.len()];
                if from == to && dev.try_drag(block, under, slot).await {
                    // Dragged to where it is, it changes no row.
                    self.left_at.remove(block.as_str());
                }
            }
            Op::Edit { block } => {
                if let Some((block, _)) = picked(block) {
                    dev.edit(block, &text).await;
                }
            }
            Op::Set { block, key } => {
                if let Some((block, _)) = picked(block) {
                    dev.set(block, KEYS[key], &text).await;
                }
            }
            Op::Unset { block, key } => {
                if let Some((block, _)) = picked(block)
                    && dev.has_key(block, KEYS[key]).await
                {
                    dev.unset(block, KEYS[key]).await;
                }
            }
            Op::Task { block, done } => {
                if let Some((block, _)) = picked(block) {
                    let state = if done { "DONE" } else { "TODO" };
                    dev.task(block, state).await;
                }
            }
            Op::Tag { block } => {
                if let Some((block, space)) = picked(block) {
                    if dev.has_tag(block, &self.tag).await {
                        dev.untag(block, &self.tag).await;
                    } else if space.as_deref() == Some(SPACE_PERSONAL_ULID) {
                        dev.add_tag(block, &self.tag).await;
                    }
                }
            }
            Op::Undo => {
                dev.try_undo(self.before[dev.id]).await;
            }
            Op::Trash { block } => {
                if let Some((block, _)) = picked(block) {
                    dev.trash(block).await;
                }
            }
            Op::InTrash(_) => unreachable!("run above"),
        }
    }

    /// Each page and block is in one doc, once, with its row filed there, or
    /// deleted for good, and nothing waits.
    pub(super) async fn assert_settled(&self, dev: &Device) {
        for block in self.pages.iter().chain(&self.blocks) {
            let holders = dev.holders(block);
            if dev.row(block).await.is_none() {
                assert_eq!(holders, [""; 0], "{}: {block} was deleted for good", dev.id);
                continue;
            }
            assert_eq!(holders.len(), 1, "{}: one doc holds {block}", dev.id);
            assert_eq!(
                dev.nodes(&holders[0], block),
                1,
                "{}: {block} is in its doc once",
                dev.id
            );
            assert_eq!(
                dev.row(block).await.and_then(|(_, space)| space),
                Some(holders[0].clone()),
                "{}: {block}'s row is filed in the space whose doc holds it",
                dev.id
            );
        }
        assert_eq!(
            deferred_purges(&dev.pool).await,
            Vec::<String>::new(),
            "{}: nothing waits to be swept",
            dev.id
        );
        assert_eq!(
            dev.reported_copies().await,
            Vec::<String>::new(),
            "{}: the integrity check finds no block held twice",
            dev.id
        );
    }

    /// What `dev`'s ops after `head` wrote.
    async fn writes_after(&self, dev: &Device, head: i64) -> Values {
        let slots: Vec<(String, String)> = sqlx::query_as(
            "SELECT block_id, CASE op_type WHEN 'edit_block' THEN 'text' \
                 WHEN 'add_tag' THEN 'tag' WHEN 'remove_tag' THEN 'tag' \
                 WHEN 'create_block' THEN 'in' WHEN 'delete_block' THEN 'in' \
                 WHEN 'restore_block' THEN 'in' WHEN 'move_block' THEN 'under' \
                 ELSE json_extract(payload, '$.key') END AS slot \
             FROM op_log WHERE device_id = ? AND seq > ? AND slot IS NOT NULL",
        )
        .bind(dev.id)
        .bind(head)
        .fetch_all(&dev.pool)
        .await
        .unwrap();
        let mut noted = HashSet::new();
        for (block, slot) in slots {
            let what = ["text", "todo_state", "tag", "in", "under"]
                .into_iter()
                .chain(KEYS);
            if let Some(what) = what.into_iter().find(|what| *what == slot) {
                noted.insert((BlockId::from_trusted(&block), what));
            }
        }
        dev.values(noted.iter()).await
    }

    /// A block left on the page is in the Trash all the same where what it is
    /// under is.
    async fn assert_written(&self, dev: &Device) {
        let mut shown = dev.values(self.written.keys()).await;
        for (slot, value) in &self.written {
            if value.as_deref() == Some("the page") && dev.under_trashed(&slot.0).await {
                shown.insert(slot.clone(), value.clone());
            }
        }
        assert_eq!(shown, self.written, "{}", dev.id);
    }

    /// What `dev` shows of each page, and which blocks are in its Trash.
    async fn read(&self, dev: &Device) -> (Vec<Vec<String>>, Vec<(BlockId, i64)>) {
        let mut outlines = Vec::new();
        for page in &self.pages {
            outlines.push(dev.outline(page).await);
        }
        let mut trashed = self.shown(dev).await.trashed;
        for page in &self.pages {
            let at = dev.trashed_at(page).await;
            trashed.extend(at.map(|at| (page.clone(), at)));
        }
        trashed.sort_by(|(a, _), (b, _)| a.as_str().cmp(b.as_str()));
        (outlines, trashed)
    }
}

impl Device {
    /// [`Device::drag`], unless `under` is `block` or below it.
    async fn try_drag(&self, block: &BlockId, under: &BlockId, slot: i64) -> bool {
        let moved = crate::commands::move_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            Some(under.clone()),
            slot,
        )
        .await;
        self.mat.flush_background().await.unwrap();
        match moved {
            Ok(_) => true,
            Err(AppError::Validation { .. } | AppError::InvalidOperation(_)) => false,
            Err(e) => panic!("drag {block} under {under}: {e}"),
        }
    }

    /// Put `page` last under `under`, unless that is below it, or at the root.
    pub(super) async fn try_nest(&self, page: &BlockId, under: Option<&BlockId>) {
        let (page, under) = (page.clone(), under.cloned());
        let nested = crate::commands::move_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            page,
            under,
            i64::MAX,
        );
        match nested.await {
            Ok(_) | Err(AppError::Validation { .. } | AppError::InvalidOperation(_)) => {}
            Err(e) => panic!("nest a page: {e}"),
        }
        self.mat.flush_background().await.unwrap();
    }

    /// What it has now in each of `slots`.
    pub(super) async fn values(
        &self,
        slots: impl Iterator<Item = &(BlockId, &'static str)>,
    ) -> Values {
        let mut values = HashMap::new();
        for (block, what) in slots {
            let shown: Option<Option<String>> = sqlx::query_scalar(
                "SELECT CASE ?2 \
                     WHEN 'text' THEN b.content \
                     WHEN 'todo_state' THEN b.todo_state \
                     WHEN 'in' THEN iif(b.deleted_at IS NULL, 'the page', 'the Trash') \
                     WHEN 'under' THEN b.parent_id \
                     WHEN 'tag' THEN (SELECT tag_id FROM block_tags WHERE block_id = b.id) \
                     ELSE (SELECT value_text FROM block_properties \
                           WHERE block_id = b.id AND key = ?2) END \
                 FROM blocks b WHERE b.id = ?1",
            )
            .bind(block.as_str())
            .bind(what)
            .fetch_optional(&self.pool)
            .await
            .unwrap();
            values.insert((block.clone(), *what), shown.flatten());
        }
        values
    }

    async fn last_op(&self) -> i64 {
        sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
            .bind(self.id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn moved_a_page(&self, before: i64) -> bool {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM op_log WHERE device_id = ? AND seq > ? \
             AND json_extract(payload, '$.key') = 'space')",
        )
        .bind(self.id)
        .bind(before)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    async fn trashed_at(&self, block: &BlockId) -> Option<i64> {
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
            .flatten()
    }

    async fn under_trashed(&self, block: &BlockId) -> bool {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM blocks b JOIN blocks p ON p.id = b.parent_id \
             WHERE b.id = ? AND p.deleted_at IS NOT NULL)",
        )
        .bind(block.as_str())
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    async fn trashed_or_purged(&self, block: &BlockId) -> bool {
        self.row(block).await.is_none() || self.trashed_at(block).await.is_some()
    }

    async fn has_key(&self, block: &BlockId, key: &str) -> bool {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM block_properties WHERE block_id = ? AND key = ?)",
        )
        .bind(block.as_str())
        .bind(key)
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }

    pub(super) async fn has_tag(&self, block: &BlockId, tag: &BlockId) -> bool {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM block_tags WHERE block_id = ? AND tag_id = ?)",
        )
        .bind(block.as_str())
        .bind(tag.as_str())
        .fetch_one(&self.pool)
        .await
        .unwrap()
    }
}

/// `b_only_writes`: A does nothing but move pages, and B nothing but write.
async fn run_case(rounds: &[Round], b_only_writes: bool) {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let mut notes = Notes::on(&a).await;
    met(&a, &b, &spaces).await;
    for device in [&a, &b] {
        notes.starts(device).await;
    }

    let mut between_docs = false;
    for round in rounds {
        for op in &round.on_a {
            notes.run(&a, &spaces, op).await;
        }
        for op in &round.on_b {
            notes.run(&b, &spaces, op).await;
        }
        if let Some((docs, then)) = &round.cut_off {
            for doc in docs {
                b.import(&a, spaces[*doc]).await;
            }
            for op in then {
                notes.run(&b, &spaces, op).await;
            }
            between_docs = true;
        }
        if let Some((a_first, both, order)) = &round.pull {
            let order: Vec<&str> = order.iter().map(|n| spaces[*n]).collect();
            if *a_first {
                a.pull(&b, &order).await;
            }
            if !both {
                continue;
            }
            let before = notes.read(&b).await;
            b.pull(&a, &order).await;
            if b_only_writes {
                notes.assert_written(&b).await;
                if !between_docs {
                    assert_eq!(notes.read(&b).await, before, "after B's pull");
                }
            }
            between_docs = false;
            a.pull(&b, &order).await;
        }
    }
    let before = notes.read(&b).await;
    settle(&a, &b, &spaces).await;
    if b_only_writes {
        notes.assert_written(&b).await;
        if !between_docs {
            assert_eq!(notes.read(&b).await, before, "at the end");
        }
    }

    for dev in [&a, &b] {
        notes.assert_settled(dev).await;
    }
    assert_same_notes(&a, &b, &spaces).await;
    // Two devices that move one page to one space keep what each wrote after its
    // own move, not before.
    let before = &notes.before;
    if !(a.moved_a_page(before[a.id]).await && b.moved_a_page(before[b.id]).await) {
        notes.assert_nothing_replaced_is_back(&a).await;
    }
    a.mat.shutdown();
    b.mat.shutdown();
}

pub(super) fn run_cases<S, F>(cases: S, run: impl Fn(S::Value) -> F)
where
    S: Strategy,
    F: Future<Output = ()>,
{
    let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig {
        cases: CASES,
        source_file: Some(file!()),
        ..ProptestConfig::default()
    });
    let result = runner.run(&cases, |case| {
        Runtime::new().unwrap().block_on(run(case));
        Ok(())
    });
    if let Err(failure) = result {
        panic!("{failure}\n{runner}");
    }
}

fn check(rounds: impl Strategy<Value = Round>, b_only_writes: bool) {
    let rounds = prop::collection::vec(rounds, 1..=4);
    run_cases(rounds, |rounds| async move {
        run_case(&rounds, b_only_writes).await;
    });
}

#[test]
fn two_devices_that_both_move_pages_between_three_spaces_converge_7586() {
    check(round(a_move_or_a_write, a_move_or_a_write), false);
}

#[test]
fn nothing_written_on_pages_another_device_moves_is_lost_7775() {
    check(round(a_move, a_write), true);
}

#[test]
fn two_devices_that_move_trash_restore_and_undo_converge_7775() {
    check(round(a_move_or_a_trash_step, a_move_or_a_trash_step), false);
}

#[test]
fn nothing_trashed_restored_or_undone_on_a_moved_page_is_lost_7775() {
    check(round(a_move, a_write_or_a_trash_step), true);
}
