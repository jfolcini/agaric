use super::super::TagExpr;
use super::*;
use crate::test_support::test_pool;
use sqlx::SqlitePool;

async fn insert_block(pool: &SqlitePool, id: &str, block_type: &str, content: &str) {
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, ?, ?)")
        .bind(id)
        .bind(block_type)
        .bind(content)
        .execute(pool)
        .await
        .unwrap();
}
async fn insert_tag_assoc(pool: &SqlitePool, block_id: &str, tag_id: &str) {
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind(block_id)
        .bind(tag_id)
        .execute(pool)
        .await
        .unwrap();
}
async fn insert_tag_cache(pool: &SqlitePool, tag_id: &str, name: &str, usage_count: i64) {
    sqlx::query("INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) VALUES (?, ?, ?, '2025-01-01T00:00:00Z')")
        .bind(tag_id).bind(name).bind(usage_count).execute(pool).await.unwrap();
}
async fn soft_delete(pool: &SqlitePool, id: &str) {
    sqlx::query("UPDATE blocks SET deleted_at = 1735689600000 WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
}
async fn insert_child_block(
    pool: &SqlitePool,
    id: &str,
    block_type: &str,
    content: &str,
    parent_id: &str,
) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) VALUES (?, ?, ?, ?, 1)",
    )
    .bind(id)
    .bind(block_type)
    .bind(content)
    .bind(parent_id)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn resolve_tag_returns_correct_block_ids() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_block(&pool, "BLK_3", "content", "three").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Tag("TAG_A".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 2);
    assert!(result.contains("BLK_1"));
    assert!(result.contains("BLK_2"));
    assert!(!result.contains("BLK_3"));
}
#[tokio::test]
async fn resolve_tag_excludes_deleted_blocks() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    soft_delete(&pool, "BLK_2").await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Tag("TAG_A".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 1);
    assert!(result.contains("BLK_1"));
}

#[tokio::test]
async fn resolve_tag_unknown_tag_returns_empty() {
    let (pool, _dir) = test_pool().await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Tag("NONEXISTENT".into()), false)
        .await
        .unwrap();
    assert!(result.is_empty());
}
#[tokio::test]
async fn resolve_prefix_matches_hierarchical_tags() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_WM", "tag", "work/meeting").await;
    insert_block(&pool, "TAG_WE", "tag", "work/email").await;
    insert_block(&pool, "TAG_P", "tag", "personal").await;
    insert_tag_cache(&pool, "TAG_WM", "work/meeting", 2).await;
    insert_tag_cache(&pool, "TAG_WE", "work/email", 1).await;
    insert_tag_cache(&pool, "TAG_P", "personal", 3).await;
    insert_block(&pool, "BLK_1", "content", "meeting notes").await;
    insert_block(&pool, "BLK_2", "content", "email draft").await;
    insert_block(&pool, "BLK_3", "content", "personal diary").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_WM").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_WE").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_P").await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Prefix("work/".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 2);
    assert!(result.contains("BLK_1"));
    assert!(result.contains("BLK_2"));
}
#[tokio::test]
async fn resolve_prefix_no_match_returns_empty() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_tag_cache(&pool, "TAG_A", "alpha", 1).await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Prefix("zzz_".into()), false)
        .await
        .unwrap();
    assert!(result.is_empty());
}
#[tokio::test]
async fn resolve_prefix_unions_block_ids_across_tags() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_WM", "tag", "work/meeting").await;
    insert_block(&pool, "TAG_WE", "tag", "work/email").await;
    insert_tag_cache(&pool, "TAG_WM", "work/meeting", 1).await;
    insert_tag_cache(&pool, "TAG_WE", "work/email", 1).await;
    insert_block(&pool, "BLK_1", "content", "overlap").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_WM").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_WE").await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Prefix("work/".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 1);
}
#[tokio::test]
async fn resolve_and_returns_intersection() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_block(&pool, "BLK_3", "content", "three").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_B").await;
    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 1);
    assert!(result.contains("BLK_1"));
}
#[tokio::test]
async fn resolve_and_empty_returns_empty() {
    let (pool, _dir) = test_pool().await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::And(vec![]), false)
        .await
        .unwrap();
    assert!(result.is_empty());
}
#[tokio::test]
async fn resolve_and_disjoint_tags_returns_empty() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;
    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert!(result.is_empty());
}
#[tokio::test]
async fn resolve_or_returns_union() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;
    let expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 2);
}
#[tokio::test]
async fn resolve_or_empty_returns_empty() {
    let (pool, _dir) = test_pool().await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Or(vec![]), false)
        .await
        .unwrap();
    assert!(result.is_empty());
}
#[tokio::test]
async fn resolve_or_deduplicates_shared_blocks() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "shared").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_B").await;
    let expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 1);
}
#[tokio::test]
async fn resolve_not_returns_complement() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "tagged").await;
    insert_block(&pool, "BLK_2", "content", "untagged").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    let expr = TagExpr::Not(Box::new(TagExpr::Tag("TAG_A".into())));
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(
        result.len(),
        2,
        "NOT(TAG_A) complement should have exactly 2 elements, got {result:?}"
    );
    assert!(result.contains("BLK_2"));
    assert!(result.contains("TAG_A"));
    assert!(!result.contains("BLK_1"));
}
#[tokio::test]
async fn resolve_not_excludes_deleted_from_universal_set() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "tagged").await;
    insert_block(&pool, "BLK_2", "content", "deleted").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    soft_delete(&pool, "BLK_2").await;
    let expr = TagExpr::Not(Box::new(TagExpr::Tag("TAG_A".into())));
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(
        result.len(),
        1,
        "NOT(TAG_A) with BLK_2 deleted should have exactly 1 element, got {result:?}"
    );
    assert!(
        result.contains("TAG_A"),
        "complement should contain TAG_A (untagged, non-deleted)"
    );
    assert!(
        !result.contains("BLK_1"),
        "BLK_1 is tagged with TAG_A so must be excluded"
    );
    assert!(
        !result.contains("BLK_2"),
        "BLK_2 is deleted so must be excluded from universal set"
    );
}
#[tokio::test]
async fn resolve_nested_and_or() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "TAG_C", "tag", "gamma").await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_block(&pool, "BLK_3", "content", "three").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_C").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_A").await;
    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Or(vec![
            TagExpr::Tag("TAG_B".into()),
            TagExpr::Tag("TAG_C".into()),
        ]),
    ]);
    let result: FxHashSet<String> = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 2);
    assert!(result.contains("BLK_1"));
    assert!(result.contains("BLK_2"));
    assert!(!result.contains("BLK_3"));
}
#[tokio::test]
async fn resolve_expr_tag_single_match() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_SINGLE", "tag", "solo").await;
    insert_block(&pool, "BLK_SOLO", "content", "only one").await;
    insert_tag_assoc(&pool, "BLK_SOLO", "TAG_SINGLE").await;
    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_SINGLE".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 1);
    assert!(result.contains("BLK_SOLO"));
}
#[tokio::test]
async fn resolve_expr_prefix_direct() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_PD1", "tag", "proj/alpha").await;
    insert_tag_cache(&pool, "TAG_PD1", "proj/alpha", 1).await;
    insert_block(&pool, "BLK_PD1", "content", "alpha work").await;
    insert_tag_assoc(&pool, "BLK_PD1", "TAG_PD1").await;
    let result = resolve_expr(&pool, &TagExpr::Prefix("proj/".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 1);
    assert!(result.contains("BLK_PD1"));
}
#[tokio::test]
async fn resolve_expr_and_empty_direct() {
    let (pool, _dir) = test_pool().await;
    let result = resolve_expr(&pool, &TagExpr::And(vec![]), false)
        .await
        .unwrap();
    assert!(result.is_empty());
}
#[tokio::test]
async fn resolve_expr_not_direct() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_ND", "tag", "exclude-me").await;
    insert_block(&pool, "BLK_ND1", "content", "tagged").await;
    insert_block(&pool, "BLK_ND2", "content", "untagged").await;
    insert_tag_assoc(&pool, "BLK_ND1", "TAG_ND").await;
    let expr = TagExpr::Not(Box::new(TagExpr::Tag("TAG_ND".into())));
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert!(!result.contains("BLK_ND1"));
    assert!(result.contains("BLK_ND2"));
    assert!(result.contains("TAG_ND"));
}
#[tokio::test]
async fn resolve_prefix_escapes_like_wildcards() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "100%_special").await;
    insert_block(&pool, "TAG_B", "tag", "10099_other").await;
    insert_tag_cache(&pool, "TAG_A", "100%_special", 1).await;
    insert_tag_cache(&pool, "TAG_B", "10099_other", 2).await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Prefix("100%".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 1);
    assert!(result.contains("BLK_1"));
    assert!(!result.contains("BLK_2"));
}

