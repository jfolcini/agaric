//! A block that carries a tag in the Trash and a newer tag made under the
//! trashed one's name (#7627).

use super::bootstrap::SPACE_WORK_ULID;
use super::two_device_move_tests::{Device, met, settle};
use agaric_core::ulid::BlockId;

const WORK: [&str; 1] = [SPACE_WORK_ULID];

async fn tag(on: &Device, name: &str) -> BlockId {
    let tag = crate::commands::create_block_inner_with_space(
        &on.pool,
        on.id,
        &on.mat,
        "tag".into(),
        name.to_owned(),
        None,
        None,
        &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
            SPACE_WORK_ULID,
        )),
        None,
    )
    .await
    .unwrap();
    on.mat.flush_background().await.unwrap();
    tag.id
}

async fn add_tag(on: &Device, block: &BlockId, tag: &BlockId) {
    crate::commands::add_tag_inner(&on.pool, on.id, &on.mat, block.clone(), tag.clone())
        .await
        .unwrap();
    on.mat.flush_background().await.unwrap();
}

/// The live tags `block` shows on `on`, by name.
async fn shown_tags(on: &Device, block: &BlockId) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT t.content FROM block_tags bt JOIN blocks t ON t.id = bt.tag_id \
         WHERE bt.block_id = ? AND t.deleted_at IS NULL ORDER BY t.content",
    )
    .bind(block.as_str())
    .fetch_all(&on.pool)
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restored_tag_whose_name_a_newer_tag_took_shows_on_both_devices_7627() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "call the bank").await;
    let old = tag(&a, "urgent").await;
    add_tag(&a, &block, &old).await;
    met(&a, &b, &WORK).await;

    let trashed = crate::commands::delete_block_inner(&a.pool, a.id, &a.mat, old.clone())
        .await
        .unwrap();
    let new = tag(&a, "urgent").await;
    add_tag(&a, &block, &new).await;
    // A restore is refused while a live tag holds the name.
    a.edit(&new, "soon").await;
    crate::commands::restore_block_inner(&a.pool, a.id, &a.mat, old, trashed.deleted_at)
        .await
        .unwrap();
    a.mat.flush_background().await.unwrap();
    settle(&a, &b, &WORK).await;

    assert_eq!(
        shown_tags(&a, &block).await,
        ["soon", "urgent"],
        "the device that wrote them shows both tags"
    );
    assert_eq!(
        shown_tags(&b, &block).await,
        ["soon", "urgent"],
        "the device that synced shows both tags"
    );
}
