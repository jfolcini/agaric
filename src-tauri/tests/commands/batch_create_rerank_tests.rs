//! A batch of creates re-ranks each sibling group it touches once, and leaves
//! the positions that creating the same blocks one call at a time leaves.
//!
//! The count test reads `reproject_call_spy`, `recompute_call_spy` and
//! `sibling_read_spy`, process-global counters, so it needs nextest's process
//! per test
//! (`src-tauri/tests/AGENTS.md` § "Process-global state").

use super::prelude::*;
use agaric_engine::apply::pages_cache::recompute_call_spy;
use agaric_engine::loro::engine::sibling_read_spy;
use agaric_engine::loro::projection::reproject_call_spy;
use agaric_lib::commands::pages::anchor_free;

fn spec(block_type: &str, content: &str, parent: Parent, position: Option<i64>) -> CreateBlockSpec {
    let (parent_id, parent_index) = match parent {
        Parent::Block(id) => (Some(id), None),
        Parent::Spec(index) => (None, Some(index)),
        Parent::TopLevel => (None, None),
    };
    CreateBlockSpec {
        block_type: block_type.into(),
        content: content.into(),
        parent_id,
        parent_index,
        block_id: None,
        position,
        properties: std::collections::HashMap::new(),
        typed_properties: std::collections::HashMap::new(),
    }
}

enum Parent {
    Block(BlockId),
    /// An earlier spec of the same batch.
    Spec(u32),
    TopLevel,
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flat_batch_re_ranks_its_sibling_group_once() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    for i in 0..3 {
        append_child(&pool, &mat, &page, &format!("seed {i}")).await;
    }
    settle(&mat).await;
    let specs: Vec<CreateBlockSpec> = (0..40)
        .map(|i| {
            spec(
                "content",
                &format!("new {i}"),
                Parent::Block(page.clone()),
                None,
            )
        })
        .collect();

    reproject_call_spy::reset();
    recompute_call_spy::reset();
    sibling_read_spy::reset();
    create_blocks_batch_inner(&pool, DEV, &mat, specs)
        .await
        .unwrap();

    assert_eq!(
        reproject_call_spy::count(),
        1,
        "a batch into one parent re-ranks that parent's children once, not once per block"
    );
    assert_eq!(
        recompute_call_spy::count(),
        1,
        "a batch into one page recounts that page once, not once per block"
    );
    assert_eq!(
        sibling_read_spy::count(),
        43,
        "the engine reads the group's forty-three children once, for the re-rank: \
         an append reads no sibling"
    );
    let positions: Vec<i64> =
        sqlx::query_scalar("SELECT position FROM blocks WHERE parent_id = ? ORDER BY position, id")
            .bind(page.as_str())
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        positions,
        (1..=43).collect::<Vec<i64>>(),
        "the three seeds and the forty new blocks hold dense ranks"
    );
}

/// Two pages in one space and a third in another, each with seeded children,
/// made the same way in every vault so two vaults differ only in how the test's
/// blocks were created.
struct Vault {
    pool: SqlitePool,
    mat: Materializer,
    _dir: tempfile::TempDir,
    first: BlockId,
    second: BlockId,
    other_space: BlockId,
}

async fn vault() -> Vault {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let mut spaces = Vec::new();
    for name in ["One", "Two"] {
        let space = create_space_inner(&pool, DEV, &mat, name.into(), None).await;
        spaces.push(space.unwrap().into_string());
    }
    let mut pages = Vec::new();
    for (space, title) in [(0, "First"), (0, "Second"), (1, "Other space")] {
        let space_id = spaces[space].clone();
        let page = create_page_in_space_inner(&pool, DEV, &mat, None, title.into(), space_id)
            .await
            .unwrap();
        for i in 0..3 {
            append_child(&pool, &mat, &page, &format!("{title} seed {i}")).await;
        }
        pages.push(page);
    }
    settle(&mat).await;
    let [first, second, other_space] = <[BlockId; 3]>::try_from(pages).unwrap();
    Vault {
        pool,
        mat,
        _dir: dir,
        first,
        second,
        other_space,
    }
}

