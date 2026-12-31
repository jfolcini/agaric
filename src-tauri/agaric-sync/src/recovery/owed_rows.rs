//! The rows a live sync import took into the document and did not write.
//!
//! A command that writes from such a row can undo what the peer sent: an edit
//! without a base is diffed against the document, and an undo restores the
//! text the row held. So the inbox slot the import left is replayed as the
//! start replays it, before the next command opens its transaction and when
//! the next session starts. A replay that fails is tried again at each
//! session's start, and the commands in between write from the old rows.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError, Weak};

use sqlx::SqlitePool;

use crate::apply_host::ApplyHost;

const WRITTEN: u8 = 0;
/// The next command replays the inbox before it writes.
const OWED: u8 = 1;
/// A replay failed: the next session's start tries again.
const TRIED: u8 = 2;

#[derive(Default)]
struct Debt {
    state: AtomicU8,
    /// Held by the one replay that runs; a command that finds rows owed waits
    /// here for it.
    replaying: tokio::sync::Mutex<()>,
    /// Who replays, and as which device: the last session's host.
    host: Mutex<Option<(Weak<dyn ApplyHost>, String)>>,
}

/// The debt is the file's, as the write lock is.
fn debt(pool: &SqlitePool) -> Arc<Debt> {
    static DEBTS: LazyLock<Mutex<HashMap<PathBuf, Arc<Debt>>>> = LazyLock::new(Mutex::default);
    let mut debts = DEBTS.lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(
        debts
            .entry(pool.connect_options().get_filename().to_path_buf())
            .or_default(),
    )
}

/// Marks the rows owed when it is dropped, unless the import's transaction
/// committed first.
pub(crate) struct UntilWritten(Option<Arc<Debt>>);

impl UntilWritten {
    /// For an import the engine has taken. A replay marks nothing: the one who
    /// runs it reads its outcome.
    pub(crate) fn of(pool: &SqlitePool, live: bool) -> Self {
        Self(live.then(|| debt(pool)))
    }

    /// Commit the import's transaction. One that fails leaves the rows owed
    /// before the caller hears of it.
    pub(crate) async fn commit(mut self, tx: agaric_store::db::WriteTx) -> Result<(), sqlx::Error> {
        tx.commit().await?;
        self.0 = None;
        Ok(())
    }
}

impl Drop for UntilWritten {
    fn drop(&mut self) {
        if let Some(debt) = &self.0 {
            debt.state.store(OWED, Ordering::Release);
        }
    }
}

/// Whether a command has to call [`write_before_a_command`] before it opens
/// its transaction. Read under the write lock, where a failed import marks it.
pub fn due_before_a_command(pool: &SqlitePool) -> bool {
    debt(pool).state.load(Ordering::Acquire) == OWED
}

/// Replay what the last failed import left, once: a replay that fails lets the
/// command through.
pub async fn write_before_a_command(pool: &SqlitePool) {
    write(pool, false).await;
}

/// A session starts: what an earlier import left unwritten is written before
/// this one brings more, and `host` replays what fails from here on.
pub async fn write_as_a_session_starts(
    pool: &SqlitePool,
    host: &Arc<dyn ApplyHost>,
    device_id: &str,
) {
    *debt(pool)
        .host
        .lock()
        .unwrap_or_else(PoisonError::into_inner) =
        Some((Arc::downgrade(host), device_id.to_owned()));
    write(pool, true).await;
}

async fn write(pool: &SqlitePool, after_a_failed_replay: bool) {
    let debt = debt(pool);
    if debt.state.load(Ordering::Acquire) == WRITTEN {
        return;
    }
    let _one_replay = debt.replaying.lock().await;
    // The state stays as it is until the replay has ended, so that a command
    // that finds rows owed waits above.
    let state = debt.state.load(Ordering::Acquire);
    if state == WRITTEN || (state == TRIED && !after_a_failed_replay) {
        return;
    }
    let host = debt
        .host
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .and_then(|(host, device_id)| Some((host.upgrade()?, device_id)));
    let written = match host {
        // Boxed: every command's future holds this one.
        Some((host, device_id)) => Box::pin(replayed_all(pool, &*host, &device_id)).await,
        None => Err("no session has started".to_owned()),
    };
    if let Err(error) = &written {
        tracing::warn!(
            error,
            "the rows a sync import did not write are still owed; the next session's start \
             replays the inbox again"
        );
    }
    debt.state.store(
        if written.is_ok() { WRITTEN } else { TRIED },
        Ordering::Release,
    );
}

