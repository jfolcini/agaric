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

use std::collections::HashMap;

use proptest::prelude::*;
use tokio::runtime::Runtime;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::deferred_purges;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::space::SpaceId;

// Each case builds two vaults and runs the real commands and import path.
const CASES: u32 = 48;
const SPACES: usize = 3;
const PAGES: usize = 2;
const KEYS: [&str; 2] = ["kind", "stage"];

/// `block` counts through the blocks the device shows, `under` through its
/// pages and then those blocks.
#[derive(Debug, Clone)]
enum Op {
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

fn a_move() -> impl Strategy<Value = Op> {
    (0..PAGES, 0..SPACES).prop_map(|(page, to)| Op::Move { page, to })
}

fn a_write() -> impl Strategy<Value = Op> {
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

fn a_move_or_a_write() -> impl Strategy<Value = Op> {
    prop_oneof![4 => a_move(), 4 => a_write(), 1 => Just(Op::Undo)]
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
struct Notes {
    pages: Vec<BlockId>,
    blocks: Vec<BlockId>,
    tag: BlockId,
    /// Counts the ops, so each text and value is written once.
    ops: usize,
    /// The last op of each device before the first round.
    before: HashMap<&'static str, i64>,
    /// What was last written of each block's text, properties, task state and
    /// tag: `(block, column or key)` to value.
    written: HashMap<(BlockId, &'static str), Option<String>>,
    /// The parent each device last gave a block of its own, and whether it left
    /// it in the Trash.
    left_at: HashMap<String, (String, bool)>,
    /// The devices that dragged a block: another's block beside it has no
    /// place of its own among the others then.
    dragged: Vec<&'static str>,
    /// The one device that writes on each block; empty when all do on any.
    writer: HashMap<BlockId, &'static str>,
}

/// The blocks a device has, live or in its Trash, and the space of each.
struct Shown {
    live: Vec<(BlockId, Option<String>)>,
    trashed: Vec<(BlockId, i64)>,
}

impl Notes {
    /// The pages of `a`, two blocks on each, before any other device has them.
    async fn on(a: &Device) -> Self {
        let mut notes = Notes {
            pages: Vec::new(),
            blocks: Vec::new(),
            tag: a.tag_block("tag", SPACE_PERSONAL_ULID).await,
            ops: 0,
            before: HashMap::new(),
            written: HashMap::new(),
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
    async fn starts(&mut self, dev: &Device) {
        let last =
            sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?")
                .bind(dev.id)
                .fetch_one(&dev.pool)
                .await
                .unwrap();
        self.before.insert(dev.id, last);
    }

    fn may_write(&self, dev: &Device, block: &BlockId) -> bool {
        self.writer
            .get(block)
            .is_none_or(|writer| *writer == dev.id)
    }

    async fn shown(&self, dev: &Device) -> Shown {
        let mut shown = Shown {
            live: Vec::new(),
            trashed: Vec::new(),
        };
        for block in self
            .blocks
            .iter()
            .filter(|block| self.may_write(dev, block))
        {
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

    async fn run(&mut self, dev: &Device, spaces: &[&str], op: &Op) {
        self.ops += 1;
        let text = format!("{} op {}", dev.id, self.ops);
        let Shown { live, trashed } = self.shown(dev).await;
        let picked = |n: usize| live.get(n % live.len().max(1));
        let mut targets = Vec::new();
        for page in &self.pages {
            let space = dev.row(page).await.and_then(|(_, space)| space);
            targets.push((page.clone(), space));
        }
        targets.extend(live.iter().cloned());
        match *op {
            Op::Move { page, to } => dev.move_page(&self.pages[page], spaces[to]).await,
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
                if from == to {
                    let dragged = dev.try_drag(block, under, slot).await;
                    if dragged {
                        // Dragged to where it is, it changes no row.
                        self.left_at.remove(block.as_str());
                    }
                }
            }
            Op::Edit { block } => {
                if let Some((block, _)) = picked(block) {
                    dev.edit(block, &text).await;
                    self.written.insert((block.clone(), "text"), Some(text));
                }
            }
            Op::Set { block, key } => {
                if let Some((block, _)) = picked(block) {
                    dev.set(block, KEYS[key], &text).await;
                    self.written.insert((block.clone(), KEYS[key]), Some(text));
                }
            }
            Op::Unset { block, key } => {
                if let Some((block, _)) = picked(block)
                    && dev.has_key(block, KEYS[key]).await
                {
                    dev.unset(block, KEYS[key]).await;
                    self.written.insert((block.clone(), KEYS[key]), None);
                }
            }
            Op::Task { block, done } => {
                if let Some((block, _)) = picked(block) {
                    let state = if done { "DONE" } else { "TODO" };
                    dev.task(block, state).await;
                    let state = Some(state.to_owned());
                    self.written.insert((block.clone(), "todo_state"), state);
                }
            }
            Op::Tag { block } => {
                if let Some((block, space)) = picked(block) {
                    if dev.has_tag(block, &self.tag).await {
                        dev.untag(block, &self.tag).await;
                        self.written.insert((block.clone(), "tag"), None);
                    } else if space.as_deref() == Some(SPACE_PERSONAL_ULID) {
                        dev.add_tag(block, &self.tag).await;
                        let tag = Some(self.tag.to_string());
                        self.written.insert((block.clone(), "tag"), tag);
                    }
                }
            }
            Op::Undo => dev.try_undo(self.before[dev.id]).await,
            Op::Trash { block } => {
                if let Some((block, _)) = picked(block) {
                    dev.trash(block).await;
                }
            }
        }
    }

    /// Each page and block is in one doc, once, with its row filed there, and
    /// nothing waits.
    async fn assert_settled(&self, dev: &Device) {
        for block in self.pages.iter().chain(&self.blocks) {
            let holders = dev.holders(block);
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

    async fn assert_written(&self, dev: &Device) {
        for ((block, what), value) in &self.written {
            if !self.may_write(dev, block) {
                continue;
            }
            let shown: Option<String> = sqlx::query_scalar(
                "SELECT CASE ?2 \
                     WHEN 'text' THEN b.content \
                     WHEN 'todo_state' THEN b.todo_state \
                     WHEN 'tag' THEN (SELECT tag_id FROM block_tags WHERE block_id = b.id) \
                     ELSE (SELECT value_text FROM block_properties \
                           WHERE block_id = b.id AND key = ?2) END \
                 FROM blocks b WHERE b.id = ?1",
            )
            .bind(block.as_str())
            .bind(what)
            .fetch_optional(&dev.pool)
            .await
            .unwrap()
            .unwrap_or_else(|| panic!("{}: {block} is gone", dev.id));
            assert_eq!(&shown, value, "{}: {what} of {block}", dev.id);
        }
    }

    /// What `dev` shows of each page, and which blocks are in its Trash.
    async fn read(&self, dev: &Device) -> (Vec<Vec<String>>, Vec<(BlockId, i64)>) {
        let mut outlines = Vec::new();
        for page in &self.pages {
            outlines.push(dev.outline(page).await);
        }
        let mut trashed = self.shown(dev).await.trashed;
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

    /// Undo the last op after `before`, unless another device's write is in its way.
    async fn try_undo(&self, before: i64) {
        let last: Option<i64> = sqlx::query_scalar(
            "SELECT MAX(o.seq) FROM op_log o WHERE o.device_id = ?1 AND o.is_undo = 0 AND o.seq > ?2 \
             AND NOT EXISTS (SELECT 1 FROM op_log u \
                 WHERE u.reverses_device_id = ?1 AND u.reverses_seq = o.seq)",
        )
        .bind(self.id)
        .bind(before)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        let Some(seq) = last else { return };
        // Undo on a block in the Trash stays on this device (#7851).
        let trashed: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM op_log o JOIN blocks b ON b.id = o.block_id \
             WHERE o.device_id = ?1 AND o.seq = ?2 AND o.op_type != 'delete_block' \
             AND b.deleted_at IS NOT NULL)",
        )
        .bind(self.id)
        .bind(seq)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        if trashed {
            return;
        }
        let device_id = self.id.to_owned();
        let op = agaric_store::op::OpRef { device_id, seq };
        match crate::commands::undo_op_inner(&self.pool, self.id, &self.mat, op).await {
            Ok(_)
            | Err(
                AppError::Validation { .. }
                | AppError::InvalidOperation(_)
                | AppError::NotFound(_)
                | AppError::NonReversible { .. },
            ) => {}
            Err(e) => panic!("undo op {seq}: {e}"),
        }
        self.mat.flush_background().await.unwrap();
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

    async fn has_tag(&self, block: &BlockId, tag: &BlockId) -> bool {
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
    a.mat.shutdown();
    b.mat.shutdown();
}

fn run_cases<S, F>(cases: S, run: impl Fn(S::Value) -> F)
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

const DEVICES: [&str; 3] = ["device-A", "device-B", "device-C"];

/// How a pull ends: swept, broken off after so many docs, or with the app
/// killed inside the import of one. It boots again after a kill.
#[derive(Debug, Clone)]
enum End {
    Whole,
    Cut { after: usize, killed: bool },
    KilledIn(usize),
}

#[derive(Debug, Clone)]
enum Step {
    Do(usize, Op),
    Pull {
        by: usize,
        from: usize,
        order: Vec<usize>,
        end: End,
    },
    Restart(usize),
}

fn a_step(mover: BoxedStrategy<Op>, writer: BoxedStrategy<Op>) -> impl Strategy<Value = Step> {
    let end = prop_oneof![
        4 => Just(End::Whole),
        3 => (0..=SPACES, any::<bool>()).prop_map(|(after, killed)| End::Cut { after, killed }),
        1 => (0..SPACES).prop_map(End::KilledIn),
    ];
    let order = Just((0..SPACES).collect::<Vec<_>>()).prop_shuffle();
    let pull = (0..DEVICES.len(), 1..DEVICES.len(), order, end).prop_map(|(by, on, order, end)| {
        let from = (by + on) % DEVICES.len();
        Step::Pull {
            by,
            from,
            order,
            end,
        }
    });
    prop_oneof![
        3 => mover.prop_map(|op| Step::Do(0, op)),
        4 => (1..DEVICES.len(), writer).prop_map(|(dev, op)| Step::Do(dev, op)),
        5 => pull,
        1 => (0..DEVICES.len()).prop_map(Step::Restart),
    ]
}

impl Device {
    /// Import what this device lacks of `space`'s doc.
    async fn receive_news(&self, from: &Device, space: &str) -> Result<(), AppError> {
        let vv = self.registry().loro_vv(&SpaceId::from_trusted(space));
        self.receive(from, space, vv).await
    }

    /// The app is killed inside the import of `space`'s doc: what the import
    /// brought is in the inbox and in no other row.
    async fn die_in_import(&self, from: &Device, space: &str) {
        sqlx::query(
            "CREATE TRIGGER died_7775 BEFORE DELETE ON loro_sync_inbox \
             BEGIN SELECT RAISE(ABORT, 'died in the import'); END",
        )
        .execute(&self.pool)
        .await
        .unwrap();
        let saved: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM loro_doc_delta")
            .fetch_one(&self.pool)
            .await
            .unwrap();
        self.receive_news(from, space)
            .await
            .expect_err("the import dies before its rows commit");
        sqlx::query("DROP TRIGGER died_7775")
            .execute(&self.pool)
            .await
            .unwrap();
        // A failed import, unlike a killed one, saves what the engine took.
        sqlx::query("DELETE FROM loro_doc_delta WHERE id > ?")
            .bind(saved)
            .execute(&self.pool)
            .await
            .unwrap();
    }

    async fn pull_until(&mut self, from: &Device, order: &[&str], end: &End) {
        let landing = match *end {
            End::Whole => order.len(),
            End::Cut { after, .. } | End::KilledIn(after) => after,
        };
        for space in &order[..landing] {
            self.receive_news(from, space).await.unwrap();
        }
        match *end {
            End::Whole => self.end_session().await,
            End::Cut { killed: false, .. } => {}
            End::Cut { killed: true, .. } => self.restart().await,
            End::KilledIn(n) => {
                self.die_in_import(from, order[n]).await;
                self.restart().await;
            }
        }
    }
}

/// Every device pulls from every other, `times` over.
async fn all_pull(devices: &[Device], spaces: &[&str], times: usize) {
    for _ in 0..times {
        for by in devices {
            for from in devices.iter().filter(|from| from.id != by.id) {
                by.pull(from, spaces).await;
            }
        }
    }
}

impl Notes {
    /// The parent of each block `dev` writes on and when it went to the Trash,
    /// the live ones under one parent in their order, unless another device
    /// dragged one.
    async fn own_blocks(&self, dev: &Device) -> Vec<(String, String, Option<i64>)> {
        let own = self
            .blocks
            .iter()
            .filter(|block| self.may_write(dev, block));
        let own = serde_json::to_string(&own.collect::<Vec<_>>()).unwrap();
        sqlx::query_as(
            "SELECT parent_id, id, deleted_at FROM blocks \
             WHERE id IN (SELECT value FROM json_each(?)) \
             ORDER BY deleted_at IS NOT NULL, parent_id, \
                 CASE WHEN deleted_at IS NULL AND ? THEN position END, id",
        )
        .bind(own)
        .bind(self.dragged.iter().all(|by| *by == dev.id))
        .fetch_all(&dev.pool)
        .await
        .unwrap()
    }
}

impl Notes {
    /// What an op of `dev` changed of the places it had `before`.
    async fn note_places(&mut self, dev: &Device, before: &[(String, String, Option<i64>)]) {
        for row in self.own_blocks(dev).await {
            if !before.contains(&row) || !self.left_at.contains_key(&row.1) {
                let (mut parent, id, deleted_at) = row;
                // A delete puts it nowhere: between the halves of a pull it can
                // show an older place.
                let before = before.iter().find(|(_, block, _)| *block == id);
                if let (Some((shown, ..)), Some((left, _))) = (before, self.left_at.get(&id))
                    && *shown == parent
                {
                    parent.clone_from(left);
                }
                self.left_at.insert(id, (parent, deleted_at.is_some()));
            }
        }
    }

    /// A block between the halves of a pull can show one that was deleted: what
    /// is written under it then goes to the Trash with it.
    async fn assert_places(&self, dev: &Device) {
        let deleted = |id: &str| self.left_at.get(id).is_some_and(|(_, deleted)| *deleted);
        for (parent, id, deleted_at) in self.own_blocks(dev).await {
            if deleted_at.is_some() && deleted(&parent) {
                continue;
            }
            if let Some(left) = self.left_at.get(&id) {
                assert_eq!(
                    &(parent, deleted_at.is_some()),
                    left,
                    "{}: {id}'s place",
                    dev.id
                );
            }
        }
    }
}

/// What every case starts from, built once: three devices that have met.
struct Met {
    devices: Vec<Device>,
    third: BlockId,
    notes: Notes,
}

impl Met {
    async fn new(own_blocks: bool) -> Self {
        let mut devices = Vec::new();
        for id in DEVICES {
            devices.push(Device::new(id).await);
        }
        let third = devices[0].space("Third").await;
        let mut notes = Notes::on(&devices[0]).await;
        if own_blocks {
            for (n, block) in notes.blocks.iter().enumerate() {
                notes.writer.insert(block.clone(), DEVICES[1 + n % 2]);
            }
        }
        let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
        all_pull(&devices, &spaces, 1).await;
        for dev in &devices {
            notes.starts(dev).await;
            dev.mat.flush_background().await.unwrap();
            dev.mat.shutdown();
        }
        Self {
            devices,
            third,
            notes,
        }
    }
}

/// `own_blocks`: B and C each write on blocks of their own, and neither loses
/// anything.
async fn run_three(met: &Met, steps: &[Step], own_blocks: bool) {
    let mut devices = Vec::new();
    for dev in &met.devices {
        devices.push(dev.copied().await);
    }
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, met.third.as_str()];
    let mut notes = met.notes.clone();

    let mut between_docs = [false; DEVICES.len()];
    for step in steps {
        let (by, from, order, end) = match step {
            Step::Do(dev, op) => {
                let dev = &devices[*dev];
                if matches!(op, Op::Drag { .. }) {
                    notes.dragged.push(dev.id);
                }
                let before = notes.own_blocks(dev).await;
                notes.run(dev, &spaces, op).await;
                notes.note_places(dev, &before).await;
                continue;
            }
            Step::Restart(dev) => {
                devices[*dev].restart().await;
                continue;
            }
            Step::Pull {
                by,
                from,
                order,
                end,
            } => (*by, *from, order, end),
        };
        let order: Vec<&str> = order.iter().map(|n| spaces[*n]).collect();
        let before = notes.own_blocks(&devices[by]).await;
        let [dev, from] = devices.get_disjoint_mut([by, from]).unwrap();
        dev.pull_until(from, &order, end).await;
        let whole = matches!(end, End::Whole);
        if own_blocks && by > 0 && whole {
            notes.assert_written(dev).await;
            notes.assert_places(dev).await;
            if !between_docs[by] {
                let after = notes.own_blocks(dev).await;
                assert_eq!(after, before, "{}: after a pull", dev.id);
            }
        }
        between_docs[by] = !whole;
    }

    let mut before = Vec::new();
    for dev in &devices {
        before.push(notes.own_blocks(dev).await);
    }
    all_pull(&devices, &spaces, 3).await;
    for (n, dev) in devices.iter().enumerate() {
        if own_blocks && n > 0 {
            notes.assert_written(dev).await;
            notes.assert_places(dev).await;
            if !between_docs[n] {
                let after = notes.own_blocks(dev).await;
                assert_eq!(after, before[n], "{}: at the end", dev.id);
            }
        }
        notes.assert_settled(dev).await;
        assert_same_notes(&devices[0], dev, &spaces).await;
    }
    for dev in &devices {
        dev.mat.shutdown();
    }
}

fn check_three(steps: impl Strategy<Value = Step>, own_blocks: bool) {
    let met = Runtime::new().unwrap().block_on(Met::new(own_blocks));
    let steps = prop::collection::vec(steps, 1..=16);
    run_cases(steps, |steps| {
        let met = &met;
        async move { run_three(met, &steps, own_blocks).await }
    });
}

#[test]
fn three_devices_whose_syncs_break_off_converge_7775() {
    let any = || a_move_or_a_write().boxed();
    check_three(a_step(any(), any()), false);
}

#[test]
fn nothing_two_devices_write_on_moved_pages_is_lost_when_syncs_break_off_7775() {
    check_three(a_step(a_move().boxed(), a_write().boxed()), true);
}

#[test]
fn nothing_two_devices_write_on_pages_all_three_move_is_lost_7775() {
    let any = prop_oneof![a_move(), a_write()].boxed();
    check_three(a_step(a_move().boxed(), any), true);
}
