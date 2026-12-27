//! A block moved under a parent in another space.

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::Device;
use agaric_core::error::AppError;

/// *Move to page…* on a page another device has just moved to another space
/// names a page of the space on screen. Each space has its own document, so
/// the move would be this device's alone: its rows under the new page, its
/// engine and every other device still under the old one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_is_not_moved_under_a_page_of_another_space() {
    let device = Device::new("DEVICE-A").await;
    let home = device.page("Home", SPACE_PERSONAL_ULID).await;
    let block = device.block(&home, "a note").await;
    let other = device.page("Other", SPACE_WORK_ULID).await;

    let refused = crate::commands::move_blocks_batch_inner(
        &device.pool,
        device.id,
        &device.mat,
        vec![block.clone()],
        Some(other),
        0,
    )
    .await
    .expect_err("a parent in another space is refused");
    device.mat.flush_background().await.unwrap();

    assert!(
        matches!(refused, AppError::Validation { .. }),
        "got {refused:?}"
    );
    let placed: (Option<String>, Option<String>) =
        sqlx::query_as("SELECT parent_id, space_id FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&device.pool)
            .await
            .unwrap();
    assert_eq!(
        placed,
        (Some(home.to_string()), Some(SPACE_PERSONAL_ULID.to_owned()))
    );
    assert_eq!(
        device.space_of(&block).as_deref(),
        Some(SPACE_PERSONAL_ULID)
    );
}
