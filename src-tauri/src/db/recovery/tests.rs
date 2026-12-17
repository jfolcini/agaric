use super::*;
use crate::db::init_pool;
use agaric_store::block_descendants::DESCENDANT_DEPTH_CAP;
use sqlx::SqlitePool;
use tempfile::TempDir;

async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

/// #618 / #851: the TEXT-era (pre-0080) `restore_block` cohort branch in
/// [`recover_blocks_from_op_log`]. Before migration 0080, `deleted_at` was
/// rfc3339 TEXT, so the cohort guard cannot string-compare against the
/// epoch-ms `deleted_at_ref`; it converts the stored TEXT via
/// `julianday()→ms` and compares on the parsed value. This drives that
/// branch directly with `deleted_at_is_ms = false`: only the cohort whose
/// `deleted_at` parses to `deleted_at_ref` is un-deleted; a sibling row
/// tombstoned at a different time stays deleted, and a descendant of the
/// restored root is resurrected with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_text_era_restore_block_cohort_julianday_branch() {
    let (pool, _dir) = test_pool().await;

    // The migrated DB created an INTEGER-era `blocks` table; drop it and
    // recreate the pre-0080 TEXT-era shape (`deleted_at TEXT`) so the
    // recovery's julianday() branch is exercised, not the ms branch.
    sqlx::query("DROP TABLE IF EXISTS blocks")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "CREATE TABLE blocks (
                 id             TEXT NOT NULL PRIMARY KEY,
                 block_type     TEXT NOT NULL DEFAULT 'content',
                 content        TEXT,
                 parent_id      TEXT,
                 position       INTEGER,
                 deleted_at     TEXT,
                 todo_state     TEXT,
                 priority       TEXT,
                 due_date       TEXT,
                 scheduled_date TEXT,
                 page_id        TEXT
             )",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Cohort timestamps: the restore op targets the cohort deleted at
    // `ref_ms`; a sibling was deleted one second later (a DIFFERENT
    // cohort) and must NOT be resurrected.
    let ref_ms: i64 = 1_767_225_600_000; // 2026-01-01T00:00:00Z
    let ref_rfc3339 = "2026-01-01T00:00:00.000Z";
    let other_ms: i64 = ref_ms + 1000;
    let other_rfc3339 = "2026-01-01T00:00:01.000Z";

    // root + child belong to the restored cohort; sibling is a separate
    // cohort tombstoned at a different time.
    let seed = |id: &'static str, parent: Option<&'static str>, deleted_at: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, deleted_at) \
                     VALUES (?, 'content', '', ?, ?)",
            )
            .bind(id)
            .bind(parent)
            .bind(deleted_at)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    seed("root", None, ref_rfc3339).await;
    seed("child", Some("root"), ref_rfc3339).await;
    seed("sibling", None, other_rfc3339).await;
    let _ = other_ms; // documents the sibling's distinct cohort ms

    // A single restore_block op for `root`, carrying the cohort token in
    // epoch-ms (the era-independent payload shape).
    let payload = serde_json::json!({
        "block_id": "root",
        "deleted_at_ref": ref_ms,
    })
    .to_string();
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('dev', 1, NULL, 'h1', 'restore_block', ?, ?)",
    )
    .bind(&payload)
    .bind(ref_ms)
    .execute(&pool)
    .await
    .unwrap();

    // Drive recovery through the TEXT-era branch.
    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ false)
        .await
        .unwrap();
    drop(conn);

    let deleted_at = |id: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };

    assert!(
        deleted_at("root").await.is_none(),
        "TEXT-era restore must un-delete the cohort root (julianday match)"
    );
    assert!(
        deleted_at("child").await.is_none(),
        "TEXT-era restore must cascade to the root's descendant"
    );
    assert!(
        deleted_at("sibling").await.is_some(),
        "TEXT-era restore must NOT resurrect a different cohort \
             (deleted_at parses to a different ms via julianday)"
    );
}

/// #1252: recovery must honor the new-scheme (#400/#603) `index`/`new_index`
/// sibling-placement fields, not just the legacy `position`/`new_position`.
///
/// Production `create_block` ops have carried only a 0-based `index` (with
/// `position` OMITTED — `CreateBlockPayload.position` is
/// `skip_serializing_if = "Option::is_none"`) since #400. The old recovery
/// arm read only `payload["position"]`, so every recovered block got
/// `position = NULL` and `ORDER BY position` collapsed siblings to ULID
/// order. This seeds three siblings created in REVERSE id order at
/// ascending `index` slots (and one moved via `new_index`), then asserts the
/// recovered `ORDER BY position, id` matches the index order — NOT the ulid
/// order. Fails on the pre-fix code (all positions NULL ⇒ id order).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_honors_new_scheme_index_for_sibling_order() {
    let (pool, _dir) = test_pool().await;

    // Seed a new-scheme `create_block` op carrying ONLY `index` (no
    // `position` key — exactly how production serializes #400 creates).
    let seed_create = |id: &'static str, index: i64, seq: i64| {
        let pool = pool.clone();
        async move {
            let payload = serde_json::json!({
                "block_id": id,
                "block_type": "content",
                "parent_id": "parent",
                "index": index,
                "content": id,
            })
            .to_string();
            // Guard: the bug is that `position` is ABSENT on new-scheme ops.
            assert!(
                !payload.contains("\"position\""),
                "new-scheme create payload must omit the legacy position key"
            );
            sqlx::query(
                "INSERT INTO op_log \
                     (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
                     VALUES ('dev', ?, NULL, ?, 'create_block', ?, ?)",
            )
            .bind(seq)
            .bind(format!("h{seq}"))
            .bind(&payload)
            .bind(1_767_225_600_000_i64 + seq)
            .execute(&pool)
            .await
            .unwrap();
        }
    };

    // The parent itself, then three children created at slots 0,1,2 — but
    // in REVERSE id order, so an id/ULID-collapse would invert them.
    seed_create("parent", 0, 1).await;
    seed_create("ccc", 0, 2).await;
    seed_create("bbb", 1, 3).await;
    seed_create("aaa", 2, 4).await;

    // A new-scheme `move_block` carrying ONLY `new_index` (mirrors the
    // breadcrumb `new_position`, but recovery must route on `new_index`).
    // Move "aaa" to slot 0 — it should sort first after recovery.
    let move_payload = serde_json::json!({
        "block_id": "aaa",
        "new_parent_id": "parent",
        "new_position": 1, // stale breadcrumb; new_index is authoritative
        "new_index": 0,
    })
    .to_string();
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('dev', 5, NULL, 'h5', 'move_block', ?, ?)",
    )
    .bind(&move_payload)
    .bind(1_767_225_600_005_i64)
    .execute(&pool)
    .await
    .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // Recovered sibling order by the canonical key. Pre-fix: all positions
    // NULL ⇒ id order [aaa, bbb, ccc]. Post-fix: index order, with the
    // moved "aaa" at slot 0 ⇒ position 1, then ccc (idx0→pos1 on create but
    // unmoved), bbb (idx1→pos2)... assert the moved node sorts first and
    // the create-index order is preserved among the others.
    let order: Vec<String> = sqlx::query_scalar::<_, String>(
        "SELECT id FROM blocks WHERE parent_id = 'parent' \
             ORDER BY position ASC, id ASC",
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    // Verify no sibling has a NULL position (the core defect).
    let null_positions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE parent_id = 'parent' AND position IS NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        null_positions, 0,
        "recovery must derive a position from `index`/`new_index`, not write NULL (#1252)"
    );

    // "aaa" was moved to new_index 0 ⇒ provisional position 1 ⇒ sorts
    // first; this must NOT be the id-order coincidence, so also assert the
    // unmoved siblings keep their create-index order relative to each other.
    assert_eq!(
        order.first().map(String::as_str),
        Some("aaa"),
        "moved-to-slot-0 block must sort first by recovered position, got {order:?}"
    );
    let ccc = order.iter().position(|id| id == "ccc").unwrap();
    let bbb = order.iter().position(|id| id == "bbb").unwrap();
    assert!(
        ccc < bbb,
        "create-index order must be preserved (ccc@idx0 before bbb@idx1), got {order:?}"
    );
}

// ---------------------------------------------------------------------
// #4187: the `move_block` arm's live-block-under-a-tombstone sweep.
// ---------------------------------------------------------------------

/// Seed one `op_log` row. `created_at` is doing two jobs at once and both
/// matter to these tests: it is the replay key
/// (`ORDER BY created_at, device_id, seq`), so the order the test writes IS
/// the order recovery replays, and for a `delete_block` it is also the
/// cohort timestamp the delete arm stamps into `deleted_at` (#429).
async fn seed_replay_op(
    pool: &SqlitePool,
    seq: i64,
    op_type: &str,
    payload: &serde_json::Value,
    created_at: i64,
) {
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('dev', ?, NULL, ?, ?, ?, ?)",
    )
    .bind(seq)
    .bind(format!("h{seq}"))
    .bind(op_type)
    .bind(payload.to_string())
    .bind(created_at)
    .execute(pool)
    .await
    .unwrap();
}

async fn seed_create_op(
    pool: &SqlitePool,
    seq: i64,
    id: &str,
    parent: Option<&str>,
    created_at: i64,
) {
    seed_replay_op(
        pool,
        seq,
        "create_block",
        &serde_json::json!({
            "block_id": id,
            "block_type": "content",
            "parent_id": parent,
            "index": 0,
            "content": id,
        }),
        created_at,
    )
    .await;
}

async fn seed_move_op(pool: &SqlitePool, seq: i64, id: &str, new_parent: &str, created_at: i64) {
    seed_replay_op(
        pool,
        seq,
        "move_block",
        &serde_json::json!({
            "block_id": id,
            "new_parent_id": new_parent,
            "new_index": 0,
        }),
        created_at,
    )
    .await;
}

async fn seed_delete_op(pool: &SqlitePool, seq: i64, id: &str, created_at: i64) {
    seed_replay_op(
        pool,
        seq,
        "delete_block",
        &serde_json::json!({ "block_id": id }),
        created_at,
    )
    .await;
}

/// Panics when the row is absent, so every caller's `Some`/`None` is about
/// `deleted_at` and never about a missing block.
async fn deleted_at_ms(pool: &SqlitePool, id: &str) -> Option<i64> {
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn parent_of(pool: &SqlitePool, id: &str) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// #4187 (the issue's acceptance case). `{Delete(P), Move(B → P)}` with the
/// delete's `created_at` first — the ordinary concurrent delete-vs-move
/// pair. Recovery replays the delete, tombstoning `P`, then the move, which
/// reparents the still-LIVE `B` under it. Pre-fix the rebuilt table held an
/// invisible orphan: `B` absent from the tree (its ancestor is trashed) and
/// absent from the trash (it is not) — the exact state #4112 closed on the
/// materializer's two arms, silently reintroduced by the third interpreter
/// of the same op.
///
/// The moved block joins `P`'s cohort at `P`'s own `deleted_at`, and so
/// does its subtree (`C`) — the same cascade the delete-last replay order
/// would have produced, which is what makes the two orders converge.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_under_a_tombstoned_ancestor_joins_its_deletion_cohort() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", None, T0 + 2).await;
    seed_create_op(&pool, 3, "C", Some("B"), T0 + 3).await;
    seed_delete_op(&pool, 4, "P", T0 + 4).await;
    seed_move_op(&pool, 5, "B", "P", T0 + 5).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // The cohort anchor, produced by the delete arm (#429) — the value the
    // sweep has to reproduce, not a value this test wrote.
    let cohort = deleted_at_ms(&pool, "P").await;
    assert_eq!(
        cohort,
        Some(T0 + 4),
        "the delete arm stamps the op's own created_at as the cohort timestamp"
    );

    assert_eq!(
        parent_of(&pool, "B").await.as_deref(),
        Some("P"),
        "the move must still be APPLIED — sweeping the block is not the same as \
             dropping a peer's op, which would diverge from the move-first replay order"
    );
    assert_eq!(
        deleted_at_ms(&pool, "B").await,
        cohort,
        "#4187: a live block moved under a tombstoned ancestor must join that \
             ancestor's deletion cohort, not stay live under it"
    );
    assert_eq!(
        deleted_at_ms(&pool, "C").await,
        cohort,
        "#4187: the sweep is a subtree cascade, like the delete arm's — a descendant \
             of the moved block is stamped with the same cohort timestamp"
    );
    assert_eq!(
        diagnostics.move_swept_under_tombstone,
        vec!["B".to_string()],
        "the reconciliation must be reported through ReplayDiagnostics (#3269 R5: the \
             replay may run twice, so it reports rather than logs)"
    );
}

/// #4233, the move sweep's half of the reach pair. The sweep and the
/// `delete_block` arm are the two ways the same op pair can be replayed
/// (`{Delete(P), Move(B → P)}` lands here, `{Move(B → P), Delete(P)}` in
/// the delete arm), so they must agree on REACH or recovery diverges with
/// itself across replay orders (#4187).
///
/// `B > X(tombstoned) > Y(live)`, then `Move(B → P)` with `P` tombstoned.
/// The sweep's walk is `CascadeReach::Active`: it stops AT `X` instead of
/// descending through it, so `Y` keeps its `NULL` and the Pass C sweep is
/// still free to give it `X`'s cohort — the nearest tombstoned ancestor in
/// the converged tree (#4188/#4204). The pre-#4233 standard walk reached
/// `Y` and stamped it with `P`'s cohort instead, which the resurrection
/// guard then cements.
///
/// Reddens if this arm goes back to `CascadeReach::Standard`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_sweep_stops_at_a_tombstoned_child() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", None, T0 + 2).await;
    seed_create_op(&pool, 3, "X", Some("B"), T0 + 3).await;
    seed_delete_op(&pool, 4, "X", T0 + 4).await;
    // Created AFTER X's delete — live under a tombstone, exactly the row
    // the two walks disagree about.
    seed_create_op(&pool, 5, "Y", Some("X"), T0 + 5).await;
    seed_delete_op(&pool, 6, "P", T0 + 6).await;
    seed_move_op(&pool, 7, "B", "P", T0 + 7).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // The sweep DID fire — without this the `Y` assertion below would pass
    // for the wrong reason.
    assert_eq!(
        diagnostics.move_swept_under_tombstone,
        vec!["B".to_string()],
        "the live subject moved under a tombstoned ancestor is swept"
    );
    assert_eq!(
        deleted_at_ms(&pool, "B").await,
        Some(T0 + 6),
        "the swept subject joins the ancestor's cohort"
    );
    assert_eq!(
        deleted_at_ms(&pool, "X").await,
        Some(T0 + 4),
        "the already-tombstoned child keeps its OWN cohort (the write guard)"
    );
    assert_eq!(
        deleted_at_ms(&pool, "Y").await,
        None,
        "#4233: the walk STOPS at the tombstoned X, so the live block below it is not \
             in the cohort at all — stamping it with P's cohort would cement the wrong \
             answer past R9's Pass C sweep"
    );
}

/// The negative half of the same property: the sweep must not fire on the
/// overwhelmingly common shape. `Move(B → P)` with `P` LIVE leaves `B`
/// (and its subtree) live. Reddens on an over-broad sweep — e.g. one that
/// keyed on "the move happened" rather than on an actually-tombstoned
/// ancestor, or whose ancestor probe treated a NULL `deleted_at` as a hit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_under_a_live_parent_stays_live() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", None, T0 + 2).await;
    seed_create_op(&pool, 3, "C", Some("B"), T0 + 3).await;
    seed_move_op(&pool, 4, "B", "P", T0 + 4).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(parent_of(&pool, "B").await.as_deref(), Some("P"));
    for id in ["P", "B", "C"] {
        assert_eq!(
            deleted_at_ms(&pool, id).await,
            None,
            "an ordinary move under a LIVE parent must tombstone nothing ({id})"
        );
    }
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "no reconciliation happened, so nothing may be reported: {:?}",
        diagnostics.move_swept_under_tombstone
    );
}

/// AGENTS.md invariant #9, on the one CTE this arm introduces: the
/// ancestor probe's `depth < 100` bound sits in the RECURSIVE member, so a
/// corrupted `parent_id` CYCLE terminates at the cap instead of recursing
/// until the process dies.
///
/// The cycle is not hypothetical here. This replay deliberately carries no
/// cycle probe (#2894 — unlike `apply_move_block_sql_only`, which runs the
/// shared `move_would_cycle`), so a corrupt op_log CAN close a loop:
/// `Move(A → B)` where `B` is already a child of `A` gives `A → B → A`.
/// The probe for the NEXT move then climbs it. Nothing in the loop is
/// tombstoned, so the only correct answer is "no tombstoned ancestor" —
/// and the replay must simply finish, which is the assertion that a bound
/// hoisted into the seed (or dropped) would not survive.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_sweep_terminates_on_a_corrupt_parent_cycle() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "A", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", Some("A"), T0 + 2).await;
    seed_create_op(&pool, 3, "C", None, T0 + 3).await;
    // Closes the loop: A's parent becomes its own child B.
    seed_move_op(&pool, 4, "A", "B", T0 + 4).await;
    // A live block moved INTO the loop, so its probe has to climb it.
    seed_move_op(&pool, 5, "C", "A", T0 + 5).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(parent_of(&pool, "A").await.as_deref(), Some("B"));
    assert_eq!(parent_of(&pool, "C").await.as_deref(), Some("A"));
    for id in ["A", "B", "C"] {
        assert_eq!(
            deleted_at_ms(&pool, id).await,
            None,
            "no member of a LIVE cycle is a tombstoned ancestor, so nothing \
                 may be swept ({id})"
        );
    }
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "nothing was swept: {:?}",
        diagnostics.move_swept_under_tombstone
    );
}

/// The half of the local command path's guard that must NOT be mirrored
/// here, pinned so a later "make recovery match `validate_move_in_tx`"
/// change reddens: a move whose SUBJECT is already tombstoned is applied
/// unchanged and keeps its ORIGINAL cohort.
///
/// `{Delete(B), Delete(P), Move(B → P)}`: `B` is trashed at its own
/// timestamp before the move, so the move is the ordinary trash shape, not
/// an invisible orphan — and re-stamping it into `P`'s cohort would make
/// `RestoreBlock` on `B`'s own cohort token miss it. Two guards carry that,
/// and this test takes both:
///
/// * the ancestor probe's seed `deleted_at IS NULL` (a tombstoned subject
///   yields no seed row, hence no sweep) — observable through `C`, which
///   the op log creates UNDER `B` *after* `B`'s delete (a peer adding a
///   child to a block another device concurrently deleted), so it is live
///   under a tombstone before the move ever runs. It stays untouched: this
///   arm mirrors the materializer sweep's `Some(Some(_))` early return, and
///   that pre-existing orphan is #4188/#4204 residue, not this arm's to
///   repair;
/// * the cascade's own `deleted_at IS NULL`, which preserves `B`'s original
///   cohort exactly as the delete arm's cascade does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_of_an_already_tombstoned_block_keeps_its_original_cohort() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", None, T0 + 2).await;
    seed_delete_op(&pool, 3, "B", T0 + 3).await;
    // Created AFTER B's delete, so the cascade never saw it: live child of
    // a tombstoned parent.
    seed_create_op(&pool, 4, "C", Some("B"), T0 + 4).await;
    seed_delete_op(&pool, 5, "P", T0 + 5).await;
    seed_move_op(&pool, 6, "B", "P", T0 + 6).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        parent_of(&pool, "B").await.as_deref(),
        Some("P"),
        "the move is applied even though both endpoints are trashed"
    );
    assert_eq!(
        deleted_at_ms(&pool, "B").await,
        Some(T0 + 3),
        "an already-tombstoned subject keeps ITS cohort token — re-stamping it into \
             the new ancestor's cohort would strand it on a RestoreBlock of its own cohort"
    );
    assert_eq!(
        deleted_at_ms(&pool, "C").await,
        None,
        "the sweep does not fire at all on a tombstoned subject (the ancestor probe's \
             seed guard), so a pre-existing orphan under it is left exactly as it was"
    );
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "nothing was swept: {:?}",
        diagnostics.move_swept_under_tombstone
    );
    assert!(
        diagnostics.move_unswept_inherited_cohort.is_empty(),
        "#4204: an INTRINSIC tombstone (B was deleted in its own right) is not \
             inherited, so the un-sweep must not fire either: {:?}",
        diagnostics.move_unswept_inherited_cohort
    );
}

