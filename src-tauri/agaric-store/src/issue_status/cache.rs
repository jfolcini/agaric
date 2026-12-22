//! The issue columns of `link_metadata`.
//!
//! Runtime `sqlx::query`, as in `link_metadata`: the table is a device-local
//! cache its module keeps out of the offline `.sqlx` set.

use std::collections::HashMap;

use serde_json::json;
use sqlx::SqlitePool;

use super::{Found, IssueState};
use agaric_core::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Cached {
    /// `None`: looked up, nothing there.
    pub state: Option<IssueState>,
    pub title: Option<String>,
    pub fetched_at_ms: i64,
}

/// The cached answer for each of `urls` that was ever looked up.
pub(super) async fn read(
    pool: &SqlitePool,
    urls: &[&str],
) -> Result<HashMap<String, Cached>, AppError> {
    // dynamic-sql: link_metadata is queried at runtime by its module's convention
    let rows: Vec<(String, Option<IssueState>, Option<String>, i64)> = sqlx::query_as(
        "SELECT lm.url, lm.issue_state, lm.issue_title, lm.issue_state_fetched_at_ms \
         FROM json_each(?1) AS je \
         JOIN link_metadata AS lm ON lm.url = je.value \
         WHERE lm.issue_state_fetched_at_ms > 0",
    )
    .bind(json!(urls).to_string())
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(url, state, title, fetched_at_ms)| {
            let cached = Cached {
                state,
                title,
                fetched_at_ms,
            };
            (url, cached)
        })
        .collect())
}

/// Record what a provider answered at `now_ms`, in one statement. A URL with
/// no row gets one with `fetched_at = 0`, "no page metadata"; a row that has
/// page metadata keeps it.
pub(super) async fn write(
    pool: &SqlitePool,
    answers: &[(&str, Option<Found>)],
    now_ms: i64,
) -> Result<(), AppError> {
    let rows: Vec<_> = answers
        .iter()
        .map(|(url, found)| {
            let found = found.as_ref();
            json!({
                "url": url,
                "state": found.map(|f| f.state),
                "title": found.and_then(|f| f.title.as_deref()),
            })
        })
        .collect();
    // dynamic-sql: link_metadata is queried at runtime by its module's convention
    sqlx::query(
        "INSERT INTO link_metadata \
             (url, fetched_at, issue_state, issue_title, issue_state_fetched_at_ms) \
         SELECT json_extract(je.value, '$.url'), 0, json_extract(je.value, '$.state'), \
                json_extract(je.value, '$.title'), ?2 \
         FROM json_each(?1) AS je WHERE true \
         ON CONFLICT(url) DO UPDATE SET \
             issue_state = excluded.issue_state, \
             issue_title = excluded.issue_title, \
             issue_state_fetched_at_ms = excluded.issue_state_fetched_at_ms",
    )
    .bind(serde_json::Value::from(rows).to_string())
    .bind(now_ms)
    .execute(pool)
    .await?;
    Ok(())
}

/// Forget every cached "nothing there", so the next lookup asks again: a
/// token saved since may see what the last one could not.
///
/// # Errors
/// The write failed.
pub async fn forget_misses(pool: &SqlitePool) -> Result<(), AppError> {
    // dynamic-sql: link_metadata is queried at runtime by its module's convention
    sqlx::query(
        "UPDATE link_metadata SET issue_state_fetched_at_ms = 0 \
         WHERE issue_state IS NULL AND issue_state_fetched_at_ms > 0",
    )
    .execute(pool)
    .await?;
    Ok(())
}