/// Every arm of the prefix leaf probes the name index of migration 0050 for a
/// `LIKE` prefix: a scan of every tag on each keystroke of a tag filter is what
/// it was added against.
#[tokio::test]
async fn prefix_leaf_probes_the_name_index() {
    let (pool, _dir) = test_pool().await;
    let (body, patterns) = prefix_leaf_subquery("work/", true);
    let mut explain = sqlx::query_as::<_, (i64, i64, i64, String)>(sqlx::AssertSqlSafe(format!(
        "EXPLAIN QUERY PLAN {body}"
    )));
    for pattern in patterns {
        explain = explain.bind(pattern);
    }
    let plan: Vec<String> = explain
        .fetch_all(&pool)
        .await
        .unwrap()
        .into_iter()
        .map(|(.., detail)| detail)
        .collect();
    let probes = plan
        .iter()
        .filter(|step| {
            step.contains("tc USING INDEX idx_tags_cache_name_nocase (name>? AND name<?)")
        })
        .count();
    assert_eq!(probes, 3, "one range probe an arm, got {plan:#?}");
}

/// (a) A prefix without a metacharacter matches exactly the tags it should
/// (and nothing more).
#[tokio::test]
async fn resolve_prefix_plain_path_matches_only_intended_tags() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_WA", "tag", "work/a").await;
    insert_block(&pool, "TAG_WB", "tag", "work/b").await;
    insert_block(&pool, "TAG_OTHER", "tag", "worse").await; // shares "wor" but not "work/"
    insert_tag_cache(&pool, "TAG_WA", "work/a", 1).await;
    insert_tag_cache(&pool, "TAG_WB", "work/b", 1).await;
    insert_tag_cache(&pool, "TAG_OTHER", "worse", 1).await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_block(&pool, "BLK_3", "content", "three").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_WA").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_WB").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_OTHER").await;
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Prefix("work/".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 2, "only work/a and work/b match");
    assert!(result.contains("BLK_1"));
    assert!(result.contains("BLK_2"));
    assert!(
        !result.contains("BLK_3"),
        "'worse' must NOT match the 'work/' prefix"
    );
}

/// (b) A prefix containing BOTH `%` and `_` must match ONLY the literal
/// tag — those metacharacters are escaped and matched literally, NOT
/// treated as LIKE wildcards.
#[tokio::test]
async fn resolve_prefix_percent_and_underscore_match_literally() {
    let (pool, _dir) = test_pool().await;
    // Literal tag the prefix should match.
    insert_block(&pool, "TAG_LIT", "tag", "a%_b").await;
    // Decoy: if `%`/`_` were treated as wildcards, "aXYb" would match
    // (`%` = any run, `_` = single char); it must NOT.
    insert_block(&pool, "TAG_WILD", "tag", "aXYb").await;
    // Another decoy that shares the literal "a" but diverges after.
    insert_block(&pool, "TAG_NEAR", "tag", "azzz").await;
    insert_tag_cache(&pool, "TAG_LIT", "a%_b", 1).await;
    insert_tag_cache(&pool, "TAG_WILD", "aXYb", 1).await;
    insert_tag_cache(&pool, "TAG_NEAR", "azzz", 1).await;
    insert_block(&pool, "BLK_LIT", "content", "literal").await;
    insert_block(&pool, "BLK_WILD", "content", "wild").await;
    insert_block(&pool, "BLK_NEAR", "content", "near").await;
    insert_tag_assoc(&pool, "BLK_LIT", "TAG_LIT").await;
    insert_tag_assoc(&pool, "BLK_WILD", "TAG_WILD").await;
    insert_tag_assoc(&pool, "BLK_NEAR", "TAG_NEAR").await;
    // Prefix "a%_" must match only the literal "a%_b" tag.
    let result: FxHashSet<String> = resolve_expr(&pool, &TagExpr::Prefix("a%_".into()), false)
        .await
        .unwrap();
    assert_eq!(
        result.len(),
        1,
        "only the literal 'a%_b' tag matches, got {result:?}"
    );
    assert!(result.contains("BLK_LIT"));
    assert!(
        !result.contains("BLK_WILD"),
        "'%'/'_' must not act as wildcards"
    );
    assert!(!result.contains("BLK_NEAR"));
}
#[tokio::test]
async fn resolve_tag_with_inheritance_includes_descendants() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_T1", "tag", "t1").await;
    insert_block(&pool, "PAGE_A", "page", "tagged page").await;
    insert_child_block(&pool, "CHILD_1", "content", "child one", "PAGE_A").await;
    insert_child_block(&pool, "CHILD_2", "content", "child two", "PAGE_A").await;
    insert_tag_assoc(&pool, "PAGE_A", "TAG_T1").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();
    let result_inherited = resolve_expr(&pool, &TagExpr::Tag("TAG_T1".into()), true)
        .await
        .unwrap();
    assert!(result_inherited.contains("PAGE_A"));
    assert!(result_inherited.contains("CHILD_1"));
    assert!(result_inherited.contains("CHILD_2"));
    assert_eq!(result_inherited.len(), 3);
    let result_direct = resolve_expr(&pool, &TagExpr::Tag("TAG_T1".into()), false)
        .await
        .unwrap();
    assert_eq!(result_direct.len(), 1);
}
#[tokio::test]
async fn resolve_tag_with_inheritance_multi_level() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_T2", "tag", "t2").await;
    insert_block(&pool, "PAGE_B", "page", "root page").await;
    insert_child_block(&pool, "CHILD_B1", "content", "child", "PAGE_B").await;
    insert_child_block(&pool, "GRAND_B1", "content", "grandchild", "CHILD_B1").await;
    insert_tag_assoc(&pool, "PAGE_B", "TAG_T2").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();
    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_T2".into()), true)
        .await
        .unwrap();
    assert_eq!(result.len(), 3);
}
#[tokio::test]
async fn resolve_tag_with_inheritance_does_not_include_siblings() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_T3", "tag", "t3").await;
    insert_block(&pool, "PAGE_C1", "page", "tagged page").await;
    insert_block(&pool, "PAGE_C2", "page", "untagged page").await;
    insert_child_block(&pool, "CHILD_C1", "content", "tagged child", "PAGE_C1").await;
    insert_child_block(&pool, "CHILD_C2", "content", "untagged child", "PAGE_C2").await;
    insert_tag_assoc(&pool, "PAGE_C1", "TAG_T3").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();
    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_T3".into()), true)
        .await
        .unwrap();
    assert_eq!(result.len(), 2);
    assert!(!result.contains("PAGE_C2"));
    assert!(!result.contains("CHILD_C2"));
}
#[tokio::test]
async fn resolve_prefix_with_inheritance() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_WI", "tag", "work/inherit").await;
    insert_tag_cache(&pool, "TAG_WI", "work/inherit", 1).await;
    insert_block(&pool, "PAGE_D", "page", "work page").await;
    insert_child_block(&pool, "CHILD_D1", "content", "work child", "PAGE_D").await;
    insert_tag_assoc(&pool, "PAGE_D", "TAG_WI").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();
    let result_inherited = resolve_expr(&pool, &TagExpr::Prefix("work/".into()), true)
        .await
        .unwrap();
    assert_eq!(result_inherited.len(), 2);
    let result_direct = resolve_expr(&pool, &TagExpr::Prefix("work/".into()), false)
        .await
        .unwrap();
    assert_eq!(result_direct.len(), 1);
}
#[tokio::test]
async fn materialized_matches_cte_oracle() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG1", "tag", "tag1").await;
    insert_block(&pool, "TAG2", "tag", "tag2").await;
    insert_tag_cache(&pool, "TAG1", "tag1", 1).await;
    insert_tag_cache(&pool, "TAG2", "tag2", 1).await;
    insert_block(&pool, "PAGE_O", "page", "oracle page").await;
    insert_child_block(&pool, "CHILD_O1", "content", "child one", "PAGE_O").await;
    insert_child_block(&pool, "CHILD_O2", "content", "child two", "PAGE_O").await;
    insert_child_block(&pool, "GRAND_O1", "content", "grandchild one", "CHILD_O2").await;
    insert_tag_assoc(&pool, "PAGE_O", "TAG1").await;
    insert_tag_assoc(&pool, "CHILD_O2", "TAG2").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();
    for tag in &["TAG1", "TAG2"] {
        let expr = TagExpr::Tag((*tag).to_string());
        let mat = resolve_expr(&pool, &expr, true).await.unwrap();
        let cte = resolve_expr_cte(&pool, &expr, true).await.unwrap();
        assert_eq!(mat, cte, "Tag({tag}) mismatch");
    }
    let prefix_expr = TagExpr::Prefix("tag".into());
    assert_eq!(
        resolve_expr(&pool, &prefix_expr, true).await.unwrap(),
        resolve_expr_cte(&pool, &prefix_expr, true).await.unwrap()
    );
    let and_expr = TagExpr::And(vec![
        TagExpr::Tag("TAG1".into()),
        TagExpr::Tag("TAG2".into()),
    ]);
    assert_eq!(
        resolve_expr(&pool, &and_expr, true).await.unwrap(),
        resolve_expr_cte(&pool, &and_expr, true).await.unwrap()
    );
    let or_expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG1".into()),
        TagExpr::Tag("TAG2".into()),
    ]);
    assert_eq!(
        resolve_expr(&pool, &or_expr, true).await.unwrap(),
        resolve_expr_cte(&pool, &or_expr, true).await.unwrap()
    );
    let not_expr = TagExpr::Not(Box::new(TagExpr::Tag("TAG1".into())));
    assert_eq!(
        resolve_expr(&pool, &not_expr, true).await.unwrap(),
        resolve_expr_cte(&pool, &not_expr, true).await.unwrap()
    );
}

