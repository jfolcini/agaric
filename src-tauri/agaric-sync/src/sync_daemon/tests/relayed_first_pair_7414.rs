//! A first pair between two devices that share no network carrying traffic
//! between them — a laptop on a work network and a phone on mobile data, or a guest
//! Wi-Fi that isolates its clients — through the internet fallback's relay.

use super::*;
use crate::pairing::{
    ScannedPeerCandidate, confirm_pairing, pairing_qr_payload, start_pairing_armed,
};
use crate::sync_scheduler::LocalEndpointAdvert;
use std::time::Duration;

const HOST: &str = "HOST7414";
const JOINER: &str = "JOINER7414";
/// TEST-NET-1 (RFC 5737): an address on no network, so no direct path exists.
const UNREACHABLE_LAN_ADDR: &str = "192.0.2.1:4242";

/// The joiner scans the host's QR, whose only address it cannot reach, and dials
/// from the same change round that dials any scanned host. The relay both ends
/// bind with is the only path; the pair still runs the passphrase proof, and
/// each side ends up holding the other's key.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_scanned_host_with_no_reachable_address_pairs_through_the_relay_7414() {
    let (relays, relay_url, _relay_server) = iroh::test_utils::run_relay_server()
        .await
        .expect("the local relay starts");
    let relay = relays.get(&relay_url).expect("the relay's own entry");
    let host = ServiceHarness::with_relay((*relay).clone()).await;
    let joiner = ServiceHarness::with_relay((*relay).clone()).await;
    // A relay forwards only to an endpoint connected to it.
    for side in [&host, &joiner] {
        tokio::time::timeout(Duration::from_secs(10), side.service.endpoint().online())
            .await
            .expect("both endpoints reach the local relay");
    }

    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_sched = Arc::new(SyncScheduler::new());
    let advert = LocalEndpointAdvert {
        device_id: HOST.to_owned(),
        endpoint_id: host.service.endpoint_id().to_string(),
        addrs: vec![UNREACHABLE_LAN_ADDR.parse().unwrap()],
    };
    host_sched.publish_local_endpoint(advert.clone());
    let passphrase =
        start_pairing_armed(&host_pool, &std::sync::Mutex::new(None), &host_sched, HOST)
            .await
            .expect("the host arms its pairing window")
            .passphrase;
    let host_task = spawn_responder(
        &host,
        host_pool.clone(),
        HOST,
        host_mat.clone(),
        host_sched,
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    // What the camera reads: the QR's own payload, as `PairingDialog` hands it back.
    let scanned: ScannedPeerCandidate =
        serde_json::from_str(&pairing_qr_payload(&passphrase, Some(&advert)))
            .expect("the v2 QR payload carries a scanned candidate");
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    let joiner_sched = Arc::new(SyncScheduler::new());
    confirm_pairing(
        &joiner_pool,
        &std::sync::Mutex::new(None),
        &joiner_sched,
        passphrase,
        Some(scanned),
    )
    .await
    .expect("the joiner arms its window with the host's code and QR");

    let round = peers_for_change_round(
        &[],
        &DiscoveredPeers::new(),
        true,
        joiner_sched.scanned_peer().as_ref(),
        true,
    );
    let [peer] = round.as_slice() else {
        panic!("the joiner's round must be exactly the scanned host, got {round:?}");
    };
    let joiner_apply: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(joiner_mat.clone());
    let joiner_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let joiner_cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: &joiner_pool,
        device_id: JOINER,
        materializer: &joiner_apply,
        scheduler: &joiner_sched,
        event_sink: &joiner_sink,
        cancel: &joiner_cancel,
        endpoint: joiner.service.endpoint(),
        bind_prefix_len: None,
        relay_url: joiner.service.relay_url(),
    };
    tokio::time::timeout(
        Duration::from_secs(30),
        try_sync_with_peer(&ctx, peer, &[], None),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(Duration::from_secs(5), host_task)
        .await
        .expect("the joiner's dial never reached the host")
        .expect("the host's responder task panicked")
        .expect("the host's responder session succeeds");

    let host_row = peer_refs::get_peer_ref(&host_pool, JOINER)
        .await
        .unwrap()
        .expect("the host paired the joiner");
    assert_eq!(
        host_row.endpoint_id,
        Some(joiner.service.endpoint_id().to_string())
    );
    let joiner_row = peer_refs::get_peer_ref(&joiner_pool, HOST)
        .await
        .unwrap()
        .expect("the joiner paired the host");
    assert_eq!(
        joiner_row.endpoint_id,
        Some(host.service.endpoint_id().to_string())
    );

    host_mat.shutdown();
    joiner_mat.shutdown();
}
