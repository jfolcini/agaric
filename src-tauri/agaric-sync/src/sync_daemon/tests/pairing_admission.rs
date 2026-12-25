//! What the answering device says of how it admitted a caller, and what the
//! caller does with the word: one real dial between two real devices.

use super::*;
use crate::transport::session::recv_first_reply;

const DIALER: &str = "DIALER_DEV";
const ANSWERER: &str = "ANSWERER_DEV";
const ANSWERERS_BLOCK: &str = "01HZPAR0000000000000BLOCK1";
const OTHER_BLOCK: &str = "01HZPAR0000000000000BLOCK2";
const PASSPHRASE: &str = "the window opened for a pairing";

/// The dialer's row for the answerer when the dial starts.
#[derive(Clone, Copy)]
enum Listed {
    Unbound,
    Bound,
}

/// What each device holds of the other, and the pairing window each has open.
#[derive(Default)]
struct Devices {
    /// The answerer's row for the dialer, bound to the dialer's key.
    answerer_lists_dialer: bool,
    dialer_lists_answerer: Option<Listed>,
    dialer_window: Option<&'static str>,
    answerer_window: Option<&'static str>,
}

struct AfterTheDial {
    /// The key the dialer holds for the answerer, `None` with no row at all.
    dialers_row: Option<Option<String>>,
    dialer_window_open: bool,
    answerer_window_open: bool,
    /// Whether the block the answerer held reached the dialer.
    merged: bool,
    failures_booked: u32,
    dialer_events: Vec<SyncEvent>,
    answerer_events: Vec<SyncEvent>,
    answerers_key: String,
}

/// The devices `events` say this one paired with.
fn paired_with(events: &[SyncEvent]) -> Vec<&str> {
    events
        .iter()
        .filter_map(|event| match event {
            SyncEvent::Paired { remote_device_id } => Some(remote_device_id.as_str()),
            _ => None,
        })
        .collect()
}

async fn answerer_holding_a_block(
    space: &agaric_engine::loro::doc_key::DocKey,
) -> (SqlitePool, TempDir, Materializer) {
    let (pool, dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let state = Arc::clone(materializer.loro_state());
    make_local_edit_602(
        &pool,
        &materializer,
        &state,
        ANSWERER,
        space,
        ANSWERERS_BLOCK,
        "held by the answerer",
        1_736_942_400_100,
    )
    .await;
    (pool, dir, materializer)
}

async fn open_window(pool: &SqlitePool, passphrase: Option<&str>) {
    if let Some(passphrase) = passphrase {
        peer_refs::set_pending_pairing(pool, &crate::pairing::pairing_proof(passphrase))
            .await
            .unwrap();
    }
}

/// One `try_sync_with_peer` from the dialer towards `harness`'s service, in a
/// round that holds the rows `round`: its events and the failures it booked.
async fn dialer_dials(
    harness: &ServiceHarness,
    pool: &SqlitePool,
    materializer: &Materializer,
    round: &[PeerRef],
) -> (Vec<SyncEvent>, u32) {
    let scheduler = SyncScheduler::new();
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool,
        device_id: DIALER,
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(ANSWERER, harness);
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, round, None),
    )
    .await
    .expect("try_sync_with_peer finishes");
    (sink.events(), scheduler.failure_count(ANSWERER))
}

async fn dial(devices: Devices) -> AfterTheDial {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZPARSPACEXXXXXXXXXXXXXX");
    let (answerer_pool, _answerer_dir, answerer_mat) = answerer_holding_a_block(&space).await;
    let (dialer_pool, _dialer_dir) = test_pool().await;
    let dialer_mat = Materializer::new(dialer_pool.clone());
    let harness = ServiceHarness::new().await;
    let answerers_key = harness.service.endpoint_id().to_string();

    if devices.answerer_lists_dialer {
        bind_client_as(&answerer_pool, DIALER, &harness).await;
    }
    let mut round = Vec::new();
    if let Some(listed) = devices.dialer_lists_answerer {
        peer_refs::upsert_peer_ref(&dialer_pool, ANSWERER)
            .await
            .unwrap();
        if matches!(listed, Listed::Bound) {
            peer_refs::bind_endpoint_id(&dialer_pool, ANSWERER, &answerers_key)
                .await
                .unwrap();
        }
        round.extend(
            peer_refs::get_peer_ref(&dialer_pool, ANSWERER)
                .await
                .unwrap(),
        );
    }
    open_window(&dialer_pool, devices.dialer_window).await;
    open_window(&answerer_pool, devices.answerer_window).await;

    let answerer_sink = Arc::new(RecordingEventSink::new());
    let answering = spawn_responder(
        &harness,
        answerer_pool.clone(),
        ANSWERER,
        answerer_mat.clone(),
        Arc::new(SyncScheduler::new()),
        answerer_sink.clone(),
        Arc::new(AtomicBool::new(false)),
    );

    let (dialer_events, failures_booked) =
        dialer_dials(&harness, &dialer_pool, &dialer_mat, &round).await;
    // A dialer that walks away fails the answerer's session, which is not
    // this test's subject.
    let _answerers_end = tokio::time::timeout(std::time::Duration::from_secs(40), answering)
        .await
        .expect("the answerer resolves once the dialer's session ends")
        .expect("the answerer does not panic");

    let merged: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(ANSWERERS_BLOCK)
        .fetch_optional(&dialer_pool)
        .await
        .unwrap();
    let after = AfterTheDial {
        dialers_row: peer_refs::get_peer_ref(&dialer_pool, ANSWERER)
            .await
            .unwrap()
            .map(|row| row.endpoint_id),
        dialer_window_open: peer_refs::is_pending_pairing(&dialer_pool).await.unwrap(),
        answerer_window_open: peer_refs::is_pending_pairing(&answerer_pool).await.unwrap(),
        merged: merged.is_some(),
        failures_booked,
        dialer_events,
        answerer_events: answerer_sink.events(),
        answerers_key,
    };
    answerer_mat.shutdown();
    dialer_mat.shutdown();
    after
}