/// Regression: the recursive-CTE oracle used by parity tests bounds its
/// walk so that it covers the SAME depth as the materialised macro
/// `tag_inh_descendant_tags_full!()` it checks. The oracle seeds depth 0
/// at the tag-bearer and the macro seeds depth 0 at the bearer's child,
/// so the oracle bounds at `depth < 101` to reach the same descendant the
/// macro reaches with the production `< 100` bound. Build a 102-deep chain
/// whose root is tagged; the oracle returns descendants up to D100
/// (depth 101) and must NOT return D101 (depth 102), which sits beyond the
/// bound. (Production walks are still capped at `< 100` — AGENTS.md
/// invariant #9 — this is the test-only oracle.)
#[tokio::test]
async fn resolve_expr_cte_bounds_depth_at_101() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_DEPTH", "tag", "depth-tag").await;
    insert_tag_cache(&pool, "TAG_DEPTH", "depth-tag", 1).await;

    // Tag the root of a 102-deep chain so the recursive walk would reach
    // the leaf at depth 102 from the seed without a bound.
    insert_block(&pool, "ROOT_DEPTH", "content", "root").await;
    insert_tag_assoc(&pool, "ROOT_DEPTH", "TAG_DEPTH").await;
    let mut prev = "ROOT_DEPTH".to_string();
    for i in 0..=101 {
        let id = format!("D{i:03}");
        insert_child_block(&pool, &id, "content", "level", prev.as_str()).await;
        prev = id;
    }

    let result = resolve_expr_cte(&pool, &TagExpr::Tag("TAG_DEPTH".into()), true)
        .await
        .unwrap();
    // Seed ROOT_DEPTH is at depth 0; descendants D000..D100 are at depths
    // 1..101 inclusive (all returned). The recursive predicate
    // `tt.depth < 101` then prevents the step that would emit D101 at
    // depth 102, so D101 must be excluded.
    assert!(
        result.contains("ROOT_DEPTH"),
        "root (the tagged seed) must be returned"
    );
    assert!(
        result.contains("D100"),
        "descendant at depth 101 must still be returned (within the bound)"
    );
    assert!(
        !result.contains("D101"),
        "descendant beyond depth 101 must be excluded by the bound, got: {result:?}"
    );
}

// ── Boolean combinator tests ─────────────────────────────────────

#[tokio::test]
async fn and_three_tags_returns_triple_intersection() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "TAG_C", "tag", "gamma").await;
    insert_block(&pool, "BLK_1", "content", "has all three").await;
    insert_block(&pool, "BLK_2", "content", "has a and b").await;
    insert_block(&pool, "BLK_3", "content", "has a and c").await;
    insert_block(&pool, "BLK_4", "content", "has only a").await;
    // BLK_1: A, B, C
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_C").await;
    // BLK_2: A, B
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;
    // BLK_3: A, C
    insert_tag_assoc(&pool, "BLK_3", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_C").await;
    // BLK_4: A only
    insert_tag_assoc(&pool, "BLK_4", "TAG_A").await;

    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
        TagExpr::Tag("TAG_C".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 1, "only BLK_1 has all three tags");
    assert!(result.contains("BLK_1"), "BLK_1 should match");
    assert!(!result.contains("BLK_2"), "BLK_2 missing TAG_C");
    assert!(!result.contains("BLK_3"), "BLK_3 missing TAG_B");
    assert!(!result.contains("BLK_4"), "BLK_4 missing TAG_B and TAG_C");
}