/// #4204 in the THIRD interpreter. Recovery replays the same op log as the
/// materializer (#2894), so an un-sweep that lives only in
/// `apply_move_block_via_loro` / `apply_move_block_sql_only` is undone by
/// the next boot rebuild — the divergence comes straight back.
///
/// `{Delete(P1), Move(B: P1 → P2)}` with `P2` LIVE. `B`'s tombstone is
/// INHERITED (`P1`'s cascade stamped it), and the move takes it to a
/// position where nothing implies it, so the whole moved subtree is
/// re-derived as live — while the sibling the move left behind keeps `P1`'s
/// cohort, which is what distinguishes a re-derivation from undoing the
/// delete.
///
/// Deleting the un-sweep block from the `move_block` arm reddens this on
/// `B` and `C` (both stay stamped at `P1`'s cohort).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_out_of_an_inherited_cohort_onto_a_live_parent_restores_it_4204() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P1", None, T0 + 1).await;
    seed_create_op(&pool, 2, "P2", None, T0 + 2).await;
    seed_create_op(&pool, 3, "B", Some("P1"), T0 + 3).await;
    seed_create_op(&pool, 4, "C", Some("B"), T0 + 4).await;
    seed_create_op(&pool, 5, "SIB", Some("P1"), T0 + 5).await;
    seed_delete_op(&pool, 6, "P1", T0 + 6).await;
    seed_move_op(&pool, 7, "B", "P2", T0 + 7).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        deleted_at_ms(&pool, "P1").await,
        Some(T0 + 6),
        "precondition: the delete arm stamped P1's own cohort"
    );
    assert_eq!(
        deleted_at_ms(&pool, "P2").await,
        None,
        "precondition: the target parent is LIVE throughout — the shape in which \
             #4187's sweep has nothing to find"
    );
    assert_eq!(parent_of(&pool, "B").await.as_deref(), Some("P2"));
    assert_eq!(
        deleted_at_ms(&pool, "B").await,
        None,
        "#4204: an INHERITED tombstone is positional; the move invalidated it and \
             the new chain is entirely live"
    );
    assert_eq!(
        deleted_at_ms(&pool, "C").await,
        None,
        "#4204: the re-derivation covers the moved COHORT — a live B over a \
             trashed C would be a fresh invisible orphan"
    );
    assert_eq!(
        deleted_at_ms(&pool, "SIB").await,
        Some(T0 + 6),
        "#4204: the sibling that did NOT move stays in P1's cohort — the un-sweep \
             re-derives one subtree, it does not undo the delete"
    );
    assert_eq!(
        diagnostics.move_unswept_inherited_cohort,
        vec!["B".to_string()],
        "the reconciliation is reported through ReplayDiagnostics (#3269 R5: the \
             replay may run twice, so it reports rather than logs)"
    );
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "nothing to sweep INTO — the new ancestor chain is live: {:?}",
        diagnostics.move_swept_under_tombstone
    );
}

/// #4188 in the third interpreter, the neighbouring half: the target parent
/// is trashed too, in a DIFFERENT cohort.
///
/// `{Delete(P1)@t1, Delete(P2)@t2, Move(B: P1 → P2)}`. The un-sweep clears
/// the inherited `t1` and the EXISTING #4187 sweep re-stamps `t2` in the
/// same op, so the block stays trashed and only its restore cohort moves —
/// to the one its final position implies. `B` is reported by BOTH
/// diagnostics, which is the observable difference between this shape and
/// the one above.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_between_two_deleted_parents_restamps_to_the_target_cohort_4188() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P1", None, T0 + 1).await;
    seed_create_op(&pool, 2, "P2", None, T0 + 2).await;
    seed_create_op(&pool, 3, "B", Some("P1"), T0 + 3).await;
    seed_create_op(&pool, 4, "C", Some("B"), T0 + 4).await;
    seed_create_op(&pool, 5, "SIB", Some("P1"), T0 + 5).await;
    seed_delete_op(&pool, 6, "P1", T0 + 6).await;
    seed_delete_op(&pool, 7, "P2", T0 + 7).await;
    seed_move_op(&pool, 8, "B", "P2", T0 + 8).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(deleted_at_ms(&pool, "P1").await, Some(T0 + 6));
    assert_eq!(
        deleted_at_ms(&pool, "P2").await,
        Some(T0 + 7),
        "precondition: the two cohorts are DISTINGUISHABLE, or every assertion \
             below is vacuous"
    );
    assert_eq!(parent_of(&pool, "B").await.as_deref(), Some("P2"));
    for id in ["B", "C"] {
        assert_eq!(
            deleted_at_ms(&pool, id).await,
            Some(T0 + 7),
            "#4188: {id} must end in the TARGET's cohort (t2) — the cohort its \
                 final position implies, not whichever cascade caught it first"
        );
    }
    assert_eq!(
        deleted_at_ms(&pool, "SIB").await,
        Some(T0 + 6),
        "#4188: the sibling that did not move keeps t1"
    );
    assert_eq!(
        diagnostics.move_unswept_inherited_cohort,
        vec!["B".to_string()],
        "the inherited cohort was cleared"
    );
    assert_eq!(
        diagnostics.move_swept_under_tombstone,
        vec!["B".to_string()],
        "#4188: and the EXISTING #4187 sweep re-stamped it — a block in both \
             lists is a re-stamp, a block in the un-sweep list ALONE came back"
    );
}

/// The negative half: a move that does NOT change which cohort the new
/// position implies must leave `deleted_at` alone.
///
/// `{Delete(P), Move(B: P → SUB)}` where `SUB` is `P`'s other child, so
/// both endpoints are in ONE cohort. Clearing and re-stamping would land on
/// the same value, but it would churn the row (and, on the engine arm, the
/// CRDT register) for no state change — so the short-circuit is asserted
/// through the diagnostics, which are the only place the difference between
/// "did nothing" and "did and undid" is visible.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_within_one_cohort_does_not_unsweep_4188() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", Some("P"), T0 + 2).await;
    seed_create_op(&pool, 3, "SUB", Some("P"), T0 + 3).await;
    seed_delete_op(&pool, 4, "P", T0 + 4).await;
    seed_move_op(&pool, 5, "B", "SUB", T0 + 5).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(parent_of(&pool, "B").await.as_deref(), Some("SUB"));
    for id in ["P", "SUB", "B"] {
        assert_eq!(
            deleted_at_ms(&pool, id).await,
            Some(T0 + 4),
            "a move WITHIN one cohort keeps every row at that cohort's ts ({id})"
        );
    }
    assert!(
        diagnostics.move_unswept_inherited_cohort.is_empty(),
        "#4188: the new position implies the SAME cohort, so the un-sweep must \
             short-circuit rather than clear-and-re-stamp: {:?}",
        diagnostics.move_unswept_inherited_cohort
    );
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "#4204: and the sweep must not fire either. The subject is still \
             tombstoned (the un-sweep short-circuited, so nothing cleared it), which \
             is exactly the case `sweep_move_under_tombstoned_ancestor`'s \
             live-subject guard declines — a sweep reported here is a cascade that \
             stamped rows the materializer left alone: {:?}",
        diagnostics.move_swept_under_tombstone
    );
}

/// The recovery MIRROR of `unsweep_short_circuits_a_move_within_one_cohort_4188`
/// (`crate::materializer::handlers::move_convergence_tests`) — the half of
/// that pair this arm was missing, and the absence that let #4204's widened
/// ancestor probe trash a live block on boot repair.
///
/// Same fixture as the test above plus ONE row: `G`, created under `B`
/// AFTER `P`'s delete, so it is LIVE under a tombstone before the move ever
/// runs (a peer adding a child to a block another device concurrently
/// deleted). Then `Move(B → SUB)`, both endpoints in `P`'s ONE cohort.
///
/// The materializer answers "`G` stays live" twice over: the un-sweep
/// short-circuits (`SUB` already carries `t`, so `B`'s tombstone is never
/// cleared), and `sweep_move_under_tombstoned_ancestor`'s live-subject
/// guard then declines a subject whose own row is still tombstoned. Both
/// guards must hold HERE too, and they are independent: the probe's `?2`
/// widening makes `tombstoned_ancestor` `Some` for a subject the sweep must
/// not touch, so the sweep needs its own reason to stay quiet — the
/// un-sweep having actually CLEARED. Without that gate this cascade stamps
/// `G` at `t` and a boot rebuild silently moves a live block into the
/// trash, in exactly the lockstep the un-sweep exists to preserve.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_within_one_cohort_leaves_a_live_orphan_alone_4188() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;

    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", Some("P"), T0 + 2).await;
    seed_create_op(&pool, 3, "SUB", Some("P"), T0 + 3).await;
    seed_delete_op(&pool, 4, "P", T0 + 4).await;
    // Created AFTER the cascade, so it never saw it: live under a tombstone.
    seed_create_op(&pool, 5, "G", Some("B"), T0 + 5).await;
    seed_move_op(&pool, 6, "B", "SUB", T0 + 6).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(parent_of(&pool, "B").await.as_deref(), Some("SUB"));
    for id in ["P", "SUB", "B"] {
        assert_eq!(
            deleted_at_ms(&pool, id).await,
            Some(T0 + 4),
            "precondition: the move stays WITHIN one cohort, so every row the \
                 delete caught keeps that cohort's ts ({id})"
        );
    }
    assert_eq!(
        deleted_at_ms(&pool, "G").await,
        None,
        "#4204: the PRE-EXISTING live orphan is none of this move's business. \
             The materializer leaves it live (short-circuit, then the sweep's \
             live-subject guard); recovery is the third interpreter of the same op \
             (#2894) and must agree, or a boot rebuild puts a live block in the trash"
    );
    assert!(
        diagnostics.move_unswept_inherited_cohort.is_empty(),
        "#4188: the new position implies the SAME cohort, so the un-sweep \
             short-circuits: {:?}",
        diagnostics.move_unswept_inherited_cohort
    );
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "#4204: and with nothing cleared, the subject is still tombstoned — the \
             case the materializer's sweep declines outright: {:?}",
        diagnostics.move_swept_under_tombstone
    );
}

// ---------------------------------------------------------------------
// #4232: every recursive cascade here stops dead at DESCENDANT_DEPTH_CAP.
//
// The engine's walks re-anchor past the cap and warn; these cannot (the
// batched walk is written against the head shape and this pass runs before
// `sqlx::migrate!`). So the truncation stays and the SILENCE goes: each of
// the five capped walks in this file now files a `CascadeTruncation`
// naming itself and the depth it stopped at.
//
// The shape is reachable on a healthy vault: a merged sync tree may be
// deeper than any locally-enforced bound, because no single device's
// create-path guard constrains what a merge produces.
//
// Every truncation test below is paired with a boundary NEGATIVE at exactly
// the cap, so an over-broad probe (one that fired on any deep-ish tree, or
// was off by one) reddens rather than passing by luck.
// ---------------------------------------------------------------------

/// Seed `create_block` ops for one chain `<prefix>0` (root, no parent) →
/// `<prefix>1` → … → `<prefix>{depth}`, i.e. `depth` levels BELOW the root.
/// `created_at` tracks `seq` so the replay order is the seeding order.
/// Returns the next free `seq`.
async fn seed_chain(pool: &SqlitePool, prefix: &str, depth: usize, t0: i64, first_seq: i64) -> i64 {
    let mut seq = first_seq;
    for level in 0..=depth {
        let id = format!("{prefix}{level}");
        let parent = (level > 0).then(|| format!("{prefix}{}", level - 1));
        seed_create_op(pool, seq, &id, parent.as_deref(), t0 + seq).await;
        seq += 1;
    }
    seq
}

/// [`DESCENDANT_DEPTH_CAP`] as a chain length / index bound. A helper rather
/// than an `as` cast at each site, which is a lossy-cast lint.
fn depth_cap() -> usize {
    usize::try_from(DESCENDANT_DEPTH_CAP).expect("the depth cap is a small positive constant")
}

async fn block_exists(pool: &SqlitePool, id: &str) -> bool {
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
        > 0
}

fn truncation(cascade: &'static str, block_id: &str) -> CascadeTruncation {
    CascadeTruncation {
        cascade,
        block_id: block_id.to_owned(),
    }
}

/// #4232 acceptance, on the `delete_block` cascade (#429). A chain one
/// level deeper than the cap: the cascade stamps the cohort down to the
/// frontier and stops, leaving `c{CAP+1}` LIVE under a tombstoned ancestor
/// — an invisible orphan the rebuilt table carries and the live one does
/// not.
///
/// Pre-fix this replay returned a `ReplayDiagnostics` with nothing in it:
/// the truncated rebuild was byte-for-byte indistinguishable from a
/// complete one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_delete_cascade_reports_its_depth_cap_truncation() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    let seq = seed_chain(&pool, "c", cap + 1, T0, 1).await;
    seed_delete_op(&pool, seq, "c0", T0 + seq).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // The truncation is REAL, not merely announced: the cap's frontier is
    // in the cohort and the block one step past it is not.
    assert_eq!(
        deleted_at_ms(&pool, &format!("c{cap}")).await,
        Some(T0 + seq),
        "the cascade reaches exactly to the depth cap"
    );
    assert_eq!(
        deleted_at_ms(&pool, &format!("c{}", cap + 1)).await,
        None,
        "one level past the cap is left LIVE under a tombstoned ancestor — the \
             truncation this test exists to make visible"
    );

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_DELETE, "c0")],
        "#4232: the delete cascade must REPORT which walk truncated, on which seed, \
             and at what depth — reported rather than logged (#3269 R5: the replay may \
             run twice)"
    );
}

/// The boundary negative for the same cascade: a chain exactly AT the cap
/// is fully reached, so nothing may be reported. Reddens on an off-by-one
/// probe (one bounded at the cap instead of one past it) and on any probe
/// that fires on depth alone rather than on tree left unreached.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_delete_cascade_at_exactly_the_cap_reports_nothing() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    let seq = seed_chain(&pool, "c", cap, T0, 1).await;
    seed_delete_op(&pool, seq, "c0", T0 + seq).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    for level in 0..=cap {
        assert_eq!(
            deleted_at_ms(&pool, &format!("c{level}")).await,
            Some(T0 + seq),
            "a chain at exactly the cap is stamped end to end (c{level})"
        );
    }
    assert_eq!(
        diagnostics.cascade_truncations,
        vec![],
        "nothing was left unreached, so nothing may be reported"
    );
}

/// #4232 on the `restore_block` cascade (#613), and the harm is the mirror
/// image: the deep tail stays TOMBSTONED after a restore that should have
/// raised it.
///
/// Two deletes at the same `created_at` put the whole `CAP + 1`-deep chain
/// into ONE cohort (the second seeds at the frontier, so it reaches past
/// where the first stopped; the `deleted_at IS NULL` guard leaves the
/// already-stamped rows alone). The restore then keys on that shared token
/// and truncates at the cap.
///
/// Also pins that the report is per-WALK, not per-replay: the first delete
/// truncates and the second does not, so the vector names two cascades, in
/// replay order, not one aggregate "something truncated".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_restore_cascade_reports_its_depth_cap_truncation() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    let seq = seed_chain(&pool, "c", cap + 1, T0, 1).await;
    let cohort = T0 + seq;
    seed_delete_op(&pool, seq, "c0", cohort).await;
    // Same cohort timestamp, seeded at the frontier: sweeps up the tail the
    // first cascade could not reach. Its own subtree is 1 deep, so THIS
    // delete does not truncate.
    seed_delete_op(&pool, seq + 1, &format!("c{cap}"), cohort).await;
    seed_replay_op(
        &pool,
        seq + 2,
        "restore_block",
        &serde_json::json!({ "block_id": "c0", "deleted_at_ref": cohort }),
        cohort + 1,
    )
    .await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        deleted_at_ms(&pool, &format!("c{cap}")).await,
        None,
        "the restore reaches exactly to the depth cap"
    );
    assert_eq!(
        deleted_at_ms(&pool, &format!("c{}", cap + 1)).await,
        Some(cohort),
        "one level past the cap stays TRASHED after a restore of its own cohort — \
             the restore-side truncation"
    );

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![
            truncation(CASCADE_DELETE, "c0"),
            truncation(CASCADE_RESTORE, "c0"),
        ],
        "#4232: one entry per truncated WALK, naming which cascade — the frontier \
             delete reached everything below it and must NOT appear"
    );
}

/// #4232 on the `purge_block` cascade (#615), whose truncation is the worst
/// of the four descendant walks: the unreached tail survives the purge with
/// a dangling `parent_id`.
///
/// #4287 changed what happens next. The truncation is still REPORTED — the
/// walk really was cut off, and that is what `cascade_truncations` records
/// — but the tail is no longer left for the orphan cleanup to promote to a
/// live top-level block (the resurrection #615 closed). It is finished off
/// by [`purge_truncated_tails`] instead, and that repair is reported in its
/// own right.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_purge_cascade_reports_its_depth_cap_truncation() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    let seq = seed_chain(&pool, "c", cap + 1, T0, 1).await;
    seed_replay_op(
        &pool,
        seq,
        "purge_block",
        &serde_json::json!({ "block_id": "c0" }),
        T0 + seq,
    )
    .await;

    let mut conn = pool.acquire().await.unwrap();
    // `ensure_blocks_table_exists` wraps the head-shaped attempt in a
    // transaction carrying `PRAGMA defer_foreign_keys = ON`, so the replay's
    // intermediate states (dangling `parent_id`s, `page_id` derived only
    // afterwards) are legal and only the committed state is checked; the
    // scaffold fallback has no FK constraints at all. These tests call the
    // replay directly, in autocommit, where that deferral has nothing to
    // attach to — so stand it in per-connection. Without it the truncated
    // purge (whose surviving tail still points at a deleted parent) aborts
    // on an immediate FK check and the test never reaches the behaviour it
    // is about.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *conn)
        .await
        .unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    let tail = format!("c{}", cap + 1);
    assert!(
        !block_exists(&pool, &format!("c{cap}")).await,
        "the purge's first step reaches exactly to the depth cap"
    );
    assert!(
        !block_exists(&pool, &tail).await,
        "#4287: one level past the cap survives that first step, but must NOT survive \
             the replay — the orphan cleanup would otherwise adopt it as a live top-level block"
    );

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_PURGE, "c0")],
        "#4232: the purge cascade must name itself, so a post-mortem can tell \
             an incomplete purge from a merely incomplete trash cohort"
    );
    assert_eq!(
        diagnostics.purge_tails_finished,
        vec![tail],
        "#4287: and the repair names the frontier head it re-anchored from"
    );
    assert_eq!(
        diagnostics.purge_tail_rows_removed, 1,
        "#4287: exactly the one unreached row went with it"
    );
}

