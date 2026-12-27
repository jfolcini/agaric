//! One mark per deletion: what the engine says is in the Trash, and what it
//! writes for it.

use super::LoroEngine;

/// `PAGE` holds `A` and `B`; `A` holds `A1`, which holds `A2`.
fn page() -> LoroEngine {
    let mut engine = LoroEngine::with_peer_id("device-1").expect("engine");
    for (id, parent) in [
        ("PAGE", None),
        ("A", Some("PAGE")),
        ("A1", Some("A")),
        ("A2", Some("A1")),
        ("B", Some("PAGE")),
        ("OTHER", None),
    ] {
        engine
            .apply_create_block(id, "content", id, parent, 1)
            .expect("create");
    }
    engine
}

fn copy(of: &LoroEngine, device: &str) -> LoroEngine {
    let mut engine = LoroEngine::with_peer_id(device).expect("engine");
    engine
        .import(&of.export_snapshot().expect("export"))
        .expect("import");
    engine
}

/// Both engines hold what either wrote.
fn sync(one: &mut LoroEngine, two: &mut LoroEngine) {
    let from_one = one.export_snapshot().expect("export");
    let from_two = two.export_snapshot().expect("export");
    one.import(&from_two).expect("import");
    two.import(&from_one).expect("import");
}

/// Each block in the Trash with its time.
fn trash(engine: &LoroEngine) -> Vec<(&'static str, i64)> {
    ["PAGE", "A", "A1", "A2", "B", "OTHER"]
        .into_iter()
        .filter_map(|id| Some((id, engine.deleted_at_ms(id).expect("read")?)))
        .collect()
}

