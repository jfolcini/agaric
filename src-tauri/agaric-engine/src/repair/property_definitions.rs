//! Repair 5 — property definitions written before definitions were
//! ops.
//!
//! A `property_definitions` row written before #5841 has no op and no entry in
//! the document, so it never reaches another device and an engine
//! reprojection does not know it. Each such row gets the `SetPropertyDef` the
//! definition writer appends now: ordinary ops, not a migration (invariant 2).
//! Each device backfills its own rows, and the root's per-key last-writer-wins
//! collapses two devices' copies of one definition when they meet. A trashed
//! space's rows are backfilled too, so restoring it brings them back.
//!
//! Idempotent by construction: a backfilled row's key is in its space's root,
//! so it is not a candidate on the next run.

use crate::loro::doc_key::doc_of;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::db::now_ms;
use agaric_store::op::{OpPayload, PropertyDefState, SetPropertyDefPayload};
use agaric_store::op_log;
use agaric_store::space::SpaceId;
use agaric_store::task_locals::ACTOR;

use super::{RepairOp, housekeeping};
use crate::apply::kernel::apply_op_projected;
use crate::apply::property_defs::drop_defs_of_no_space;
use crate::loro::shared::LoroState;

/// What one run of the definition backfill did.
#[derive(Debug, Default)]
pub struct PropertyDefinitionRepair {
    /// `SetPropertyDef` ops emitted, in append order.
    pub ops: Vec<RepairOp>,
}

/// The `SetPropertyDef` of every row whose key its space's root lacks.
async fn select_unbackfilled(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
) -> Result<Vec<SetPropertyDefPayload>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT space_id, key, value_type, options, multiple AS "multiple: bool",
                  description
           FROM property_definitions ORDER BY space_id, key"#
    )
    .fetch_all(&mut **tx)
    .await?;
    let mut missing = Vec::new();
    let mut held: Option<(String, Vec<String>)> = None;
    for row in rows {
        if held
            .as_ref()
            .is_none_or(|(space, _)| *space != row.space_id)
        {
            let mut guard = state
                .registry
                .for_doc(&doc_of(&SpaceId::from_trusted(&row.space_id)), device_id)?;
            let keys = guard.engine_mut().read_property_defs(&row.space_id)?;
            held = Some((
                row.space_id.clone(),
                keys.into_iter().map(|(k, _)| k).collect(),
            ));
        }
        if held
            .as_ref()
            .is_some_and(|(_, keys)| keys.contains(&row.key))
        {
            continue;
        }
        missing.push(SetPropertyDefPayload {
            space_id: BlockId::from_trusted(&row.space_id),
            key: row.key,
            def: Some(PropertyDefState {
                value_type: row.value_type,
                options: row.options,
                multiple: row.multiple,
                description: row.description,
            }),
            prior: None,
        });
    }
    Ok(missing)
}

