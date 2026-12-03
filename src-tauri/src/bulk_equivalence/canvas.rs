//! #7214 — [`set_canvas_properties_inner`] against a loop of
//! [`set_property_inner`] and [`delete_property_inner`].
//!
//! The batch loops `set_property_value_in_tx` and `delete_property_in_tx`
//! itself rather than calling the single commands, whose removal path is
//! `delete_property_core`'s own copy. What the batch adds to the fold is
//! deliberate: a block that is gone is skipped, where the single commands
//! refuse it, so the fold skips it too.

use std::sync::Arc;

use agaric_core::error::AppError;
use agaric_core::ulid::{ActiveBlockId, BlockId};

use super::blocks_lifecycle::{PAGE, id, seed_block, seed_space_row};
use super::{ARM_DEVICE, ArmEnv, Normalisation, assert_batch_equals_fold};
use crate::commands::canvas::{CanvasWrite, set_canvas_properties_inner};
use crate::commands::{delete_property_inner, set_property_inner};

const A: &str = "CARDA";
const B: &str = "CARDB";
const GONE: &str = "GONE";
const EDGE: &str = "canvas_edge_0000000000000000000000CARDA";

fn write(label: &str, key: &str, value: Option<&str>) -> CanvasWrite {
    CanvasWrite {
        block_id: BlockId::from(id(label)),
        key: key.into(),
        value: value.map(Into::into),
    }
}

/// A page with two cards: `A` placed, `B` coloured.
async fn seed(env: Arc<ArmEnv>) {
    let state = env.materializer.loro_state();
    seed_space_row(&env.pool).await;
    seed_block(&env.pool, state, PAGE, "page", None, 1).await;
    seed_block(&env.pool, state, A, "content", Some(PAGE), 1).await;
    seed_block(&env.pool, state, B, "content", Some(PAGE), 2).await;
    for (label, key, value) in [
        (A, "canvas_rect", "[0,0,240,120]"),
        (B, "canvas_color", "rose"),
    ] {
        set_property_inner(
            &env.pool,
            ARM_DEVICE,
            &env.materializer,
            ActiveBlockId::from(id(label)),
            key.into(),
            Some(value.into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect("seed a canvas property");
    }
}

/// Every key kind set, a replaced value, a held key removed, an absent key
/// removed, and a block that does not exist.
fn writes() -> Vec<CanvasWrite> {
    vec![
        write(PAGE, "canvas", Some("true")),
        write(A, "canvas_rect", Some("[40,40,240,120]")),
        write(A, "canvas_shape", Some("ellipse")),
        write(GONE, "canvas_rect", Some("[0,0,1,1]")),
        write(B, "canvas_color", None),
        write(B, EDGE, Some(r#"{"line":"dashed"}"#)),
        write(A, "canvas_color", None),
    ]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_matches_a_set_and_delete_property_fold() {
    assert_batch_equals_fold(
        "set_canvas_properties_inner vs set_property_inner / delete_property_inner",
        &Normalisation::default(),
        |env| Box::pin(seed(env)),
        |env| {
            Box::pin(async move {
                set_canvas_properties_inner(&env.pool, ARM_DEVICE, &env.materializer, writes())
                    .await
                    .expect("batch");
                Vec::new()
            })
        },
        |env| {
            Box::pin(async move {
                for w in writes() {
                    let block = ActiveBlockId::from(w.block_id.into_string());
                    let result = match w.value {
                        Some(text) => set_property_inner(
                            &env.pool,
                            ARM_DEVICE,
                            &env.materializer,
                            block,
                            w.key,
                            Some(text),
                            None,
                            None,
                            None,
                            None,
                            None,
                        )
                        .await
                        .map(drop),
                        None => delete_property_inner(
                            &env.pool,
                            ARM_DEVICE,
                            &env.materializer,
                            block,
                            w.key,
                        )
                        .await
                        .map(drop),
                    };
                    match result {
                        Ok(()) | Err(AppError::NotFound(_)) => {}
                        Err(e) => panic!("fold write refused: {e:?}"),
                    }
                }
                Vec::new()
            })
        },
    )
    .await;
}
