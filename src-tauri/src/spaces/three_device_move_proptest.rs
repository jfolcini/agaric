//! Three devices that move pages between three spaces and write on them, whose
//! syncs break off after any doc, or with the app killed in an import, end with
//! the same notes, and with what each wrote.
//!
//! The pages, steps and notes are those of `two_device_move_proptest`. In
//! `nothing_…` B and C write on blocks of their own, so each finds its own as it
//! left them after every complete pull. A page they all move, or a block between
//! two docs of a pull, can show an older copy; what is written then counts by
//! itself.

use proptest::prelude::*;
use tokio::runtime::Runtime;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_proptest::{
    Notes, Op, SPACES, a_move, a_move_or_a_write, a_write, run_cases,
};
use super::two_device_move_tests::{Device, assert_same_notes};
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::space::SpaceId;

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
    async fn assert_own_written(&self, dev: &Device) {
        let own = |(block, slot): &&(BlockId, &str)| {
            !["in", "under"].contains(slot) && self.may_write(dev, block)
        };
        for (slot, shown) in dev.values(self.written.keys().filter(own)).await {
            assert_eq!(shown, self.written[&slot], "{}: {slot:?}", dev.id);
        }
    }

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
            notes.assert_own_written(dev).await;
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
            notes.assert_own_written(dev).await;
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