/// Replay the inbox, and say what it did not write. A slot that failed often
/// enough is in the quarantine, which the next replay takes it back from.
async fn replayed_all(
    pool: &SqlitePool,
    host: &dyn ApplyHost,
    device_id: &str,
) -> Result<(), String> {
    super::replay_sync_inbox(pool, &host.loro_state().registry, device_id, host)
        .await
        .map_err(|error| error.to_string())?;
    let left = sqlx::query_scalar!(
        r#"SELECT (SELECT COUNT(*) FROM loro_sync_inbox)
                + (SELECT COUNT(*) FROM loro_sync_quarantine) as "n!: i64""#
    )
    .fetch_one(pool)
    .await
    .map_err(|error| error.to_string())?;
    if left == 0 {
        Ok(())
    } else {
        Err(format!("{left} slot(s) did not clear"))
    }
}

#[cfg(test)]
mod tests {
    use agaric_engine::loro::doc_key::DocKey;
    use tempfile::TempDir;

    use super::*;
    use crate::apply_host::test_support::RecordingApplyHost;
    use crate::sync_protocol::SyncOrchestrator;
    use crate::sync_protocol::loro_sync::{apply_remote, prepare_outgoing};

    const BLOCK: &str = "01HZ0WEDR0WSXXXXXXXXXXXXXX";
    const TEXT: &str = "what the peer typed";
    const NO_WRITE: &str = "CREATE TRIGGER no_write BEFORE INSERT ON blocks \
                            BEGIN SELECT RAISE(ABORT, 'the rows are not written'); END";

    /// A device after a live import of [`BLOCK`] that reached its document and
    /// failed at its rows. The statement that failed still fails.
    async fn owing() -> (SqlitePool, TempDir, Arc<dyn ApplyHost>) {
        let (peer_pool, _peer_dir) = agaric_store::test_support::test_pool().await;
        let peer = RecordingApplyHost::new();
        let vault = DocKey::vault();
        (peer.loro_state().registry.for_doc(&vault, "PEER"))
            .expect("the peer's engine")
            .engine_mut()
            .apply_create_block(BLOCK, "content", TEXT, None, 1)
            .expect("the peer's block");
        let sent = prepare_outgoing(
            &peer_pool,
            &peer.loro_state().registry,
            &vault,
            "PEER",
            None,
        )
        .await
        .expect("what the peer sends");

        let (pool, dir) = agaric_store::test_support::test_pool().await;
        let host: Arc<dyn ApplyHost> = Arc::new(RecordingApplyHost::new());
        sqlx::query(NO_WRITE).execute(&pool).await.unwrap();
        apply_remote(&pool, &host.loro_state().registry, "HERE", sent)
            .await
            .expect_err("the import fails at its rows");
        assert_eq!(row(&pool).await, None);
        assert!(due_before_a_command(&pool));
        (pool, dir, host)
    }

    async fn row(pool: &SqlitePool) -> Option<String> {
        sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(BLOCK)
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    fn orchestrator(pool: &SqlitePool, host: &Arc<dyn ApplyHost>) -> SyncOrchestrator {
        SyncOrchestrator::new(pool.clone(), "HERE".to_owned(), Arc::clone(host))
            .with_expected_remote_id("PEER".to_owned())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_session_this_device_opens_writes_the_rows_owed() {
        let (pool, _dir, host) = owing().await;
        sqlx::query("DROP TRIGGER no_write")
            .execute(&pool)
            .await
            .unwrap();

        orchestrator(&pool, &host)
            .start()
            .await
            .expect("the session opens");

        assert_eq!(row(&pool).await.as_deref(), Some(TEXT));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_session_a_peer_opens_writes_the_rows_owed() {
        let (pool, _dir, host) = owing().await;
        sqlx::query("DROP TRIGGER no_write")
            .execute(&pool)
            .await
            .unwrap();
        let (peer_pool, _peer_dir) = agaric_store::test_support::test_pool().await;
        let peer: Arc<dyn ApplyHost> = Arc::new(RecordingApplyHost::new());
        let opening = SyncOrchestrator::new(peer_pool, "PEER".to_owned(), peer)
            .start()
            .await
            .expect("the peer opens");

        (orchestrator(&pool, &host).handle_message(opening).await).expect("the answer");

        assert_eq!(row(&pool).await.as_deref(), Some(TEXT));
    }

    /// A command is held up by one replay, not by a cause that lasts, and the
    /// sessions go on replaying past the slot's move to the quarantine.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_replay_that_fails_is_left_to_the_next_session() {
        use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;
        let (pool, _dir, host) = owing().await;

        for _session in 0..=QUARANTINE_AFTER_BOOTS {
            write_as_a_session_starts(&pool, &host, "HERE").await;
            assert_eq!(row(&pool).await, None, "the replay fails as the import did");
            assert!(!due_before_a_command(&pool));
        }
        let quarantined: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_quarantine")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(quarantined, 1);

        sqlx::query("DROP TRIGGER no_write")
            .execute(&pool)
            .await
            .unwrap();
        write_before_a_command(&pool).await;
        assert_eq!(row(&pool).await, None, "a command does not replay again");
        write_as_a_session_starts(&pool, &host, "HERE").await;
        assert_eq!(row(&pool).await.as_deref(), Some(TEXT));
    }
}