impl Vault {
    /// Explicit positions at the front and middle of seeded groups, appends,
    /// three parents in two spaces, children of blocks the batch itself
    /// creates, and a top-level page with children of its own, which no engine
    /// holds until the page has a space.
    fn mixed_specs(&self) -> Vec<CreateBlockSpec> {
        let first = || Parent::Block(self.first.clone());
        let second = || Parent::Block(self.second.clone());
        let other = || Parent::Block(self.other_space.clone());
        vec![
            spec("content", "a1", first(), None),
            spec("content", "a2", first(), Some(1)),
            spec("content", "a3", first(), Some(3)),
            spec("content", "b1", second(), None),
            spec("content", "c1", other(), Some(2)),
            spec("content", "a1.1", Parent::Spec(0), None),
            spec("content", "a1.2", Parent::Spec(0), Some(1)),
            spec("content", "b2", second(), Some(2)),
            spec("content", "c2", other(), None),
            spec("page", "Top", Parent::TopLevel, None),
            spec("content", "top.1", Parent::Spec(9), None),
            spec("content", "top.2", Parent::Spec(9), Some(1)),
            spec("content", "a4", first(), None),
            spec("content", "a5", first(), Some(2)),
            spec("content", "c3", other(), Some(1)),
        ]
    }

    /// Every live block as `(parent's content, position, content)`: ids differ
    /// between two vaults, contents do not.
    async fn placements(&self) -> Vec<(Option<String>, i64, String)> {
        settle(&self.mat).await;
        sqlx::query_as(
            "SELECT p.content, c.position, c.content FROM blocks c \
             LEFT JOIN blocks p ON p.id = c.parent_id \
             WHERE c.deleted_at IS NULL ORDER BY p.content, c.position, c.content",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    async fn children(&self, parent: &BlockId) -> Vec<(String, i64)> {
        sqlx::query_as(
            "SELECT content, position FROM blocks WHERE parent_id = ? ORDER BY position, id",
        )
        .bind(parent.as_str())
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mixed_batch_leaves_the_positions_of_one_create_at_a_time() {
    let batched = vault().await;
    create_blocks_batch_inner(&batched.pool, DEV, &batched.mat, batched.mixed_specs())
        .await
        .unwrap();

    let single = vault().await;
    let mut created: Vec<BlockId> = Vec::new();
    for spec in single.mixed_specs() {
        let parent = match spec.parent_index {
            Some(index) => Some(created[index as usize].clone()),
            None => spec.parent_id,
        };
        let row = create_block_inner(
            &single.pool,
            DEV,
            &single.mat,
            spec.block_type,
            spec.content,
            parent,
            spec.position.map(|p| p - 1),
        )
        .await
        .unwrap();
        created.push(row.id);
    }

    let ranked = |names: &[&str]| -> Vec<(String, i64)> {
        names.iter().map(|n| (*n).to_owned()).zip(1..).collect()
    };
    assert_eq!(
        batched.children(&batched.first).await,
        ranked(&[
            "a2",
            "a5",
            "First seed 0",
            "a3",
            "First seed 1",
            "First seed 2",
            "a1",
            "a4"
        ]),
        "explicit positions land between the seeds and every rank is dense"
    );
    assert_eq!(
        batched.placements().await,
        single.placements().await,
        "a batch places every block where one create at a time does"
    );
}

/// A save creates `new` ahead of `a` and then moves `a`: the move reads where
/// `a` sits among its siblings, which SQL holds only once `new`'s group is
/// re-ranked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_save_records_where_a_moved_block_sat_behind_a_block_it_created() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let a = append_child(&pool, &mat, &page, "a").await;
    let b = append_child(&pool, &mat, &page, "b").await;
    let c = append_child(&pool, &mat, &page, "c").await;
    settle(&mat).await;
    let base = get_page_buffer_inner(&pool, page.as_str())
        .await
        .unwrap()
        .source;
    let (text, line_ids) = anchor_free(&format!("+ new\n+ b ^{b}\n+ c ^{c}\n+ a ^{a}\n"));

    let report = apply_page_source_inner(
        &pool,
        DEV,
        &mat,
        page.as_str(),
        text,
        base,
        SourceSaveFlags {
            merge: false,
            line_ids,
        },
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(
        (report.created, report.moved),
        (1, 1),
        "the save creates `new` and moves `a`"
    );
    let payload: String = sqlx::query_scalar(
        "SELECT payload FROM op_log WHERE op_type = 'move_block' AND block_id = ?",
    )
    .bind(a.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    let payload: serde_json::Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(
        payload["prior"],
        serde_json::json!({ "parent_id": page.as_str(), "index": 1 }),
        "`a` sat second, behind `new`, when it moved"
    );
    let contents: Vec<String> =
        sqlx::query_scalar("SELECT content FROM blocks WHERE parent_id = ? ORDER BY position, id")
            .bind(page.as_str())
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(contents, ["new", "b", "c", "a"]);
}