/// #4287 acceptance, on the path that makes the loss USER-VISIBLE.
///
/// The `blocks`-table state is what makes the resurrection plausible; the
/// SEARCH HIT is what makes it a broken deletion guarantee. A purge
/// cascade truncated by the depth cap used to leave its tail live with a
/// dangling `parent_id`, which the post-replay orphan cleanup NULLed —
/// producing a block that is
///
/// * invisible in the outline (`parent_id IS NULL` + `block_type =
///   'content'` ⇒ `page_id` stays NULL through the whole derivation loop,
///   so every `WHERE page_id = ?` read misses it), and
/// * absent from the trash (`deleted_at IS NULL`, so it cannot be
///   re-deleted from there), and yet
/// * fully indexed, because `rebuild_fts_index` selects
///   `WHERE deleted_at IS NULL AND content IS NOT NULL` with no tree
///   filter at all, and recovery runs that rebuild synchronously.
///
/// So the test drives the real search command after the real FTS rebuild,
/// not just a `SELECT` against `blocks`. Deeper than `CAP + 1` on purpose:
/// the tail carries a subtree of its own, whose parent links stayed valid,
/// so a fix that only removed the frontier row would still leave the rest
/// of the purged content searchable.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_truncated_purge_leaves_no_searchable_survivor() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    // A distinctive token so the search cannot match seeded noise, and so a
    // hit names the resurrected content unambiguously.
    const MARKER: &str = "purgemarker4287";
    let cap = depth_cap();
    // Two levels past the cap: `p{CAP+1}` is the unreachable frontier and
    // `p{CAP+2}` hangs off it with an intact parent link.
    let deepest = cap + 2;

    let mut seq = 1i64;
    for level in 0..=deepest {
        let id = format!("p{level}");
        let parent = (level > 0).then(|| format!("p{}", level - 1));
        seed_replay_op(
            &pool,
            seq,
            "create_block",
            &serde_json::json!({
                "block_id": id,
                "block_type": "content",
                "parent_id": parent,
                "index": 0,
                "content": format!("{MARKER} level {level}"),
            }),
            T0 + seq,
        )
        .await;
        seq += 1;
    }
    seed_replay_op(
        &pool,
        seq,
        "purge_block",
        &serde_json::json!({ "block_id": "p0" }),
        T0 + seq,
    )
    .await;

    let mut conn = pool.acquire().await.unwrap();
    // As `recover_purge_cascade_reports_its_depth_cap_truncation`: the
    // production caller wraps this in a transaction carrying
    // `PRAGMA defer_foreign_keys = ON`, which is precisely what turns the
    // dangling `parent_id` from an immediate abort into a silent
    // resurrection. Stand it in per-connection so the direct call reaches
    // the same behaviour.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *conn)
        .await
        .unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_PURGE, "p0")],
        "premise: the cascade really was cut off by the depth cap"
    );

    // The rebuild's own FTS seed, run exactly as recovery runs it.
    agaric_store::fts::rebuild_fts_index(&pool).await.unwrap();
    let hits = crate::commands::queries::search_blocks_inner(
        &pool,
        MARKER.to_string(),
        None,
        None,
        serde_json::from_value(serde_json::json!({
            "scope": agaric_store::search_types::SearchScope::AllSpaces,
        }))
        .unwrap(),
        None,
    )
    .await
    .unwrap();
    let ids: Vec<&str> = hits.items.iter().map(|r| r.id.as_str()).collect();
    assert!(
        ids.is_empty(),
        "#4287: NOTHING the user hard-purged may come back as a searchable block; \
             search returned {ids:?}"
    );

    // The table state behind that guarantee, so a failure says which half
    // broke.
    for level in 0..=deepest {
        let id = format!("p{level}");
        assert!(
            !block_exists(&pool, &id).await,
            "#4287: `{id}` is inside the purged subtree and must be gone"
        );
    }
    assert_eq!(
        diagnostics.purge_tails_finished,
        vec![format!("p{}", cap + 1)],
        "#4287: the repair names the frontier head it re-anchored from"
    );
    assert_eq!(
        diagnostics.purge_tail_rows_removed, 2,
        "#4287: the frontier row AND the subtree hanging off it"
    );
}

/// #4287 review, over-delete direction: the tail repair must not sweep up
/// blocks that were never purged.
///
/// `create_block` (`INSERT OR IGNORE`) and `move_block` (an unconditional
/// `UPDATE`) both accept a `parent_id` that does not exist, so an op
/// replayed AFTER a truncated purge can park a live block under the
/// surviving tail — the everyday "peer B edited under a subtree peer A
/// purged" merge. A repair deferred to the end of the replay would then
/// walk that block into its cascade and hard-delete it, with no trash row
/// and no op naming it.
///
/// The unbounded cascade this repair emulates would have removed the tail
/// at purge time, leaving the later `move_block` to point `x` at an id that
/// no longer exists — an orphan, which the blanket cleanup adopts as a live
/// top-level block. So `x` SURVIVES, and the purged chain does not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn truncated_purge_repair_spares_a_block_moved_under_the_tail_afterwards() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();
    let tail = format!("c{}", cap + 1);

    // The chain to be purged, plus an unrelated live block with a child.
    let mut seq = seed_chain(&pool, "c", cap + 1, T0, 1).await;
    seed_create_op(&pool, seq, "x", None, T0 + seq).await;
    seq += 1;
    seed_create_op(&pool, seq, "xkid", Some("x"), T0 + seq).await;
    seq += 1;
    seed_replay_op(
        &pool,
        seq,
        "purge_block",
        &serde_json::json!({ "block_id": "c0" }),
        T0 + seq,
    )
    .await;
    seq += 1;
    // Replayed after the purge: parks `x` under the row the cascade could
    // not reach.
    seed_replay_op(
        &pool,
        seq,
        "move_block",
        &serde_json::json!({ "block_id": "x", "new_parent_id": tail, "new_index": 0 }),
        T0 + seq,
    )
    .await;

    let mut conn = pool.acquire().await.unwrap();
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *conn)
        .await
        .unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_PURGE, "c0")],
        "premise: the cascade really was cut off by the depth cap"
    );
    assert!(
        block_exists(&pool, "x").await && block_exists(&pool, "xkid").await,
        "#4287 review: `x` was never purged — the repair must not follow a \
             parent link created after the purge and destroy it"
    );
    assert_eq!(
        parent_of(&pool, "x").await,
        None,
        "and it lands where an unbounded cascade would have left it: orphaned \
             by the vanished parent, then adopted by the blanket cleanup"
    );
    assert!(
        !block_exists(&pool, &tail).await && !block_exists(&pool, "c0").await,
        "the purged chain itself is still gone"
    );
    assert_eq!(
        diagnostics.purge_tail_rows_removed, 1,
        "exactly the one unreached row — not `x`, and not `xkid`"
    );
}

/// #4287 review, under-delete direction: a row moved OUT of the tail before
/// the end of the replay must not escape the repair.
///
/// Mirror of the case above, and the one that breaks #4287's own acceptance
/// criterion. With the repair deferred to the end of the replay, the
/// re-anchored cascade from the frontier head saw a subtree its child had
/// already left, so hard-purged content stayed live and FTS-indexed under a
/// surviving parent. Under an unbounded cascade that row was gone at purge
/// time and the later `move_block` would have matched no rows at all.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn truncated_purge_repair_catches_a_row_moved_out_of_the_tail_afterwards() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    const MARKER: &str = "escapemarker4287";
    let cap = depth_cap();
    // Two past the cap, so the frontier head at `cap + 1` has a child of
    // its own to lose.
    let escapee = format!("c{}", cap + 2);

    let mut seq = 1i64;
    for level in 0..=(cap + 2) {
        let id = format!("c{level}");
        let parent = (level > 0).then(|| format!("c{}", level - 1));
        seed_replay_op(
            &pool,
            seq,
            "create_block",
            &serde_json::json!({
                "block_id": id,
                "block_type": "content",
                "parent_id": parent,
                "index": 0,
                "content": format!("{MARKER} level {level}"),
            }),
            T0 + seq,
        )
        .await;
        seq += 1;
    }
    // A live block outside the purged chain, to move the escapee under.
    seed_create_op(&pool, seq, "keeper", None, T0 + seq).await;
    seq += 1;
    seed_replay_op(
        &pool,
        seq,
        "purge_block",
        &serde_json::json!({ "block_id": "c0" }),
        T0 + seq,
    )
    .await;
    seq += 1;
    seed_replay_op(
        &pool,
        seq,
        "move_block",
        &serde_json::json!({ "block_id": escapee, "new_parent_id": "keeper", "new_index": 0 }),
        T0 + seq,
    )
    .await;

    let mut conn = pool.acquire().await.unwrap();
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *conn)
        .await
        .unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_PURGE, "c0")],
        "premise: the cascade really was cut off by the depth cap"
    );
    assert!(
        !block_exists(&pool, &escapee).await,
        "#4287 review: `{escapee}` is inside the purged subtree — a later \
             `move_block` must not be able to carry it back out alive"
    );

    agaric_store::fts::rebuild_fts_index(&pool).await.unwrap();
    let hits = crate::commands::queries::search_blocks_inner(
        &pool,
        MARKER.to_string(),
        None,
        None,
        serde_json::from_value(serde_json::json!({
            "scope": agaric_store::search_types::SearchScope::AllSpaces,
        }))
        .unwrap(),
        None,
    )
    .await
    .unwrap();
    let ids: Vec<&str> = hits.items.iter().map(|r| r.id.as_str()).collect();
    assert!(
        ids.is_empty(),
        "#4287: NOTHING the user hard-purged may come back as a searchable block; \
             search returned {ids:?}"
    );
    assert!(
        block_exists(&pool, "keeper").await,
        "the block it was moved under is untouched"
    );
}

/// #4289 (1): the truncation answer and the rows the cascade acts on come
/// from ONE materialised walk, so they cannot diverge.
///
/// Before this, a separate depth-100 probe walked the subtree for an
/// `EXISTS` and the cascade's DML walked it again; the two recursive arms
/// were kept byte-identical by hand, which is a property an edit can break
/// silently. This asserts the structural version: after
/// [`materialize_cascade_cohort`], the temp cohort holds exactly the rows
/// the DML will key on, and the truncation flag plus
/// [`cascade_cohort_unreached_children`] are read off those same rows.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cascade_cohort_answers_truncation_from_the_rows_the_cascade_acts_on() {
    let (pool, _dir) = test_pool().await;
    let cap = depth_cap();

    // Build the chain directly: this is a unit test of the walk, not of the
    // replay loop around it.
    for level in 0..=(cap + 1) {
        let parent = (level > 0).then(|| format!("w{}", level - 1));
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, 'content', 'w', ?, 0)",
        )
        .bind(format!("w{level}"))
        .bind(parent)
        .execute(&pool)
        .await
        .unwrap();
    }

    let mut conn = pool.acquire().await.unwrap();
    let truncated = materialize_cascade_cohort(&mut conn, "w0", CascadeReach::Standard)
        .await
        .unwrap();
    assert!(
        truncated,
        "a chain one level past the cap is truncated by construction"
    );

    let cohort: Vec<(String, i64)> =
        sqlx::query_as("SELECT id, depth FROM recovery_cascade_cohort ORDER BY depth")
            .fetch_all(&mut *conn)
            .await
            .unwrap();
    assert_eq!(
        cohort.len(),
        cap + 1,
        "the cohort IS the cascade's row set: depths 0..=CAP and nothing more"
    );
    assert_eq!(
        cohort.last().map(|(id, depth)| (id.as_str(), *depth)),
        Some((format!("w{cap}").as_str(), DESCENDANT_DEPTH_CAP)),
        "and it stops exactly at the cap"
    );
    assert_eq!(
        cascade_cohort_unreached_children(&mut conn).await.unwrap(),
        vec![format!("w{}", cap + 1)],
        "the unreached frontier is read off those same rows, not a second walk"
    );

    // The negative half: a subtree that fits reports nothing, and the
    // cohort still holds the whole thing.
    let shallow_root = format!("w{}", cap - 1);
    let truncated = materialize_cascade_cohort(&mut conn, &shallow_root, CascadeReach::Standard)
        .await
        .unwrap();
    assert!(
        !truncated,
        "a subtree that fits inside the cap is not truncated"
    );
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM recovery_cascade_cohort")
        .fetch_one(&mut *conn)
        .await
        .unwrap();
    assert_eq!(
        rows, 3,
        "and the cohort still carries the full subtree the DML will act on"
    );
}

/// #4289 (2): the truncation site list is bounded, and still reports the
/// true total.
///
/// `cascade_truncations` grows per truncated OP and has a documented
/// high-frequency BENIGN trigger (every `move_block` under a merged chain
/// deeper than the cap, with no tombstone anywhere), so the record most
/// likely to matter is the one most likely to be flooded.
#[test]
fn truncation_site_list_is_head_bounded_and_names_the_true_total() {
    let over = MAX_REPORTED_TRUNCATION_SITES + 7;
    let flood: Vec<CascadeTruncation> = (0..over)
        .map(|i| truncation(CASCADE_MOVE_SWEEP_ANCESTOR_PROBE, &format!("b{i}")))
        .collect();

    let sites = format_truncation_sites(&flood);
    assert_eq!(
        sites.matches(CASCADE_MOVE_SWEEP_ANCESTOR_PROBE).count(),
        MAX_REPORTED_TRUNCATION_SITES,
        "at most the head-N sites are listed, got: {sites}"
    );
    assert!(
        sites.contains(&format!("`b{}`", MAX_REPORTED_TRUNCATION_SITES - 1)),
        "the last listed site is the N-th, got: {sites}"
    );
    assert!(
        !sites.contains(&format!("`b{MAX_REPORTED_TRUNCATION_SITES}`")),
        "the N+1-th site is counted, not listed, got: {sites}"
    );
    assert!(
        sites.ends_with("…and 7 more"),
        "the suffix must report the TRUE remaining count, got: {sites}"
    );

    // Under the bound nothing is elided and no suffix appears.
    let few: Vec<CascadeTruncation> = (0..3)
        .map(|i| truncation(CASCADE_PURGE, &format!("s{i}")))
        .collect();
    let sites = format_truncation_sites(&few);
    assert!(
        !sites.contains("more"),
        "a short list must not grow a suffix, got: {sites}"
    );
    assert_eq!(
        sites.matches(CASCADE_PURGE).count(),
        3,
        "and must list every site, got: {sites}"
    );
}

/// #4232 on the `move_block` arm's DOWNWARD sweep (#4187). `P` is trashed,
/// `b0` is moved under it carrying a `CAP + 1`-deep subtree; the sweep
/// stamps the cohort to the cap and stops, so the tail stays live under a
/// tombstone — the invisible orphan #4187 exists to remove, reintroduced
/// below depth 100.
///
/// The upward probe here is NOT truncated (`P` is the parent, depth 1), so
/// exactly one entry appears and it names the sweep, not the probe.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_sweep_cascade_reports_its_depth_cap_truncation() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    let seq = seed_chain(&pool, "b", cap + 1, T0, 1).await;
    seed_create_op(&pool, seq, "P", None, T0 + seq).await;
    seed_delete_op(&pool, seq + 1, "P", T0 + seq + 1).await;
    seed_move_op(&pool, seq + 2, "b0", "P", T0 + seq + 2).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    let cohort = deleted_at_ms(&pool, "P").await;
    assert_eq!(cohort, Some(T0 + seq + 1), "P's own cohort anchor");
    assert_eq!(
        diagnostics.move_swept_under_tombstone,
        vec!["b0".to_string()],
        "the sweep DID fire — this test is about its reach, not its trigger"
    );
    assert_eq!(
        deleted_at_ms(&pool, &format!("b{cap}")).await,
        cohort,
        "the sweep reaches exactly to the depth cap"
    );
    assert_eq!(
        deleted_at_ms(&pool, &format!("b{}", cap + 1)).await,
        None,
        "one level past the cap is left live under a tombstoned ancestor"
    );

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_MOVE_SWEEP, "b0")],
        "#4232: the sweep cascade truncated; its ancestor probe (P is the parent, \
             depth 1) did not, and must not be reported"
    );
}

/// #4232 on the fifth capped walk — the `move_block` arm's UPWARD
/// nearest-tombstoned-ancestor probe, which the issue's list of four does
/// not name.
///
/// `c0` is trashed while childless; the chain `c1..c{CAP}` is then created
/// UNDER it (a peer adding children to a block another device concurrently
/// deleted — the shape
/// `recover_move_of_an_already_tombstoned_block_keeps_its_original_cohort`
/// already relies on), so every ancestor between `X` and the tombstone is
/// LIVE. `c0` therefore sits at depth `CAP + 1` from `X`, one step beyond
/// the probe, and the sweep does not fire at all.
///
/// This is the truncation whose silence is most complete: no cohort is
/// stamped, no row differs from a correct no-op, and pre-fix the returned
/// diagnostics were empty — identical to the overwhelmingly common case of
/// a move under a live parent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_ancestor_probe_reports_its_depth_cap_truncation() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    seed_create_op(&pool, 1, "c0", None, T0 + 1).await;
    seed_delete_op(&pool, 2, "c0", T0 + 2).await;
    let mut seq = 3;
    for level in 1..=cap {
        seed_create_op(
            &pool,
            seq,
            &format!("c{level}"),
            Some(&format!("c{}", level - 1)),
            T0 + seq,
        )
        .await;
        seq += 1;
    }
    seed_create_op(&pool, seq, "X", None, T0 + seq).await;
    seed_move_op(&pool, seq + 1, "X", &format!("c{cap}"), T0 + seq + 1).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        deleted_at_ms(&pool, "c0").await,
        Some(T0 + 2),
        "the tombstone the probe was supposed to find is really there"
    );
    assert_eq!(
        parent_of(&pool, "X").await,
        Some(format!("c{cap}")),
        "the move is applied regardless"
    );
    assert_eq!(
        deleted_at_ms(&pool, "X").await,
        None,
        "the probe missed the tombstone at depth CAP+1, so X is left live under a \
             trashed root — the silent wrong answer"
    );
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "no sweep fired: {:?}",
        diagnostics.move_swept_under_tombstone
    );

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_MOVE_SWEEP_ANCESTOR_PROBE, "X")],
        "#4232: an unbounded probe would have found the tombstone, so the capped one \
             must say it ran out of rope"
    );
}