#[tokio::test]
async fn or_three_tags_returns_union() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "TAG_C", "tag", "gamma").await;
    insert_block(&pool, "BLK_1", "content", "has a").await;
    insert_block(&pool, "BLK_2", "content", "has b").await;
    insert_block(&pool, "BLK_3", "content", "has c").await;
    insert_block(&pool, "BLK_4", "content", "no tags").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_C").await;

    let expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
        TagExpr::Tag("TAG_C".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(
        result.len(),
        3,
        "three blocks each have one of the three tags"
    );
    assert!(result.contains("BLK_1"), "BLK_1 has TAG_A");
    assert!(result.contains("BLK_2"), "BLK_2 has TAG_B");
    assert!(result.contains("BLK_3"), "BLK_3 has TAG_C");
    assert!(!result.contains("BLK_4"), "BLK_4 has no tags");
}

#[tokio::test]
async fn not_and_returns_complement() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "has both").await;
    insert_block(&pool, "BLK_2", "content", "has only a").await;
    insert_block(&pool, "BLK_3", "content", "no tags").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;

    let expr = TagExpr::Not(Box::new(TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ])));
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    // BLK_1 has both → excluded by NOT(AND)
    assert!(
        !result.contains("BLK_1"),
        "BLK_1 has both tags, excluded by NOT(AND)"
    );
    assert!(
        result.contains("BLK_2"),
        "BLK_2 only has TAG_A, should be in result"
    );
    assert!(
        result.contains("BLK_3"),
        "BLK_3 has no tags, should be in result"
    );
}

#[tokio::test]
async fn not_or_returns_blocks_with_neither_tag() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "has a").await;
    insert_block(&pool, "BLK_2", "content", "has b").await;
    insert_block(&pool, "BLK_3", "content", "has neither").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;

    let expr = TagExpr::Not(Box::new(TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ])));
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert!(!result.contains("BLK_1"), "BLK_1 has TAG_A, excluded");
    assert!(!result.contains("BLK_2"), "BLK_2 has TAG_B, excluded");
    assert!(result.contains("BLK_3"), "BLK_3 has neither tag");
    // Tag blocks themselves (TAG_A, TAG_B) have no tag associations, so they appear
    assert!(
        result.contains("TAG_A"),
        "TAG_A block has neither tag assoc"
    );
    assert!(
        result.contains("TAG_B"),
        "TAG_B block has neither tag assoc"
    );
}

#[tokio::test]
async fn not_not_equals_original_tag() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "tagged").await;
    insert_block(&pool, "BLK_2", "content", "untagged").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;

    let single = TagExpr::Tag("TAG_A".into());
    let double_neg = TagExpr::Not(Box::new(TagExpr::Not(Box::new(TagExpr::Tag(
        "TAG_A".into(),
    )))));

    let result_single = resolve_expr(&pool, &single, false).await.unwrap();
    let result_double = resolve_expr(&pool, &double_neg, false).await.unwrap();
    assert_eq!(
        result_single, result_double,
        "NOT(NOT(a)) should equal Tag(a)"
    );
}

#[tokio::test]
async fn and_prefix_with_exact_tag() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_PA", "tag", "proj/alpha").await;
    insert_block(&pool, "TAG_PB", "tag", "proj/beta").await;
    insert_block(&pool, "TAG_X", "tag", "extra").await;
    insert_tag_cache(&pool, "TAG_PA", "proj/alpha", 1).await;
    insert_tag_cache(&pool, "TAG_PB", "proj/beta", 1).await;
    insert_tag_cache(&pool, "TAG_X", "extra", 1).await;
    insert_block(&pool, "BLK_1", "content", "proj+extra").await;
    insert_block(&pool, "BLK_2", "content", "proj only").await;
    insert_block(&pool, "BLK_3", "content", "extra only").await;
    // BLK_1: proj/alpha + extra
    insert_tag_assoc(&pool, "BLK_1", "TAG_PA").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_X").await;
    // BLK_2: proj/beta
    insert_tag_assoc(&pool, "BLK_2", "TAG_PB").await;
    // BLK_3: extra
    insert_tag_assoc(&pool, "BLK_3", "TAG_X").await;

    let expr = TagExpr::And(vec![
        TagExpr::Prefix("proj/".into()),
        TagExpr::Tag("TAG_X".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 1, "only BLK_1 has both a proj/ tag and TAG_X");
    assert!(
        result.contains("BLK_1"),
        "BLK_1 matches prefix AND exact tag"
    );
    assert!(!result.contains("BLK_2"), "BLK_2 missing TAG_X");
    assert!(!result.contains("BLK_3"), "BLK_3 missing proj/ prefix");
}

#[tokio::test]
async fn or_prefix_with_exact_tag() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_PA", "tag", "proj/alpha").await;
    insert_block(&pool, "TAG_X", "tag", "extra").await;
    insert_tag_cache(&pool, "TAG_PA", "proj/alpha", 1).await;
    insert_tag_cache(&pool, "TAG_X", "extra", 1).await;
    insert_block(&pool, "BLK_1", "content", "proj only").await;
    insert_block(&pool, "BLK_2", "content", "extra only").await;
    insert_block(&pool, "BLK_3", "content", "no tags").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_PA").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_X").await;

    let expr = TagExpr::Or(vec![
        TagExpr::Prefix("proj/".into()),
        TagExpr::Tag("TAG_X".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 2, "BLK_1 and BLK_2 each match one arm");
    assert!(result.contains("BLK_1"), "BLK_1 matches proj/ prefix");
    assert!(result.contains("BLK_2"), "BLK_2 matches TAG_X");
    assert!(!result.contains("BLK_3"), "BLK_3 has no tags");
}

#[tokio::test]
async fn complex_nesting_and_or_not() {
    // AND(OR(Tag(a), Tag(b)), NOT(Tag(c)))
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "TAG_C", "tag", "gamma").await;
    insert_block(&pool, "BLK_1", "content", "a only").await;
    insert_block(&pool, "BLK_2", "content", "b only").await;
    insert_block(&pool, "BLK_3", "content", "a and c").await;
    insert_block(&pool, "BLK_4", "content", "no tags").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_C").await;

    let expr = TagExpr::And(vec![
        TagExpr::Or(vec![
            TagExpr::Tag("TAG_A".into()),
            TagExpr::Tag("TAG_B".into()),
        ]),
        TagExpr::Not(Box::new(TagExpr::Tag("TAG_C".into()))),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    // (a OR b) AND NOT c: BLK_1(a, no c) ✓, BLK_2(b, no c) ✓, BLK_3(a, has c) ✗
    assert!(result.contains("BLK_1"), "BLK_1 has a, not c");
    assert!(result.contains("BLK_2"), "BLK_2 has b, not c");
    assert!(!result.contains("BLK_3"), "BLK_3 has c, excluded by NOT");
    assert!(!result.contains("BLK_4"), "BLK_4 has neither a nor b");
    assert_eq!(result.len(), 2);
}

#[tokio::test]
async fn and_with_empty_intersection() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "has a").await;
    insert_block(&pool, "BLK_2", "content", "has b").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_B").await;

    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert!(
        result.is_empty(),
        "no block has both tags, intersection should be empty"
    );
}

#[tokio::test]
async fn or_with_overlapping_tags_deduplicates() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "BLK_1", "content", "has both").await;
    insert_block(&pool, "BLK_2", "content", "has a only").await;
    insert_block(&pool, "BLK_3", "content", "has b only").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_B").await;

    let expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(
        result.len(),
        3,
        "BLK_1 appears once despite matching both OR arms"
    );
    assert!(result.contains("BLK_1"), "BLK_1 appears exactly once");
    assert!(result.contains("BLK_2"), "BLK_2 has TAG_A");
    assert!(result.contains("BLK_3"), "BLK_3 has TAG_B");
}

