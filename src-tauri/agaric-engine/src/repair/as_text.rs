//! Dates and refs stored in their own column under a key whose type holds
//! them as text.
//!
//! A local write once kept a date under a key with no definition, and a ref
//! under a key not declared a ref, in the payload's slot while every other
//! device, projecting the engine's string, held it as text. A write now
//! stores it as text ([`crate::loro::projection::project_set_property_to_sql`]);
//! this moves the rows written before. SQL only, with no op: the engine
//! already holds the string, and the row becomes what a reprojection of it
//! writes.
//!
//! Idempotent by construction: a moved row has neither column.

use agaric_core::error::AppError;
use agaric_store::op::BUILTIN_PROPERTY_DEFS;

/// Move to `value_text` every `value_date` under a key that neither a built-in
/// nor the block's space declares a date, and every `value_ref` under a key
/// neither declares a ref. Returns how many dates it moved; the caller rebuilds
/// `agenda_cache`, which lists a property's `value_date`.
///
/// # Errors
///
/// Returns [`AppError`] if a statement fails.
pub async fn move_dates_and_refs_to_text(
    conn: &mut sqlx::SqliteConnection,
) -> Result<u64, AppError> {
    let builtin = serde_json::to_string(&BUILTIN_PROPERTY_DEFS.map(|def| def.key))?;
    let dates = sqlx::query!(
        "UPDATE block_properties SET value_text = value_date, value_date = NULL \
         WHERE value_date IS NOT NULL \
           AND key NOT IN (SELECT value FROM json_each(?1)) \
           AND NOT EXISTS ( \
               SELECT 1 FROM blocks b \
               LEFT JOIN blocks p ON p.id = b.page_id \
               JOIN property_definitions d \
                 ON d.key = block_properties.key AND d.value_type IN ('date', 'datetime') \
                AND d.space_id IN (COALESCE(b.space_id, p.space_id), b.id) \
               WHERE b.id = block_properties.block_id)",
        builtin,
    )
    .execute(&mut *conn)
    .await?
    .rows_affected();
    // No built-in ref key holds a row: `space` is a column.
    sqlx::query!(
        "UPDATE block_properties SET value_text = value_ref, value_ref = NULL \
         WHERE value_ref IS NOT NULL \
           AND NOT EXISTS ( \
               SELECT 1 FROM blocks b \
               LEFT JOIN blocks p ON p.id = b.page_id \
               JOIN property_definitions d \
                 ON d.key = block_properties.key AND d.value_type = 'ref' \
                AND d.space_id IN (COALESCE(b.space_id, p.space_id), b.id) \
               WHERE b.id = block_properties.block_id)",
    )
    .execute(&mut *conn)
    .await?;
    Ok(dates)
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;
    use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};

    /// The dates a block holds, as `(block, key, value_text, value_date)`.
    type Held = (String, String, Option<String>, Option<String>);

    #[tokio::test]
    async fn only_a_date_or_ref_its_key_does_not_type_moves() {
        let (pool, _tmp) = pool_with_spaces().await;
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?1, 'deadline', 'date', 'T'), (?1, 'starts', 'datetime', 'T'), \
                    (?1, 'note', 'text', 'T')",
        )
        .bind(SPACE_PERSONAL_ULID)
        .execute(&pool)
        .await
        .unwrap();
        let (personal, work) = (next_id(), next_id());
        for (id, space) in [(&personal, SPACE_PERSONAL_ULID), (&work, SPACE_WORK_ULID)] {
            insert(
                &pool,
                Row {
                    id,
                    block_type: "content",
                    content: "dated",
                    parent_id: Some(space),
                    page_id: None,
                    space_id: Some(space),
                    position: 1,
                },
            )
            .await;
        }
        let held = [
            (personal.as_str(), "deadline"),
            (personal.as_str(), "starts"),
            (personal.as_str(), "note"),
            (personal.as_str(), "when"),
            (personal.as_str(), "repeat-until"),
            (work.as_str(), "deadline"),
            (SPACE_PERSONAL_ULID, "deadline"),
        ];
        for (block, key) in held {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_date) \
                 VALUES (?, ?, '2026-03-04')",
            )
            .bind(block)
            .bind(key)
            .execute(&pool)
            .await
            .unwrap();
        }

        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, 'owner', 'ref', 'T'), (?, 'notes', 'text', 'T')",
        )
        .bind(SPACE_PERSONAL_ULID)
        .bind(SPACE_PERSONAL_ULID)
        .execute(&pool)
        .await
        .unwrap();
        let refs = [
            (personal.as_str(), "owner"),
            (personal.as_str(), "notes"),
            (personal.as_str(), "link"),
            (personal.as_str(), "repeat-origin"),
            (work.as_str(), "owner"),
        ];
        for (block, key) in refs {
            sqlx::query("INSERT INTO block_properties (block_id, key, value_ref) VALUES (?, ?, ?)")
                .bind(block)
                .bind(key)
                .bind(&work)
                .execute(&pool)
                .await
                .unwrap();
        }

        let mut conn = pool.acquire().await.unwrap();
        assert_eq!(move_dates_and_refs_to_text(&mut conn).await.unwrap(), 3);
        assert_eq!(
            move_dates_and_refs_to_text(&mut conn).await.unwrap(),
            0,
            "a second run finds nothing"
        );
        drop(conn);

        let held_refs: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT block_id, key, value_text, value_ref FROM block_properties \
             WHERE value_date IS NULL AND key IN ('owner', 'notes', 'link', 'repeat-origin') \
             ORDER BY block_id = ?1 DESC, key",
        )
        .bind(&personal)
        .fetch_all(&pool)
        .await
        .unwrap();
        let target = || Some(work.clone());
        assert_eq!(
            held_refs,
            vec![
                (personal.clone(), "link".to_owned(), target(), None),
                (personal.clone(), "notes".to_owned(), target(), None),
                (personal.clone(), "owner".to_owned(), None, target()),
                (personal.clone(), "repeat-origin".to_owned(), target(), None),
                (work.clone(), "owner".to_owned(), target(), None),
            ],
            "only a ref under a key its space declares a ref stays one"
        );

        let mut rows: Vec<Held> = sqlx::query_as(
            "SELECT block_id, key, value_text, value_date FROM block_properties \
             WHERE key <> 'is_space' AND (value_date IS NOT NULL OR key IN ('when', 'deadline', 'note'))",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        rows.sort();
        let day = || Some("2026-03-04".to_owned());
        let row = |id: &str, key: &str, text, date| (id.to_owned(), key.to_owned(), text, date);
        let mut want = vec![
            row(&personal, "deadline", None, day()),
            row(&personal, "starts", None, day()),
            row(&personal, "note", day(), None),
            row(&personal, "repeat-until", None, day()),
            row(&personal, "when", day(), None),
            row(&work, "deadline", day(), None),
            row(SPACE_PERSONAL_ULID, "deadline", None, day()),
        ];
        want.sort();
        assert_eq!(
            rows, want,
            "a date its space or a built-in declares stays, a space's own block included"
        );
    }
}
