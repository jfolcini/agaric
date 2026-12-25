//! A file this device refused from a peer is not asked for again from that
//! peer while the app runs (#7570).
//!
//! `HOLDER`'s copy of one attachment is damaged: the right length, other
//! bytes. The asking device refuses it when the bytes fail the hash. Each test
//! runs real sessions between the two and counts the files asked for.

use super::*;
use agaric_core::ulid::BlockId;
use agaric_engine::loro::doc_key::DocKey;
use agaric_store::op::{AddAttachmentPayload, OpPayload};

const SPACE: &str = "01HZ7570SPACEXXXXXXXXXXXXX";
const BLOCK: &str = "01HZ7570BLOCKXXXXXXXXXXXXX";
const FILE: &str = "01HZ7570FILEXXXXXXXXXXXXXX";
const ADDED: &[u8] = b"the bytes that were added!";
const DAMAGED: &[u8] = b"other bytes of that length";
/// The device id `dial_under` dials as.
const DIALLER: &str = "LOCAL_DEV";
const OTHER: &str = "DEV7570OTHER";

fn file_path() -> String {
    format!("attachments/{FILE}")
}

/// `holder` adds the attachment and its copy is then damaged; `asker` learns
/// of the attachment by a pull, in which it asks for the file and refuses it.
async fn holder_with_a_damaged_copy(holder: &Device2141, asker: &Device2141) {
    let space = DocKey::from_stored(SPACE);
    let ts = 1_736_942_400_000;
    make_local_edit_602(
        &holder.pool,
        &holder.mat,
        &holder.state,
        &holder.id,
        &space,
        BLOCK,
        "file",
        ts,
    )
    .await;
    apply_local_op_602(
        &holder.pool,
        &holder.mat,
        &holder.state,
        &holder.id,
        &space,
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(FILE),
            block_id: BlockId::from_trusted(BLOCK),
            mime_type: "application/octet-stream".into(),
            filename: "file.bin".into(),
            size_bytes: i64::try_from(ADDED.len()).unwrap(),
            fs_path: file_path(),
            content_hash: Some(blake3::hash(ADDED).to_hex().to_string()),
        }),
        ts + 1,
    )
    .await;
    crate::sync_files::write_attachment_file(holder._dir.path(), &file_path(), DAMAGED).unwrap();
    assert_eq!(
        run_session_2141(asker, holder).await,
        crate::sync_protocol::SyncState::Complete
    );
    assert!(
        !asker._dir.path().join(file_path()).exists(),
        "the damaged copy is refused"
    );
}

/// The most files one file phase of `events` reported under `phase`.
fn files_in_phase(events: &[SyncEvent], phase: &str) -> u64 {
    events
        .iter()
        .filter_map(|e| match e {
            SyncEvent::FileProgress {
                phase: p,
                files_total,
                ..
            } if p == phase => Some(*files_total),
            _ => None,
        })
        .max()
        .unwrap_or(0)
}

/// One session in which `dialler` (whose id is [`DIALLER`]) dials `answerer`
/// on `harness`. Returns the dialler's events.
async fn session(
    harness: &ServiceHarness,
    (dialler, dialler_scheduler): (&Device2141, &SyncScheduler),
    (answerer, answerer_scheduler): (&Device2141, &Arc<SyncScheduler>),
) -> Vec<SyncEvent> {
    bind_client_as(&answerer.pool, DIALLER, harness).await;
    let responder = spawn_responder(
        harness,
        answerer.pool.clone(),
        &answerer.id,
        answerer.mat.clone(),
        Arc::clone(answerer_scheduler),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let events = dial_under(
        dialler_scheduler,
        harness,
        make_peer_ref(&answerer.id),
        &dialler.pool,
        &dialler.mat,
    )
    .await;
    responder
        .await
        .expect("the responder does not panic")
        .expect("the responder's session ends cleanly");
    events
}

/// The dialling device refuses the file, and its next session with that peer
/// does not ask for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_refused_by_the_dialler_is_not_asked_for_again() {
    let devices = make_n_devices_2141(&["DEV7570HOLDER", DIALLER]).await;
    let (holder, asker) = (&devices[0], &devices[1]);
    holder_with_a_damaged_copy(holder, asker).await;
    let harness = ServiceHarness::new().await;
    let asker_scheduler = SyncScheduler::new();

    let mut asked = Vec::new();
    for _ in 0..2 {
        let events = session(
            &harness,
            (asker, &asker_scheduler),
            (holder, &Arc::new(SyncScheduler::new())),
        )
        .await;
        asked.push(files_in_phase(&events, "receiving"));
    }

    assert_eq!(
        asked,
        [1, 0],
        "the file is asked for once, refused, and not asked for again"
    );
    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

/// The answering device refuses the file, and its next session with that peer
/// does not ask for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_refused_by_the_answerer_is_not_asked_for_again() {
    let devices = make_n_devices_2141(&[DIALLER, "DEV7570ASKER"]).await;
    let (holder, asker) = (&devices[0], &devices[1]);
    holder_with_a_damaged_copy(holder, asker).await;
    let harness = ServiceHarness::new().await;
    let asker_scheduler = Arc::new(SyncScheduler::new());

    let mut asked = Vec::new();
    for _ in 0..2 {
        let events = session(
            &harness,
            (holder, &SyncScheduler::new()),
            (asker, &asker_scheduler),
        )
        .await;
        asked.push(files_in_phase(&events, "sending"));
    }

    assert_eq!(
        asked,
        [1, 0],
        "the file is asked for once, refused, and not asked for again"
    );
    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

/// A refusal is held against the peer that made the offer: another peer is
/// still asked, and its intact copy is stored.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_file_refused_from_one_peer_is_still_asked_of_another() {
    let devices = make_n_devices_2141(&["DEV7570HOLDER", DIALLER, OTHER]).await;
    let (holder, asker, other) = (&devices[0], &devices[1], &devices[2]);
    holder_with_a_damaged_copy(holder, asker).await;
    // `other` holds the attachment too, with the bytes it was added with.
    assert_eq!(
        run_session_2141(other, holder).await,
        crate::sync_protocol::SyncState::Complete
    );
    crate::sync_files::write_attachment_file(other._dir.path(), &file_path(), ADDED).unwrap();
    let asker_scheduler = SyncScheduler::new();
    let answering = Arc::new(SyncScheduler::new());

    let refused = session(
        &ServiceHarness::new().await,
        (asker, &asker_scheduler),
        (holder, &answering),
    )
    .await;
    let stored = session(
        &ServiceHarness::new().await,
        (asker, &asker_scheduler),
        (other, &answering),
    )
    .await;

    assert_eq!(
        [
            files_in_phase(&refused, "receiving"),
            files_in_phase(&stored, "receiving")
        ],
        [1, 1],
        "each peer is asked for the file"
    );
    assert_eq!(
        std::fs::read(asker._dir.path().join(file_path())).unwrap(),
        ADDED,
        "the intact copy is stored"
    );
    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}