#[test]
fn a_delete_takes_what_is_below_and_a_restore_brings_it_back() {
    let mut engine = page();
    engine.apply_delete_block("A", "10").unwrap();
    assert_eq!(trash(&engine), [("A", 10), ("A1", 10), ("A2", 10)]);
    assert_eq!(
        engine.deleted_at_below("A").unwrap(),
        ["A", "A1", "A2"].map(|id| (id.to_owned(), Some(10)))
    );
    assert_eq!(
        engine.top_of_the_deleted("A2").unwrap().as_deref(),
        Some("A")
    );
    assert_eq!(engine.top_of_the_deleted("B").unwrap(), None);
    assert_eq!(
        engine.list_children_walk("A").unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(engine.count_alive_blocks().unwrap(), 3);

    engine.apply_restore_block("A").unwrap();
    assert_eq!(trash(&engine), []);
    assert_eq!(engine.list_children_walk("A").unwrap(), ["A1"]);
}

/// A block trashed before its page keeps its own time, and stays in the Trash
/// when the page comes back.
#[test]
fn a_block_trashed_before_its_page_stays_when_the_page_comes_back() {
    let mut engine = page();
    engine.apply_delete_block("A1", "10").unwrap();
    engine.apply_delete_block("PAGE", "20").unwrap();
    let all = [("PAGE", 20), ("A", 20), ("A1", 10), ("A2", 10), ("B", 20)];
    assert_eq!(trash(&engine), all);
    engine.apply_restore_block("PAGE").unwrap();
    assert_eq!(trash(&engine), [("A1", 10), ("A2", 10)]);
}

/// A live block needs a live parent, so the delete of its page is taken back
/// with its own. What was deleted by itself stays in the Trash.
#[test]
fn a_restore_below_a_deleted_page_brings_back_the_page() {
    let mut engine = page();
    engine.apply_delete_block("B", "5").unwrap();
    engine.apply_delete_block("A1", "10").unwrap();
    engine.apply_delete_block("PAGE", "20").unwrap();
    engine.apply_restore_block("A1").unwrap();
    assert_eq!(trash(&engine), [("B", 5)]);
}

#[test]
fn a_restore_of_another_delete_changes_nothing() {
    let mut engine = page();
    engine.apply_delete_block("A", "10").unwrap();
    engine.apply_restore_from("A", 11).unwrap();
    engine.apply_restore_from("A2", 11).unwrap();
    assert_eq!(trash(&engine), [("A", 10), ("A1", 10), ("A2", 10)]);
    engine.apply_restore_from("NOT-HELD", 10).unwrap();
}

/// A deleted block that is deleted again keeps the time it went at, so the
/// restore of the first delete finds it.
#[test]
fn a_second_delete_of_a_block_changes_nothing() {
    let mut engine = page();
    engine.apply_delete_block("A", "10").unwrap();
    let before = engine.version_vector();
    engine.apply_delete_block("A", "20").unwrap();
    assert_eq!(engine.version_vector(), before);
}

/// A version before one mark per deletion marked every block it took.
#[test]
fn a_restore_clears_the_marks_an_older_version_left_below() {
    let mut engine = page();
    for id in ["A2", "A1", "A"] {
        engine
            .apply_delete_block(id, "2026-05-25T09:30:00Z")
            .unwrap();
    }
    assert_eq!(engine.deleted_at_ms("A2").unwrap(), Some(1_779_701_400_000));
    engine.apply_restore_block("A").unwrap();
    assert_eq!(trash(&engine), []);
}

#[test]
fn a_mark_that_is_no_time_is_an_error() {
    let mut engine = page();
    engine.apply_delete_block("A", "yesterday").unwrap();
    assert!(engine.deleted_at_ms("A").is_err());
    assert!(engine.deleted_at_ms("A1").is_err());
    assert!(engine.deleted_at_below("PAGE").is_err());
}

/// Seed 941007 of the everyday histories, three devices. One deletes the page,
/// one moves a block off it, and a third that saw the delete first had marked
/// the block too: the move then left it in the Trash on a live page.
#[test]
fn a_block_moved_off_a_page_another_device_deleted_is_live_on_every_device() {
    let mut deletes = page();
    let mut moves = copy(&deletes, "device-2");
    let mut between = copy(&deletes, "device-3");
    deletes.apply_delete_block("PAGE", "20").unwrap();
    moves.apply_move_block_to("A", Some("OTHER"), 0).unwrap();

    sync(&mut deletes, &mut between);
    assert_eq!(between.deleted_at_ms("A").unwrap(), Some(20));
    sync(&mut between, &mut moves);
    sync(&mut deletes, &mut between);

    for engine in [&deletes, &moves, &between] {
        assert_eq!(trash(engine), [("PAGE", 20), ("B", 20)]);
    }
}

/// A block and its page deleted at once on two devices: the page's restore
/// leaves the block in the Trash, for the user of the other device deleted it.
#[test]
fn a_page_restored_leaves_the_block_another_device_deleted() {
    let mut one = page();
    let mut two = copy(&one, "device-2");
    one.apply_delete_block("PAGE", "20").unwrap();
    two.apply_delete_block("A", "15").unwrap();
    sync(&mut one, &mut two);
    one.apply_restore_block("PAGE").unwrap();
    sync(&mut one, &mut two);
    for engine in [&one, &two] {
        assert_eq!(trash(engine), [("A", 15), ("A1", 15), ("A2", 15)]);
    }
}

/// Two devices restore from the Trash at once: one the page, one a block that
/// went there before it. Everything is live on both.
#[test]
fn a_block_and_its_page_restored_at_once_leave_nothing_in_the_trash() {
    for the_block_first in [true, false] {
        let mut one = page();
        one.apply_delete_block("A", "10").unwrap();
        one.apply_delete_block("PAGE", "20").unwrap();
        let mut two = copy(&one, "device-2");
        let (block, page) = if the_block_first {
            (&mut one, &mut two)
        } else {
            (&mut two, &mut one)
        };
        block.apply_restore_block("A").unwrap();
        page.apply_restore_block("PAGE").unwrap();
        sync(&mut one, &mut two);
        for engine in [&one, &two] {
            assert_eq!(trash(engine), []);
        }
    }
}

/// Two devices each restore another block of a deleted page, both of them
/// deleted before it.
#[test]
fn two_blocks_of_a_deleted_page_restored_at_once_leave_nothing_in_the_trash() {
    for a2_first in [true, false] {
        let mut one = page();
        one.apply_delete_block("A2", "10").unwrap();
        one.apply_delete_block("B", "15").unwrap();
        one.apply_delete_block("PAGE", "20").unwrap();
        let mut two = copy(&one, "device-2");
        let (first, second) = if a2_first { ("A2", "B") } else { ("B", "A2") };
        one.apply_restore_block(first).unwrap();
        two.apply_restore_block(second).unwrap();
        sync(&mut one, &mut two);
        for engine in [&one, &two] {
            assert_eq!(trash(engine), []);
        }
    }
}