/// The boundary positive's mirror, one level shallower: `c0` sits at
/// exactly depth `CAP` from `X`, the production probe reaches it, the sweep
/// fires, and nothing is reported.
///
/// What this pins is the SWEEP at the cap boundary, not the truncation
/// probe. Because the tombstone is found, the climb's
/// `ancestor_climb_truncated` answer is never consulted here at all, so this
/// case is blind to both an off-by-one
/// in that probe and to the loss of the `is_none()` suppression guard — the
/// two shapes it reads as if it rejected. Those are pinned by
/// `recover_move_ancestor_probe_at_exactly_the_cap_with_no_tombstone_reports_nothing`
/// and
/// `recover_move_ancestor_probe_suppressed_when_a_tombstone_was_found_within_the_cap`
/// respectively.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_ancestor_probe_at_exactly_the_cap_reports_nothing() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();
    // `c0` is at depth `chain_len + 1` from X; we want exactly `cap`.
    let chain_len = cap - 1;

    seed_create_op(&pool, 1, "c0", None, T0 + 1).await;
    seed_delete_op(&pool, 2, "c0", T0 + 2).await;
    let mut seq = 3;
    for level in 1..=chain_len {
        seed_create_op(
            &pool,
            seq,
            &format!("c{level}"),
            Some(&format!("c{}", level - 1)),
            T0 + seq,
        )
        .await;
        seq += 1;
    }
    seed_create_op(&pool, seq, "X", None, T0 + seq).await;
    seed_move_op(&pool, seq + 1, "X", &format!("c{chain_len}"), T0 + seq + 1).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        deleted_at_ms(&pool, "X").await,
        Some(T0 + 2),
        "the probe reaches the tombstone at exactly the cap, so X joins its cohort"
    );
    assert_eq!(
        diagnostics.move_swept_under_tombstone,
        vec!["X".to_string()],
        "the sweep fired"
    );
    assert_eq!(
        diagnostics.cascade_truncations,
        vec![],
        "the walk answered completely, so nothing may be reported"
    );
}

/// The upward probe's REAL boundary negative: the probe is consulted (no
/// tombstone is found, so the `is_none()` arm runs) and the chain's top
/// sits at exactly depth `CAP` from `X`, so the climb answered completely.
///
/// Unlike
/// `recover_move_ancestor_probe_at_exactly_the_cap_reports_nothing`, which
/// finds a tombstone and therefore never reaches the probe, this is the
/// case an off-by-one probe cannot pass: bounded at `CAP` instead of
/// `CAP + 1` it would see `c0` at depth `CAP` and report a truncation on a
/// walk that ran to the root.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_ancestor_probe_at_exactly_the_cap_with_no_tombstone_reports_nothing() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();
    // `c0` ends up at depth `chain_len + 1` from `X`; we want exactly `cap`.
    let chain_len = cap - 1;

    // Every block LIVE: no delete op anywhere in the log.
    let mut seq = seed_chain(&pool, "c", chain_len, T0, 1).await;
    seed_create_op(&pool, seq, "X", None, T0 + seq).await;
    seq += 1;
    seed_move_op(&pool, seq, "X", &format!("c{chain_len}"), T0 + seq).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        parent_of(&pool, "X").await,
        Some(format!("c{chain_len}")),
        "the move is applied"
    );
    assert_eq!(
        deleted_at_ms(&pool, "X").await,
        None,
        "there is no tombstone to sweep into"
    );
    assert!(
        diagnostics.move_swept_under_tombstone.is_empty(),
        "no sweep fired: {:?}",
        diagnostics.move_swept_under_tombstone
    );
    assert_eq!(
        diagnostics.cascade_truncations,
        vec![],
        "the climb reached the root within the cap, so nothing may be reported"
    );
}

/// The suppression rule, which no other test reaches: a tombstone found
/// WITHIN the cap is by construction the nearest one (`ORDER BY a.depth
/// LIMIT 1` over ancestors 1..CAP), so the probe must stay silent even
/// though the chain provably continues past `CAP + 1`.
///
/// `c{CAP}` is tombstoned as a descendant of `delete_block(c{CAP - 1})`, so
/// `X`'s nearest tombstoned ancestor is at depth 1 — while `c0` sits at
/// depth `CAP + 1`, exactly the level `ancestor_climb_truncated` reports on.
/// Dropping the `tombstoned_ancestor.is_none()` guard turns this red; with
/// it, the answer could not have changed and the report would be noise.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_ancestor_probe_suppressed_when_a_tombstone_was_found_within_the_cap() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    let mut seq = seed_chain(&pool, "c", cap, T0, 1).await;
    // Trashes `c{cap - 1}` and its only descendant `c{cap}`.
    let cohort = T0 + seq;
    seed_delete_op(&pool, seq, &format!("c{}", cap - 1), cohort).await;
    seq += 1;
    seed_create_op(&pool, seq, "X", None, T0 + seq).await;
    seq += 1;
    seed_move_op(&pool, seq, "X", &format!("c{cap}"), T0 + seq).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        deleted_at_ms(&pool, &format!("c{cap}")).await,
        Some(cohort),
        "the nearest tombstoned ancestor sits at depth 1 from X"
    );
    assert_eq!(
        deleted_at_ms(&pool, "X").await,
        Some(cohort),
        "so the sweep fired and X joined that cohort"
    );
    assert_eq!(
        diagnostics.move_swept_under_tombstone,
        vec!["X".to_string()],
    );
    assert_eq!(
        diagnostics.cascade_truncations,
        vec![],
        "the chain continues to `c0` at depth CAP + 1, but a nearer tombstone was already \
             found, so the unreachable part could not have changed the answer"
    );
}

/// #4232, the probe's known FALSE POSITIVE on the upward arm, pinned as a
/// documented characteristic rather than left as a surprise: `X` is moved
/// under a chain deeper than the cap that carries NO tombstone at any
/// depth. The production probe's `None` is the right answer, the sweep is
/// right not to fire, every row is right — and a truncation is still
/// reported, because the probe establishes only that the climb was cut off.
///
/// This is the most FREQUENT report on the very vault #4232 is about (a
/// merged tree deeper than the cap): one per `move_block` op under the deep
/// chain. `ReplayDiagnostics::emit` therefore says "verify", not "this is
/// wrong"; making it exact needs the depth-unbounded re-anchoring walk,
/// i.e. the issue's option 1.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_move_ancestor_probe_reports_a_deep_live_chain_with_no_tombstone() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();

    // One link deeper than the boundary negative above: `c0` lands at
    // depth `CAP + 1` from `X`. Still no delete op anywhere.
    let mut seq = seed_chain(&pool, "c", cap, T0, 1).await;
    seed_create_op(&pool, seq, "X", None, T0 + seq).await;
    seq += 1;
    seed_move_op(&pool, seq, "X", &format!("c{cap}"), T0 + seq).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // The rebuild is CORRECT: nothing is tombstoned, so an unbounded climb
    // would also have found no tombstoned ancestor and also not swept.
    assert_eq!(deleted_at_ms(&pool, "X").await, None);
    assert_eq!(deleted_at_ms(&pool, "c0").await, None);
    assert!(diagnostics.move_swept_under_tombstone.is_empty());

    assert_eq!(
        diagnostics.cascade_truncations,
        vec![truncation(CASCADE_MOVE_SWEEP_ANCESTOR_PROBE, "X")],
        "structural, not semantic: the climb ran out of rope, which is all the report \
             claims — see `materialize_cascade_cohort`'s \"What the truncation flag does NOT \
             establish\""
    );
}

/// #4233: the DOWNWARD arm no longer has that characteristic. Everything
/// past the cap is already tombstoned in an earlier cohort, and the delete
/// cascade's walk is now `CascadeReach::Active` — it stops AT the tombstone
/// rather than descending through it — so there is nothing beyond the cap
/// the walk would have visited and NO truncation is reported.
///
/// This test previously pinned the opposite (a report on a byte-identical
/// rebuild) as the accepted downward-arm false positive. It moved with the
/// reach, because the probe mirrors the cascade's own walk: pruning the
/// walk makes the probe exact for this shape. A genuinely truncated delete
/// cascade — a LIVE tail past the cap — still reports, pinned by
/// `recover_delete_cascade_reports_its_depth_cap_truncation`. The
/// remaining false-positive shapes are the restore cohort's and the move
/// arm's upward probe (see `materialize_cascade_cohort`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_delete_cascade_stops_at_an_already_tombstoned_deep_tail() {
    let (pool, _dir) = test_pool().await;
    const T0: i64 = 1_767_225_600_000;
    let cap = depth_cap();
    let tail = format!("c{}", cap + 1);

    let seq = seed_chain(&pool, "c", cap + 1, T0, 1).await;
    // Trash the one node past the cap first, in a cohort of its own.
    seed_delete_op(&pool, seq, &tail, T0 + seq).await;
    seed_delete_op(&pool, seq + 1, "c0", T0 + seq + 1).await;

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        deleted_at_ms(&pool, &tail).await,
        Some(T0 + seq),
        "the deep tail keeps its ORIGINAL cohort — which is exactly what an uncapped \
             cascade would also have left it with, since the guard skips it"
    );
    assert_eq!(
        deleted_at_ms(&pool, &format!("c{cap}")).await,
        Some(T0 + seq + 1),
        "and the reachable cohort is stamped in full"
    );

    assert!(
        diagnostics.cascade_truncations.is_empty(),
        "the Active walk stopped at the tombstoned tail, so nothing past the cap was \
             missed and nothing is reported (#4233); got {:?}",
        diagnostics.cascade_truncations
    );
}

/// #618 / #4187: the pre-0080 (TEXT) era. `deleted_at` is rfc3339 TEXT
/// there, and the sweep has to stay era-correct — which is the concrete
/// reason it cannot delegate to the materializer's
/// `sweep_move_under_tombstoned_ancestor`, whose ancestor probe DECODES
/// `deleted_at` as `i64` and whose cohort write BINDS an `i64`.
///
/// This drives the identical op set as the acceptance test against the
/// TEXT-era table shape and reads the result back as `String`: an epoch-ms
/// stamp would either mismatch `P`'s rfc3339 or fail to decode outright.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_text_era_move_sweep_stamps_the_ancestors_rfc3339_cohort() {
    let (pool, _dir) = test_pool().await;

    // Replace the migrated (INTEGER-era) table with the pre-0080 shape, as
    // `recover_text_era_restore_block_cohort_julianday_branch` does.
    sqlx::query("DROP TABLE IF EXISTS blocks")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "CREATE TABLE blocks (
                 id             TEXT NOT NULL PRIMARY KEY,
                 block_type     TEXT NOT NULL DEFAULT 'content',
                 content        TEXT,
                 parent_id      TEXT,
                 position       INTEGER,
                 deleted_at     TEXT,
                 todo_state     TEXT,
                 priority       TEXT,
                 due_date       TEXT,
                 scheduled_date TEXT,
                 page_id        TEXT
             )",
    )
    .execute(&pool)
    .await
    .unwrap();

    const T0: i64 = 1_767_225_600_000;
    seed_create_op(&pool, 1, "P", None, T0 + 1).await;
    seed_create_op(&pool, 2, "B", None, T0 + 2).await;
    seed_delete_op(&pool, 3, "P", T0 + 3).await;
    seed_move_op(&pool, 4, "B", "P", T0 + 4).await;

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ false)
        .await
        .unwrap();
    drop(conn);

    let deleted_at_text = |id: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };

    let cohort = deleted_at_text("P").await;
    let cohort_text = cohort
        .clone()
        .expect("the TEXT-era delete arm must tombstone P");
    assert!(
        cohort_text.contains('T'),
        "pre-0080 the cohort stamp is rfc3339 TEXT, got {cohort_text:?}"
    );
    assert_eq!(
        deleted_at_text("B").await,
        cohort,
        "#4187: the swept block must carry the ancestor's own era-correct stamp, \
             byte for byte — an epoch-ms value here would wedge the 0080 backfill"
    );
}

/// The payoff of stamping the ancestor's OWN timestamp rather than merely
/// "some tombstone": the swept block is restorable as part of the cohort it
/// joined, and only as part of THAT cohort. Replays
/// `{Create(P), Create(B), Delete(P), Move(B → P), Restore(P)}` twice — once
/// with the restore carrying the delete's cohort token, once with a
/// non-matching one — since the restore arm keys its cascade on
/// `deleted_at = deleted_at_ref` (#613).
///
/// The non-matching replay is the falsifying half: pre-fix `B` was never
/// stamped, so it read live there too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_swept_move_joins_a_cohort_the_restore_arm_keys_on() {
    const T0: i64 = 1_767_225_600_000;
    const COHORT: i64 = T0 + 3;

    async fn replay_with_restore_ref(restore_ref: i64) -> (Option<i64>, Option<i64>) {
        let (pool, _dir) = test_pool().await;
        seed_create_op(&pool, 1, "P", None, T0 + 1).await;
        seed_create_op(&pool, 2, "B", None, T0 + 2).await;
        seed_delete_op(&pool, 3, "P", COHORT).await;
        seed_move_op(&pool, 4, "B", "P", T0 + 4).await;
        seed_replay_op(
            &pool,
            5,
            "restore_block",
            &serde_json::json!({ "block_id": "P", "deleted_at_ref": restore_ref }),
            T0 + 5,
        )
        .await;

        let mut conn = pool.acquire().await.unwrap();
        recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
            .await
            .unwrap();
        drop(conn);
        (
            deleted_at_ms(&pool, "P").await,
            deleted_at_ms(&pool, "B").await,
        )
    }

    let (p, b) = replay_with_restore_ref(COHORT).await;
    assert_eq!(p, None, "the restore's token matches P's cohort");
    assert_eq!(
        b, None,
        "the swept block rides the same cohort token back out — it is restorable as \
             one unit with the ancestor whose trash it joined"
    );

    let (p, b) = replay_with_restore_ref(COHORT + 42).await;
    assert_eq!(
        p,
        Some(COHORT),
        "a restore carrying a different cohort token un-deletes nothing"
    );
    assert_eq!(
        b,
        Some(COHORT),
        "#4187: and the swept block stays in the cohort it joined, rather than being \
             left live as it was before the sweep existed"
    );
}

/// #1536: a corrupted op_log carrying two `create_block` ops for the SAME
/// id must not silently flatten. ULIDs make a real collision impossible, so
/// the duplicate is corruption. Recovery stays idempotent — `OR IGNORE`
/// tolerates the second create (no abort, first row intact) — but the
/// `rows_affected == 0` arm logs a warn so the drop is observable. This
/// asserts the recovery completes and the FIRST create wins (its content is
/// preserved, the colliding second is ignored).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_duplicate_create_block_keeps_first_and_does_not_abort() {
    let (pool, _dir) = test_pool().await;

    // Two create_block ops sharing id "dup", distinct content. The second
    // is the corrupting duplicate; under OR IGNORE it is dropped.
    let seed_create = |content: &'static str, seq: i64| {
        let pool = pool.clone();
        async move {
            let payload = serde_json::json!({
                "block_id": "dup",
                "block_type": "content",
                "index": 0,
                "content": content,
            })
            .to_string();
            sqlx::query(
                "INSERT INTO op_log \
                     (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
                     VALUES ('dev', ?, NULL, ?, 'create_block', ?, ?)",
            )
            .bind(seq)
            .bind(format!("h{seq}"))
            .bind(&payload)
            .bind(1_767_225_600_000_i64 + seq)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    seed_create("first-wins", 1).await;
    seed_create("second-ignored", 2).await;

    // Recovery must NOT abort on the duplicate (idempotent OR IGNORE).
    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // Exactly one row, and the FIRST create's content is intact.
    let rows: Vec<String> =
        sqlx::query_scalar::<_, String>("SELECT content FROM blocks WHERE id = 'dup'")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec!["first-wins".to_string()],
        "duplicate create_block must leave exactly the first row intact (#1536)"
    );
}

/// #2052(1a): the iterative `page_id` reconstruction loop in
/// [`recover_blocks_from_op_log`] must converge for multi-level
/// `page > content > content` nesting. A page self-references
/// (`page_id = id`); each content block inherits its nearest page
/// ancestor's `page_id` from its parent. Because a deep child's parent has
/// no `page_id` yet on the first pass, the fixed-point loop has to make
/// MULTIPLE passes (one per nesting level) before every content block
/// resolves — a single pass would leave the grandchild NULL. This drives a
/// page > L1 > L2 chain from an op-log and asserts BOTH content blocks land
/// the page's id (the loop iterated to convergence, not just once).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_reconstructs_page_id_for_multi_level_nesting() {
    let (pool, _dir) = test_pool().await;
    sqlx::query("DROP TABLE IF EXISTS blocks")
        .execute(&pool)
        .await
        .unwrap();
    // Constraint-free temp recovery table (the at-head INTEGER era).
    sqlx::query(
        "CREATE TABLE blocks (
                 id TEXT NOT NULL PRIMARY KEY, block_type TEXT NOT NULL DEFAULT 'content',
                 content TEXT, parent_id TEXT, position INTEGER, deleted_at INTEGER,
                 todo_state TEXT, priority TEXT, due_date TEXT, scheduled_date TEXT, page_id TEXT
             )",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Op-log: page "pg" → content "l1" (child of pg) → content "l2" (child
    // of l1). Replay order is `created_at, device_id, seq`.
    let seed =
        |id: &'static str, block_type: &'static str, parent: Option<&'static str>, seq: i64| {
            let pool = pool.clone();
            async move {
                let mut payload = serde_json::json!({
                    "block_id": id,
                    "block_type": block_type,
                    "index": 0,
                    "content": id,
                });
                if let Some(p) = parent {
                    payload["parent_id"] = serde_json::Value::String(p.to_string());
                }
                sqlx::query(
                    "INSERT INTO op_log \
                     (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
                     VALUES ('dev', ?, NULL, ?, 'create_block', ?, ?)",
                )
                .bind(seq)
                .bind(format!("h{seq}"))
                .bind(payload.to_string())
                .bind(1_767_225_600_000_i64 + seq)
                .execute(&pool)
                .await
                .unwrap();
            }
        };
    seed("pg", "page", None, 1).await;
    seed("l1", "content", Some("pg"), 2).await;
    seed("l2", "content", Some("l1"), 3).await;

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    let page_id = |id: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>("SELECT page_id FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };

    assert_eq!(
        page_id("pg").await.as_deref(),
        Some("pg"),
        "a page self-references its own id"
    );
    assert_eq!(
        page_id("l1").await.as_deref(),
        Some("pg"),
        "the direct child content inherits the page id (first loop pass)"
    );
    assert_eq!(
        page_id("l2").await.as_deref(),
        Some("pg"),
        "the grandchild content must ALSO resolve to the page id — the \
             iterative loop has to converge over multiple passes (#2052)"
    );
}