/// This device removed the answerer and opened a window for another device.
/// The answerer still lists it, so it admits the dial on the key it holds:
/// that is not the pairing the window is for. Nothing of the answerer's is
/// merged, it is not listed again, and the window stays open for the device
/// it was opened for. The same when the answerer has a window of its own open
/// for some other pairing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_removed_device_that_still_lists_this_one_is_not_paired_again() {
    for answerer_window in [None, Some("the answerer's own, for another device")] {
        let after = dial(Devices {
            answerer_lists_dialer: true,
            dialer_window: Some(PASSPHRASE),
            answerer_window,
            ..Devices::default()
        })
        .await;

        assert_eq!(after.dialers_row, None, "the removed device stays removed");
        assert!(
            after.dialer_window_open,
            "the window is still the other device's"
        );
        assert!(!after.merged, "nothing of the removed device's is merged");
        assert_eq!(
            after.failures_booked, 0,
            "declining it is not a failed sync"
        );
        let errors: Vec<_> = after
            .dialer_events
            .iter()
            .filter(|event| matches!(event, SyncEvent::Error { .. }))
            .collect();
        assert!(errors.is_empty(), "and nothing is reported, got {errors:?}");
        assert!(paired_with(&after.dialer_events).is_empty());
        assert!(paired_with(&after.answerer_events).is_empty());
    }
}

/// A pairing completes whatever the two devices already hold of each other:
/// nothing, one row left by the side that did not remove the other, or both
/// rows of a healthy pair. A side that lists the other admits the dial on the
/// key it holds, and says it was by proof because the passphrase offered is its
/// own window's. Both end paired with both windows closed, whichever side
/// dials, and each says which device it paired with, once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pairing_completes_and_says_so_on_both_devices() {
    let neither_lists_the_other = Devices {
        dialer_window: Some(PASSPHRASE),
        answerer_window: Some(PASSPHRASE),
        ..Devices::default()
    };
    let dialer_removed_the_answerer = Devices {
        answerer_lists_dialer: true,
        dialer_window: Some(PASSPHRASE),
        answerer_window: Some(PASSPHRASE),
        ..Devices::default()
    };
    let answerer_removed_the_dialer = Devices {
        dialer_lists_answerer: Some(Listed::Bound),
        dialer_window: Some(PASSPHRASE),
        answerer_window: Some(PASSPHRASE),
        ..Devices::default()
    };
    let healthy_pair = Devices {
        answerer_lists_dialer: true,
        dialer_lists_answerer: Some(Listed::Bound),
        dialer_window: Some(PASSPHRASE),
        answerer_window: Some(PASSPHRASE),
    };
    for (devices, who) in [
        (neither_lists_the_other, "a first pair"),
        (healthy_pair, "a healthy pair, paired again"),
        (
            dialer_removed_the_answerer,
            "the side that removed the other dials",
        ),
        (answerer_removed_the_dialer, "the side still listing dials"),
    ] {
        let after = dial(devices).await;

        assert_eq!(
            after.dialers_row,
            Some(Some(after.answerers_key.clone())),
            "{who}: the dialer holds the answerer's key"
        );
        assert!(after.merged, "{who}: the two synced");
        assert!(
            !after.dialer_window_open,
            "{who}: the dialer's window closed"
        );
        assert!(
            !after.answerer_window_open,
            "{who}: the answerer's window closed"
        );
        assert_eq!(
            paired_with(&after.dialer_events),
            [ANSWERER],
            "{who}: the dialer says whom it paired with"
        );
        assert_eq!(
            paired_with(&after.answerer_events),
            [DIALER],
            "{who}: the answerer says whom it paired with"
        );
    }
}

