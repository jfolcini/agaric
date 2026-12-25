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

use std::collections::{BTreeMap, HashMap, HashSet};

use proptest::prelude::*;
use tokio::runtime::Runtime;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::deferred_purges;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;

// Each case builds two vaults and runs the real commands and import path.
const CASES: u32 = 48;
const SPACES: usize = 3;
const PAGES: usize = 2;
/// The last is defined in the first and third space only, so a move to the
/// second leaves its values behind.
const KEYS: [&str; 3] = ["kind", "stage", "level"];

/// `block` counts through the blocks the device shows, `under` through its
/// pages and then those blocks, and `page` of a move through the pages and
/// then the tag.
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
    /// The block and the ones after it that the device files in its space, as
    /// one selection; to the end, as *Move to page…* does, for no slot.
    DragSeveral {
        block: usize,
        count: usize,
        under: usize,
        slot: Option<i64>,
    },
    /// A page into a page or a block of its space, or out of all of them.
    Nest {
        page: usize,
        under: Option<usize>,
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
    /// Due and repeating from now on: done, it leaves its next occurrence.
    Repeat {
        block: usize,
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
    /// A file added, or one the device added renamed or removed.
    File {
        block: usize,
        change: usize,
    },
    /// An alias of the page given, or taken away where it has it: one of this
    /// device's own, or one both devices give either page.
    Alias {
        page: usize,
    },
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
    (0..=PAGES, 0..SPACES).prop_map(|(page, to)| Op::Move { page, to })
}

fn a_write() -> impl Strategy<Value = Op> {
    let block = || 0..6_usize;
    prop_oneof![
        3 => block().prop_map(|block| Op::Edit { block }),
        3 => block().prop_map(|under| Op::Add { under }),
        4 => (block(), block(), 0..3_i64)
            .prop_map(|(block, under, slot)| Op::Drag { block, under, slot }),
        2 => (block(), 0..2_usize).prop_map(|(block, key)| Op::Set { block, key }),
        1 => (block(), 0..2_usize).prop_map(|(block, key)| Op::Unset { block, key }),
        1 => (block(), any::<bool>()).prop_map(|(block, done)| Op::Task { block, done }),
        2 => block().prop_map(|block| Op::Tag { block }),
        2 => (block(), 0..4_usize).prop_map(|(block, change)| Op::File { block, change }),
        1 => (0..PAGES).prop_map(|page| Op::Alias { page }),
        2 => block().prop_map(|block| Op::Trash { block }),
        1 => Just(Op::Restore),
        4 => a_drag(),
    ]
}

fn a_drag() -> impl Strategy<Value = Op> {
    let block = || 0..8_usize;
    prop_oneof![
        3 => (block(), 1..4_usize, block(), prop::option::of(0..3_i64)).prop_map(
            |(block, count, under, slot)| Op::DragSeveral { block, count, under, slot }
        ),
        2 => (0..PAGES, prop::option::weighted(0.8, block()))
            .prop_map(|(page, under)| Op::Nest { page, under }),
    ]
}

/// What only device A, or only B, ever writes: a text or a property of the
/// other is another one.
fn an_own_write(on_a: bool) -> impl Strategy<Value = Op> {
    let block = || 0..6_usize;
    let key = usize::from(on_a);
    let of_one_device = if on_a {
        (block(), 0..PAGES, 0..3_i64)
            .prop_map(|(block, under, slot)| Op::Drag { block, under, slot })
            .boxed()
    } else {
        prop_oneof![
            (block(), any::<bool>()).prop_map(|(block, done)| Op::Task { block, done }),
            block().prop_map(|block| Op::Repeat { block }),
            block().prop_map(|block| Op::Tag { block }),
            block().prop_map(|block| Op::Set { block, key: 2 }),
        ]
        .boxed()
    };
    prop_oneof![
        2 => block().prop_map(|block| Op::Edit { block }),
        1 => (0..PAGES).prop_map(|under| Op::Add { under }),
        2 => block().prop_map(move |block| Op::Set { block, key }),
        1 => block().prop_map(move |block| Op::Unset { block, key }),
        3 => (block(), 0..4_usize).prop_map(|(block, change)| Op::File { block, change }),
        1 => (0..PAGES).prop_map(|page| Op::Alias { page }),
        2 => of_one_device,
    ]
}

fn a_move_or_an_own_write(on_a: bool) -> impl Strategy<Value = Op> {
    prop_oneof![2 => a_move(), 3 => an_own_write(on_a)]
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

/// Which of what the devices write has to be there in the end.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kept {
    /// They write over each other.
    Unknown,
    /// All of it: A only moves pages, B only writes.
    OfB,
    /// All of it: no text, property or file is written on both.
    OfBoth,
}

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
    kept: Kept,
    dir: tempfile::TempDir,
    /// By file, the device that added it, its block and its name; `None` once
    /// removed.
    files: Vec<(BlockId, &'static str, BlockId, Option<String>)>,
    /// A move has taken a page to the space without the last key's definition.
    left_behind: bool,
    /// By alias, its page and whether it has it.
    aliases: BTreeMap<String, (BlockId, bool)>,
    did: Did,
}

/// Which device did what, as far as the end of the run answers for it.
#[derive(Default)]
struct Did {
    /// The devices that wrote each of [`Notes::written`].
    writers: HashMap<(BlockId, &'static str), HashSet<&'static str>>,
    /// The parent each block was put under last, and the devices that put it
    /// somewhere. `None` once a drag left one where it was: that can win too.
    placed: HashMap<BlockId, Option<(BlockId, HashSet<&'static str>)>>,
    trashed: HashSet<BlockId>,
    /// What went to the Trash with a block it was in. It need not be in it at
    /// the end.
    trashed_inside: HashSet<BlockId>,
    restored: bool,
    undone: bool,
}

impl Did {
    fn place(&mut self, dev: &Device, block: &BlockId, under: &BlockId, moved: bool) {
        let placed = self.placed.entry(block.clone());
        let placed = placed.or_insert_with(|| Some((under.clone(), HashSet::new())));
        if !moved {
            *placed = None;
        } else if let Some((last, devices)) = placed {
            *last = under.clone();
            devices.insert(dev.id);
        }
    }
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
            // One inside another page can be in the Trash with it.
            if let Some(space) = dev.live_in(page).await {
                targets.push((page.clone(), Some(space)));
            } else {
                self.did.trashed_inside.insert(page.clone());
            }
        }
        let pages = targets.clone();
        targets.extend(live.iter().cloned());
        let mut before = std::mem::take(&mut self.written);
        match *op {
            Op::Move { page, to } => {
                let moved = self.pages.get(page).unwrap_or(&self.tag).clone();
                // The app offers the other spaces.
                let there = dev.row(&moved).await.and_then(|(_, space)| space);
                if there.as_deref() != Some(spaces[to]) {
                    dev.move_page_losing_what_it_must(&moved, spaces[to]).await;
                    self.left_behind |= to == 1;
                }
            }
            _ if targets.is_empty() => {}
            Op::Add { under } => {
                let (under, _) = &targets[under % targets.len()];
                let block = dev.block(under, &text).await;
                self.did.place(dev, &block, under, true);
                self.blocks.push(block);
            }
            Op::Restore => {
                self.did.restored = true;
                if let Some((block, at)) = trashed.last() {
                    dev.restore(block, *at).await;
                }
            }
            Op::Drag { block, under, slot } => {
                let (under, to) = &targets[under % targets.len()];
                if let Some((block, from)) = picked(block)
                    && from == to
                    && let Some(moved) = dev.try_drag(block, under, slot).await
                {
                    self.did.place(dev, block, under, moved);
                }
            }
            Op::DragSeveral {
                block,
                count,
                under,
                slot,
            } => {
                let (under, to) = &targets[under % targets.len()];
                let from = block % live.len().max(1);
                let filed_there = live.iter().skip(from).filter(|(_, space)| space == to);
                let several = filed_there.take(count).map(|(block, _)| block.clone());
                for (block, moved) in dev.try_drag_several(several.collect(), under, slot).await {
                    self.did.place(dev, &block, under, moved);
                }
            }
            Op::Nest { page, under } => {
                let under = under.map(|under| &targets[under % targets.len()]);
                if let Some((page, from)) = pages.get(page)
                    && under.is_none_or(|(_, to)| from == to)
                {
                    dev.try_nest(page, under.map(|(under, _)| under)).await;
                }
            }
            Op::Edit { block } => {
                let mine = |(at, _): &(usize, _)| {
                    self.kept != Kept::OfBoth || (at % 2 == 0) == (dev.id == "device-A")
                };
                let texts = self.blocks.iter().enumerate().filter(mine);
                let texts: Vec<BlockId> = texts
                    .map(|(_, id)| id.clone())
                    .filter(|id| live.iter().any(|(block, _)| block == id))
                    .collect();
                if let Some(block) = texts.get(block % texts.len().max(1)) {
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
                    self.find_next_occurrence(dev, &block.clone()).await;
                }
            }
            Op::Repeat { block } => {
                if let Some((block, _)) = picked(block) {
                    dev.repeat(block).await;
                    let rule = Some("daily".to_owned());
                    self.written.insert((block.clone(), "repeat"), rule);
                }
            }
            Op::Tag { block } => {
                if let Some((block, space)) = picked(block) {
                    let tags = dev.row(&self.tag).await.and_then(|(_, space)| space);
                    if dev.has_tag(block, &self.tag).await {
                        dev.untag(block, &self.tag).await;
                        self.written.insert((block.clone(), "tag"), None);
                    } else if *space == tags {
                        dev.add_tag(block, &self.tag).await;
                        let tag = Some(self.tag.to_string());
                        self.written.insert((block.clone(), "tag"), tag);
                    }
                }
            }
            Op::File { block, change } => {
                if let Some((block, _)) = picked(block) {
                    self.change_a_file(dev, &block.clone(), change).await;
                }
            }
            Op::Alias { page } => self.change_an_alias(dev, page).await,
            Op::Undo => {
                self.did.undone = true;
                dev.try_undo(self.before[dev.id]).await;
            }
            Op::Trash { block } => {
                if let Some((block, _)) = picked(block) {
                    dev.trash(block).await;
                    self.did.trashed.insert(block.clone());
                    let gone = self.shown(dev).await.trashed.into_iter();
                    self.did.trashed_inside.extend(gone.map(|(block, _)| block));
                }
            }
        }
        for slot in self.written.keys() {
            let writers = self.did.writers.entry(slot.clone()).or_default();
            writers.insert(dev.id);
        }
        before.extend(std::mem::take(&mut self.written));
        self.written = before;
    }

    /// Of two drags that make a ring, one is given up. `dev` has just pulled.
    async fn give_up_rings(&mut self, dev: &Device) {
        for (block, placed) in &mut self.did.placed {
            if let Some((under, _)) = placed
                && dev
                    .is_under_one_of(under, std::slice::from_ref(block))
                    .await
            {
                *placed = None;
            }
        }
    }

    /// What one device alone did stands, whatever the other one did: its text
    /// and values, the parent it put a block under, and what it deleted. An
    /// undo is not followed.
    async fn assert_what_one_device_did(&mut self, dev: &Device) {
        if self.did.undone {
            return;
        }
        let writers = &self.did.writers;
        self.written.retain(|slot, _| writers[slot].len() == 1);
        self.assert_written(dev).await;
        for (block, placed) in &self.did.placed {
            let Some((under, devices)) = placed else {
                continue;
            };
            let parent: Option<String> =
                sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
                    .bind(block.as_str())
                    .fetch_one(&dev.pool)
                    .await
                    .unwrap();
            if devices.len() == 1 {
                let under = Some(under.to_string());
                assert_eq!(parent, under, "{}: the parent of {block}", dev.id);
            }
        }
        let trashed: Vec<BlockId> = self.did.trashed.iter().cloned().collect();
        let in_trash = self.shown(dev).await.trashed;
        let in_trash: HashSet<BlockId> = in_trash.into_iter().map(|(block, _)| block).collect();
        let inside = self.did.trashed_inside.iter().cloned();
        let deleted: Vec<BlockId> = trashed.iter().cloned().chain(inside).collect();
        for block in &in_trash {
            assert!(
                deleted.contains(block) || dev.is_under_one_of(block, &deleted).await,
                "{}: {block} is in the Trash and no one deleted it",
                dev.id
            );
        }
        if !self.did.restored {
            for block in &trashed {
                assert!(in_trash.contains(block), "{}: {block} is back", dev.id);
            }
        }
    }

    /// The block that completing `done` has just made, if it did.
    async fn find_next_occurrence(&mut self, dev: &Device, done: &BlockId) {
        let beside: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT n.id, n.parent_id FROM blocks n JOIN blocks d ON n.parent_id = d.parent_id \
             WHERE d.id = ? AND n.block_type != 'page'",
        )
        .bind(done.as_str())
        .fetch_all(&dev.pool)
        .await
        .unwrap();
        for (id, parent) in beside {
            let next = BlockId::from_trusted(&id);
            if !self.blocks.contains(&next) {
                let todo = Some("TODO".to_owned());
                self.written.insert((next.clone(), "todo_state"), todo);
                if let Some(parent) = parent {
                    let under = BlockId::from_trusted(&parent);
                    self.did.place(dev, &next, &under, true);
                }
                self.blocks.push(next);
            }
        }
    }

    /// `change` 0 and 1 add a file to `block`, 2 renames the last one `dev`
    /// added and has, 3 removes it.
    async fn change_a_file(&mut self, dev: &Device, block: &BlockId, change: usize) {
        let name = format!("{}-{}.png", dev.id, self.ops);
        if change < 2 {
            let file = dev.attach(self.dir.path(), block, &name).await;
            self.files.push((file, dev.id, block.clone(), Some(name)));
            return;
        }
        let mut last = None;
        for (at, (file, by, _, _)) in self.files.iter().enumerate() {
            if *by == dev.id && dev.has_file(file).await {
                last = Some(at);
            }
        }
        let Some((file, _, _, held)) = last.map(|at| &mut self.files[at]) else {
            return;
        };
        if change == 2 {
            dev.rename_file(file.clone(), &name).await;
            *held = Some(name);
        } else {
            dev.detach(file.clone()).await;
            *held = None;
        }
    }

    async fn change_an_alias(&mut self, dev: &Device, page: usize) {
        let shared = self.kept == Kept::Unknown;
        let alias = if shared {
            "shared".to_owned()
        } else {
            format!("{} of {page}", dev.id)
        };
        let other = self.pages[(page + 1) % PAGES].clone();
        let page = self.pages[page].clone();
        // One inside another page can be in the Trash with it.
        if dev.live_in(&page).await.is_none() {
            return;
        }
        if shared && dev.aliases(&other).await.contains(&alias) {
            return;
        }
        let mut shown = dev.aliases(&page).await;
        let on = !shown.contains(&alias);
        if on {
            shown.push(alias.clone());
        } else {
            shown.retain(|other| *other != alias);
        }
        let shown: Vec<&str> = shown.iter().map(String::as_str).collect();
        dev.set_aliases(&page, &shown).await;
        self.aliases.insert(alias, (page, on));
    }

    async fn assert_files_and_aliases(&self, dev: &Device) {
        for block in &self.blocks {
            let on_it = self.files.iter().filter(|(_, _, on, _)| on == block);
            let mut names: Vec<_> = on_it.filter_map(|(.., name)| name.clone()).collect();
            names.sort_unstable();
            assert_eq!(
                dev.attachments(block).await,
                names,
                "{}: files of {block}",
                dev.id
            );
        }
        for page in &self.pages {
            let given = self
                .aliases
                .iter()
                .filter(|(_, (of, on))| of == page && *on);
            let given: Vec<_> = given.map(|(alias, _)| alias.clone()).collect();
            assert_eq!(
                dev.aliases(page).await,
                given,
                "{}: aliases of {page}",
                dev.id
            );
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
            if shown.is_none() && *what == KEYS[2] && self.left_behind {
                continue;
            }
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
    /// Move it, whatever values the new space's definitions leave behind.
    async fn move_page_losing_what_it_must(&self, page: &BlockId, space: &str) {
        let of = vec![page.clone()];
        let lost = crate::commands::preview_space_move_inner(&self.pool, of, space.to_owned())
            .await
            .unwrap();
        let lost: Vec<_> = lost.iter().map(|l| (l.key.as_str(), l.count)).collect();
        self.move_page_without(page, space, &lost).await;
    }

    async fn repeat(&self, block: &BlockId) {
        let active = super::carried_to_the_new_space_tests::active(block);
        let due = Some("2026-01-05".to_owned());
        crate::commands::set_due_date_inner(&self.pool, self.id, &self.mat, active, due)
            .await
            .unwrap();
        self.set(block, "repeat", "daily").await;
    }

    /// [`Device::drag`], unless `under` is `block` or below it. Returns whether
    /// that put it anywhere else.
    async fn try_drag(&self, block: &BlockId, under: &BlockId, slot: i64) -> Option<bool> {
        let before = self.place_of(block).await;
        let moved = crate::commands::move_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            Some(under.clone()),
            slot,
        )
        .await;
        let moved = match moved {
            Ok(_) => true,
            Err(AppError::Validation { .. } | AppError::InvalidOperation(_)) => false,
            Err(e) => panic!("drag {block} under {under}: {e}"),
        };
        self.mat.flush_background().await.unwrap();
        if !moved {
            return None;
        }
        Some(self.place_of(block).await != before)
    }

    async fn place_of(&self, block: &BlockId) -> (Option<String>, i64) {
        sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// The space of `page`, unless it is in the Trash.
    async fn live_in(&self, page: &BlockId) -> Option<String> {
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ? AND deleted_at IS NULL")
            .bind(page.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }

    /// Drag `blocks` under `under` at once, unless one of them is `under` or
    /// above it. One under another goes with it, as in a selection. Returns
    /// the blocks it dragged, and whether each is anywhere else now.
    async fn try_drag_several(
        &self,
        blocks: Vec<BlockId>,
        under: &BlockId,
        slot: Option<i64>,
    ) -> Vec<(BlockId, bool)> {
        let mut roots = Vec::new();
        for block in &blocks {
            if !self.is_under_one_of(block, &blocks).await {
                roots.push(block.clone());
            }
        }
        let mut before = Vec::new();
        for block in &roots {
            before.push(self.place_of(block).await);
        }
        let slot = slot.unwrap_or(i64::MAX);
        let under = Some(under.clone());
        let moved = crate::commands::move_blocks_batch_inner(
            &self.pool,
            self.id,
            &self.mat,
            roots.clone(),
            under,
            slot,
        );
        match moved.await {
            Ok(_) => {}
            Err(AppError::Validation { .. } | AppError::InvalidOperation(_)) => roots.clear(),
            Err(e) => panic!("drag {blocks:?}: {e}"),
        }
        self.mat.flush_background().await.unwrap();
        let mut dragged = Vec::new();
        for (block, before) in roots.into_iter().zip(before) {
            let moved = self.place_of(&block).await != before;
            dragged.push((block, moved));
        }
        dragged
    }

    async fn is_under_one_of(&self, block: &BlockId, others: &[BlockId]) -> bool {
        sqlx::query_scalar(
            "WITH RECURSIVE above(id, depth) AS ( \
                 SELECT parent_id, 0 FROM blocks WHERE id = ?1 \
                 UNION ALL SELECT b.parent_id, a.depth + 1 FROM above a JOIN blocks b ON b.id = a.id \
                 WHERE a.depth < 100) \
             SELECT EXISTS(SELECT 1 FROM above WHERE id IN (SELECT value FROM json_each(?2)))",
        )
        .bind(block.as_str())
        .bind(serde_json::to_string(others).unwrap())
        .fetch_one(&self.pool)
        .await
        .unwrap()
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

    async fn has_file(&self, file: &BlockId) -> bool {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM attachments WHERE id = ?)")
            .bind(file.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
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

async fn run_case(rounds: &[Round], kept: Kept) {
    let b_only_writes = kept == Kept::OfB;
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let mut notes = Notes {
        pages: Vec::new(),
        blocks: Vec::new(),
        tag: a.tag_block("tag", SPACE_PERSONAL_ULID).await,
        ops: 0,
        before: HashMap::new(),
        written: HashMap::new(),
        kept,
        dir: tempfile::TempDir::new().unwrap(),
        files: Vec::new(),
        left_behind: false,
        aliases: BTreeMap::new(),
        did: Did::default(),
    };
    for n in 0..PAGES {
        let page = a.page(&format!("Page {n}"), SPACE_PERSONAL_ULID).await;
        for text in ["first", "second"] {
            notes.blocks.push(a.block(&page, text).await);
        }
        notes.pages.push(page);
    }
    for space in [spaces[0], spaces[2]] {
        a.define(space, KEYS[2]).await;
    }
    met(&a, &b, &spaces).await;
    for device in [&a, &b] {
        let last = sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
            .bind(device.id)
            .fetch_one(&device.pool)
            .await
            .unwrap();
        notes.before.insert(device.id, last);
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
            notes.give_up_rings(&b).await;
            for op in then {
                notes.run(&b, &spaces, op).await;
            }
            between_docs = true;
        }
        if let Some((a_first, both, order)) = &round.pull {
            let order: Vec<&str> = order.iter().map(|n| spaces[*n]).collect();
            if *a_first {
                a.pull(&b, &order).await;
                notes.give_up_rings(&a).await;
            }
            if !both {
                continue;
            }
            let before = notes.read(&b).await;
            b.pull(&a, &order).await;
            notes.give_up_rings(&b).await;
            if b_only_writes {
                notes.assert_written(&b).await;
                if !between_docs {
                    assert_eq!(notes.read(&b).await, before, "after B's pull");
                }
            }
            between_docs = false;
            a.pull(&b, &order).await;
            notes.give_up_rings(&a).await;
        }
    }
    let before = notes.read(&b).await;
    settle(&a, &b, &spaces).await;
    notes.give_up_rings(&a).await;
    if b_only_writes {
        notes.assert_written(&b).await;
        if !between_docs {
            assert_eq!(notes.read(&b).await, before, "at the end");
        }
    }
    if kept != Kept::Unknown {
        for dev in [&a, &b] {
            notes.assert_written(dev).await;
            notes.assert_files_and_aliases(dev).await;
        }
    }

    for dev in [&a, &b] {
        for block in notes.pages.iter().chain(&notes.blocks) {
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
    assert_same_notes(&a, &b, &spaces).await;
    for page in &notes.pages {
        assert_eq!(b.aliases(page).await, a.aliases(page).await, "{page}");
    }
    notes.assert_what_one_device_did(&a).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

fn check(rounds: impl Strategy<Value = Round>, kept: Kept) {
    let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig {
        cases: CASES,
        source_file: Some(file!()),
        ..ProptestConfig::default()
    });
    let result = runner.run(&prop::collection::vec(rounds, 1..=4), |rounds| {
        Runtime::new().unwrap().block_on(run_case(&rounds, kept));
        Ok(())
    });
    if let Err(failure) = result {
        panic!("{failure}\n{runner}");
    }
}

#[test]
fn two_devices_that_both_move_pages_between_three_spaces_converge_7586() {
    check(round(a_move_or_a_write, a_move_or_a_write), Kept::Unknown);
}

#[test]
fn nothing_written_on_pages_another_device_moves_is_lost_7775() {
    check(round(a_move, a_write), Kept::OfB);
}

#[test]
fn nothing_two_devices_write_beside_each_other_on_pages_both_move_is_lost_7775() {
    let on_a = || a_move_or_an_own_write(true);
    let on_b = || a_move_or_an_own_write(false);
    let whole_pulls = round(on_a, on_b).prop_map(|round| Round {
        cut_off: None,
        ..round
    });
    check(whole_pulls, Kept::OfBoth);
}
