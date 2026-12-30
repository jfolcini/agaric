//! Two devices that each move pages between three spaces, and write on them,
//! end with the same notes however their moves interleave with their pulls.
//!
//! Each round runs a script on A and one on B, neither having seen the
//! other's, and the devices may then pull from each other. After a last few
//! pulls both ways, each page and its blocks are in the space the doc places
//! them in, and rows and docs are equal across the devices.
//!
//! Where A only moves the pages and B only writes on them, B's pages also read
//! as B left them after every pull, whatever space they are in: nothing B did
//! is lost.

use std::collections::HashMap;

use proptest::prelude::*;
use proptest::test_runner::{RngSeed, TestRunner};
use tempfile::TempDir;
use tokio::runtime::Runtime;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::loro::snapshot::{rehydrate_registry, save_all_engines};
use agaric_store::test_support::Part;

// Each case runs the real commands and import path on two vaults.
const CASES: u32 = 48;
const FIXED_SEED: u64 = 1;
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
    /// Whether A pulls first, and whether both then do; `None` when the devices
    /// do not meet this round.
    pull: Option<(bool, bool)>,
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
    (
        prop::collection::vec(on_a(), 0..=2),
        prop::collection::vec(on_b(), 0..=3),
        prop::option::weighted(0.6, (any::<bool>(), prop::bool::weighted(0.8))),
    )
        .prop_map(|(on_a, on_b, pull)| Round { on_a, on_b, pull })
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
}

/// The blocks a device has, live or in its Trash, and the space of each.
struct Shown {
    live: Vec<(BlockId, Option<String>)>,
    trashed: Vec<(BlockId, i64)>,
}

impl Notes {
    async fn shown(&self, dev: &Device) -> Shown {
        let mut shown = Shown {
            live: Vec::new(),
            trashed: Vec::new(),
        };
        for block in &self.blocks {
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
                self.blocks.push(dev.block(under, &text).await);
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
                    dev.try_drag(block, under, slot).await;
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

    async fn assert_written(&self, dev: &Device) {
        for ((block, what), value) in &self.written {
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
            .fetch_one(&dev.pool)
            .await
            .unwrap();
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
    async fn try_drag(&self, block: &BlockId, under: &BlockId, slot: i64) {
        let moved = crate::commands::move_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            Some(under.clone()),
            slot,
        )
        .await;
        match moved {
            Ok(_) | Err(AppError::Validation { .. } | AppError::InvalidOperation(_)) => {}
            Err(e) => panic!("drag {block} under {under}: {e}"),
        }
        self.mat.flush_background().await.unwrap();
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

/// The two vaults every case starts from, built once: building them costs as
/// much as the rounds that follow.
struct Start {
    dir: TempDir,
    third: BlockId,
    notes: Notes,
}

async fn start() -> Start {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let mut notes = Notes {
        pages: Vec::new(),
        blocks: Vec::new(),
        tag: a.tag_block("tag", SPACE_PERSONAL_ULID).await,
        ops: 0,
        before: HashMap::new(),
        written: HashMap::new(),
    };
    for n in 0..PAGES {
        let page = a.page(&format!("Page {n}"), SPACE_PERSONAL_ULID).await;
        for text in ["first", "second"] {
            notes.blocks.push(a.block(&page, text).await);
        }
        notes.pages.push(page);
    }
    met(&a, &b).await;
    let dir = TempDir::new().unwrap();
    for device in [&a, &b] {
        let last = sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
            .bind(device.id)
            .fetch_one(&device.pool)
            .await
            .unwrap();
        notes.before.insert(device.id, last);
        save_all_engines(&device.pool, device.registry()).await;
        device.mat.shutdown();
        sqlx::query("VACUUM INTO ?")
            .bind(dir.path().join(device.id).to_str().unwrap())
            .execute(&device.pool)
            .await
            .unwrap();
    }
    Start { dir, third, notes }
}

async fn started(start: &Start, id: &'static str) -> Device {
    let device = Device::on_a_copy_of(id, &start.dir.path().join(id)).await;
    rehydrate_registry(&device.pool, device.registry(), id)
        .await
        .unwrap();
    device
}

/// `b_only_writes`: A does nothing but move pages, and B nothing but write.
async fn run_case(start: &Start, rounds: &[Round], b_only_writes: bool) {
    let (a, b) = (
        started(start, "device-A").await,
        started(start, "device-B").await,
    );
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, start.third.as_str()];
    let mut notes = start.notes.clone();

    for round in rounds {
        for op in &round.on_a {
            notes.run(&a, &spaces, op).await;
        }
        for op in &round.on_b {
            notes.run(&b, &spaces, op).await;
        }
        let Some((a_first, both)) = round.pull else {
            continue;
        };
        if a_first {
            a.pull(&b).await;
        }
        if both {
            let before = notes.read(&b).await;
            b.pull(&a).await;
            if b_only_writes {
                notes.assert_written(&b).await;
                assert_eq!(notes.read(&b).await, before, "after B's pull");
            }
            a.pull(&b).await;
        }
    }
    let before = notes.read(&b).await;
    settle(&a, &b).await;
    if b_only_writes {
        notes.assert_written(&b).await;
        assert_eq!(notes.read(&b).await, before, "at the end");
    }

    for dev in [&a, &b] {
        for block in notes.pages.iter().chain(&notes.blocks) {
            let space = dev.space_of(block);
            assert!(space.is_some(), "{}: the doc holds {block}", dev.id);
            assert_eq!(
                dev.row(block).await.and_then(|(_, space)| space),
                space,
                "{}: {block}'s row is filed in the space the doc has it in",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

fn check(rounds: impl Strategy<Value = Round>, b_only_writes: bool, part: Part) {
    let mut config = ProptestConfig {
        cases: part.share(CASES),
        source_file: Some(file!()),
        ..ProptestConfig::default()
    };
    // The same histories on every run, so a loss that waits for #7901 does not
    // red an unrelated PR; `PROPTEST_RNG_SEED` searches others.
    let seed = match config.rng_seed {
        RngSeed::Random => FIXED_SEED,
        RngSeed::Fixed(given) => given,
    };
    config.rng_seed = RngSeed::Fixed(seed.wrapping_add(u64::from(part.number)));
    let start = Runtime::new().unwrap().block_on(start());
    let mut runner = TestRunner::new(config);
    let result = runner.run(&prop::collection::vec(rounds, 1..=4), |rounds| {
        Runtime::new()
            .unwrap()
            .block_on(run_case(&start, &rounds, b_only_writes));
        Ok(())
    });
    if let Err(failure) = result {
        panic!("{failure}\n{runner}");
    }
}

fn two_devices_that_both_move_pages_between_three_spaces_converge_7586(part: Part) {
    check(round(a_move_or_a_write, a_move_or_a_write), false, part);
}
agaric_store::in_parts! {
    two_devices_that_both_move_pages_between_three_spaces_converge_7586:
        part_0 part_1 part_2 part_3 part_4 part_5 part_6 part_7 part_8 part_9 part_10
        part_11 part_12 part_13 part_14 part_15
}

fn nothing_written_on_pages_another_device_moves_is_lost_7775(part: Part) {
    check(round(a_move, a_write), true, part);
}
agaric_store::in_parts! {
    nothing_written_on_pages_another_device_moves_is_lost_7775:
        part_0 part_1 part_2 part_3 part_4 part_5 part_6 part_7 part_8 part_9 part_10
        part_11 part_12 part_13 part_14 part_15 part_16 part_17 part_18 part_19 part_20
        part_21 part_22 part_23
}