/// A device listed here with no key yet answers on a key it already holds for
/// this one, while a window is open for another device. Its key is bound as on
/// any sync with a listed device, and the window stays open with no pairing
/// announced.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn binding_a_listed_devices_key_leaves_another_devices_window_open() {
    let after = dial(Devices {
        answerer_lists_dialer: true,
        dialer_lists_answerer: Some(Listed::Unbound),
        dialer_window: Some(PASSPHRASE),
        ..Devices::default()
    })
    .await;

    assert!(
        paired_with(&after.dialer_events).is_empty(),
        "no pairing is announced for it"
    );

    assert_eq!(after.dialers_row, Some(Some(after.answerers_key.clone())));
    assert!(after.merged, "a listed device syncs as ever");
    assert!(
        after.dialer_window_open,
        "the window is still the other device's"
    );
}

/// The answering side of the same rule: a paired device's ordinary sync, while
/// a window is open here for another device, is not the pairing that window is
/// for.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn answering_a_paired_device_leaves_another_devices_window_open() {
    let after = dial(Devices {
        answerer_lists_dialer: true,
        dialer_lists_answerer: Some(Listed::Bound),
        answerer_window: Some(PASSPHRASE),
        ..Devices::default()
    })
    .await;

    assert!(after.merged, "the two synced");
    assert!(
        paired_with(&after.answerer_events).is_empty(),
        "no pairing is announced for it"
    );
    assert!(
        after.answerer_window_open,
        "the window is still the other device's"
    );
}

/// A peer on a version that says nothing of how it admitted this device pairs
/// as it always did: its key is bound and the bind closes the window, with or
/// without a row for it. Refusing it would break pairing with a device not
/// yet updated.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_peer_that_predates_the_word_pairs_as_before() {
    for listed in [false, true] {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let harness = ServiceHarness::new().await;
        let mut round = Vec::new();
        if listed {
            peer_refs::upsert_peer_ref(&pool, ANSWERER).await.unwrap();
            round.extend(peer_refs::get_peer_ref(&pool, ANSWERER).await.unwrap());
        }
        open_window(&pool, Some(PASSPHRASE)).await;
        // A catch-up that offers nothing: a session that ends well with no
        // file transfer for the script to answer.
        let reset = SyncMessage::ResetRequired {
            reason: "scripted".to_owned(),
        };
        let offers_nothing = SyncMessage::SyncComplete {
            last_hash: String::new(),
        };
        let answering = spawn_unprompted_responder(&harness, vec![reset, offers_nothing]);

        let (events, _) = dialer_dials(&harness, &pool, &materializer, &round).await;
        tokio::time::timeout(std::time::Duration::from_secs(20), answering)
            .await
            .expect("the answerer finishes")
            .expect("the answerer does not panic");

        let row = peer_refs::get_peer_ref(&pool, ANSWERER).await.unwrap();
        assert_eq!(
            row.and_then(|row| row.endpoint_id),
            Some(harness.service.endpoint_id().to_string()),
            "listed {listed}: its key is bound"
        );
        assert!(
            !peer_refs::is_pending_pairing(&pool).await.unwrap(),
            "listed {listed}: the bind closed the window"
        );
        assert_eq!(paired_with(&events), [ANSWERER], "listed {listed}");
        materializer.shutdown();
    }
}

/// The word is on the first frame of the reply and on no later one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_the_first_frame_of_a_reply_says_how_the_caller_was_admitted() {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZPARSPACEXXXXXXXXXXXXXX");
    let other_space =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZPARSPACEYYYYYYYYYYYYYY");
    let (pool, _dir, materializer) = answerer_holding_a_block(&space).await;
    let state = Arc::clone(materializer.loro_state());
    make_local_edit_602(
        &pool,
        &materializer,
        &state,
        ANSWERER,
        &other_space,
        OTHER_BLOCK,
        "a second space, so the reply is two frames",
        1_736_942_400_200,
    )
    .await;
    let harness = ServiceHarness::new().await;
    bind_client_as(&pool, DIALER, &harness).await;
    let answering = spawn_responder(
        &harness,
        pool.clone(),
        ANSWERER,
        materializer.clone(),
        Arc::new(SyncScheduler::new()),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(&mut client.send, &head_exchange(vec![], None))
        .await
        .unwrap();
    let (first, said) = recv_first_reply(&mut client.recv).await.unwrap();
    let (second, said_again) = recv_first_reply(&mut client.recv).await.unwrap();

    assert!(matches!(first, SyncMessage::LoroSync { .. }));
    assert_eq!(said, Some(false), "admitted on the key the answerer holds");
    assert!(matches!(second, SyncMessage::LoroSync { .. }));
    assert_eq!(said_again, None);

    client.conn.close(0u32.into(), b"test done");
    let _ = tokio::time::timeout(std::time::Duration::from_secs(15), answering)
        .await
        .expect("the answerer resolves once the peer closes");
    materializer.shutdown();
}