/// Emit a `SetPropertyDef` for every definition row the document lacks.
pub async fn repair_property_definitions(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
) -> Result<PropertyDefinitionRepair, AppError> {
    // An older build left the rows of a space it deleted for good.
    drop_defs_of_no_space(tx).await?;
    let missing = select_unbackfilled(tx, state, device_id).await?;
    ACTOR
        .scope(housekeeping("property_definitions"), async {
            let mut report = PropertyDefinitionRepair::default();
            for payload in missing {
                let record = op_log::append_local_op_in_tx(
                    tx,
                    device_id,
                    OpPayload::SetPropertyDef(payload),
                    now_ms(),
                )
                .await?;
                apply_op_projected(tx, &record, state, false).await?;
                report.ops.push(RepairOp::Plain(record));
            }
            Ok(report)
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;
    use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
    use agaric_store::task_locals::Actor;
    use sqlx::SqlitePool;

    async fn run(pool: &SqlitePool, state: &LoroState) -> PropertyDefinitionRepair {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let report = repair_property_definitions(&mut tx, state, DEV)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        report
    }

    /// A definition as an older writer left it: a row, no op.
    async fn legacy_def(pool: &SqlitePool, space: &str, key: &str, value_type: &str) {
        sqlx::query!(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')",
            space,
            key,
            value_type,
        )
        .execute(pool)
        .await
        .unwrap();
    }

    fn root_keys(state: &LoroState, space: &str) -> Vec<String> {
        let mut guard = state
            .registry
            .for_doc(&doc_of(&SpaceId::from_trusted(space)), DEV)
            .unwrap();
        let defs = guard.engine_mut().read_property_defs(space).unwrap();
        defs.into_iter().map(|(key, _)| key).collect()
    }

    /// A fresh `LoroState` holding what `state` would persist, as a restart
    /// rehydrates it.
    fn restarted(state: &LoroState) -> LoroState {
        let next = LoroState::new();
        for (space, bytes) in state.registry.snapshot_all_engines() {
            let mut engine = crate::loro::engine::LoroEngine::new();
            engine.import(&bytes.unwrap()).unwrap();
            next.registry.install_engine(space, engine);
        }
        next
    }

    #[tokio::test]
    async fn legacy_rows_get_a_set_property_def_each_as_housekeeping() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        legacy_def(&pool, SPACE_PERSONAL_ULID, "stage", "text").await;
        legacy_def(&pool, SPACE_PERSONAL_ULID, "due2", "date").await;
        legacy_def(&pool, SPACE_WORK_ULID, "stage", "text").await;
        sqlx::query!(
            "UPDATE blocks SET deleted_at = 1 WHERE id = ?",
            SPACE_WORK_ULID
        )
        .execute(&pool)
        .await
        .unwrap();

        let report = run(&pool, &state).await;

        assert_eq!(report.ops.len(), 3, "one op per row");
        assert_eq!(
            root_keys(&state, SPACE_PERSONAL_ULID),
            vec!["due2".to_owned(), "stage".to_owned()],
            "Personal's doc now holds its rows"
        );
        assert_eq!(
            root_keys(&state, SPACE_WORK_ULID),
            vec!["stage".to_owned()],
            "a trashed space's rows are backfilled too"
        );
        let tag = Actor::Housekeeping.origin_tag();
        assert_eq!(
            ops_on(&pool, SPACE_PERSONAL_ULID).await,
            vec![
                ("set_property_def".to_owned(), tag.clone()),
                ("set_property_def".to_owned(), tag)
            ],
            "ops on the space, and housekeeping so they are outside undo"
        );
    }

    #[tokio::test]
    async fn a_row_of_a_space_that_is_gone_goes_and_reaches_no_document_7901() {
        const GONE: &str = "01HZ0000000000000000007901";
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        legacy_def(&pool, GONE, "stage", "text").await;
        legacy_def(&pool, SPACE_WORK_ULID, "stage", "text").await;

        let report = run(&pool, &state).await;

        assert_eq!(report.ops.len(), 1, "Work's alone");
        assert_eq!(root_keys(&state, GONE), Vec::<String>::new());
        let left: Vec<String> = sqlx::query_scalar("SELECT space_id FROM property_definitions")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(left, [SPACE_WORK_ULID]);
    }

    #[tokio::test]
    async fn a_second_start_emits_only_what_a_space_lacks() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        legacy_def(&pool, SPACE_PERSONAL_ULID, "stage", "text").await;
        assert_eq!(
            run(&pool, &state).await.ops.len(),
            1,
            "first start backfills"
        );
        let ops_before = op_count(&pool).await;

        let report = run(&pool, &restarted(&state)).await;

        assert_eq!(
            report.ops.len(),
            0,
            "the second start finds every definition in the doc"
        );
        assert_eq!(op_count(&pool).await, ops_before, "and appends no op");

        // Personal's doc holds the key. Work's does not.
        legacy_def(&pool, SPACE_WORK_ULID, "stage", "text").await;
        let state = restarted(&state);
        assert_eq!(run(&pool, &state).await.ops.len(), 1);
        assert_eq!(root_keys(&state, SPACE_WORK_ULID), vec!["stage".to_owned()]);
    }
}