#[tokio::test]
async fn not_nonexistent_tag_returns_all_blocks() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "BLK_1", "content", "one").await;
    insert_block(&pool, "BLK_2", "content", "two").await;
    insert_block(&pool, "BLK_3", "content", "three").await;

    let expr = TagExpr::Not(Box::new(TagExpr::Tag("NONEXISTENT".into())));
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(
        result.len(),
        3,
        "NOT of nonexistent tag should return all non-deleted, non-conflict blocks"
    );
    assert!(result.contains("BLK_1"), "BLK_1 should be included");
    assert!(result.contains("BLK_2"), "BLK_2 should be included");
    assert!(result.contains("BLK_3"), "BLK_3 should be included");
}

#[tokio::test]
async fn and_single_element_equals_tag() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "tagged").await;
    insert_block(&pool, "BLK_2", "content", "untagged").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;

    let tag_expr = TagExpr::Tag("TAG_A".into());
    let and_expr = TagExpr::And(vec![TagExpr::Tag("TAG_A".into())]);
    let result_tag = resolve_expr(&pool, &tag_expr, false).await.unwrap();
    let result_and = resolve_expr(&pool, &and_expr, false).await.unwrap();
    assert_eq!(
        result_tag, result_and,
        "AND with single element should equal Tag"
    );
}

#[tokio::test]
async fn or_single_element_equals_tag() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "BLK_1", "content", "tagged").await;
    insert_block(&pool, "BLK_2", "content", "untagged").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;

    let tag_expr = TagExpr::Tag("TAG_A".into());
    let or_expr = TagExpr::Or(vec![TagExpr::Tag("TAG_A".into())]);
    let result_tag = resolve_expr(&pool, &tag_expr, false).await.unwrap();
    let result_or = resolve_expr(&pool, &or_expr, false).await.unwrap();
    assert_eq!(
        result_tag, result_or,
        "OR with single element should equal Tag"
    );
}

#[tokio::test]
async fn deep_nesting_not_and_or_not() {
    // NOT(AND(OR(a,b), NOT(c)))
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "TAG_C", "tag", "gamma").await;
    insert_block(&pool, "BLK_1", "content", "a only").await;
    insert_block(&pool, "BLK_2", "content", "a and c").await;
    insert_block(&pool, "BLK_3", "content", "b only").await;
    insert_block(&pool, "BLK_4", "content", "c only").await;
    insert_block(&pool, "BLK_5", "content", "no tags").await;
    insert_tag_assoc(&pool, "BLK_1", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_A").await;
    insert_tag_assoc(&pool, "BLK_2", "TAG_C").await;
    insert_tag_assoc(&pool, "BLK_3", "TAG_B").await;
    insert_tag_assoc(&pool, "BLK_4", "TAG_C").await;

    // Inner: AND(OR(a,b), NOT(c))
    //   OR(a,b) = {BLK_1, BLK_2, BLK_3}
    //   NOT(c) = everything except {BLK_2, BLK_4}
    //   AND = {BLK_1, BLK_3}
    // NOT of that = everything except {BLK_1, BLK_3}
    let expr = TagExpr::Not(Box::new(TagExpr::And(vec![
        TagExpr::Or(vec![
            TagExpr::Tag("TAG_A".into()),
            TagExpr::Tag("TAG_B".into()),
        ]),
        TagExpr::Not(Box::new(TagExpr::Tag("TAG_C".into()))),
    ])));
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert!(!result.contains("BLK_1"), "BLK_1 is in inner set, excluded");
    assert!(!result.contains("BLK_3"), "BLK_3 is in inner set, excluded");
    assert!(result.contains("BLK_2"), "BLK_2 not in inner set (has c)");
    assert!(result.contains("BLK_4"), "BLK_4 not in inner set (no a/b)");
    assert!(result.contains("BLK_5"), "BLK_5 not in inner set (no tags)");
}

#[tokio::test]
async fn oracle_validates_complex_boolean_expressions() {
    let (pool, _dir) = test_pool().await;
    // Set up blocks with parent-child for inheritance
    insert_block(&pool, "TAG_A", "tag", "alpha").await;
    insert_block(&pool, "TAG_B", "tag", "beta").await;
    insert_block(&pool, "TAG_C", "tag", "gamma").await;
    insert_tag_cache(&pool, "TAG_A", "alpha", 3).await;
    insert_tag_cache(&pool, "TAG_B", "beta", 2).await;
    insert_tag_cache(&pool, "TAG_C", "gamma", 1).await;
    insert_block(&pool, "PAGE_1", "page", "page one").await;
    insert_child_block(&pool, "BLK_1", "content", "child one", "PAGE_1").await;
    insert_block(&pool, "PAGE_2", "page", "page two").await;
    insert_child_block(&pool, "BLK_2", "content", "child two", "PAGE_2").await;
    insert_block(&pool, "BLK_3", "content", "standalone").await;
    // TAG_A on PAGE_1 (inherits to BLK_1)
    insert_tag_assoc(&pool, "PAGE_1", "TAG_A").await;
    // TAG_B on PAGE_2 (inherits to BLK_2)
    insert_tag_assoc(&pool, "PAGE_2", "TAG_B").await;
    // TAG_C on BLK_3
    insert_tag_assoc(&pool, "BLK_3", "TAG_C").await;
    // TAG_A also on PAGE_2 (so PAGE_2 has A and B)
    insert_tag_assoc(&pool, "PAGE_2", "TAG_A").await;

    // Rebuild materialized inheritance table for oracle comparison
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();

    // Expression 1: AND with 3 tags
    let expr_and3 = TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
        TagExpr::Tag("TAG_C".into()),
    ]);
    assert_eq!(
        resolve_expr(&pool, &expr_and3, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_and3, true).await.unwrap(),
        "oracle mismatch: AND(a,b,c)"
    );

    // Expression 2: OR with 3 tags
    let expr_or3 = TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
        TagExpr::Tag("TAG_C".into()),
    ]);
    assert_eq!(
        resolve_expr(&pool, &expr_or3, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_or3, true).await.unwrap(),
        "oracle mismatch: OR(a,b,c)"
    );

    // Expression 3: NOT(AND(a,b))
    let expr_not_and = TagExpr::Not(Box::new(TagExpr::And(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ])));
    assert_eq!(
        resolve_expr(&pool, &expr_not_and, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_not_and, true).await.unwrap(),
        "oracle mismatch: NOT(AND(a,b))"
    );

    // Expression 4: NOT(OR(a,b))
    let expr_not_or = TagExpr::Not(Box::new(TagExpr::Or(vec![
        TagExpr::Tag("TAG_A".into()),
        TagExpr::Tag("TAG_B".into()),
    ])));
    assert_eq!(
        resolve_expr(&pool, &expr_not_or, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_not_or, true).await.unwrap(),
        "oracle mismatch: NOT(OR(a,b))"
    );

    // Expression 5: NOT(NOT(a))
    let expr_double_neg = TagExpr::Not(Box::new(TagExpr::Not(Box::new(TagExpr::Tag(
        "TAG_A".into(),
    )))));
    assert_eq!(
        resolve_expr(&pool, &expr_double_neg, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_double_neg, true)
            .await
            .unwrap(),
        "oracle mismatch: NOT(NOT(a))"
    );

    // Expression 6: AND(OR(a,b), NOT(c))
    let expr_complex = TagExpr::And(vec![
        TagExpr::Or(vec![
            TagExpr::Tag("TAG_A".into()),
            TagExpr::Tag("TAG_B".into()),
        ]),
        TagExpr::Not(Box::new(TagExpr::Tag("TAG_C".into()))),
    ]);
    assert_eq!(
        resolve_expr(&pool, &expr_complex, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_complex, true).await.unwrap(),
        "oracle mismatch: AND(OR(a,b), NOT(c))"
    );

    // Expression 7: NOT(AND(OR(a,b), NOT(c))) — deep nesting
    let expr_deep = TagExpr::Not(Box::new(TagExpr::And(vec![
        TagExpr::Or(vec![
            TagExpr::Tag("TAG_A".into()),
            TagExpr::Tag("TAG_B".into()),
        ]),
        TagExpr::Not(Box::new(TagExpr::Tag("TAG_C".into()))),
    ])));
    assert_eq!(
        resolve_expr(&pool, &expr_deep, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_deep, true).await.unwrap(),
        "oracle mismatch: NOT(AND(OR(a,b), NOT(c)))"
    );

    // Expression 8: AND(Prefix("alpha"), Tag(TAG_B)) — prefix in boolean
    let expr_prefix_and = TagExpr::And(vec![
        TagExpr::Prefix("alpha".into()),
        TagExpr::Tag("TAG_B".into()),
    ]);
    assert_eq!(
        resolve_expr(&pool, &expr_prefix_and, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_prefix_and, true)
            .await
            .unwrap(),
        "oracle mismatch: AND(Prefix(alpha), Tag(b))"
    );

    // Expression 9: OR(Prefix("beta"), Tag(TAG_C)) — prefix in OR
    let expr_prefix_or = TagExpr::Or(vec![
        TagExpr::Prefix("beta".into()),
        TagExpr::Tag("TAG_C".into()),
    ]);
    assert_eq!(
        resolve_expr(&pool, &expr_prefix_or, true).await.unwrap(),
        resolve_expr_cte(&pool, &expr_prefix_or, true)
            .await
            .unwrap(),
        "oracle mismatch: OR(Prefix(beta), Tag(c))"
    );
}