/// #2052(1b): a block whose `parent_id` points at a cross-device id absent
/// from the local op_log is an ORPHAN. [`recover_blocks_from_op_log`] NULLs
/// such dangling parents before computing `page_id`, so migration 0073's
/// `INSERT INTO _new_blocks` (which re-validates the `parent_id REFERENCES
/// blocks(id)` self-FK) does not abort. This test:
///   1. replays a `create_block` whose parent is an absent cross-device id,
///   2. asserts the recovered row's `parent_id` is NULLed, then
///   3. runs the REAL migration 0073 SQL (extracted from the live migrator)
///      against the recovered table and asserts it COMMITS — i.e. the
///      rebuilt `blocks` accepts the recovered rows and 0073's
///      `page_id_self_for_pages` CHECK is satisfied.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_nulls_cross_device_orphan_parent_and_migration_0073_accepts() {
    let (pool, _dir) = test_pool().await;
    // Reproduce the recovery temp table verbatim (the live `blocks` after a
    // partial 0073 DROP): no FK, no CHECK. We rebuild it so the orphan
    // parent can be seeded without the FK rejecting it up front.
    sqlx::query("DROP TABLE IF EXISTS blocks")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "CREATE TABLE blocks (
                 id TEXT NOT NULL PRIMARY KEY, block_type TEXT NOT NULL DEFAULT 'content',
                 content TEXT, parent_id TEXT, position INTEGER, deleted_at INTEGER,
                 todo_state TEXT, priority TEXT, due_date TEXT, scheduled_date TEXT, page_id TEXT
             )",
    )
    .execute(&pool)
    .await
    .unwrap();

    // A page present locally, plus an orphan content block whose parent
    // ("remote-parent") was created on another device and is NOT in the
    // local op_log. A self-page row keeps a page present so the 0073 CHECK
    // arm (`block_type = 'page' OR page_id = id`) is exercised on real data.
    let seed_create =
        |id: &'static str, block_type: &'static str, parent: Option<&'static str>, seq: i64| {
            let pool = pool.clone();
            async move {
                let mut payload = serde_json::json!({
                    "block_id": id, "block_type": block_type, "index": 0, "content": id,
                });
                if let Some(p) = parent {
                    payload["parent_id"] = serde_json::Value::String(p.to_string());
                }
                sqlx::query(
                    "INSERT INTO op_log \
                         (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
                         VALUES ('dev', ?, NULL, ?, 'create_block', ?, ?)",
                )
                .bind(seq)
                .bind(format!("h{seq}"))
                .bind(payload.to_string())
                .bind(1_767_225_600_000_i64 + seq)
                .execute(&pool)
                .await
                .unwrap();
            }
        };
    seed_create("pg", "page", None, 1).await;
    seed_create("orphan", "content", Some("remote-parent"), 2).await;

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // (2) the dangling cross-device parent is NULLed.
    let orphan_parent =
        sqlx::query_scalar::<_, Option<String>>("SELECT parent_id FROM blocks WHERE id = ?")
            .bind("orphan")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        orphan_parent, None,
        "a parent absent from the local op_log (cross-device id) must be NULLed (#2052)"
    );
    // The page row self-references (page_id = id), satisfying 0073's CHECK.
    let pg_page_id =
        sqlx::query_scalar::<_, Option<String>>("SELECT page_id FROM blocks WHERE id = ?")
            .bind("pg")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        pg_page_id.as_deref(),
        Some("pg"),
        "the page self-references"
    );

    // (3) run the REAL migration 0073 against the recovered table. Its
    // `INSERT INTO _new_blocks SELECT * FROM blocks` re-validates the
    // self-FK (NULLed orphan parents pass) and fires the
    // `page_id_self_for_pages` CHECK (the page row passes). A surviving
    // dangling parent or a `page_id != id` page would abort here.
    let migrator = sqlx::migrate!("./migrations");
    let sql_0073 = migrator
        .iter()
        .find(|m| m.version == 73 && m.migration_type.is_up_migration())
        .expect("migration 0073 exists")
        .sql
        .as_str()
        .to_owned();
    sqlx::query(sqlx::AssertSqlSafe(sql_0073))
        .execute(&pool)
        .await
        .expect(
            "migration 0073 must accept the recovered rows — the orphan parent was NULLed \
                 and every page self-references, so its self-FK re-validation and \
                 page_id_self_for_pages CHECK both pass (#2052)",
        );

    // Post-migration the rows survive in the rebuilt (CHECK-bearing) table.
    let orphan_after =
        sqlx::query_scalar::<_, Option<String>>("SELECT parent_id FROM blocks WHERE id = ?")
            .bind("orphan")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        orphan_after, None,
        "the orphan row survives the rebuild with a NULL parent"
    );
    let count: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 2, "both recovered rows survive the 0073 rebuild");
}

/// #1536 control: a single, non-colliding `create_block` recovers cleanly —
/// the `rows_affected == 0` warn arm is NOT taken (the insert affects one
/// row), and the block materializes as expected.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_single_create_block_no_duplicate_warn() {
    let (pool, _dir) = test_pool().await;

    let payload = serde_json::json!({
        "block_id": "solo",
        "block_type": "content",
        "index": 0,
        "content": "hello",
    })
    .to_string();
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('dev', 1, NULL, 'h1', 'create_block', ?, ?)",
    )
    .bind(&payload)
    .bind(1_767_225_600_001_i64)
    .execute(&pool)
    .await
    .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    let content: String =
        sqlx::query_scalar::<_, String>("SELECT content FROM blocks WHERE id = 'solo'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(content, "hello", "single create_block must recover cleanly");
}

/// #2504: [`persisted_engine_snapshot_count`] counts only `loro_doc_state`
/// rows that carry an actual snapshot blob — the recoverable engine state
/// the op-log rebuild would drop. An absent table, an empty table, and an
/// empty-blob row all read as "nothing to lose".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn persisted_engine_snapshot_count_counts_only_real_snapshots_2504() {
    let (pool, _dir) = test_pool().await;

    // Empty (but migrated) table ⇒ 0.
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(
        persisted_engine_snapshot_count(&mut conn).await.unwrap(),
        0,
        "no engine snapshots ⇒ 0"
    );
    drop(conn);

    // A real snapshot row ⇒ counted; an empty-blob row ⇒ ignored.
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-real', ?, 0, 1)",
    )
    .bind(vec![1_u8, 2, 3, 4])
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-empty', X'', 0, 0)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(
        persisted_engine_snapshot_count(&mut conn).await.unwrap(),
        1,
        "only the non-empty snapshot row counts as recoverable engine state"
    );
}

/// #2504 (pins the disaster-path gap): [`recover_blocks_from_op_log`]
/// replays only the locally-authored op_log rows, so it reconstructs ONLY
/// locally-authored content. Remote-authored content lives solely in the
/// per-space Loro engine snapshots (`loro_doc_state`) and is NOT reprojected
/// by this replay — it is silently dropped on recovery.
///
/// This test pins the CURRENT (known-incomplete) behavior: a device holds a
/// synced engine snapshot plus one locally-authored op; after recovery the
/// local block survives, the engine snapshot is left untouched (never
/// consulted), and no remote-authored block is reconstructed. When the
/// engine-first reprojection lands (#2503 / #2504), recovery should instead
/// reproject the engine state and the "remote content survives" assertion in
/// the issue's acceptance criteria flips — at which point this test is
/// updated to assert survival rather than the gap.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_blocks_from_op_log_is_device_local_only_2504() {
    let (pool, _dir) = test_pool().await;

    // A synced device: the engine holds convergent state (stands in for
    // remote-authored content) in `loro_doc_state`, but the op_log carries
    // ONLY the block this device authored locally — a remote op is at most an
    // audit row the replay skips, so there is deliberately no op for "remote-b".
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-1', ?, 0, 7)",
    )
    .bind(vec![9_u8, 9, 9, 9])
    .execute(&pool)
    .await
    .unwrap();

    let payload = serde_json::json!({
        "block_id": "local-a",
        "block_type": "content",
        "index": 0,
        "content": "authored here",
    })
    .to_string();
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('this-device', 1, NULL, 'h1', 'create_block', ?, ?)",
    )
    .bind(&payload)
    .bind(1_767_225_600_000_i64)
    .execute(&pool)
    .await
    .unwrap();

    // The migrated `blocks` table is empty at boot; recovery replays into it.
    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    // Locally-authored content survives.
    let local: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'local-a'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(local, 1, "op-log recovery must reconstruct local content");

    // The gap: remote-authored content held only in the engine snapshot is
    // NOT reconstructed by op-log replay.
    let remote: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'remote-b'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        remote, 0,
        "#2504 gap: op-log rebuild cannot see remote-authored content in the engine"
    );

    // The convergent engine state is still present — untouched by this
    // rebuild — which is exactly what an engine-first reprojection would
    // consume to recover the dropped remote content.
    let engine_rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_state WHERE space_id = 'space-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        engine_rows, 1,
        "engine snapshot survives, unread by the op-log rebuild (recoverable via #2503/#2504)"
    );
}

/// #2504 (acceptance): the engine-first rebuild restores remote-authored
/// content that the device-local op-log replay drops.
///
/// Setup mirrors the issue's acceptance criterion: device B holds synced
/// content authored on device A (a real Loro snapshot in `loro_doc_state`),
/// plus one locally-authored op in the (device-local) op_log. B's `blocks`
/// table is corrupt/empty at boot.
///
/// The test proves BOTH halves in one flow against a real engine snapshot:
///   1. `recover_blocks_from_op_log` (the pre-#2504 path) rebuilds ONLY the
///      local block — the remote block is absent (pre-fix failure).
///   2. `reproject_blocks_from_engine` (the fix) then reprojects the engine
///      state — the remote block, its property, and its tag are restored,
///      and the local block still survives.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_reprojects_remote_content_from_engine_2504() {
    // Canonical uppercase ULID-shaped ids so `BlockId::from_trusted`'s
    // `to_ascii_uppercase()` normalization round-trips them unchanged
    // (production ids are already uppercase Crockford base32).
    const REMOTE_PAGE: &str = "01HZ0000000000000000000P01";
    const REMOTE_B: &str = "01HZ0000000000000000000B01";
    const TAG_X: &str = "01HZ0000000000000000000T0X";
    const LOCAL_A: &str = "01HZ0000000000000000000L0A";

    let (pool, _dir) = test_pool().await;

    // Device A authors a "remote" page + a content child under it (+ a
    // property and a tag) into a real per-space Loro engine, and B persists
    // A's snapshot in `loro_doc_state`. The content child lives UNDER the
    // page so its `page_id` is derivable (a parentless block would resolve
    // to NULL and could not exercise the derived-cache rebuild). Remote ops
    // never reach B's op_log (#490-M1), so there is deliberately no op_log
    // row for the remote content.
    let snapshot = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(REMOTE_PAGE, "page", "Remote Page", None, 0)
            .unwrap();
        engine
            .apply_create_block(REMOTE_B, "content", "authored on A", Some(REMOTE_PAGE), 0)
            .unwrap();
        engine
            .apply_set_property(REMOTE_B, "flavour", Some("vanilla"))
            .unwrap();
        // A tag edge needs the tag block to exist as a `blocks` row (FK), so
        // create it too; Pass A upserts every live block before Pass B.
        engine
            .apply_create_block(TAG_X, "tag", "important", None, 1)
            .unwrap();
        engine.apply_add_tag(REMOTE_B, TAG_X).unwrap();
        engine.export_snapshot().unwrap()
    };
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-1', ?, 0, 3)",
    )
    .bind(snapshot)
    .execute(&pool)
    .await
    .unwrap();

    // One locally-authored block lives in the device-local op_log.
    let payload = serde_json::json!({
        "block_id": LOCAL_A,
        "block_type": "content",
        "index": 0,
        "content": "authored here",
    })
    .to_string();
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('device-B', 1, NULL, 'h1', 'create_block', ?, ?)",
    )
    .bind(&payload)
    .bind(1_767_225_600_000_i64)
    .execute(&pool)
    .await
    .unwrap();

    // Phase 1 — the pre-#2504 op-log rebuild: local survives, remote absent.
    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    let remote_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(REMOTE_B)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        remote_before, 0,
        "pre-fix: the device-local op-log rebuild cannot see remote-authored content"
    );

    // Phase 2 — the #2504 engine-first reprojection restores remote content.
    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        fired,
        "engine reprojection must fire when a snapshot is present"
    );

    let remote_content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(REMOTE_B)
        .fetch_one(&pool)
        .await
        .expect("remote-authored block must be restored from the engine");
    assert_eq!(remote_content, "authored on A");

    let remote_prop: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'flavour'",
    )
    .bind(REMOTE_B)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remote_prop, 1, "remote-authored property must be restored");

    let remote_tag: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(REMOTE_B)
            .bind(TAG_X)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(remote_tag, 1, "remote-authored tag edge must be restored");

    // The local block still survives the engine pass (engine upserts add the
    // remote content; the op-log-recovered local block is untouched).
    let local: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(LOCAL_A)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(local, 1, "locally-authored content must still survive");

    // The reprojected remote content must be VISIBLE, not just present:
    // the engine reproject rebuilds the visibility-critical derived caches
    // (page_id / FTS) inline, since the live inbound-sync materializer
    // fan-out is unreachable at init time. Without that, the restored block
    // would land with NULL page_id (invisible to page-scoped reads) and no
    // FTS row (unsearchable) — recovered-but-invisible.

    // page_id: the remote content child resolves to its remote page, so
    // every `WHERE page_id = ?` page-scoped read sees it.
    let remote_page_id: Option<String> =
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(REMOTE_B)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        remote_page_id.as_deref(),
        Some(REMOTE_PAGE),
        "reprojected remote block must have its page_id backfilled (page-scoped-visible)"
    );

    // FTS: the remote block is indexed in `fts_blocks`, so it is searchable.
    let fts_indexed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks WHERE block_id = ?")
        .bind(REMOTE_B)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fts_indexed, 1,
        "reprojected remote block must be indexed in fts_blocks (searchable)"
    );
    // And it is actually returned by a trigram search on its content.
    let fts_hit: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fts_blocks WHERE block_id = ? AND stripped MATCH 'authored'",
    )
    .bind(REMOTE_B)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        fts_hit, 1,
        "reprojected remote block must match a full-text search on its content"
    );
}

/// #5387: after a disaster-recovery reprojection, a page's `page_aliases`
/// rows are exactly its aliases in the engine, while a page the engine
/// holds no alias map for keeps the rows the boot backfill has not reached.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_projects_page_aliases_equal_to_the_engine_5387() {
    const PAGE: &str = "01HZ0000000000000000000P01";
    const LEGACY: &str = "01HZ0000000000000000000P02";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(PAGE, "page", "Planning", None, 0)
        .unwrap();
    engine
        .apply_create_block(LEGACY, "page", "Old", None, 1)
        .unwrap();
    for alias in ["Plans", "roadmap", "gone"] {
        engine.apply_add_page_alias(PAGE, alias).unwrap();
    }
    engine.apply_remove_page_alias(PAGE, "gone").unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-1', ?, 0, 5)",
    )
    .bind(engine.export_snapshot().unwrap())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, page_id) \
             VALUES (?1, 'page', 'Planning', 1, ?1), (?2, 'page', 'Old', 2, ?2)",
    )
    .bind(PAGE)
    .bind(LEGACY)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?1, 'stale'), (?2, 'legacy')")
        .bind(PAGE)
        .bind(LEGACY)
        .execute(&pool)
        .await
        .unwrap();

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT page_id, alias FROM page_aliases ORDER BY page_id, alias")
            .fetch_all(&pool)
            .await
            .unwrap();
    let mut held = engine.read_page_aliases(PAGE).unwrap().unwrap();
    held.sort();
    let mut expected: Vec<(String, String)> =
        held.into_iter().map(|a| (PAGE.to_owned(), a)).collect();
    expected.push((LEGACY.to_owned(), "legacy".to_owned()));
    assert_eq!(
        rows, expected,
        "the page's rows are the engine's aliases; the legacy row stays"
    );
}

/// #5841: disaster recovery projects each doc's definitions before its
/// blocks, so a definition SQL lost comes back and types the doc's values,
/// while a row the doc lacks stays for the boot backfill.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_restores_definitions_from_the_engine_and_types_values_by_them_5841() {
    const SPACE: &str = "01HZ00000000000000000000S1";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "x", None, 0)
        .unwrap();
    engine
        .apply_set_property(BLOCK, "due2", Some("2026-11-03"))
        .unwrap();
    let date = agaric_store::op::PropertyDefState {
        value_type: "date".into(),
        options: None,
        multiple: false,
        description: None,
    };
    engine.apply_set_property_def("due2", Some(&date)).unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES (?, ?, 0, 3)",
    )
    .bind(SPACE)
    .bind(engine.export_snapshot().unwrap())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, 'legacy', 'text', '2026-01-01T00:00:00.000Z')",
    )
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let defs: Vec<(String, String)> = sqlx::query_as(
        "SELECT key, value_type FROM property_definitions WHERE space_id = ? ORDER BY key",
    )
    .bind(SPACE)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        defs,
        vec![
            ("due2".to_owned(), "date".to_owned()),
            ("legacy".to_owned(), "text".to_owned())
        ],
        "the doc's definition is back and the row the doc lacks stays"
    );
    let value: (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT value_text, value_date FROM block_properties WHERE block_id = ? AND key = 'due2'",
    )
    .bind(BLOCK)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        value,
        (None, Some("2026-11-03".to_owned())),
        "the value is typed by the restored definition"
    );
}

/// #6206: disaster recovery keeps a string its key's type does not take,
/// as text, out of the type's column.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_value_its_type_does_not_take_as_text_6206() {
    const SPACE: &str = "01HZ00000000000000000000S1";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "x", None, 0)
        .unwrap();
    engine
        .apply_set_property(BLOCK, "due2", Some("soon"))
        .unwrap();
    let date = agaric_store::op::PropertyDefState {
        value_type: "date".into(),
        options: None,
        multiple: false,
        description: None,
    };
    engine.apply_set_property_def("due2", Some(&date)).unwrap();
    insert_snapshot(&pool, SPACE, engine.export_snapshot().unwrap()).await;

    assert!(reproject_blocks_from_engine(&pool).await.unwrap());

    let value: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT value_text, value_date FROM block_properties WHERE block_id = ? AND key = 'due2'",
    )
    .bind(BLOCK)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        value,
        Some((Some("soon".to_owned()), None)),
        "kept as text, not as a date"
    );
}

/// #6236: disaster recovery keeps a ref into a space it projects later.
/// It projects the spaces in id order, so the holder's, first, finds no row
/// for the target, and the FK guard drops the ref.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_ref_into_a_space_it_projects_later_6236() {
    const HOLDER_SPACE: &str = "01HZ00000000000000000000S1";
    const TARGET_SPACE: &str = "01HZ00000000000000000000S2";
    const HOLDER: &str = "01HZ0000000000000000000H01";
    const TARGET: &str = "01HZ0000000000000000000T01";
    let (pool, _dir) = test_pool().await;
    for space in [HOLDER_SPACE, TARGET_SPACE] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql).bind(space).execute(&pool).await.unwrap();
        }
    }
    let mut holder_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    let ref_def = agaric_store::op::PropertyDefState {
        value_type: "ref".into(),
        options: None,
        multiple: false,
        description: None,
    };
    holder_doc
        .apply_set_property_def("link", Some(&ref_def))
        .unwrap();
    holder_doc
        .apply_create_block(HOLDER, "page", "Holder", None, 0)
        .unwrap();
    holder_doc
        .apply_set_property(HOLDER, "link", Some(TARGET))
        .unwrap();
    insert_snapshot(&pool, HOLDER_SPACE, holder_doc.export_snapshot().unwrap()).await;
    let mut target_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    target_doc
        .apply_create_block(TARGET, "page", "Target", None, 0)
        .unwrap();
    insert_snapshot(&pool, TARGET_SPACE, target_doc.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "both snapshots reproject"
    );

    let link: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT value_ref, value_text FROM block_properties WHERE block_id = ? AND key = 'link'",
    )
    .bind(HOLDER)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        link,
        Some((Some(TARGET.to_owned()), None)),
        "the holder keeps its ref to the target"
    );
}

