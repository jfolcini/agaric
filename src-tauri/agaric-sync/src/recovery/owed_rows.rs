//! The rows a live sync import took into the document and did not write.
//!
//! A command that writes from such a row can undo what the peer sent: an edit
//! without a base is diffed against the document, and an undo restores the
//! text the row held. So the inbox slot the import left is replayed as the
//! start replays it, before the next command opens its transaction and when
//! the next session starts. A replay that fails is tried again at each
//! session's start, and the commands in between write from the old rows.
//! While the cause lasts, each session whose import fails holds up the next
//! command and the next session for one replay of the batch.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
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
    /// Held by the one replay that runs, and by each live import
    /// ([`no_replay_meanwhile`]); a command that finds rows owed waits here.
    replaying: Arc<tokio::sync::Mutex<()>>,
    /// Who replays, and as which device: the last session's host.
    host: Mutex<Option<(Weak<dyn ApplyHost>, String)>>,
    /// A replay wrote rows no open view has been told of.
    untold: AtomicBool,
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

/// Held by a live import from before it writes its slot until it has saved on
/// the slot what a failure leaves there. A replay in between reads the slot
/// without the ids of the blocks to purge, finds none and clears it, and their
/// rows stay for good.
pub(crate) async fn no_replay_meanwhile(pool: &SqlitePool) -> tokio::sync::OwnedMutexGuard<()> {
    Arc::clone(&debt(pool).replaying).lock_owned().await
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
///
/// Returns whether a replay has written rows since the last call, here or
/// before a command: the session tells the open views.
pub async fn write_as_a_session_starts(
    pool: &SqlitePool,
    host: &Arc<dyn ApplyHost>,
    device_id: &str,
) -> bool {
    let debt = debt(pool);
    *debt.host.lock().unwrap_or_else(PoisonError::into_inner) =
        Some((Arc::downgrade(host), device_id.to_owned()));
    write(pool, true).await;
    debt.untold.swap(false, Ordering::AcqRel)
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
        Some((host, device_id)) => Box::pin(replayed_all(pool, &debt, &*host, &device_id)).await,
        None => Err("no session has started".to_owned()),
    };
    if let Err(error) = &written {
        tracing::warn!(
            error,
            "a replay of the sync inbox left slots in it; the next session's start replays \
             it again"
        );
    }
    debt.state.store(
        if written.is_ok() { WRITTEN } else { TRIED },
        Ordering::Release,
    );
}