// ======================================================================
// Inline #[ULID] tag refs (block_tag_refs) must union into
// TagExpr::Tag / Prefix results alongside explicit block_tags.
// ======================================================================

/// Helper: insert a row directly into `block_tag_refs` to simulate the
/// materializer having observed an inline `#[ULID]` token. Tests here
/// deliberately bypass the full reindex pipeline to keep assertions
/// focused on the resolver's UNION behaviour.
async fn insert_inline_ref(pool: &SqlitePool, source_id: &str, tag_id: &str) {
    sqlx::query("INSERT INTO block_tag_refs (source_id, tag_id) VALUES (?, ?)")
        .bind(source_id)
        .bind(tag_id)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn resolve_tag_unions_inline_refs_into_results() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_UN_A", "tag", "union-a").await;
    insert_block(&pool, "BLK_UN_EX", "content", "explicit").await;
    insert_block(&pool, "BLK_UN_IN", "content", "inline").await;
    insert_block(&pool, "BLK_UN_OTHER", "content", "no ref").await;

    // One explicit association, one inline reference.
    insert_tag_assoc(&pool, "BLK_UN_EX", "TAG_UN_A").await;
    insert_inline_ref(&pool, "BLK_UN_IN", "TAG_UN_A").await;

    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_UN_A".into()), false)
        .await
        .unwrap();

    assert_eq!(result.len(), 2, "both explicit and inline sources matched");
    assert!(result.contains("BLK_UN_EX"), "explicit association present");
    assert!(result.contains("BLK_UN_IN"), "inline reference present");
    assert!(
        !result.contains("BLK_UN_OTHER"),
        "unrelated block must not appear"
    );
}

#[tokio::test]
async fn resolve_tag_inline_only_returns_source_block() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_IO", "tag", "inline-only-tag").await;
    insert_block(&pool, "BLK_IO", "content", "content with inline ref").await;
    insert_inline_ref(&pool, "BLK_IO", "TAG_IO").await;

    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_IO".into()), false)
        .await
        .unwrap();

    assert_eq!(
        result.len(),
        1,
        "inline-only references should still surface the source block"
    );
    assert!(result.contains("BLK_IO"));
}

#[tokio::test]
async fn resolve_tag_inline_ref_dedups_with_explicit() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_DD", "tag", "dedup").await;
    insert_block(&pool, "BLK_DD", "content", "has both").await;
    insert_tag_assoc(&pool, "BLK_DD", "TAG_DD").await;
    insert_inline_ref(&pool, "BLK_DD", "TAG_DD").await;

    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_DD".into()), false)
        .await
        .unwrap();

    assert_eq!(
        result.len(),
        1,
        "block carrying both explicit AND inline ref to same tag must appear once"
    );
    assert!(result.contains("BLK_DD"));
}

#[tokio::test]
async fn resolve_tag_inline_ref_excludes_deleted_source() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_DEL", "tag", "deleted-src").await;
    insert_block(&pool, "BLK_DEL_ALIVE", "content", "alive").await;
    insert_block(&pool, "BLK_DEL_DEAD", "content", "deleted").await;
    insert_inline_ref(&pool, "BLK_DEL_ALIVE", "TAG_DEL").await;
    insert_inline_ref(&pool, "BLK_DEL_DEAD", "TAG_DEL").await;
    soft_delete(&pool, "BLK_DEL_DEAD").await;

    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_DEL".into()), false)
        .await
        .unwrap();
    assert_eq!(result.len(), 1, "deleted source must be filtered out");
    assert!(result.contains("BLK_DEL_ALIVE"));
    assert!(!result.contains("BLK_DEL_DEAD"));
}

#[tokio::test]
async fn resolve_prefix_unions_inline_refs() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_PR_1", "tag", "proj/alpha").await;
    insert_block(&pool, "TAG_PR_2", "tag", "proj/beta").await;
    insert_block(&pool, "TAG_PR_3", "tag", "personal").await;
    insert_tag_cache(&pool, "TAG_PR_1", "proj/alpha", 1).await;
    insert_tag_cache(&pool, "TAG_PR_2", "proj/beta", 1).await;
    insert_tag_cache(&pool, "TAG_PR_3", "personal", 1).await;
    insert_block(&pool, "BLK_PR_EX", "content", "explicit proj").await;
    insert_block(&pool, "BLK_PR_IN", "content", "inline proj").await;
    insert_block(&pool, "BLK_PR_PER", "content", "personal").await;
    insert_tag_assoc(&pool, "BLK_PR_EX", "TAG_PR_1").await;
    insert_inline_ref(&pool, "BLK_PR_IN", "TAG_PR_2").await;
    insert_inline_ref(&pool, "BLK_PR_PER", "TAG_PR_3").await;

    let result = resolve_expr(&pool, &TagExpr::Prefix("proj/".into()), false)
        .await
        .unwrap();

    assert_eq!(
        result.len(),
        2,
        "explicit + inline matches under the prefix must both surface"
    );
    assert!(result.contains("BLK_PR_EX"));
    assert!(result.contains("BLK_PR_IN"));
    assert!(
        !result.contains("BLK_PR_PER"),
        "non-matching prefix must not surface"
    );
}