/// #6741: disaster recovery rebuilds a list and the definition that holds
/// it from the engine's saved snapshot: the definition's `multiple`, and
/// the list's items in the order written, numbers as numbers.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_restores_a_list_and_its_definition_from_the_engine_6741() {
    use agaric_engine::loro::engine::PropertyValue;
    use agaric_store::op::{PropertyList, PropertyListItem};
    const SPACE: &str = "01HZ00000000000000000000S1";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "x", None, 0)
        .unwrap();
    let authors = PropertyList(vec![
        PropertyListItem::Text("Smith, John".into()),
        PropertyListItem::Text("Doe".into()),
    ]);
    let scores = PropertyList(vec![PropertyListItem::Num(2.5), PropertyListItem::Num(4.0)]);
    for (key, value_type, list) in [("authors", "text", &authors), ("scores", "number", &scores)] {
        engine
            .apply_set_property_typed(BLOCK, key, &PropertyValue::List(list.clone()))
            .unwrap();
        let def = agaric_store::op::PropertyDefState {
            value_type: value_type.into(),
            options: None,
            multiple: true,
            description: None,
        };
        engine.apply_set_property_def(key, Some(&def)).unwrap();
    }
    insert_snapshot(&pool, SPACE, engine.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let defs: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT key, value_type, multiple FROM property_definitions \
             WHERE space_id = ? ORDER BY key",
    )
    .bind(SPACE)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        defs,
        vec![
            ("authors".to_owned(), "text".to_owned(), true),
            ("scores".to_owned(), "number".to_owned(), true),
        ],
        "both definitions are back, holding a list"
    );
    let lists: Vec<(String, PropertyList)> = sqlx::query_as(
        "SELECT key, value_list FROM block_properties WHERE block_id = ? ORDER BY key",
    )
    .bind(BLOCK)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        lists,
        vec![
            ("authors".to_owned(), authors),
            ("scores".to_owned(), scores)
        ],
        "each list is back, item for item"
    );
}

/// #6741: disaster recovery keeps the item of a ref list whose target is
/// in a space it projects later, as it keeps a single ref (#6236), and
/// leaves out the one whose target no doc holds.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_ref_list_item_into_a_space_it_projects_later_6741() {
    use agaric_engine::loro::engine::PropertyValue;
    use agaric_store::op::{PropertyList, PropertyListItem};
    const HOLDER_SPACE: &str = "01HZ00000000000000000000S1";
    const TARGET_SPACE: &str = "01HZ00000000000000000000S2";
    const HOLDER: &str = "01HZ0000000000000000000H01";
    const NEAR: &str = "01HZ0000000000000000000N01";
    const TARGET: &str = "01HZ0000000000000000000T01";
    const GONE: &str = "01HZ0000000000000000000G01";
    let (pool, _dir) = test_pool().await;
    for space in [HOLDER_SPACE, TARGET_SPACE] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql).bind(space).execute(&pool).await.unwrap();
        }
    }
    let mut holder_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    let ref_list_def = agaric_store::op::PropertyDefState {
        value_type: "ref".into(),
        options: None,
        multiple: true,
        description: None,
    };
    holder_doc
        .apply_set_property_def("links", Some(&ref_list_def))
        .unwrap();
    for (id, title) in [(HOLDER, "Holder"), (NEAR, "Near")] {
        holder_doc
            .apply_create_block(id, "page", title, None, 0)
            .unwrap();
    }
    let links = PropertyList(
        [TARGET, GONE, NEAR]
            .map(|id| PropertyListItem::Text(id.to_owned()))
            .to_vec(),
    );
    holder_doc
        .apply_set_property_typed(HOLDER, "links", &PropertyValue::List(links))
        .unwrap();
    insert_snapshot(&pool, HOLDER_SPACE, holder_doc.export_snapshot().unwrap()).await;
    let mut target_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    target_doc
        .apply_create_block(TARGET, "page", "Target", None, 0)
        .unwrap();
    insert_snapshot(&pool, TARGET_SPACE, target_doc.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "both snapshots reproject"
    );

    let held: Option<String> = sqlx::query_scalar(
        "SELECT value_list FROM block_properties WHERE block_id = ? AND key = 'links'",
    )
    .bind(HOLDER)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        held,
        Some(format!(r#"["{TARGET}","{NEAR}"]"#)),
        "the item in the later space is kept, in order; the dangling one is not"
    );
}

/// #6236: disaster recovery keeps a tag into a space it projects later,
/// and the holder's child inherits it. It projects the spaces in id order,
/// so the holder's, first, finds no row for the tag, and the FK guard drops
/// the edge.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_tag_into_a_space_it_projects_later_6236() {
    const HOLDER_SPACE: &str = "01HZ00000000000000000000S1";
    const TAG_SPACE: &str = "01HZ00000000000000000000S2";
    const HOLDER: &str = "01HZ0000000000000000000H01";
    const CHILD: &str = "01HZ0000000000000000000C01";
    const TAG: &str = "01HZ0000000000000000000T01";
    let (pool, _dir) = test_pool().await;
    for space in [HOLDER_SPACE, TAG_SPACE] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql).bind(space).execute(&pool).await.unwrap();
        }
    }
    let mut holder_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    holder_doc
        .apply_create_block(HOLDER, "page", "Holder", None, 0)
        .unwrap();
    holder_doc
        .apply_create_block(CHILD, "content", "detail", Some(HOLDER), 0)
        .unwrap();
    holder_doc.apply_add_tag(HOLDER, TAG).unwrap();
    insert_snapshot(&pool, HOLDER_SPACE, holder_doc.export_snapshot().unwrap()).await;
    let mut tag_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    tag_doc
        .apply_create_block(TAG, "tag", "urgent", None, 0)
        .unwrap();
    insert_snapshot(&pool, TAG_SPACE, tag_doc.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "both snapshots reproject"
    );

    let tags: Vec<String> = sqlx::query_scalar("SELECT tag_id FROM block_tags WHERE block_id = ?")
        .bind(HOLDER)
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(tags, vec![TAG.to_owned()], "the holder keeps its tag");
    let inherited: Vec<(String, String)> =
        sqlx::query_as("SELECT tag_id, inherited_from FROM block_tag_inherited WHERE block_id = ?")
            .bind(CHILD)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        inherited,
        vec![(TAG.to_owned(), HOLDER.to_owned())],
        "the holder's child inherits the tag"
    );
    assert!(
        !engine_reproject_pending(&pool).await.unwrap(),
        "a rebuild whose tag maps all read is complete, so no retry is armed"
    );
}

/// #5608: disaster recovery takes attachment rows from the engine, the
/// merge truth: a peer's attachment this device has no op for, and one
/// whose local rename a peer's later rename superseded. The op-log replay
/// skips the ids the engine holds, so the older local rename does not win.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_restores_attachment_rows_from_the_engine_5608() {
    use agaric_engine::loro::engine::{AttachmentFields, LoroEngine};
    const BLOCK: &str = "01HZ0000000000000000000B01";
    const PEERS: &str = "01HZ0000000000000000000A01";
    const MINE: &str = "01HZ0000000000000000000A02";
    let fields = |id: &str, filename: &str| AttachmentFields {
        filename: filename.to_owned(),
        mime_type: "image/png".to_owned(),
        fs_path: format!("attachments/{id}"),
        size_bytes: 4,
        created_at: 1_000,
        content_hash: None,
    };
    let (pool, _dir) = test_pool().await;
    let mut engine = LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "img", None, 0)
        .unwrap();
    engine
        .apply_add_attachment(BLOCK, PEERS, &fields(PEERS, "peer.png"))
        .unwrap();
    engine
        .apply_add_attachment(BLOCK, MINE, &fields(MINE, "mine.png"))
        .unwrap();
    engine
        .apply_rename_attachment(BLOCK, MINE, "renamed-by-peer.png")
        .unwrap();
    insert_snapshot(&pool, "space-1", engine.export_snapshot().unwrap()).await;
    let add = serde_json::json!({
        "attachment_id": MINE, "block_id": BLOCK, "mime_type": "image/png",
        "filename": "mine.png", "size_bytes": 4, "fs_path": format!("attachments/{MINE}"),
    });
    seed_op(&pool, 1, "add_attachment", &add, 0).await;
    let rename = serde_json::json!({
        "attachment_id": MINE, "old_filename": "mine.png", "new_filename": "local.png",
    });
    seed_op(&pool, 2, "rename_attachment", &rename, 0).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );
    recover_attachments_from_op_log(&pool).await.unwrap();

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, filename FROM attachments ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![
            (PEERS.to_owned(), "peer.png".to_owned()),
            (MINE.to_owned(), "renamed-by-peer.png".to_owned()),
        ],
        "the rows are the engine's"
    );
}

/// #2504: with no persisted engine snapshots (a device that never synced, or
/// an ancient DB) the engine reprojection is a no-op returning `false`, so
/// the caller keeps the op-log pass's local-only content — the documented
/// fallback that is correct when local content is already complete.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reproject_blocks_from_engine_no_snapshots_is_noop_2504() {
    let (pool, _dir) = test_pool().await;
    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        !fired,
        "no engine snapshots ⇒ engine reprojection does nothing and the op-log path stands"
    );
}

/// #6521 — this pass rebuilds SQL from the snapshots, which lack what the
/// `loro_doc_delta` rows hold, and leaves the ops past them to boot
/// replay. So it clears the marker that would have boot build the engines
/// from those rows and replay nothing. With no snapshot it rebuilds
/// nothing, and leaves the marker alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_engine_reprojection_sends_the_boot_through_the_replay_6521() {
    let (pool, _dir) = test_pool().await;
    agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, true)
        .await
        .unwrap();
    assert!(!reproject_blocks_from_engine(&pool).await.unwrap());
    assert!(
        agaric_engine::loro::delta::boots_from_saved_rows(&pool)
            .await
            .unwrap(),
        "nothing was rebuilt from a snapshot, so boot may still build from saved rows"
    );

    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("dev-6521").unwrap();
    engine
        .apply_create_block("PAGE6521", "page", "a page", None, 0)
        .unwrap();
    insert_snapshot(&pool, "SPACE6521", engine.export_snapshot().unwrap()).await;

    assert!(reproject_blocks_from_engine(&pool).await.unwrap());
    assert!(
        !agaric_engine::loro::delta::boots_from_saved_rows(&pool)
            .await
            .unwrap(),
        "SQL was rebuilt from the snapshots alone, so boot must replay the op log past them"
    );
}

// Uppercase ids so `BlockId::from_trusted`'s `to_ascii_uppercase()` round-trips
// them unchanged (same convention as the #2504 tests above).
async fn insert_snapshot(pool: &SqlitePool, space_id: &str, bytes: Vec<u8>) {
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES (?, ?, 0, 1)",
    )
    .bind(space_id)
    .bind(bytes)
    .execute(pool)
    .await
    .unwrap();
}

async fn marker_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
        .bind(ENGINE_REPROJECT_PENDING_KEY)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// #2920: a single un-projectable block must NOT `?`-abort the shared boot
/// transaction and roll back the spaces/blocks that projected cleanly.
///
/// Space-1 holds a valid page + a valid content child PLUS one block whose
/// `block_type` the local schema's `block_type_valid` CHECK rejects — a
/// faithful "un-projectable remote block" (an unrecognised type authored by a
/// peer). Space-2 is fully valid. After reprojection the good page/child AND
/// the whole other space must be committed, the bad block skipped, and the
/// retry marker armed (so a next boot re-attempts) — the pre-fix behaviour
/// rolled the entire boot back and then silently never retried.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_tolerates_bad_block_commits_good_content_and_arms_retry_2920() {
    const PAGE: &str = "PAGE-2920";
    const GOOD_CHILD: &str = "GOODCHILD-2920";
    const BAD_BLOCK: &str = "BADBLOCK-2920";
    const OTHER_SPACE_BLK: &str = "OTHERBLK-2920";

    let (pool, _dir) = test_pool().await;

    let snap1 = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(PAGE, "page", "Good Page", None, 0)
            .unwrap();
        engine
            .apply_create_block(GOOD_CHILD, "content", "good content", Some(PAGE), 0)
            .unwrap();
        // Unrecognised `block_type` ⇒ the STRICT `blocks.block_type_valid`
        // CHECK (migration 0085/0089) aborts THIS block's Pass A INSERT.
        engine
            .apply_create_block(BAD_BLOCK, "garbage", "unprojectable", None, 1)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    let snap2 = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(OTHER_SPACE_BLK, "content", "other space content", None, 0)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    insert_snapshot(&pool, "space-1", snap1).await;
    insert_snapshot(&pool, "space-2", snap2).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(fired, "reprojection fires when valid snapshots are present");

    // Good content in space-1 committed despite the sibling bad block.
    let page: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(PAGE)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        page, 1,
        "the valid page must commit even though a sibling block failed"
    );
    let child: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(GOOD_CHILD)
        .fetch_one(&pool)
        .await
        .expect("the valid content child must be projected");
    assert_eq!(child, "good content");

    // The bad block is skipped — not committed — and did not abort the tx.
    let bad: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(BAD_BLOCK)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(bad, 0, "the un-projectable block is skipped, not committed");

    // A fully-valid OTHER space still commits (one bad block in space-1 must
    // not roll back the whole shared transaction).
    let other: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(OTHER_SPACE_BLK)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(other, 1, "a fully-valid OTHER space must still commit");

    // Partial failure ⇒ retry marker armed so a subsequent boot re-attempts.
    assert_eq!(
        marker_count(&pool).await,
        1,
        "a partial reprojection must ARM the engine-reproject retry marker"
    );
    assert!(
        engine_reproject_pending(&pool).await.unwrap(),
        "the boot gate must report a pending retry after a partial reprojection"
    );
}

/// #5841: each space's string values are typed by that space's own
/// definitions. `due` is declared `date` in space-1 only, so the same
/// stored string lands in `value_date` there and `value_text` in space-2.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_types_values_by_their_spaces_definitions_5841() {
    const DATED: &str = "DATEDBLK-5841";
    const UNDECLARED: &str = "UNDECLBLK-5841";
    let (pool, _dir) = test_pool().await;
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES ('space-1', 'due', 'date', 'T')",
    )
    .execute(&pool)
    .await
    .unwrap();
    for (space, block) in [("space-1", DATED), ("space-2", UNDECLARED)] {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(block, "content", "task", None, 0)
            .unwrap();
        engine
            .apply_set_property(block, "due", Some("2026-01-01"))
            .unwrap();
        insert_snapshot(&pool, space, engine.export_snapshot().unwrap()).await;
    }

    assert!(reproject_blocks_from_engine(&pool).await.unwrap());

    let due: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT block_id, value_date, value_text FROM block_properties \
             WHERE key = 'due' ORDER BY block_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        due,
        vec![
            (DATED.to_owned(), Some("2026-01-01".to_owned()), None),
            (UNDECLARED.to_owned(), None, Some("2026-01-01".to_owned())),
        ],
        "space-1 declares `due` a date, space-2 does not"
    );
}

/// #2920: a fully-clean reprojection CLEARS the retry marker (so the
/// all-clean path does not retry forever). Pre-arm the marker to simulate a
/// prior partial boot, then reproject a fully-valid snapshot.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_clean_clears_retry_marker_2920() {
    const BLK: &str = "CLEANBLK-2920";
    let (pool, _dir) = test_pool().await;

    // Simulate a prior partial boot that armed the retry marker.
    set_engine_reproject_pending(&pool, true).await.unwrap();
    assert!(engine_reproject_pending(&pool).await.unwrap());

    let snap = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(BLK, "content", "all good", None, 0)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    insert_snapshot(&pool, "space-1", snap).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(fired);
    let blk: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(BLK)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blk, 1, "the valid block projects");

    assert_eq!(
        marker_count(&pool).await,
        0,
        "a fully-clean reprojection must CLEAR the retry marker"
    );
    assert!(!engine_reproject_pending(&pool).await.unwrap());
}

/// #2920: the existing corrupt-PER-SPACE tolerance still holds AND now arms
/// the retry marker. Space-1 is valid, space-2's snapshot bytes are
/// undecodable — the valid space still commits and the skipped space arms the
/// retry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_tolerates_corrupt_space_and_arms_retry_2920() {
    const GOOD: &str = "GOODSPACE-2920";
    let (pool, _dir) = test_pool().await;

    let snap = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(GOOD, "content", "survives", None, 0)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    insert_snapshot(&pool, "space-1", snap).await;
    // Undecodable snapshot bytes for space-2.
    insert_snapshot(&pool, "space-2", vec![0xDE, 0xAD, 0xBE, 0xEF]).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        fired,
        "the valid space still reprojects despite the corrupt sibling snapshot"
    );
    let good: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(GOOD)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        good, 1,
        "the valid space's content commits despite a corrupt-per-space snapshot"
    );
    assert_eq!(
        marker_count(&pool).await,
        1,
        "a skipped corrupt space must ARM the retry marker"
    );
}

/// #2920: when EVERY snapshot fails to decode the reprojection returns
/// `Ok(false)` (op-log local content stands) but STILL arms the retry marker
/// — the pre-fix silent-permanent-loss trap re-attempted nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_all_snapshots_corrupt_returns_false_and_arms_retry_2920() {
    let (pool, _dir) = test_pool().await;
    insert_snapshot(&pool, "space-1", vec![0x00, 0x01, 0x02]).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        !fired,
        "all snapshots undecodable ⇒ Ok(false); the op-log pass's local content stands"
    );
    assert_eq!(
        marker_count(&pool).await,
        1,
        "an all-decode-failure must still arm the retry marker (no silent permanent loss)"
    );
}

// ==================================================================
// #3268 — op-log recovery must replay LOCALLY-AUTHORED ops only
// ==================================================================

/// The post-migration half of the boot recovery sequence, in the order
/// `init_pool` / `init_pools` run it (db/pool.rs): the derived-state replay,
/// then the engine reprojection, then the attachment replay. #3268: the
/// attachment arms MUST run after the reprojection — a peer-authored block
/// exists in `blocks` only once the engine snapshots have been reprojected,
/// and the arms are FK-guarded on the owning block. Tests that drive
/// `recover_derived_state_from_op_log` alone cannot see that ordering.
async fn boot_recovery(pool: &SqlitePool, blocks_recovered: bool) {
    let attachments_pending = recover_derived_state_from_op_log(pool, blocks_recovered)
        .await
        .unwrap();
    if blocks_recovered || attachments_pending || engine_reproject_pending(pool).await.unwrap() {
        reproject_blocks_from_engine(pool).await.unwrap();
    }
    if attachments_pending {
        recover_attachments_from_op_log(pool).await.unwrap();
    }
}

/// Seed one `op_log` row with an explicit `is_replicated` provenance flag.
/// `is_replicated = 1` is exactly what `dag::insert_replicated_op` stamps on
/// every foreign audit record the sync puller lands.
async fn seed_op(
    pool: &SqlitePool,
    seq: i64,
    op_type: &str,
    payload: &serde_json::Value,
    is_replicated: i64,
) {
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at, is_replicated) \
             VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
    )
    .bind(if is_replicated == 1 {
        "peer-device"
    } else {
        "this-device"
    })
    .bind(seq)
    .bind(format!("h{seq}"))
    .bind(op_type)
    .bind(payload.to_string())
    .bind(1_767_225_600_000_i64 + seq)
    .bind(is_replicated)
    .execute(pool)
    .await
    .unwrap();
}

/// #3268: [`recover_blocks_from_op_log`] must skip replicated (foreign)
/// audit rows. Device B holds device A's `create_block` audit record
/// (`is_replicated = 1`); rebuilding B's `blocks` from the op_log must
/// reconstruct B's own block and NOT materialise A's — state flows only
/// through Loro, and migration 0099 makes `is_replicated = 0` the isolation
/// boundary that keeps replicated rows inert for state.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_blocks_skips_replicated_ops_3268() {
    let (pool, _dir) = test_pool().await;

    seed_op(
        &pool,
        1,
        "create_block",
        &serde_json::json!({
            "block_id": "local-a", "block_type": "content", "index": 0,
            "content": "authored here",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "create_block",
        &serde_json::json!({
            "block_id": "foreign-b", "block_type": "content", "index": 1,
            "content": "authored on the peer",
        }),
        1,
    )
    .await;

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM blocks ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec!["local-a".to_owned()],
        "#3268: only the locally-authored op may materialise — a replicated \
             audit row must never be replayed into `blocks`"
    );
}

