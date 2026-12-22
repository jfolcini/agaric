use agaric_core::error::AppError;

/// Enable the op_log mutation bypass on `conn` (connection-scoped core).
///
/// Inserts the sentinel row into `_op_log_mutation_allowed`. Shared by the
/// transaction-scoped [`enable_op_log_mutation_bypass`] and the encapsulated
/// wipe helper [`prune`] so the bypass INSERT lives in exactly
/// one place.
async fn enable_op_log_mutation_bypass_conn(
    conn: &mut sqlx::SqliteConnection,
) -> Result<(), AppError> {
    sqlx::query("INSERT INTO _op_log_mutation_allowed (token) VALUES (1)")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Disable the op_log mutation bypass on `conn` (connection-scoped core).
///
/// Removes every sentinel row from `_op_log_mutation_allowed`. Shared by
/// [`disable_op_log_mutation_bypass`] and the encapsulated wipe helpers.
async fn disable_op_log_mutation_bypass_conn(
    conn: &mut sqlx::SqliteConnection,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM _op_log_mutation_allowed")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Enable the op_log mutation bypass on `tx`.
///
/// Inserts a sentinel row into `_op_log_mutation_allowed` so the BEFORE
/// UPDATE / BEFORE DELETE triggers on `op_log` permit mutations for the
/// remainder of `tx`. Because the INSERT is part of `tx`'s pending writes,
/// sibling connections cannot observe it (WAL semantics).
///
/// Callers MUST invoke [`disable_op_log_mutation_bypass`] before commit so
/// the sentinel is removed from the WAL before the writer lock is released
/// — preventing it from ever becoming visible to other connections. On
/// rollback the row is discarded automatically.
///
/// # When to reach for [`prune`] instead
/// A caller that only wants to compaction-prune `op_log`
/// should call [`prune`] — it encapsulates the
/// enable → delete → disable bracket so the bypass can never be left
/// dangling. This raw pair remains for callers (and tests) that need to
/// drive their own multi-statement bypass window.
///
/// # A raw DELETE must ALSO capture the seq high-water
/// The bracket is not the only obligation a wholesale `op_log` delete
/// carries. [`prune`] additionally records the pre-delete
/// per-device `MAX(seq)` into `super::high_water` so the local-append
/// allocator cannot restart at `seq = 1` over an emptied log and re-mint
/// `(device_id, seq)` addresses a paired peer still holds. This raw pair
/// does NOT do that — nothing in the trigger, the type system, or the
/// hooks would catch its absence, and the symptom (a peer silently
/// swallowing this device's post-wipe history via `INSERT OR IGNORE`) is
/// invisible locally. Every call site of this pair today is `#[cfg(test)]`;
/// any future PRODUCTION site that deletes `op_log` rows through it must
/// call `super::high_water::capture_device_frontier` first, in the same
/// transaction — or, preferably, use [`prune`] instead.
///
/// # Errors
/// Returns [`AppError`] if the INSERT fails (e.g. the underlying connection
/// has been closed).
pub async fn enable_op_log_mutation_bypass(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), AppError> {
    enable_op_log_mutation_bypass_conn(tx).await
}

/// Disable the op_log mutation bypass on `tx`.
///
/// Removes any sentinel rows from `_op_log_mutation_allowed`. MUST be
/// called before commit when [`enable_op_log_mutation_bypass`] was called
/// earlier on the same `tx`; failing to do so would commit the sentinel
/// and silently grant every subsequent connection a global bypass.
///
/// On rollback this is unnecessary (the INSERT is rolled back too) but
/// calling it is still safe.
///
/// # Errors
/// Returns [`AppError`] if the DELETE fails (e.g. the underlying connection
/// has been closed).
pub async fn disable_op_log_mutation_bypass(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), AppError> {
    disable_op_log_mutation_bypass_conn(tx).await
}

/// Compaction-prune the ops of a single device from `op_log`, encapsulating
/// the op-log immutability bypass bracket.
///
/// Deletes rows older than `created_before` for `device_id` up to and
/// including `max_seq`:
///
/// ```sql
/// DELETE FROM op_log WHERE created_at < ?1 AND device_id = ?2 AND seq <= ?3
/// ```
///
/// The seq bound is the snapshot frontier for the device, so ops written
/// after the snapshot read (seq > `max_seq`) are never deleted even if their
/// `created_at` predates the cutoff. Returns the number of rows deleted.
///
/// # Seq high-water
/// Neither bound stops the DELETE from emptying the device: on a vault whose
/// newest op predates the retention window, the cutoff is newer than every row
/// and the frontier covers all of them. Before the DELETE this therefore
/// captures the device's `MAX(seq)` into the durable `super::high_water`
/// mark, so the allocator keeps counting from the pre-compaction frontier
/// instead of falling back to `seq = 1`.
///
/// This self-brackets the op-log immutability bypass (enable → delete →
/// disable) around its own DELETE, so a compaction loop that calls `prune`
/// per device can't forget the bracket and each DELETE runs with the sentinel
/// present. This is behaviourally identical to the previous "bracket once
/// around the whole loop" form: the sentinel state is fully contained within
/// the caller's transaction, and every DELETE still observes it. Opens NO
/// transaction; leaves the bypass DISABLED on return. On error the caller's
/// transaction rolls back, discarding the sentinel INSERT.
///
/// # Errors
/// Returns [`AppError`] if the high-water capture or any of the three
/// bypass / delete statements fail.
pub async fn prune(
    conn: &mut sqlx::SqliteConnection,
    created_before: i64,
    device_id: &str,
    max_seq: i64,
) -> Result<u64, AppError> {
    // Record this device's frontier BEFORE the DELETE. A cutoff newer
    // than every op purges the device to zero rows, after which a `MAX(seq)`
    // allocator would restart it at seq 1. Recording the frontier rather than
    // refusing to delete the newest row keeps compaction's contract intact
    // (it may reclaim every eligible row) while giving the counter a floor.
    super::high_water::capture_device_frontier(&mut *conn, device_id).await?;
    enable_op_log_mutation_bypass_conn(&mut *conn).await?;
    let res = sqlx::query!(
        "DELETE FROM op_log WHERE created_at < ?1 AND device_id = ?2 AND seq <= ?3",
        created_before,
        device_id,
        max_seq,
    )
    .execute(&mut *conn)
    .await?;
    disable_op_log_mutation_bypass_conn(&mut *conn).await?;
    Ok(res.rows_affected())
}

/// Flag every op a device other than `device_id` authored as replicated;
/// answers how many.
///
/// Migration 0099 added `is_replicated` with every existing row local, but a
/// vault that synced with Agaric 0.1.19 or older holds its peers' ops in
/// `op_log`. A peer's history, never replayed here, is what the flag means.
///
/// Only a log whose local rows span more than one device is touched. A data
/// folder copied to make a new device holds one identity's ops, none of them
/// `device_id`'s, and they are that vault's own history.
///
/// Brackets the bypass around its own UPDATE and opens no transaction, like
/// [`prune`].
///
/// # Errors
/// Returns [`AppError`] if a bypass statement or the UPDATE fails.
pub async fn flag_other_devices_ops_as_replicated(
    conn: &mut sqlx::SqliteConnection,
    device_id: &str,
) -> Result<u64, AppError> {
    enable_op_log_mutation_bypass_conn(&mut *conn).await?;
    let res = sqlx::query!(
        "UPDATE op_log SET is_replicated = 1 \
         WHERE is_replicated = 0 AND device_id <> ? \
           AND (SELECT COUNT(DISTINCT device_id) FROM op_log WHERE is_replicated = 0) > 1",
        device_id,
    )
    .execute(&mut *conn)
    .await?;
    disable_op_log_mutation_bypass_conn(&mut *conn).await?;
    Ok(res.rows_affected())
}
