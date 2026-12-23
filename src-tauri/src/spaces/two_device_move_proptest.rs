//! Two devices that each move pages between three spaces, and edit them,
//! end with the same notes however their moves interleave with their pulls.
//!
//! Each round runs a script on A and one on B, neither having seen the
//! other's, and then the devices may pull from each other, the spaces' docs
//! in a random order. After a last few pulls both ways, each page and its
//! block is in one space's doc, once, on both devices; its row is filed in
//! that space; rows and docs are equal across the devices; and the integrity
//! check finds no block held twice.

use proptest::prelude::*;
use tokio::runtime::Runtime;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::deferred_purges;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::BlockId;

// Each case builds two vaults and runs the real commands and import path.
const CASES: u32 = 48;
const SPACES: usize = 3;
const PAGES: usize = 2;

#[derive(Debug, Clone)]
enum Op {
    Move {
        page: usize,
        to: usize,
    },
    Edit {
        page: usize,
    },
    /// Drag the page's block under the other page, when the device files
    /// both in one space.
    Drag {
        page: usize,
    },
}

#[derive(Debug, Clone)]
struct Round {
    on_a: Vec<Op>,
    on_b: Vec<Op>,
    /// The order both pulls import the spaces' docs in; `None` when the
    /// devices do not meet this round.
    pull: Option<Vec<usize>>,
}

fn script() -> impl Strategy<Value = Vec<Op>> {
    prop::collection::vec(
        prop_oneof![
            3 => (0..PAGES, 0..SPACES).prop_map(|(page, to)| Op::Move { page, to }),
            1 => (0..PAGES).prop_map(|page| Op::Edit { page }),
            1 => (0..PAGES).prop_map(|page| Op::Drag { page }),
        ],
        0..=2,
    )
}

fn round() -> impl Strategy<Value = Round> {
    (
        script(),
        script(),
        prop::option::weighted(0.6, Just((0..SPACES).collect::<Vec<_>>()).prop_shuffle()),
    )
        .prop_map(|(on_a, on_b, pull)| Round { on_a, on_b, pull })
}

struct Notes {
    pages: Vec<BlockId>,
    children: Vec<BlockId>,
    edits: usize,
}

impl Notes {
    async fn run(&mut self, dev: &Device, spaces: &[&str], op: &Op) {
        match op {
            Op::Move { page, to } => dev.move_page(&self.pages[*page], spaces[*to]).await,
            Op::Edit { page } => {
                self.edits += 1;
                let text = format!("{} edit {}", dev.id, self.edits);
                dev.edit(&self.children[*page], &text).await;
            }
            Op::Drag { page } => {
                let (block, target) = (&self.children[*page], &self.pages[(*page + 1) % PAGES]);
                let space =
                    |row: Option<(String, Option<String>)>| row.and_then(|(_, space)| space);
                if space(dev.row(block).await) != space(dev.row(target).await) {
                    return;
                }
                crate::commands::move_block_inner(
                    &dev.pool,
                    dev.id,
                    &dev.mat,
                    block.clone(),
                    Some(target.clone()),
                    0,
                )
                .await
                .unwrap();
                dev.mat.flush_background().await.unwrap();
            }
        }
    }
}

async fn run_case(rounds: &[Round]) {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let mut notes = Notes {
        pages: Vec::new(),
        children: Vec::new(),
        edits: 0,
    };
    for n in 0..PAGES {
        let page = a.page(&format!("Page {n}"), SPACE_PERSONAL_ULID).await;
        notes.children.push(a.block(&page, "first").await);
        notes.pages.push(page);
    }
    met(&a, &b, &spaces).await;

    for round in rounds {
        for op in &round.on_a {
            notes.run(&a, &spaces, op).await;
        }
        for op in &round.on_b {
            notes.run(&b, &spaces, op).await;
        }
        if let Some(order) = &round.pull {
            let order: Vec<&str> = order.iter().map(|n| spaces[*n]).collect();
            b.pull(&a, &order).await;
            a.pull(&b, &order).await;
        }
    }
    settle(&a, &b, &spaces).await;

    for dev in [&a, &b] {
        for block in notes.pages.iter().chain(&notes.children) {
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
    a.mat.shutdown();
    b.mat.shutdown();
}

#[test]
fn two_devices_that_both_move_pages_between_three_spaces_converge_7586() {
    let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig {
        cases: CASES,
        source_file: Some(file!()),
        ..ProptestConfig::default()
    });
    let result = runner.run(&prop::collection::vec(round(), 1..=4), |rounds| {
        Runtime::new().unwrap().block_on(run_case(&rounds));
        Ok(())
    });
    if let Err(failure) = result {
        panic!("{failure}\n{runner}");
    }
}