/// #3268 (the pre-0099 era guard): [`recover_blocks_from_op_log`] runs
/// BEFORE `sqlx::migrate!`, so on a vault whose highest applied migration
/// predates 0099 the `is_replicated` column does not exist yet. The filter
/// must be probed for, not assumed: an unconditional `WHERE is_replicated =
/// 0` fails to prepare there ("no such column"), converting a recoverable
/// vault into a permanent boot failure. Filtering is also unnecessary in
/// that era — 0099 records that before it "no op_log ever held a foreign
/// device's ops".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_blocks_tolerates_pre_0099_op_log_without_is_replicated_3268() {
    let (pool, _dir) = test_pool().await;

    // Reproduce a pre-0099 `op_log`: same columns the replay reads, minus
    // the provenance flag 0099 added.
    sqlx::query("DROP TABLE op_log")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "CREATE TABLE op_log (
                 id          INTEGER PRIMARY KEY AUTOINCREMENT,
                 device_id   TEXT NOT NULL,
                 seq         INTEGER NOT NULL,
                 parent_seqs TEXT,
                 hash        TEXT NOT NULL,
                 op_type     TEXT NOT NULL,
                 payload     TEXT NOT NULL,
                 created_at  INTEGER NOT NULL
             )",
    )
    .execute(&pool)
    .await
    .unwrap();
    let has_column: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('op_log') WHERE name = 'is_replicated'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(has_column, 0, "fixture precondition: pre-0099 op_log shape");

    let payload = serde_json::json!({
        "block_id": "legacy-a", "block_type": "content", "index": 0, "content": "old",
    })
    .to_string();
    sqlx::query(
        "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at) \
             VALUES ('dev', 1, NULL, 'h1', 'create_block', ?, 1767225600001)",
    )
    .bind(&payload)
    .execute(&pool)
    .await
    .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .expect("a pre-0099 op_log must still be replayable — the filter is probed, not assumed");
    drop(conn);

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'legacy-a'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1, "the pre-0099 op must still replay");
}

/// #3268 (the durable half): [`recover_derived_state_from_op_log`] must not
/// invent an `attachments` row for a PEER's `add_attachment` naming bytes
/// this device does not hold. `attachments` is engine-independent, so the
/// `reproject_blocks_from_engine` pass that follows cannot correct a foreign
/// row — and the arm's only structural guard
/// (`WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)`) is satisfied by the
/// replay itself, so it cannot discriminate.
///
/// No `attachment_blobs` row is seeded here, so neither peer op has bytes
/// behind it. See `replicated_attachment_restored_only_when_blob_is_held_3268`
/// for the other half: a peer op whose blob IS held must come back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_derived_state_skips_replicated_attachment_3268() {
    let (pool, _dir) = test_pool().await;

    // Both owning blocks exist (the peer's block reached this device via
    // Loro sync, which is exactly why the attachment arm's EXISTS guard
    // cannot discriminate).
    for id in ["local-a", "foreign-b"] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) VALUES (?, 'content', '', 1)",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    seed_op(
        &pool,
        1,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-local", "block_id": "local-a",
            "mime_type": "image/png", "filename": "mine.png",
            "size_bytes": 10, "fs_path": "attachments/att-local",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-foreign", "block_id": "foreign-b",
            "mime_type": "image/png", "filename": "theirs.png",
            "size_bytes": 20, "fs_path": "attachments/att-foreign",
        }),
        1,
    )
    .await;

    boot_recovery(&pool, /* blocks_recovered */ true).await;

    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM attachments ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec!["att-local".to_owned()],
        "#3268: a replicated `add_attachment` must not materialise an \
             `attachments` row — nothing downstream can undo it"
    );
}

/// #3268 (the call site of the same filter): the `op_count == 0` early
/// return that GATES the replay must be computed from the same
/// locally-authored population the replay reads. A vault whose op_log holds
/// nothing but foreign audit rows has nothing to replay and must return
/// before opening the write transaction.
///
/// It must also RETIRE the pending marker rather than strand it (review
/// follow-up on the filter): this early return is now reachable on strictly
/// MORE vaults than the old unfiltered count was — an op_log holding only
/// replicated non-attachment rows is "empty" for this pass — and nothing
/// else ever clears the marker on that path, so it would re-trip the probe
/// on every boot forever. The `prop_count > 0 || tag_count > 0` branch
/// already retires the marker in the same "nothing left to replay"
/// situation; the two must agree.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn derived_replay_op_count_guard_ignores_replicated_ops_3268() {
    let (pool, _dir) = test_pool().await;

    seed_op(
        &pool,
        1,
        "add_tag",
        &serde_json::json!({"block_id": "foreign-b", "tag_id": "t1"}),
        1,
    )
    .await;

    sqlx::query("INSERT INTO app_settings (key, value, updated_at) VALUES (?, '1', 0)")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .execute(&pool)
        .await
        .unwrap();

    let attachments_pending =
        recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ false)
            .await
            .unwrap();
    assert!(
        !attachments_pending,
        "there is nothing for the attachment pass to do either"
    );

    let replayed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_tags")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        replayed, 0,
        "#3268: an op_log holding ONLY replicated rows must take the \
             `op_count == 0` early return, not enter the full replay"
    );

    let marker: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key = ?")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        marker, 0,
        "…and it must RETIRE the pending marker on the way out. A marker \
             nothing will ever clear re-trips this probe on every boot for the \
             life of the vault"
    );
}

/// #6741: the op-log replay writes a `set_property` that carries a list as
/// a list row, and the single-value set and the delete after it as they
/// replay any other. With no engine snapshot to reproject from, this pass
/// is the only one that restores the row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_op_log_replay_restores_a_list_row_6741() {
    let (pool, _dir) = test_pool().await;
    sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) VALUES ('local-a', 'content', '', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
    for (seq, op_type, payload) in [
        (
            1,
            "set_property",
            serde_json::json!({
                "block_id": "local-a", "key": "authors", "value_list": ["Smith, John", 2.5],
            }),
        ),
        (
            2,
            "set_property",
            serde_json::json!({
                "block_id": "local-a", "key": "scores", "value_list": [1],
            }),
        ),
        (
            3,
            "delete_property",
            serde_json::json!({ "block_id": "local-a", "key": "scores" }),
        ),
    ] {
        seed_op(&pool, seq, op_type, &payload, 0).await;
    }

    recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ true)
        .await
        .unwrap();

    let rows: Vec<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT key, value_text, value_list FROM block_properties ORDER BY key")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![(
            "authors".to_owned(),
            None,
            Some(r#"["Smith, John",2.5]"#.to_owned())
        )],
        "the list is back as a list, and the deleted one stays deleted"
    );
}

/// #3268 (the marker lifecycle across the split): splitting the replay in
/// two creates a window between them, and a crash in that window must not
/// lose the attachment restore. So the STATE pass may not retire
/// [`DERIVED_RECOVERY_PENDING_KEY`] — the attachment pass does — and the
/// next boot must still finish the job even though `block_properties` is
/// now non-empty (the branch that used to clear the marker and return).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_replay_survives_a_crash_between_the_two_passes_3268() {
    let (pool, _dir) = test_pool().await;

    sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) VALUES ('local-a', 'content', '', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO app_settings (key, value, updated_at) VALUES (?, '1', 0)")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .execute(&pool)
        .await
        .unwrap();

    seed_op(
        &pool,
        1,
        "set_property",
        &serde_json::json!({
            "block_id": "local-a", "key": "flavour", "value_text": "vanilla",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-local", "block_id": "local-a",
            "mime_type": "image/png", "filename": "mine.png",
            "size_bytes": 10, "fs_path": "attachments/att-local",
        }),
        0,
    )
    .await;

    // Boot 1 crashes right after the state pass commits.
    let attachments_pending =
        recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ true)
            .await
            .unwrap();
    assert!(attachments_pending, "the attachment pass is still owed");
    let props: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_properties")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(props, 1, "the state pass did land");
    let marker: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key = ?")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        marker, 1,
        "the STATE pass must not retire the marker — the attachment replay \
             has not run yet, and clearing it here strands it forever"
    );

    // Boot 2: no this-boot signal, only the durable marker — and derived
    // tables are now POPULATED, the branch that used to clear and return.
    boot_recovery(&pool, /* blocks_recovered */ false).await;

    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM attachments ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec!["att-local".to_owned()],
        "the retry boot must finish the attachment replay the crashed boot owed"
    );
    let props: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_properties")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(props, 1, "…without re-replaying (or duplicating) the state");
    let marker: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key = ?")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(marker, 0, "…and now the marker is retired");
}

/// The same early return, on a vault with NO marker: it must not write.
/// (The marker is probed before the op_log count so this path issues no
/// `DELETE` when there is no marker to retire.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn derived_replay_empty_op_log_without_marker_is_a_noop_3268() {
    let (pool, _dir) = test_pool().await;

    let attachments_pending =
        recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ true)
            .await
            .unwrap();

    assert!(
        !attachments_pending,
        "an empty op_log owes the attachment pass nothing"
    );
    let marker: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key = ?")
        .bind(DERIVED_RECOVERY_PENDING_KEY)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(marker, 0, "nothing to retire, nothing written");
}

/// #5387: the derived replay rebuilds `page_aliases` from the local alias
/// ops in replay order — a later remove wins over its add, and an alias two
/// pages claimed stays with the first claim.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn derived_replay_rebuilds_page_aliases_from_alias_ops_5387() {
    let (pool, _dir) = test_pool().await;
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, page_id) \
             VALUES ('P1', 'page', 'One', 1, 'P1'), ('P2', 'page', 'Two', 2, 'P2')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let ops = [
        ("add_page_alias", "P1", "x"),
        ("add_page_alias", "P1", "y"),
        ("remove_page_alias", "P1", "X"),
        ("add_page_alias", "P2", "Y"),
        ("add_page_alias", "P2", "z"),
    ];
    for (seq, (op_type, page_id, alias)) in (1..).zip(ops) {
        let payload = serde_json::json!({ "page_id": page_id, "alias": alias });
        seed_op(&pool, seq, op_type, &payload, 0).await;
    }

    recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ true)
        .await
        .unwrap();

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT page_id, alias FROM page_aliases ORDER BY page_id, alias")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![
            ("P1".to_owned(), "y".to_owned()),
            ("P2".to_owned(), "z".to_owned())
        ],
        "`x` was removed, and `y` stays with P1, which claimed it first"
    );
}

/// #5420: a healthy boot (no this-boot signal, no marker) returns before
/// the op_log count, so neither the count's cost nor its failure reaches
/// it. Dropping `op_log` makes the count fail; the signalled call proves
/// it does, so the healthy `Ok(false)` is not vacuous.
#[tokio::test]
async fn derived_replay_healthy_boot_skips_the_op_log_count_5420() {
    let (pool, _dir) = test_pool().await;
    sqlx::query("DROP TABLE op_log")
        .execute(&pool)
        .await
        .unwrap();

    let healthy =
        recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ false).await;
    assert!(
        matches!(healthy, Ok(false)),
        "a healthy boot must return before counting the op_log; got {healthy:?}"
    );

    let signalled =
        recover_derived_state_from_op_log(&pool, /* blocks_recovered_this_boot */ true).await;
    assert!(
        signalled.is_err(),
        "with a recovery signal the op_log count runs, and fails on the dropped table"
    );
}

// ==================================================================
// #3269 — a recovered `blocks` must be schema-identical to a healthy one
// ==================================================================

/// The `blocks` table DDL plus every `blocks` index DDL, straight out of
/// `sqlite_master`. The auto-index behind the TEXT PRIMARY KEY has
/// `sql IS NULL` and is excluded.
async fn blocks_schema_objects(pool: &SqlitePool) -> (String, Vec<String>) {
    let table: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'blocks'",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    let indexes: Vec<String> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master \
             WHERE type = 'index' AND tbl_name = 'blocks' AND sql IS NOT NULL \
             ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    (table, indexes)
}

/// Compare DDL modulo formatting: `ALTER TABLE ... RENAME` rewrites the
/// stored text (identifiers become quoted), and the migration carries inline
/// `--` comments the Rust constant does not. Strip line comments, quotes and
/// all whitespace; what is left is the schema itself.
fn normalize_ddl(sql: &str) -> String {
    sql.lines()
        .map(|line| line.split_once("--").map_or(line, |(code, _)| code))
        .collect::<String>()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '"')
        .collect()
}

/// #3269 (acceptance + the anti-drift guard for [`HEAD_BLOCKS_TABLE_DDL`]):
/// when `blocks` goes missing on an at-head vault (external corruption, a
/// `.recover` pass, a tool-issued DROP) `sqlx::migrate!` is a no-op, so
/// whatever recovery creates is the live table forever. It must therefore be
/// schema-identical to the table a healthy vault carries — STRICT, both
/// named CHECK constraints, the parent/page self-FKs, the `spaces` FK, and all ten
/// indexes.
///
/// The expectation is READ FROM the migrated database rather than restated
/// here, so a future migration that changes `blocks` fails this test instead
/// of silently desynchronising the Rust copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovered_blocks_schema_matches_migrated_head_3269() {
    let (pool, _dir) = test_pool().await;
    let (expected_table, expected_indexes) = blocks_schema_objects(&pool).await;
    assert_eq!(
        expected_indexes.len(),
        HEAD_BLOCKS_INDEXES.len(),
        "fixture precondition: the migrated head carries the index set this \
             recovery re-issues (a mismatch means a migration changed the set)"
    );

    // External damage: the table simply disappears on an at-head vault.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();

    let recovered = ensure_blocks_table_exists(&pool).await.unwrap();
    assert!(recovered, "recovery must fire when `blocks` is missing");

    let (actual_table, actual_indexes) = blocks_schema_objects(&pool).await;
    assert_eq!(
        normalize_ddl(&actual_table),
        normalize_ddl(&expected_table),
        "#3269: the recovered `blocks` must carry the head shape (STRICT, FKs, \
             CHECK constraints), not a bare scaffold.\nrecovered: {actual_table}\nmigrated:  {expected_table}"
    );
    assert_eq!(
        actual_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        expected_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        "#3269: the recovered `blocks` must carry the full head index set — \
             without it every paginated read full-scans the table forever"
    );
}

/// #3269 (the mid-range era a strict `== head` predicate leaves UNFIXED):
/// the LIKELY real-world path is a vault damaged while running an OLDER app
/// and then upgraded — its `_sqlx_migrations` is stamped somewhere in
/// 0090..head, not exactly at head. Nothing in 0090..head does DDL on
/// `blocks` (0089 is the last migration that touches the table), so
/// `sqlx::migrate!` will never rebuild it and the scaffold created here is
/// just as permanent as it is at head — same constraint-free, zero-index,
/// full-scan-forever outcome, in the more common scenario.
///
/// Stamps a mid-range version (100), drops `blocks`, and demands the head
/// shape plus the full index set.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovered_blocks_gets_head_shape_below_head_3269() {
    let (pool, _dir) = test_pool().await;
    let (expected_table, expected_indexes) = blocks_schema_objects(&pool).await;

    // Rewind the stamp to migration 100: past 0089 (the last migration that
    // touches `blocks`) but below this binary's embedded head.
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version > 100")
        .execute(&pool)
        .await
        .unwrap();
    let stamped: i64 = sqlx::query_scalar("SELECT IFNULL(MAX(version), 0) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stamped, 100, "fixture precondition: a mid-range era vault");

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    assert!(ensure_blocks_table_exists(&pool).await.unwrap());

    let (actual_table, actual_indexes) = blocks_schema_objects(&pool).await;
    assert_eq!(
        normalize_ddl(&actual_table),
        normalize_ddl(&expected_table),
        "#3269: a vault stamped between 0089 and head must ALSO get the head \
             shape — no pending migration rebuilds `blocks`, so this table is \
             permanent.\nrecovered: {actual_table}\nmigrated:  {expected_table}"
    );
    assert_eq!(
        actual_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        expected_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        "#3269: …and the full head index set, for the same reason"
    );
}

/// #3268 (the OTHER data-loss direction): `attachments.block_id REFERENCES
/// blocks(id) ON DELETE CASCADE` + `foreign_keys=ON` means the `DROP TABLE
/// blocks` that triggers this recovery cascade-deletes EVERY attachment
/// row, peer-authored ones included. `attachment_blobs` has no FK, so the
/// BYTES survive on disk. A blanket `is_replicated = 0` filter therefore
/// destroys the metadata of a legitimately-held peer attachment forever —
/// `reproject_blocks_from_engine` cannot repair `attachments`.
///
/// The discriminator is possession of the bytes: restore a replicated
/// `add_attachment` iff this device's blob store still holds the file it
/// names, and drop it otherwise.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replicated_attachment_restored_only_when_blob_is_held_3268() {
    let (pool, _dir) = test_pool().await;

    for id in ["local-a", "peer-held", "peer-unheld"] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) VALUES (?, 'content', '', 1)",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    // The peer attachment this device DID receive: its bytes are registered
    // in the content-addressed blob store (`register_received_blob`, and the
    // `attachments` row itself was restored by snapshot restore before the
    // cascade wiped it).
    let held_path = agaric_core::attachment_path::AttachmentFsPath::coerce_from_peer(
        "attachments/att-peer-held",
        "att-peer-held",
    );
    sqlx::query(
        "INSERT INTO attachment_blobs (content_hash, on_disk_path, size_bytes, created_at) \
             VALUES ('hash-held', ?, 20, 0)",
    )
    .bind(held_path.as_str())
    .execute(&pool)
    .await
    .unwrap();

    seed_op(
        &pool,
        1,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-local", "block_id": "local-a",
            "mime_type": "image/png", "filename": "mine.png",
            "size_bytes": 10, "fs_path": "attachments/att-local",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-peer-held", "block_id": "peer-held",
            "mime_type": "image/png", "filename": "theirs-held.png",
            "size_bytes": 20, "fs_path": "attachments/att-peer-held",
        }),
        1,
    )
    .await;
    seed_op(
        &pool,
        3,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-peer-unheld", "block_id": "peer-unheld",
            "mime_type": "image/png", "filename": "theirs-unheld.png",
            "size_bytes": 30, "fs_path": "attachments/att-peer-unheld",
        }),
        1,
    )
    .await;

    boot_recovery(&pool, /* blocks_recovered */ true).await;

    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM attachments ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec!["att-local".to_owned(), "att-peer-held".to_owned()],
        "#3268: the locally-authored row and the peer row whose bytes this \
             device still holds must both come back; the peer row with no blob \
             must not be invented"
    );
}