#[tokio::test]
async fn resolve_and_composes_inline_and_explicit_correctly() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_AND_1", "tag", "and-one").await;
    insert_block(&pool, "TAG_AND_2", "tag", "and-two").await;
    insert_block(&pool, "BLK_AND_1", "content", "has both").await;
    insert_block(&pool, "BLK_AND_2", "content", "only one").await;

    // BLK_AND_1: explicit for TAG_AND_1, inline for TAG_AND_2 → AND match.
    insert_tag_assoc(&pool, "BLK_AND_1", "TAG_AND_1").await;
    insert_inline_ref(&pool, "BLK_AND_1", "TAG_AND_2").await;
    // BLK_AND_2: explicit for TAG_AND_1 only.
    insert_tag_assoc(&pool, "BLK_AND_2", "TAG_AND_1").await;

    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_AND_1".into()),
        TagExpr::Tag("TAG_AND_2".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(
        result.len(),
        1,
        "AND must intersect explicit + inline dimensions correctly"
    );
    assert!(result.contains("BLK_AND_1"));
}

#[tokio::test]
async fn resolve_or_composes_inline_and_explicit_correctly() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_OR_1", "tag", "or-one").await;
    insert_block(&pool, "TAG_OR_2", "tag", "or-two").await;
    insert_block(&pool, "BLK_OR_1", "content", "explicit tag 1").await;
    insert_block(&pool, "BLK_OR_2", "content", "inline tag 2").await;
    insert_block(&pool, "BLK_OR_3", "content", "nothing").await;
    insert_tag_assoc(&pool, "BLK_OR_1", "TAG_OR_1").await;
    insert_inline_ref(&pool, "BLK_OR_2", "TAG_OR_2").await;

    let expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG_OR_1".into()),
        TagExpr::Tag("TAG_OR_2".into()),
    ]);
    let result = resolve_expr(&pool, &expr, false).await.unwrap();
    assert_eq!(result.len(), 2, "OR unions both dimensions");
    assert!(result.contains("BLK_OR_1"));
    assert!(result.contains("BLK_OR_2"));
    assert!(!result.contains("BLK_OR_3"));
}

#[tokio::test]
async fn resolve_not_over_inline_ref_excludes_source() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_NOT_IN", "tag", "not-inline").await;
    insert_block(&pool, "BLK_NOT_IN", "content", "inline-tagged").await;
    insert_block(&pool, "BLK_NOT_NONE", "content", "untagged").await;
    insert_inline_ref(&pool, "BLK_NOT_IN", "TAG_NOT_IN").await;

    let result = resolve_expr(
        &pool,
        &TagExpr::Not(Box::new(TagExpr::Tag("TAG_NOT_IN".into()))),
        false,
    )
    .await
    .unwrap();
    assert!(
        !result.contains("BLK_NOT_IN"),
        "block carrying inline ref must be excluded by NOT"
    );
    assert!(
        result.contains("BLK_NOT_NONE"),
        "block without ref must appear in NOT result"
    );
}

/// Regression guard: `block_tag_inherited` applies only to explicit tags.
/// An inline reference on a parent must NOT surface its children under
/// `include_inherited = true`.
#[tokio::test]
async fn resolve_tag_inherited_is_not_affected_by_inline_ref_on_parent() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_IH_IN", "tag", "inherit-inline").await;
    insert_block(&pool, "PAGE_IH", "page", "parent").await;
    insert_child_block(&pool, "CHILD_IH", "content", "child", "PAGE_IH").await;
    // Parent has only an INLINE ref — no explicit block_tags entry —
    // so there is nothing to inherit down to the child.
    insert_inline_ref(&pool, "PAGE_IH", "TAG_IH_IN").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();

    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_IH_IN".into()), true)
        .await
        .unwrap();

    assert!(
        result.contains("PAGE_IH"),
        "the page with the inline ref itself must appear"
    );
    assert!(
        !result.contains("CHILD_IH"),
        "inline refs on parent must NOT propagate to children via inheritance"
    );
    assert_eq!(
        result.len(),
        1,
        "only the inline-referencing parent page should appear"
    );
}

/// Regression guard: existing inheritance behaviour for EXPLICIT tags
/// is untouched — a child inherits via `block_tag_inherited` as before.
#[tokio::test]
async fn resolve_tag_inherited_explicit_still_propagates() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_IH_EX", "tag", "inherit-explicit").await;
    insert_block(&pool, "PAGE_IH_EX", "page", "parent").await;
    insert_child_block(&pool, "CHILD_IH_EX", "content", "child", "PAGE_IH_EX").await;
    // Mix: inline ref on the same page (shouldn't double-count) PLUS
    // explicit tag on the page (should inherit to child).
    insert_tag_assoc(&pool, "PAGE_IH_EX", "TAG_IH_EX").await;
    insert_inline_ref(&pool, "PAGE_IH_EX", "TAG_IH_EX").await;
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();

    let result = resolve_expr(&pool, &TagExpr::Tag("TAG_IH_EX".into()), true)
        .await
        .unwrap();
    assert_eq!(
        result.len(),
        2,
        "page + inherited child = 2 (mixed explicit+inline on page still counts parent once)"
    );
    assert!(result.contains("PAGE_IH_EX"));
    assert!(result.contains("CHILD_IH_EX"));
}

// ======================================================================
// `resolve_expr` And/Or arms now resolve sub-expressions
// concurrently via `try_join_all`, mirroring `BacklinkFilter::And/Or`.
// The set algebra (intersection / union) is order-independent, so the
// concurrent and sequential implementations must produce identical
// row sets even when the underlying futures complete out of order.
// ======================================================================

/// Sequential reference: hand-rolled equivalent of the previous
/// `resolve_expr` And/Or arms. Mirrors the original for-await loop so
/// we can compare it against the new concurrent implementation.
fn resolve_expr_sequential<'a>(
    pool: &'a SqlitePool,
    expr: &'a TagExpr,
    include_inherited: bool,
) -> std::pin::Pin<
    Box<
        dyn std::future::Future<Output = Result<FxHashSet<String>, agaric_core::error::AppError>>
            + Send
            + 'a,
    >,
> {
    Box::pin(async move {
        match expr {
            TagExpr::And(exprs) => {
                if exprs.is_empty() {
                    return Ok(FxHashSet::default());
                }
                let mut iter = exprs.iter();
                let mut result: FxHashSet<String> =
                    resolve_expr_sequential(pool, iter.next().unwrap(), include_inherited).await?;
                for e in iter {
                    let set: FxHashSet<String> =
                        resolve_expr_sequential(pool, e, include_inherited).await?;
                    result.retain(|id| set.contains(id));
                }
                Ok(result)
            }
            TagExpr::Or(exprs) => {
                let mut result: FxHashSet<String> = FxHashSet::default();
                for e in exprs {
                    let set: FxHashSet<String> =
                        resolve_expr_sequential(pool, e, include_inherited).await?;
                    result.extend(set);
                }
                Ok(result)
            }
            // Leaf / Not / Prefix arms delegate to the production resolver —
            // Only changed the And/Or arms.
            _ => resolve_expr(pool, expr, include_inherited).await,
        }
    })
}