/// Replay the inbox, and say what it did not write.
async fn replayed_all(
    pool: &SqlitePool,
    debt: &Debt,
    host: &dyn ApplyHost,
    device_id: &str,
) -> Result<(), String> {
    let registry = &host.loro_state().registry;
    let wrote = super::sync_inbox::replay_sync_inbox_uncharged(pool, registry, device_id, host)
        .await
        .map_err(|error| error.to_string())?;
    if wrote > 0 {
        debt.untold.store(true, Ordering::Release);
        // The command that follows reads what is derived from these rows, as
        // one after a session does: the page of a block that changed pages.
        // The wait fails only at shutdown.
        host.fire_pending_inbound_rebuild();
        let _ = host.flush().await;
    }
    let vault = agaric_engine::loro::doc_key::DocKey::vault();
    let vault = vault.as_str();
    let left = sqlx::query_scalar!(
        r#"SELECT COUNT(*) as "n!: i64" FROM loro_sync_inbox WHERE space_id = ?"#,
        vault,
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

    /// What a peer that wrote [`BLOCK`] sends.
    async fn from_the_peer() -> crate::sync_protocol::loro_sync_types::LoroSyncMessage {
        let (peer_pool, _peer_dir) = agaric_store::test_support::test_pool().await;
        let peer = RecordingApplyHost::new();
        let vault = DocKey::vault();
        (peer.loro_state().registry.for_doc(&vault, "PEER"))
            .expect("the peer's engine")
            .engine_mut()
            .apply_create_block(BLOCK, "content", TEXT, None, 1)
            .expect("the peer's block");
        prepare_outgoing(
            &peer_pool,
            &peer.loro_state().registry,
            &vault,
            "PEER",
            None,
        )
        .await
        .expect("what the peer sends")
    }

    /// A device after a live import of [`BLOCK`] that reached its document and
    /// failed at its rows. The statement that failed still fails.
    async fn owing() -> (SqlitePool, TempDir, Arc<dyn ApplyHost>) {
        let sent = from_the_peer().await;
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

    /// What a replay wrote is in no session's count, so the session that
    /// starts next has the views reload, once.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_session_tells_the_views_of_the_rows_a_replay_wrote() {
        use crate::sync_events::RecordingEventSink;
        let (pool, _dir, host) = owing().await;
        sqlx::query("DROP TRIGGER no_write")
            .execute(&pool)
            .await
            .unwrap();
        let sink = Arc::new(RecordingEventSink::new());

        for _session in 0..2 {
            orchestrator(&pool, &host)
                .with_event_sink(Box::new(Arc::clone(&sink)))
                .start()
                .await
                .expect("the session opens");
        }

        let told: Vec<_> = (sink.events().iter())
            .filter_map(|event| {
                let (peer, pages, changed) = event.imported()?;
                Some((peer.to_owned(), pages.to_vec(), changed))
            })
            .collect();
        assert_eq!(told, vec![("PEER".to_owned(), Vec::new(), None)]);
    }

    /// A replay that ran while a live import is between its failure and what
    /// it saves on its slot would clear the slot without it.
    #[tokio::test]
    async fn a_live_import_holds_the_replays_back_until_it_has_ended() {
        let sent = from_the_peer().await;
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let state = RecordingApplyHost::new().loro_state();
        // The import waits inside for the write lock.
        let held = agaric_store::db::begin_immediate_logged(&pool, "test")
            .await
            .unwrap();
        let import = tokio::spawn({
            let pool = pool.clone();
            async move { apply_remote(&pool, &state.registry, "HERE", sent).await }
        });

        let replaying = Arc::clone(&debt(&pool).replaying);
        let inside = async {
            while replaying.try_lock().is_ok() {
                tokio::task::yield_now().await;
            }
        };
        (tokio::time::timeout(std::time::Duration::from_secs(5), inside).await)
            .expect("a live import holds the replays back while it runs");

        held.rollback().await.unwrap();
        import.await.unwrap().expect("the import");
        assert!(replaying.try_lock().is_ok());
        assert_eq!(row(&pool).await.as_deref(), Some(TEXT));
    }

    /// An import can fail with the engine changed and no row attempted: here
    /// at the draft of an edit it merged into the block it brought.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_import_that_fails_before_its_first_row_leaves_the_rows_owed() {
        let sent = from_the_peer().await;
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let state = RecordingApplyHost::new().loro_state();
        for sql in [
            "INSERT INTO blocks (id, block_type, content, position) \
             VALUES ('01HZ0WEDR0WSXXXXXXXXXXXXXX', 'content', 'typed here', 1)",
            "INSERT INTO block_drafts (block_id, content, updated_at, base_text) \
             VALUES ('01HZ0WEDR0WSXXXXXXXXXXXXXX', 'typed here', 1, '')",
            "CREATE TRIGGER kept BEFORE DELETE ON block_drafts \
             BEGIN SELECT RAISE(ABORT, 'the draft stays'); END",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }

        let failed = apply_remote(&pool, &state.registry, "HERE", sent)
            .await
            .expect_err("the import fails where it settles the draft");

        assert!(failed.to_string().contains("the draft stays"), "{failed}");
        assert!(due_before_a_command(&pool));
    }

    /// A change listed as stuck is tried again at a start, as its list says.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_replay_in_the_app_leaves_the_quarantine_as_it_is() {
        use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;
        let (pool, _dir, host) = owing().await;
        for _boot in 0..QUARANTINE_AFTER_BOOTS {
            crate::recovery::replay_sync_inbox(&pool, &host.loro_state().registry, "HERE", &*host)
                .await
                .unwrap();
        }

        write_as_a_session_starts(&pool, &host, "HERE").await;

        let listed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_quarantine")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(listed, 1);
    }

    /// While the cause lasts, each failed session leaves a slot more. Retried
    /// one by one, each with its pass over the vault, they would hold up the
    /// next command longer every time.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_batch_that_fails_in_the_app_is_not_retried_slot_by_slot() {
        use crate::sync_protocol::loro_sync::{InboxSlot, replay_inbox_batch};
        let (pool, _dir, host) = owing().await;
        sqlx::query(
            "INSERT INTO loro_sync_inbox (space_id, bytes, created_at) \
             SELECT space_id, bytes, created_at FROM loro_sync_inbox",
        )
        .execute(&pool)
        .await
        .unwrap();
        let slots: Vec<(i64, Vec<u8>)> =
            sqlx::query_as("SELECT id, bytes FROM loro_sync_inbox ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();
        let slots = (slots.into_iter())
            .map(|(id, bytes)| InboxSlot {
                id,
                bytes,
                tombstone_purged: Vec::new(),
            })
            .collect();

        let registry = &host.loro_state().registry;
        let outcome = replay_inbox_batch(&pool, registry, "HERE", slots, false)
            .await
            .unwrap();

        assert_eq!(outcome.errors.len(), 1, "{:?}", outcome.errors);
    }

    /// A command is held up by one replay, not by a cause that lasts, and the
    /// sessions go on replaying without charging the slot a boot.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_replay_that_fails_is_left_to_the_next_session() {
        let (pool, _dir, host) = owing().await;

        for _session in 0..2 {
            assert!(!write_as_a_session_starts(&pool, &host, "HERE").await);
            assert_eq!(row(&pool).await, None, "the replay fails as the import did");
            assert!(!due_before_a_command(&pool));
        }
        let boots: Vec<i64> = sqlx::query_scalar("SELECT unresolved_boots FROM loro_sync_inbox")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(boots, vec![0]);

        sqlx::query("DROP TRIGGER no_write")
            .execute(&pool)
            .await
            .unwrap();
        write_before_a_command(&pool).await;
        assert_eq!(row(&pool).await, None, "a command does not replay again");
        assert!(write_as_a_session_starts(&pool, &host, "HERE").await);
        assert_eq!(row(&pool).await.as_deref(), Some(TEXT));
    }
}