/// #3268: a peer's LATER `delete_attachment` must still win over its own
/// earlier `add_attachment`, or restoring held peer metadata would resurrect
/// an attachment the peer removed. The replicated delete/rename arms are
/// replayed for the same reason the add arm is: `attachments` is the one
/// table no downstream pass can correct.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replicated_attachment_delete_wins_over_replicated_add_3268() {
    let (pool, _dir) = test_pool().await;

    sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) VALUES ('peer-b', 'content', '', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();

    let held_path = agaric_core::attachment_path::AttachmentFsPath::coerce_from_peer(
        "attachments/att-peer",
        "att-peer",
    );
    sqlx::query(
        "INSERT INTO attachment_blobs (content_hash, on_disk_path, size_bytes, created_at) \
             VALUES ('hash-peer', ?, 20, 0)",
    )
    .bind(held_path.as_str())
    .execute(&pool)
    .await
    .unwrap();

    seed_op(
        &pool,
        1,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-peer", "block_id": "peer-b",
            "mime_type": "image/png", "filename": "theirs.png",
            "size_bytes": 20, "fs_path": "attachments/att-peer",
        }),
        1,
    )
    .await;
    seed_op(
        &pool,
        2,
        "delete_attachment",
        &serde_json::json!({"attachment_id": "att-peer", "fs_path": "attachments/att-peer"}),
        1,
    )
    .await;

    boot_recovery(&pool, /* blocks_recovered */ true).await;

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        count, 0,
        "#3268: the peer's later delete must win — a held blob is a reason to \
             restore metadata, never a reason to resurrect a removed attachment"
    );
}

/// #3269: the constrained rebuild is an ATTEMPT, and this pins that its
/// failure branch is real and reachable. External damage that also took the
/// `spaces` table makes the head DDL's `space_id REFERENCES spaces(id)`
/// unsatisfiable, so the constrained attempt aborts; recovery must degrade
/// to the pre-#3269 constraint-free scaffold (still replaying the op_log,
/// still creating the indexes) instead of wedging boot — a boot failure
/// would be strictly worse than a degraded-but-live table.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn constrained_rebuild_failure_falls_back_to_scaffold_3269() {
    let (pool, _dir) = test_pool().await;

    seed_op(
        &pool,
        1,
        "create_block",
        &serde_json::json!({
            "block_id": "local-a", "block_type": "content", "index": 0, "content": "kept",
        }),
        0,
    )
    .await;

    // Broader external damage: `blocks` AND its `spaces` FK target are gone.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DROP TABLE spaces")
        .execute(&pool)
        .await
        .unwrap();

    let recovered = ensure_blocks_table_exists(&pool)
        .await
        .expect("a failed constrained rebuild must degrade, never wedge boot");
    assert!(recovered, "recovery still fires");

    let (table, indexes) = blocks_schema_objects(&pool).await;
    assert!(
        !normalize_ddl(&table).contains("STRICT"),
        "the fallback is the constraint-free scaffold: {table}"
    );
    assert_eq!(
        indexes.len(),
        HEAD_BLOCKS_INDEXES.len(),
        "the fallback still gets the head index set — index DDL cannot reject data"
    );

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = 'local-a'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        count, 1,
        "the op-log replay still lands on the fallback table"
    );
}

/// #3269: a page block must satisfy `page_id_self_for_pages` the moment it
/// is inserted — the constraint is a CHECK, and CHECK constraints are never deferred,
/// so deriving `page_id` only after the replay loop would abort the whole
/// constrained rebuild on the first page. Drives a real page + nested
/// content through `ensure_blocks_table_exists` on an at-head vault and
/// asserts both the head shape and the reconstructed `page_id` values.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn constrained_rebuild_replays_pages_and_nesting_3269() {
    let (pool, _dir) = test_pool().await;

    seed_op(
        &pool,
        1,
        "create_block",
        &serde_json::json!({
            "block_id": "pg", "block_type": "page", "index": 0, "content": "Page",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "create_block",
        &serde_json::json!({
            "block_id": "kid", "block_type": "content", "index": 0,
            "content": "child", "parent_id": "pg",
        }),
        0,
    )
    .await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    ensure_blocks_table_exists(&pool).await.unwrap();

    let (table, _) = blocks_schema_objects(&pool).await;
    assert!(
        normalize_ddl(&table).contains("STRICT"),
        "the constrained rebuild must have SUCCEEDED (not fallen back) for a \
             page-bearing op_log: {table}"
    );

    let page_ids: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, page_id FROM blocks ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        page_ids,
        vec![
            ("kid".to_owned(), Some("pg".to_owned())),
            ("pg".to_owned(), Some("pg".to_owned())),
        ],
        "the page self-references and its child inherits, inside the head-shaped table"
    );
}

/// #3269 R4: `rows_affected() == 0` on the replay's `INSERT OR IGNORE` has
/// TWO causes once the head CHECK constraints are live, and the pre-existing diagnostic
/// claimed only one of them ("op_log carries two create ops for the same id
/// … possible op_log corruption"). Told about a CHECK rejection, that
/// sentence is simply false — on the one path where the op_log is the last
/// forensic artefact left. The replay must therefore tell them apart.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replay_distinguishes_check_rejection_from_duplicate_create_3269() {
    let (pool, _dir) = test_pool().await;

    // Two creates for ONE id: real op_log corruption (ULIDs cannot collide).
    for seq in [1, 2] {
        seed_op(
            &pool,
            seq,
            "create_block",
            &serde_json::json!({
                "block_id": "dup", "block_type": "content", "index": 0, "content": "x",
            }),
            0,
        )
        .await;
    }
    // A payload the head `block_type_valid` CHECK refuses: NOT corruption,
    // just a row a healthy at-head vault could not hold either.
    seed_op(
        &pool,
        3,
        "create_block",
        &serde_json::json!({
            "block_id": "bogus", "block_type": "not-a-block-type", "index": 1,
            "content": "invalid",
        }),
        0,
    )
    .await;

    // Replay straight into a head-shaped table so both branches are live.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(HEAD_BLOCKS_TABLE_DDL)
        .execute(&pool)
        .await
        .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    let diagnostics = recover_blocks_from_op_log(&mut conn, /* deleted_at_is_ms */ true)
        .await
        .unwrap();
    drop(conn);

    assert_eq!(
        diagnostics.duplicate_creates,
        vec!["dup".to_owned()],
        "#3269 R4: only the id that was ALREADY in the table is a duplicate create"
    );
    assert_eq!(
        diagnostics.constraint_rejected_creates,
        vec!["bogus".to_owned()],
        "#3269 R4: a row the table's CHECK refused must be reported as a \
             constraint rejection with its own aggregate, never mislabelled as \
             op_log corruption"
    );
    assert_eq!(
        diagnostics.ops_replayed, 3,
        "all three ops were read; two of the three creates simply did not land"
    );
}

/// #3269 R5: the `DISASTER RECOVERY DATA LOSS (#2504)` banner and the
/// per-op warnings must be emitted ONCE per boot. They used to be logged
/// from inside the replay, which `ensure_blocks_table_exists` may run twice
/// (constrained attempt, then scaffold fallback) — so on exactly the path a
/// post-mortem cares about, every number in the log was doubled.
///
/// Drives the fallback path (external damage that also took `spaces`, so the
/// head shape's `space_id REFERENCES spaces(id)` is unbuildable) and counts
/// the banner.
///
/// Current-thread runtime on purpose: `set_default` installs a THREAD-local
/// subscriber, and a multi-thread runtime could poll the future on a worker
/// that never saw it.
#[tokio::test]
async fn recovery_diagnostics_are_emitted_once_per_boot_3269() {
    #[derive(Clone, Default)]
    struct LogBuf(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for LogBuf {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogBuf {
        type Writer = LogBuf;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    let (pool, _dir) = test_pool().await;
    seed_op(
        &pool,
        1,
        "create_block",
        &serde_json::json!({
            "block_id": "local-a", "block_type": "content", "index": 0, "content": "kept",
        }),
        0,
    )
    .await;
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DROP TABLE spaces")
        .execute(&pool)
        .await
        .unwrap();

    let buf = LogBuf::default();
    {
        use tracing_subscriber::layer::SubscriberExt;
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new("warn"))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_writer(buf.clone())
                    .with_ansi(false),
            );
        let _guard = tracing::subscriber::set_default(subscriber);
        ensure_blocks_table_exists(&pool).await.unwrap();
    }

    let logged = String::from_utf8_lossy(&buf.0.lock().unwrap()).into_owned();
    let banners = logged
        .matches("Recovering `blocks` from the device-local op_log (#2504)")
        .count();
    assert_eq!(
        banners, 1,
        "#3269 R5: the op-log-replay banner must appear exactly once per \
             boot — a doubled banner makes a post-mortem double-count the \
             damage.\n--- captured ---\n{logged}"
    );
}

/// #3269 (the behaviour change the constrained shape buys, and the reason
/// it is safe to attempt): a `create_block` payload whose `block_type` the
/// head `block_type_valid` CHECK rejects is DROPPED by the rebuild instead
/// of materialising a row a healthy vault could never hold. It does not
/// wedge the rebuild — the replay's `INSERT OR IGNORE` turns a constraint
/// violation into a skipped row — so the constrained attempt still commits
/// and the well-formed ops around it survive.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn constrained_rebuild_drops_ops_the_head_check_rejects_3269() {
    let (pool, _dir) = test_pool().await;

    seed_op(
        &pool,
        1,
        "create_block",
        &serde_json::json!({
            "block_id": "bogus", "block_type": "not-a-block-type", "index": 0,
            "content": "invalid",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "create_block",
        &serde_json::json!({
            "block_id": "good", "block_type": "content", "index": 1, "content": "fine",
        }),
        0,
    )
    .await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    ensure_blocks_table_exists(&pool).await.unwrap();

    let (table, _) = blocks_schema_objects(&pool).await;
    assert!(
        normalize_ddl(&table).contains("STRICT"),
        "a CHECK-violating op must not force the fallback — `INSERT OR IGNORE` \
             skips the row and the constrained rebuild still commits: {table}"
    );

    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM blocks ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec!["good".to_owned()],
        "the CHECK-violating row is dropped (a healthy vault could not hold it), \
             the well-formed op still recovers"
    );
}

/// #3268 (the ORDERING half, through the REAL boot path): an `attachments`
/// row whose owning block is PEER-authored must survive a blocks rebuild.
///
/// Every other attachment test in this module pre-`INSERT`s the owning
/// blocks and calls [`recover_derived_state_from_op_log`] in isolation, so
/// the arm's `WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)` guard is
/// satisfied by construction and cannot fail. This one boots
/// [`crate::db::init_pool`] twice against the same file, so the ordering is
/// production's: `ensure_blocks_table_exists` (op-log replay, LOCAL ops
/// only) → `recover_derived_state_from_op_log` → `reproject_blocks_from_engine`
/// (the ONLY pass that can restore a peer-authored block).
///
/// The block therefore does not exist in `blocks` while the op-log replay
/// runs, and both attachment rows on it — the peer's (blob held) and this
/// device's own — are silently dropped by the `EXISTS` guard, permanently:
/// `reproject_blocks_from_engine` restores the BLOCK but explicitly cannot
/// repair `attachments`, and the replay clears
/// [`DERIVED_RECOVERY_PENDING_KEY`], so no later boot retries.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachments_on_a_peer_authored_block_survive_boot_recovery_3268() {
    // Uppercase so `BlockId::from_trusted`'s `to_ascii_uppercase()`
    // round-trips them (same convention as the #2504 tests above).
    const PEER_PAGE: &str = "01HZ0000000000000000000P0G";
    const PEER_B: &str = "01HZ0000000000000000000P0B";
    const LOCAL_A: &str = "01HZ0000000000000000000L0A";

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    // The peer's block, as this device holds it: convergent state in the
    // engine snapshot (the only place a peer-authored block lives locally)
    // plus the `is_replicated = 1` audit row the puller landed.
    let snapshot = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(PEER_PAGE, "page", "Peer Page", None, 0)
            .unwrap();
        engine
            .apply_create_block(
                PEER_B,
                "content",
                "authored on the peer",
                Some(PEER_PAGE),
                0,
            )
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-1', ?, 0, 2)",
    )
    .bind(snapshot)
    .execute(&pool)
    .await
    .unwrap();

    // Healthy pre-corruption SQL state: both blocks present, and two
    // attachments hanging off the PEER-authored one.
    for (id, block_type) in [
        (LOCAL_A, "content"),
        (PEER_PAGE, "page"),
        (PEER_B, "content"),
    ] {
        sqlx::query("INSERT INTO blocks (id, block_type, content, position) VALUES (?, ?, '', 1)")
            .bind(id)
            .bind(block_type)
            .execute(&pool)
            .await
            .unwrap();
    }
    let peer_blob = agaric_core::attachment_path::AttachmentFsPath::coerce_from_peer(
        "attachments/att-peer",
        "att-peer",
    );
    sqlx::query(
        "INSERT INTO attachment_blobs (content_hash, on_disk_path, size_bytes, created_at) \
             VALUES ('hash-peer', ?, 20, 0)",
    )
    .bind(peer_blob.as_str())
    .execute(&pool)
    .await
    .unwrap();
    for (att_id, filename, size) in [
        ("att-peer", "theirs.png", 20_i64),
        ("att-mine", "mine.png", 10),
    ] {
        sqlx::query(
            "INSERT INTO attachments \
                 (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
                 VALUES (?, ?, 'image/png', ?, ?, ?, 0)",
        )
        .bind(att_id)
        .bind(PEER_B)
        .bind(filename)
        .bind(size)
        .bind(format!("attachments/{att_id}"))
        .execute(&pool)
        .await
        .unwrap();
    }

    // The op_log as it actually looks on this device.
    seed_op(
        &pool,
        1,
        "create_block",
        &serde_json::json!({
            "block_id": LOCAL_A, "block_type": "content", "index": 0,
            "content": "authored here",
        }),
        0,
    )
    .await;
    seed_op(
        &pool,
        2,
        "create_block",
        &serde_json::json!({
            "block_id": PEER_B, "block_type": "content", "index": 1,
            "content": "authored on the peer",
        }),
        1,
    )
    .await;
    // The PEER's attachment on the peer's block — bytes received and
    // registered, so the possession gate passes.
    seed_op(
        &pool,
        3,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-peer", "block_id": PEER_B,
            "mime_type": "image/png", "filename": "theirs.png",
            "size_bytes": 20, "fs_path": "attachments/att-peer",
        }),
        1,
    )
    .await;
    // THIS DEVICE's own attachment, on the same peer-authored block. Not
    // replicated, not possession-gated — its only obstacle is the `EXISTS`
    // guard, i.e. the ordering.
    seed_op(
        &pool,
        4,
        "add_attachment",
        &serde_json::json!({
            "attachment_id": "att-mine", "block_id": PEER_B,
            "mime_type": "image/png", "filename": "mine.png",
            "size_bytes": 10, "fs_path": "attachments/att-mine",
        }),
        0,
    )
    .await;

    // The corruption: a partial blocks rebuild. Under `foreign_keys = ON`
    // SQLite runs the implicit DELETE first, so `attachments.block_id`'s
    // ON DELETE CASCADE empties the table — exactly the 0073/0080 damage.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    let orphaned: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        orphaned, 0,
        "fixture precondition: the DROP must cascade the attachment rows away"
    );
    pool.close().await;

    // The boot.
    let pool = init_pool(&db_path).await.unwrap();

    let peer_block: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(PEER_B)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        peer_block, 1,
        "precondition: the engine reprojection must have restored the \
             peer-authored block (otherwise this test is not testing the ordering)"
    );

    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM attachments ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        ids,
        vec!["att-mine".to_owned(), "att-peer".to_owned()],
        "#3268: both attachments on a PEER-authored block must be restored. \
             The op-log replay rebuilds only device-local blocks, so the owning \
             block is absent until `reproject_blocks_from_engine` runs — the \
             attachment replay must therefore happen AFTER it, or the `EXISTS` \
             guard drops metadata that nothing downstream can rebuild"
    );

    let marker: i64 =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
            .bind(DERIVED_RECOVERY_PENDING_KEY)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        marker, 0,
        "a fully-completed recovery must clear the pending marker (#616)"
    );
}

/// The primary rows of a vault, one sorted list per table.
async fn primary_rows(pool: &SqlitePool) -> std::collections::BTreeMap<&'static str, Vec<String>> {
    let mut rows = std::collections::BTreeMap::new();
    for (table, sql) in [
        (
            "blocks",
            "SELECT id || '|' || block_type || '|' || IFNULL(content, '') || '|' || \
             IFNULL(parent_id, '') || '|' || (deleted_at IS NOT NULL) || '|' || \
             IFNULL(todo_state, '') || '|' || IFNULL(space_id, '') FROM blocks ORDER BY 1",
        ),
        ("spaces", "SELECT id FROM spaces ORDER BY 1"),
        (
            "block_properties",
            "SELECT block_id || '|' || key || '|' || IFNULL(value_text, '') \
             FROM block_properties ORDER BY 1",
        ),
        (
            "block_tags",
            "SELECT block_id || '|' || tag_id FROM block_tags ORDER BY 1",
        ),
    ] {
        let listed: Vec<String> = sqlx::query_scalar(sql).fetch_all(pool).await.unwrap();
        rows.insert(table, listed);
    }
    rows
}

/// A vault written through the commands comes back whole from a lost `blocks`
/// table. The engine reprojection alone does not bring it back: Personal and
/// Work are in no doc, so their blocks, their `is_space` rows and the `spaces`
/// registry those register come from the op-log replay, and the reprojection
/// stamps a block's `space_id` only into a registered space. Without them
/// every block lands in no space, and the boot that follows files it into
/// Personal.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_comes_back_with_its_spaces_7457() {
    use crate::commands::tests::common::{DEV, settle};
    use crate::materializer::Materializer;

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("vault.db");
    let pool = init_pool(&db_path).await.unwrap();
    let mat = Materializer::new(pool.clone());
    crate::spaces::bootstrap::bootstrap_spaces(&pool, DEV, &mat)
        .await
        .unwrap();
    let own = crate::commands::create_space_inner(&pool, DEV, &mat, "Own".into(), None)
        .await
        .unwrap();
    for space in [
        crate::spaces::SPACE_PERSONAL_ULID,
        crate::spaces::SPACE_WORK_ULID,
        own.as_str(),
    ] {
        let page = crate::commands::create_page_in_space_inner(
            &pool,
            DEV,
            &mat,
            None,
            format!("page in {space}"),
            space.into(),
        )
        .await
        .unwrap();
        let child = crate::commands::create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "child".into(),
            Some(page.clone()),
            None,
        )
        .await
        .unwrap()
        .id;
        let active = crate::ulid::verify_active(&pool, &child).await.unwrap();
        crate::commands::set_todo_state_inner(&pool, DEV, &mat, active, Some("TODO".into()))
            .await
            .unwrap();
        let tag = crate::commands::create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            "tag".into(),
            format!("tag-in-{space}"),
            None,
            None,
            &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
                space,
            )),
            None,
        )
        .await
        .unwrap()
        .id;
        crate::commands::add_tag_inner(&pool, DEV, &mat, child, tag)
            .await
            .unwrap();
        let deleted = crate::commands::create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "deleted".into(),
            Some(page),
            None,
        )
        .await
        .unwrap()
        .id;
        crate::commands::delete_block_inner(&pool, DEV, &mat, deleted)
            .await
            .unwrap();
    }
    settle(&mat).await;
    agaric_engine::loro::snapshot::save_all_engines(&pool, &mat.loro_state().registry).await;
    let before = primary_rows(&pool).await;
    assert_eq!(
        before["spaces"].len(),
        3,
        "precondition: Personal, Work and the user's space are registered"
    );

    // With foreign keys on, as a rebuild migration's own DROP runs: the
    // cascade empties `spaces` and every dependent table.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    mat.shutdown();
    pool.close().await;

    let pool = init_pool(&db_path).await.unwrap();
    let after = primary_rows(&pool).await;
    for (table, rows) in &before {
        assert_eq!(
            &after[table], rows,
            "`{table}` must come back as it was before the table was lost"
        );
    }
}