/// Build a fixture with 6 tags and a controlled overlap pattern: every
/// block carries a unique subset of {TAG_1..TAG_6} so the And/Or
/// queries below have non-trivial result sets.
async fn setup_six_tag_fixture(pool: &SqlitePool) {
    for i in 1..=6 {
        insert_block(pool, &format!("TAG_{i}"), "tag", &format!("tag{i}")).await;
    }
    // BLK_ALL: every tag → survives And of all 6 and contributes to Or.
    insert_block(pool, "BLK_ALL", "content", "all").await;
    for i in 1..=6 {
        insert_tag_assoc(pool, "BLK_ALL", &format!("TAG_{i}")).await;
    }
    // BLK_ODD: only odd tags (1, 3, 5) → fails the full-And, contributes to Or.
    insert_block(pool, "BLK_ODD", "content", "odd").await;
    insert_tag_assoc(pool, "BLK_ODD", "TAG_1").await;
    insert_tag_assoc(pool, "BLK_ODD", "TAG_3").await;
    insert_tag_assoc(pool, "BLK_ODD", "TAG_5").await;
    // BLK_EVEN: only even tags (2, 4, 6) → fails the full-And, contributes to Or.
    insert_block(pool, "BLK_EVEN", "content", "even").await;
    insert_tag_assoc(pool, "BLK_EVEN", "TAG_2").await;
    insert_tag_assoc(pool, "BLK_EVEN", "TAG_4").await;
    insert_tag_assoc(pool, "BLK_EVEN", "TAG_6").await;
    // BLK_NONE: untagged → never contributes.
    insert_block(pool, "BLK_NONE", "content", "none").await;
}

/// And of 6 child expressions. Concurrent resolution must return
/// the same intersection set as the sequential reference. Only BLK_ALL
/// carries every TAG_1..TAG_6, so it is the sole survivor.
#[tokio::test]
async fn resolve_expr_and_concurrent_matches_sequential_oracle() {
    let (pool, _dir) = test_pool().await;
    setup_six_tag_fixture(&pool).await;

    let expr = TagExpr::And(vec![
        TagExpr::Tag("TAG_1".into()),
        TagExpr::Tag("TAG_2".into()),
        TagExpr::Tag("TAG_3".into()),
        TagExpr::Tag("TAG_4".into()),
        TagExpr::Tag("TAG_5".into()),
        TagExpr::Tag("TAG_6".into()),
    ]);

    let concurrent = resolve_expr(&pool, &expr, false).await.unwrap();
    let sequential = resolve_expr_sequential(&pool, &expr, false).await.unwrap();

    assert_eq!(
        concurrent, sequential,
        "concurrent And must return the same intersection as the sequential reference"
    );
    assert_eq!(concurrent.len(), 1, "only BLK_ALL carries every tag");
    assert!(concurrent.contains("BLK_ALL"));
}

/// Or of 6 child expressions. Concurrent resolution must return
/// the same union set as the sequential reference. BLK_ALL, BLK_ODD,
/// and BLK_EVEN all carry at least one of TAG_1..TAG_6.
#[tokio::test]
async fn resolve_expr_or_concurrent_matches_sequential_oracle() {
    let (pool, _dir) = test_pool().await;
    setup_six_tag_fixture(&pool).await;

    let expr = TagExpr::Or(vec![
        TagExpr::Tag("TAG_1".into()),
        TagExpr::Tag("TAG_2".into()),
        TagExpr::Tag("TAG_3".into()),
        TagExpr::Tag("TAG_4".into()),
        TagExpr::Tag("TAG_5".into()),
        TagExpr::Tag("TAG_6".into()),
    ]);

    let concurrent = resolve_expr(&pool, &expr, false).await.unwrap();
    let sequential = resolve_expr_sequential(&pool, &expr, false).await.unwrap();

    assert_eq!(
        concurrent, sequential,
        "concurrent Or must return the same union as the sequential reference"
    );
    let expected: FxHashSet<String> = ["BLK_ALL", "BLK_ODD", "BLK_EVEN"]
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(concurrent, expected);
}

// ======================================================================
// I-Search-5 — oracle parity at the depth-100 boundary and across
// conflict ancestors. Existing parity tests use 3-level fixtures, so
// they only exercise the regime where the depth bound and the
// conflict-skip filter never disagree between the materialised
// `block_tag_inherited` table (built by `tag_inheritance::rebuild_all`
// via `tag_inh_descendant_tags_full!()`) and the recursive-CTE oracle
// in `resolve_expr_cte`. These two tests force the helpers into the
// boundary regime and assert the helpers stay in lockstep.
// ======================================================================

/// I-Search-5: parity at the depth-100 inheritance boundary.
///
/// Builds a 105-deep chain `B000 -> B001 -> ... -> B104` with a single
/// tag on `B000`, runs both the materialised resolver (`resolve_expr`,
/// which UNIONs `block_tags` with `block_tag_inherited` populated by
/// `tag_inheritance::rebuild_all`) and the CTE oracle
/// (`resolve_expr_cte`), and asserts the two return the same set.
///
/// The two helpers measure depth from different anchors:
///   * `tag_inh_descendant_tags_full!()` (used by `rebuild_all`) seeds at
///     the **child** of the tagged block (depth 0 = first inherited row)
///     and bounds `dt.depth < 100`, so it reaches 101 levels below the
///     tag-bearer (B001..=B101 inherited, plus the direct tag on B000).
///   * `resolve_expr_cte` (a **test-only** oracle) seeds at the tagged
///     block itself (depth 0) and now bounds `tt.depth < 101` so it
///     covers the same span the macro reaches (B000..=B101).
///
/// Previously both bounded `< 100`; because the seeds differ by one level
/// the materialised path reached one descendant deeper than the oracle
/// (102 vs 101 entries on this 105-deep chain). That was a cosmetic
/// off-by-one in the **test-only** oracle — production `resolve_expr` reads
/// `block_tag_inherited` (built by the macro) and was never affected, so
/// the fix loosens the oracle's bound by one (`< 100` -> `< 101`) to match
/// the macro's child-anchored reach, rather than changing the materialised
/// table or the production walk's `< 100` cap. A 105-deep chain forces the
/// (now-resolved) discrepancy into the assertion if it ever regresses.
#[tokio::test]
async fn materialized_matches_cte_oracle_at_depth_boundary_i_search_5() {
    let (pool, _dir) = test_pool().await;
    insert_block(&pool, "TAG_BD", "tag", "boundary-tag").await;
    insert_tag_cache(&pool, "TAG_BD", "boundary-tag", 1).await;

    // Chain of 105 blocks: B000 (tagged) -> B001 -> ... -> B104.
    insert_block(&pool, "B000", "content", "level 0").await;
    insert_tag_assoc(&pool, "B000", "TAG_BD").await;
    let mut prev = "B000".to_string();
    for i in 1..=104 {
        let id = format!("B{i:03}");
        insert_child_block(&pool, &id, "content", "level", prev.as_str()).await;
        prev = id;
    }

    // Populate `block_tag_inherited` so the materialised path has the
    // same data it would have in production after a full rebuild.
    crate::tag_inheritance::rebuild_all(&pool).await.unwrap();

    let expr = TagExpr::Tag("TAG_BD".into());
    let mat = resolve_expr(&pool, &expr, true).await.unwrap();
    let cte = resolve_expr_cte(&pool, &expr, true).await.unwrap();

    // Diagnostics for the symmetric-difference if parity breaks — makes
    // the failure self-explanatory in CI logs without re-running.
    let only_in_mat: FxHashSet<&String> = mat.difference(&cte).collect();
    let only_in_cte: FxHashSet<&String> = cte.difference(&mat).collect();
    assert_eq!(
        mat,
        cte,
        "materialised vs CTE oracle disagree at depth boundary; \
         only-in-materialised={only_in_mat:?}, only-in-cte={only_in_cte:?}, \
         mat.len()={}, cte.len()={}",
        mat.len(),
        cte.len()
    );

    // Sanity: the tagged seed itself must be in the result regardless of
    // which side of the bound we land on.
    assert!(mat.contains("B000"), "tagged seed B000 must appear");
}
