use crate::prelude::*;
use agaric_store::peer_refs;
use agaric_sync::sync_scheduler::SyncScheduler;
use std::sync::atomic::{AtomicBool, Ordering};

// ======================================================================
// Sync — list_peer_refs
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_list_peer_refs_returns_empty_vec_initially() {
    let (pool, _dir) = test_pool().await;

    let peers = list_peer_refs_inner(&pool).await.unwrap();
    assert!(
        peers.is_empty(),
        "list_peer_refs must return empty vec on fresh DB"
    );
}

// ======================================================================
// Sync — peer_refs::get_peer_ref
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_get_peer_ref_returns_none_for_nonexistent() {
    let (pool, _dir) = test_pool().await;

    let result = peer_refs::get_peer_ref(&pool, "nonexistent-peer")
        .await
        .unwrap();
    assert!(
        result.is_none(),
        "get_peer_ref must return None for nonexistent peer"
    );
}

// ======================================================================
// Sync — delete_peer_ref
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_delete_peer_ref_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;

    let result = delete_peer_ref_inner(&pool, "ghost-peer".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "delete_peer_ref on nonexistent peer must return NotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_delete_peer_ref_removes_existing_peer() {
    let (pool, _dir) = test_pool().await;

    // Insert a peer directly
    peer_refs::upsert_peer_ref(&pool, "peer-to-delete")
        .await
        .unwrap();

    // Verify it exists
    let before = peer_refs::get_peer_ref(&pool, "peer-to-delete")
        .await
        .unwrap();
    assert!(before.is_some(), "peer must exist before delete");

    // Delete it
    delete_peer_ref_inner(&pool, "peer-to-delete".into())
        .await
        .unwrap();

    // Verify it's gone
    let after = peer_refs::get_peer_ref(&pool, "peer-to-delete")
        .await
        .unwrap();
    assert!(after.is_none(), "peer must be gone after delete");
}

// ======================================================================
// Sync — get_local_sync_address
// ======================================================================

fn scheduler_bound_at(address: &str) -> SyncScheduler {
    let scheduler = SyncScheduler::new();
    publish_endpoint(&scheduler, address);
    scheduler
}

fn publish_endpoint(scheduler: &SyncScheduler, address: &str) {
    scheduler.publish_local_endpoint(agaric_sync::sync_scheduler::LocalEndpointAdvert {
        device_id: "DEV6526".into(),
        endpoint_id: "unused".into(),
        addrs: vec![address.parse().unwrap()],
    });
}

#[test]
fn the_local_sync_address_is_the_bound_socket_6526() {
    assert_eq!(
        get_local_sync_address_inner(&scheduler_bound_at("192.168.1.20:41234")),
        Some(LocalSyncAddress {
            address: "192.168.1.20:41234".into(),
            loopback: false,
        })
    );
}

#[test]
fn a_loopback_bind_says_no_device_can_reach_it_6526() {
    assert_eq!(
        get_local_sync_address_inner(&scheduler_bound_at("127.0.0.1:41234")),
        Some(LocalSyncAddress {
            address: "127.0.0.1:41234".into(),
            loopback: true,
        })
    );
}

#[test]
fn a_daemon_that_bound_nothing_has_no_local_sync_address_6526() {
    assert_eq!(get_local_sync_address_inner(&SyncScheduler::new()), None);
}

// ======================================================================
// Sync — get_device_id
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_get_device_id_returns_non_empty_string() {
    let device_id = agaric_sync::device::DeviceId::new("test-device-uuid-1234".to_string());

    let result = get_device_id_inner(&device_id);
    assert!(
        !result.is_empty(),
        "get_device_id must return a non-empty string"
    );
    assert_eq!(
        result, "test-device-uuid-1234",
        "get_device_id must return the exact device ID"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_list_peer_refs_returns_inserted_peers() {
    let (pool, _dir) = test_pool().await;

    // Insert some peers
    peer_refs::upsert_peer_ref(&pool, "peer-A").await.unwrap();
    peer_refs::upsert_peer_ref(&pool, "peer-B").await.unwrap();

    let peers = list_peer_refs_inner(&pool).await.unwrap();
    assert_eq!(peers.len(), 2, "must return all 2 inserted peers");

    let ids: Vec<&str> = peers.iter().map(|p| p.peer_id.as_str()).collect();
    assert!(ids.contains(&"peer-A"), "must contain peer-A");
    assert!(ids.contains(&"peer-B"), "must contain peer-B");
}

// ======================================================================
// Sync — start_pairing
// ======================================================================

#[test]
fn sync_start_pairing_returns_passphrase_and_qr() {
    let pairing_state = Mutex::new(None);
    let result = start_pairing_inner(&pairing_state, "device-A");
    assert!(result.is_ok(), "start_pairing must succeed");

    let info = result.unwrap();
    // Passphrase should be 4 words
    let words: Vec<&str> = info.passphrase.split(' ').collect();
    assert_eq!(words.len(), 4, "passphrase must contain 4 words");

    // QR SVG should contain <svg
    assert!(
        info.qr_svg.contains("<svg"),
        "qr_svg must contain an SVG tag"
    );

    // PairingInfo carries the passphrase and the rendered QR, never an
    // address of its own — where this device is reachable rides inside the QR
    // payload. Asserted structurally by the test below.

    // Session should be stored in state
    let session = pairing_state.lock().unwrap();
    assert!(session.is_some(), "pairing session must be stored in state");
}

/// `start_pairing_inner` has nothing to advertise, so its QR is the
/// passphrase-only v1 payload.
///
/// This is the *orchestration-side* pin: the unit-level shape assertions live
/// in `pairing.rs`. It is not redundant with them, because it is the only
/// place that ties the SVG a command actually returns to a payload — the two
/// are compared as rendered bytes, so a command that stopped encoding what it
/// claims to encode fails here even though `pairing_qr_payload` is fine.
///
/// `start_pairing_inner` is the variant that does NOT arm the pairing
/// window. Arming is what wakes a dormant daemon into binding an endpoint, so
/// this variant has no address to resolve and passes `None` by construction.
/// The command the frontend actually calls is `start_pairing_armed_inner`,
/// whose addressed and degraded paths are covered in `pairing.rs`.
#[test]
fn start_pairing_inner_qr_is_the_passphrase_only_payload_4037() {
    let pairing_state = Mutex::new(None);
    let info =
        start_pairing_inner(&pairing_state, "device-A").expect("start_pairing_inner must succeed");

    let payload = agaric_sync::pairing::pairing_qr_payload(&info.passphrase, None);
    // `assert!`, not `assert_eq!`: a rendered QR is tens of kilobytes of path
    // data and printing two of them on failure helps nobody.
    assert!(
        info.qr_svg
            == agaric_sync::pairing::generate_qr_svg(&payload).expect("the payload renders"),
        "the returned SVG must be the render of the payload asserted below, or the \
         rest of this test says nothing about what the command emitted"
    );

    let parsed: serde_json::Value =
        serde_json::from_str(&payload).expect("QR payload must be valid JSON");
    let object = parsed
        .as_object()
        .expect("QR payload must be a JSON object");

    assert_eq!(
        object.len(),
        2,
        "the passphrase-only payload must contain exactly two keys (v, passphrase), \
         got: {:?}",
        object.keys().collect::<Vec<_>>()
    );
    assert_eq!(
        object.get("v").and_then(serde_json::Value::as_u64),
        Some(u64::from(
            agaric_sync::pairing::PAIRING_QR_VERSION_PASSPHRASE_ONLY
        )),
        "a payload with no endpoint declares v1, not the current version"
    );
    assert_eq!(
        object.get("passphrase").and_then(|v| v.as_str()),
        Some(info.passphrase.as_str()),
        "'passphrase' field must round-trip"
    );
    for absent in ["endpoint_id", "addrs", "host", "port"] {
        assert!(
            !object.contains_key(absent),
            "a device with no bound endpoint must not advertise '{absent}'"
        );
    }
}

#[test]
fn sync_start_pairing_replaces_existing_session() {
    let pairing_state = Mutex::new(None);

    let info1 = start_pairing_inner(&pairing_state, "device-A").unwrap();
    let info2 = start_pairing_inner(&pairing_state, "device-A").unwrap();

    // Each call generates a new passphrase (astronomically unlikely to collide)
    // Just verify both succeed
    assert!(
        !info1.passphrase.is_empty(),
        "first passphrase should not be empty"
    );
    assert!(
        !info2.passphrase.is_empty(),
        "second passphrase should not be empty"
    );
}

// ======================================================================
// Sync — confirm_pairing
// ======================================================================
//
// Pairing is asymmetric. The HOST calls `start_pairing_armed_inner`,
// which mints a passphrase and arms this device's pending-pairing marker with
// its proof. The JOINER types that same passphrase into
// `confirm_pairing_inner`, which arms the joiner's marker with the proof of
// what was TYPED. Both devices then hold a marker for the SAME passphrase —
// exactly the precondition the wire-side #855 gate enforces:
// `sync_daemon::server` admits an unpaired peer during the pairing window only
// if the `pairing_proof` it offers constant-time-matches the responder's own
// marker, and `session_state_machine::start` sources that offered proof from
// the initiator's own marker.
//
// Every test below therefore models TWO devices — two `pairing_state` slots and
// two pools. Feeding a session's own passphrase back into
// `confirm_pairing_inner` on the same slot (what these tests used to do) is not
// a pairing; it is a device confirming itself, and it stays green no matter how
// broken the real two-device flow is. That is precisely why #3463 shipped.

/// Passphrase + proof of a device acting as pairing HOST.
///
/// Uses `start_pairing_armed_inner` (what the `start_pairing` command calls),
/// so the host's own marker is armed — without it the joiner's first connection
/// is rejected as "peer not paired".
async fn host_offers_pairing(
    pool: &SqlitePool,
    pairing_state: &Mutex<Option<agaric_sync::pairing::PairingSession>>,
    scheduler: &SyncScheduler,
    device_id: &str,
) -> String {
    // With no daemon to publish an endpoint, the QR would wait for one.
    publish_endpoint(scheduler, "192.168.1.20:41234");
    start_pairing_armed_inner(pool, pairing_state, scheduler, device_id)
        .await
        .expect("host start_pairing must succeed")
        .passphrase
}

// ----------------------------------------------------------------------
// #3463 falsification pair
// ----------------------------------------------------------------------
//
// (a) below MUST fail on a tree where `confirm_pairing_inner` still compares
//     the typed passphrase against the local slot: device B's slot holds
//     B's own random passphrase, so confirming with A's returns
//     `pairing.passphrase.mismatch` and B never arms its marker.
// (b) is its opposite and MUST stay green either way for (a) to mean anything —
//     it pins that the proofs are derived from the passphrase rather than
//     being some constant both devices trivially agree on.

/// (a) #3463: two devices, each with its own pairing state and its own DB, must
/// converge on the SAME pending-pairing proof when B confirms with A's
/// passphrase — including the realistic case where B's pairing dialog already
/// minted a competing passphrase of its own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_pairing_two_devices_converge_on_same_proof_3463() {
    // Device A — the host.
    let (pool_a, _dir_a) = test_pool().await;
    let state_a = Mutex::new(None);
    let sched_a = SyncScheduler::new();
    let passphrase_a = host_offers_pairing(&pool_a, &state_a, &sched_a, "device-A").await;

    // Device B — the joiner. Its dialog unconditionally starts a session too,
    // so B holds a *different* passphrase. This is the real-world state and the
    // exact reason the old local comparison could never succeed.
    let (pool_b, _dir_b) = test_pool().await;
    let state_b = Mutex::new(None);
    let sched_b = SyncScheduler::new();
    let passphrase_b = host_offers_pairing(&pool_b, &state_b, &sched_b, "device-B").await;
    assert_ne!(
        passphrase_a, passphrase_b,
        "precondition: the two devices must hold independently-random passphrases"
    );

    // B's user types the passphrase shown on A.
    confirm_pairing_inner(&pool_b, &state_b, &sched_b, passphrase_a.clone(), None)
        .await
        .expect("#3463: the joiner must accept the HOST's passphrase");

    let proof_a = peer_refs::get_pending_pairing_proof(&pool_a)
        .await
        .unwrap()
        .expect("host must hold a pending-pairing marker after start_pairing");
    let proof_b = peer_refs::get_pending_pairing_proof(&pool_b)
        .await
        .unwrap()
        .expect("joiner must hold a pending-pairing marker after confirm");

    assert_eq!(
        proof_a, proof_b,
        "#3463: both devices must end up holding the SAME pairing proof — this is \
         the precondition of the wire-side #855 gate, and without it no first \
         connection can ever be admitted"
    );
    assert_eq!(
        proof_a,
        agaric_sync::pairing::pairing_proof(&passphrase_a),
        "the shared proof must be the proof of the HOST's passphrase"
    );

    // B is a joiner now, not a host: its competing offer is withdrawn.
    assert!(
        state_b.lock().unwrap().is_none(),
        "confirming makes this device a joiner; its own offer session must be cleared"
    );
    // Neither side writes a peer_ref at confirm time — TOFU does, on the
    // first proof-verified connection.
    assert!(
        peer_refs::list_peer_refs(&pool_b).await.unwrap().is_empty(),
        "confirm must not create a peer_ref row directly (#855)"
    );
}

/// (b) #3463, the opposite: a passphrase neither device ever generated must NOT
/// produce matching proofs. Confirm still succeeds locally — arming a marker is
/// a local act with no remote knowledge to validate against — but the marker it
/// arms disagrees with the host's, so the wire-side gate rejects the peer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_pairing_foreign_passphrase_yields_no_matching_proof_3463() {
    let (pool_a, _dir_a) = test_pool().await;
    let state_a = Mutex::new(None);
    let sched_a = SyncScheduler::new();
    let passphrase_a = host_offers_pairing(&pool_a, &state_a, &sched_a, "device-A").await;

    let (pool_b, _dir_b) = test_pool().await;
    let state_b = Mutex::new(None);
    let sched_b = SyncScheduler::new();
    let passphrase_b = host_offers_pairing(&pool_b, &state_b, &sched_b, "device-B").await;

    // A typo / a guess: four words that neither device minted.
    let typed = "correct horse battery staple";
    assert_ne!(typed, passphrase_a);
    assert_ne!(typed, passphrase_b);

    confirm_pairing_inner(&pool_b, &state_b, &sched_b, typed.into(), None)
        .await
        .expect("arming a local marker is a local act and cannot fail on content");

    let proof_a = peer_refs::get_pending_pairing_proof(&pool_a)
        .await
        .unwrap()
        .unwrap();
    let proof_b = peer_refs::get_pending_pairing_proof(&pool_b)
        .await
        .unwrap()
        .unwrap();
    assert_ne!(
        proof_a, proof_b,
        "a passphrase neither device generated must NOT produce matching proofs — \
         otherwise the #855 gate would admit anyone"
    );

    // And the degenerate self-confirm is equally useless. B confirming with its
    // OWN passphrase now *succeeds* locally — arming a marker is a local act and
    // #3463 removed the session precondition that used to make this error — but
    // succeeding locally buys nothing, because the resulting proof still
    // disagrees with the host's. Asserting it this way is stronger than asserting
    // a local error: it pins that the security boundary is the wire-side proof
    // comparison, not any local bookkeeping we could later relax again.
    confirm_pairing_inner(&pool_b, &state_b, &sched_b, passphrase_b.clone(), None)
        .await
        .expect("arming a local marker is a local act and cannot fail on content");

    let proof_b_self = peer_refs::get_pending_pairing_proof(&pool_b)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        proof_b_self,
        agaric_sync::pairing::pairing_proof(&passphrase_b),
        "the self-confirm armed B's own passphrase"
    );
    assert_ne!(
        proof_a, proof_b_self,
        "a device's own passphrase can never match the host's proof, so the #855 \
         gate rejects it on connection"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_confirm_pairing_sets_pending_marker_with_proof_and_clears_session() {
    // Two devices: the joiner types the HOST's passphrase.
    let (pool_host, _dir_host) = test_pool().await;
    let state_host = Mutex::new(None);
    let sched_host = SyncScheduler::new();
    let host_passphrase =
        host_offers_pairing(&pool_host, &state_host, &sched_host, "device-host").await;

    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);
    let scheduler = SyncScheduler::new();
    start_pairing_inner(&pairing_state, "device-local").unwrap();

    confirm_pairing_inner(
        &pool,
        &pairing_state,
        &scheduler,
        host_passphrase.clone(),
        None,
    )
    .await
    .unwrap();

    // Confirm no longer writes a peer_ref directly (the CN-spoof-prone
    // NULL-cert row is gone). It sets the pending-pairing marker carrying the
    // passphrase proof; the peer_ref is established by proof-verified TOFU on
    // the first connection.
    assert!(
        peer_refs::list_peer_refs(&pool).await.unwrap().is_empty(),
        "confirm must not create a peer_ref row directly (#855)"
    );
    assert_eq!(
        peer_refs::get_pending_pairing_proof(&pool)
            .await
            .unwrap()
            .as_deref(),
        Some(agaric_sync::pairing::pairing_proof(&host_passphrase).as_str()),
        "the pending marker stores the proof of the TYPED passphrase for the \
         responder gate (#855, #3463)"
    );

    // Pairing session should be cleared
    let session = pairing_state.lock().unwrap();
    assert!(
        session.is_none(),
        "pairing session must be cleared after confirm"
    );
}

/// #3463 (replaces the attempt-cap tests): a mistyped passphrase must be
/// correctable by simply typing it again.
///
/// `MAX_PASSPHRASE_ATTEMPTS` / `pairing.attempts_exhausted` bounded repeated
/// guesses against the *local* slot. With the local comparison gone there is no
/// local guess to count, so the cap was removed rather than left as unreachable
/// code that reads like a security control. What replaces it is (i) the marker's
/// `PAIRING_TIMEOUT` TTL, and (ii) the fact that a wrong passphrase simply
/// arms a proof the host will not accept. This test pins the user-visible
/// consequence: retrying is not rationed, and the last value typed wins.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_pairing_retry_after_typo_is_not_rationed_3463() {
    let (pool_host, _dir_host) = test_pool().await;
    let state_host = Mutex::new(None);
    let sched_host = SyncScheduler::new();
    let host_passphrase =
        host_offers_pairing(&pool_host, &state_host, &sched_host, "device-host").await;

    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);
    let scheduler = SyncScheduler::new();

    // Six typos — one more than the retired cap of 5 — each re-opening the
    // dialog (which is what re-arms the slot in production).
    for attempt in 0..6 {
        start_pairing_inner(&pairing_state, "device-local").unwrap();
        confirm_pairing_inner(
            &pool,
            &pairing_state,
            &scheduler,
            format!("wrong wrong wrong {attempt}"),
            None,
        )
        .await
        .unwrap_or_else(|e| panic!("typo {attempt} must not be rationed, got {e:?}"));
    }

    // Now the correct passphrase, well past the retired budget.
    start_pairing_inner(&pairing_state, "device-local").unwrap();
    confirm_pairing_inner(
        &pool,
        &pairing_state,
        &scheduler,
        host_passphrase.clone(),
        None,
    )
    .await
    .expect("the correct passphrase must succeed however many typos preceded it");

    assert_eq!(
        peer_refs::get_pending_pairing_proof(&pool)
            .await
            .unwrap()
            .as_deref(),
        Some(agaric_sync::pairing::pairing_proof(&host_passphrase).as_str()),
        "the last confirm wins: the marker must hold the correct proof"
    );
    assert!(
        peer_refs::get_peer_ref(&pool, "device-remote")
            .await
            .unwrap()
            .is_none(),
        "confirm must not persist a peer_ref directly (#855)"
    );
    assert!(
        pairing_state.lock().unwrap().is_none(),
        "slot must be cleared on success"
    );
}

/// A device that never generated a passphrase — a *pure joiner* — must be
/// able to confirm.
///
/// This inverts the previous `confirm_pairing_inner_errors_when_no_pairing_in_flight`,
/// and the inversion is the point. That test asserted a local pairing session was
/// required, which reads like a safety check but could only ever be satisfied by a
/// device in the wrong role: a correct joiner was handed a passphrase, it did not
/// mint one, so it has no session. Requiring one forced every joiner to first
/// become a competing host, which is the role confusion behind #3463.
///
/// With the UI now demanding an explicit host/joiner choice, this is the exact
/// shape of the joiner path, and it must work with an empty slot.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_pairing_pure_joiner_with_no_local_session_succeeds_3463() {
    let (pool, _dir) = test_pool().await;
    // Empty slot: this device chose the joiner role and never called
    // `start_pairing_inner`. It is not a degenerate state — it is the norm.
    let pairing_state = Mutex::new(None);
    let scheduler = SyncScheduler::new();

    let host_passphrase = "correct horse battery staple";

    confirm_pairing_inner(
        &pool,
        &pairing_state,
        &scheduler,
        host_passphrase.into(),
        None,
    )
    .await
    .expect("#3463: a joiner with no local session must be able to confirm");

    // The marker must carry the proof of the passphrase the user typed, which is
    // what lets this device and the host converge.
    let proof = peer_refs::get_pending_pairing_proof(&pool)
        .await
        .unwrap()
        .expect("joiner must arm a pending-pairing marker");
    assert_eq!(
        proof,
        agaric_sync::pairing::pairing_proof(host_passphrase),
        "the armed proof must be of the TYPED passphrase"
    );

    // Still no peer_ref — TOFU establishes it on the first authenticated
    // connection, not here.
    assert!(
        peer_refs::get_peer_ref(&pool, "device-remote")
            .await
            .unwrap()
            .is_none(),
        "confirm must not persist a peer_ref directly (#855)"
    );
}

// ======================================================================
// Sync — cancel_pairing
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_cancel_pairing_clears_session() {
    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);

    // Start pairing
    start_pairing_inner(&pairing_state, "device-A").unwrap();
    assert!(
        pairing_state.lock().unwrap().is_some(),
        "pairing session should exist after start"
    );

    // Cancel
    cancel_pairing_inner(&pool, &pairing_state, &SyncScheduler::new())
        .await
        .unwrap();
    assert!(
        pairing_state.lock().unwrap().is_none(),
        "pairing session must be cleared after cancel"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_cancel_pairing_noop_when_no_session() {
    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);

    // Cancel with no active session — should succeed
    let result = cancel_pairing_inner(&pool, &pairing_state, &SyncScheduler::new()).await;
    assert!(
        result.is_ok(),
        "cancel_pairing with no session must succeed"
    );
}

/// Happy path: cancelling a pairing wait must disarm the DB-side
/// pending-pairing marker, not just the in-memory session. Before the fix,
/// `cancel_pairing_inner` never touched the marker at all, so this assertion
/// on `is_pending_pairing`/`get_pending_pairing_proof` fails against the
/// pre-fix code (see the RED capture in the PR description).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_cancel_pairing_disarms_pending_pairing_row() {
    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);
    let scheduler = scheduler_bound_at("192.168.1.20:41234");

    let info = start_pairing_armed_inner(&pool, &pairing_state, &scheduler, "device-host")
        .await
        .unwrap();
    // Precondition, stated against the proof this attempt actually armed —
    // not just "something is pending". This is what makes the post-cancel
    // assertion below mean "the row THIS attempt armed is gone".
    assert_eq!(
        peer_refs::get_pending_pairing_proof(&pool)
            .await
            .unwrap()
            .as_deref(),
        Some(agaric_sync::pairing::pairing_proof(&info.passphrase).as_str()),
        "starting an armed pairing must set the pending-pairing marker to \
         this attempt's own proof"
    );

    cancel_pairing_inner(&pool, &pairing_state, &SyncScheduler::new())
        .await
        .unwrap();

    assert!(
        !peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "#3493: cancel must disarm the pending-pairing marker, not just the \
         in-memory session"
    );
    assert!(
        peer_refs::get_pending_pairing_proof(&pool)
            .await
            .unwrap()
            .is_none(),
        "#3493: a cancelled wait must not leave a proof a stale inbound \
         connection could still match — the wire-side admission check in \
         `sync_daemon::server` reads exactly this value"
    );
}

/// Error/ordering-trap path: the joiner's `confirm_pairing_inner`
/// already nulls the local `pairing_state` the moment it arms the marker
/// (the joiner has no local session by design — see #3463), so by the time
/// the user cancels while still waiting on the wire handshake, the local
/// session is already `None`. A cancel implementation that only clears the
/// marker when a local session is present would treat this as a no-op and
/// leave the row armed — exactly the race the fix must not reintroduce.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_cancel_pairing_disarms_row_after_joiner_confirm_already_cleared_session() {
    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);
    let scheduler = SyncScheduler::new();

    confirm_pairing_inner(
        &pool,
        &pairing_state,
        &scheduler,
        "correct horse battery staple".into(),
        None,
    )
    .await
    .unwrap();

    // Simulates the state a joiner is in while waiting for the wire
    // handshake: no local session, but the marker is live.
    assert!(
        pairing_state.lock().unwrap().is_none(),
        "confirm_pairing_inner must clear the local session immediately (#3463)"
    );
    assert!(
        peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "confirm_pairing_inner must arm the pending-pairing marker"
    );

    cancel_pairing_inner(&pool, &pairing_state, &SyncScheduler::new())
        .await
        .unwrap();

    assert!(
        !peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "#3493: cancel must disarm the marker even when the local session was \
         already None going in — a naive fix gated on the session would miss \
         this and leave the row armed for a concurrent inbound confirm"
    );
    assert!(
        peer_refs::get_pending_pairing_proof(&pool)
            .await
            .unwrap()
            .is_none(),
        "#3493: the pending row must no longer be usable to complete a pairing"
    );
}

/// A user-initiated pairing act clears the per-peer backoff, so the one
/// wake it fires cannot be swallowed by it.
///
/// # The interaction, and why `notify_change` alone is not enough
///
/// Both pairing commands end with a single `notify_change()`, and Branch B is
/// parked on exactly that `Notify`. It is *one* wake: if it lands inside an
/// accumulated backoff window, `may_retry` skips the peer and nothing retries
/// until the next scheduled round — the symptom (pairing appears to hang)
/// reached by a different route.
///
/// Backoff accumulates in that window for a reason that is not the peer's
/// fault. Every pre-confirm dial is doomed by construction: both dialogs arm on
/// open, so both devices dial and refuse each other before either user has
/// typed. #3505 stops those particular refusals being booked at all; this covers
/// the rest — a connect timeout while the other device was still booting, say —
/// and it is the fix #3547 actually asks for, because it makes the post-confirm
/// dial deterministic rather than probabilistic.
///
/// Asserted on `may_retry` rather than on `failure_count`, because `may_retry`
/// is the gate the daemon consults: a counter reset that left the wall-clock
/// deadline in place would satisfy the weaker assertion and change nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_pairing_commands_clear_the_backoff_that_would_swallow_their_wake_3547() {
    // The host half.
    let (pool, _dir) = test_pool().await;
    let pairing_state = Mutex::new(None);
    let scheduler = scheduler_bound_at("192.168.1.20:41234");
    scheduler.record_failure("peer-1");
    assert!(
        !scheduler.may_retry("peer-1"),
        "precondition: the peer must actually be in backoff, or this test asserts \
         nothing"
    );

    start_pairing_armed_inner(&pool, &pairing_state, &scheduler, "device-host")
        .await
        .unwrap();
    assert!(
        scheduler.may_retry("peer-1"),
        "#3547: arming a pairing window is new information — the dial it wakes must \
         not be gated by failures that predate it"
    );

    // The joiner half, and the one that matters most: this is the moment the two
    // markers finally agree, and the dial it wakes is the one the whole #3502 fix
    // exists to make.
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_state = Mutex::new(None);
    let joiner_scheduler = SyncScheduler::new();
    joiner_scheduler.record_failure("peer-1");
    assert!(!joiner_scheduler.may_retry("peer-1"), "precondition");

    confirm_pairing_inner(
        &joiner_pool,
        &joiner_state,
        &joiner_scheduler,
        "correct horse battery staple".into(),
        None,
    )
    .await
    .unwrap();
    assert!(
        joiner_scheduler.may_retry("peer-1"),
        "#3547: the post-confirm dial must not be gated by the pre-confirm \
         failures, which were about a proof the user had not entered yet"
    );
}

// ======================================================================
// Sync — start_sync (#278: backoff integration)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_returns_queued_info() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    let result = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-1".into(),
        true,
        Box::new(|sink| sink),
    )
    .await;
    assert!(result.is_ok(), "start_sync must succeed for a fresh peer");

    let info = result.unwrap();
    assert_eq!(
        info.state, "queued",
        "#6551: start_sync only wakes the daemon; no session has run yet"
    );
    assert_eq!(
        info.local_device_id, "device-local",
        "local device id should match"
    );
    assert_eq!(
        info.remote_device_id, "peer-1",
        "remote device id should match"
    );
    assert_eq!(info.ops_received, 0, "fresh sync should receive zero ops");
    assert_eq!(info.ops_sent, 0, "fresh sync should send zero ops");
    assert!(
        scheduler.take_channel("peer-1").is_some(),
        "the queued session streams to the caller's progress channel"
    );
}

/// The scheduled tick leaves a backoff alone and is told the peer is
/// waiting, which is not an error.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scheduled_start_sync_leaves_a_backoff_alone_and_reports_it_6523() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    scheduler.record_failure("peer-1");
    let rounds_asked = scheduler.change_count();

    let info = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-1".into(),
        false,
        Box::new(|sink| sink),
    )
    .await
    .expect("a peer in backoff is waiting, not failing");

    assert_eq!(info.state, "backoff");
    assert!(
        !scheduler.may_retry("peer-1"),
        "the tick must not clear the backoff"
    );
    assert_eq!(scheduler.failure_count("peer-1"), 1);
    assert_eq!(
        scheduler.change_count(),
        rounds_asked,
        "a tick refused for backoff asks the daemon for nothing"
    );
    assert!(
        scheduler.take_channel("peer-1").is_none(),
        "#7457: no session was queued, so no channel is left for the next one to take"
    );
}

/// A press clears the peer's backoff and asks for a round, so the
/// press reports that dial's result.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pressed_start_sync_clears_that_peers_backoff_and_dials_6523() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    scheduler.record_failure("peer-1");
    scheduler.record_failure("peer-2");
    let rounds_asked = scheduler.change_count();

    let info = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-1".into(),
        true,
        Box::new(|sink| sink),
    )
    .await
    .expect("a press dials a peer in backoff");

    assert_eq!(info.state, "queued");
    assert!(
        scheduler.may_retry("peer-1"),
        "the press clears the backoff"
    );
    assert_eq!(scheduler.failure_count("peer-1"), 0);
    assert!(
        !scheduler.may_retry("peer-2"),
        "only the pressed peer's backoff is cleared"
    );
    assert_eq!(scheduler.change_count(), rounds_asked + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_after_backoff_reset_succeeds() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    scheduler.record_failure("peer-1");
    scheduler.clear_peer_backoff("peer-1"); // reset backoff

    let result = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-1".into(),
        true,
        Box::new(|sink| sink),
    )
    .await;
    assert!(
        result.is_ok(),
        "start_sync must succeed after backoff is reset"
    );
}

// ======================================================================
// Sync — start_sync's busy probe
//
// The probe used to call `try_lock_peer(&peer_id)` — a *device* id — against a
// table #3511 had re-keyed on `EndpointId`, so it could never collide and
// "Sync already in progress for this peer" was unreachable. Nothing was red,
// because no test had ever reached that arm.
//
// These tests are that missing coverage. Reverting the fix — probing `&peer_id`
// again — reddens the first two:
//
//   * `..._reports_in_progress_...` — the collision arm, reached for real by
//                                pre-holding the daemon's own per-peer lock key.
//   * `..._probes_the_key_the_daemon_locks_under` — pins WHICH key, so a probe
//                                that collides under some other spelling (e.g.
//                                the device id) does not count as passing. Its
//                                tail also pins guard *release*: leaking the
//                                guard reddens it.
//   * `..._succeeds_when_a_different_peer_is_syncing` — the probe is per-peer,
//                                not a global sync mutex.
//   * `..._rejects_a_corrupt_endpoint_id` / `..._for_a_peer_with_no_bound_...`
//                              — the two non-probing exits: hard error vs skip.
//
// What these tests deliberately do NOT claim to catch: inlining the key
// derivation instead of calling `peer_lock_key_from_stored`. `peer_lock_key` is
// `to_string()` today, so the stored column and the derived key are the same
// bytes, and *no* black-box test can separate them — that is the whole reason
// #3550 went unnoticed. The guarantee that the probe and the daemon agree is
// structural (one function decides the spelling) and is enforced by review, not
// by these assertions. `bind_peer_and_lock_key` routes through the production
// helper so that the tests stay correct if that spelling ever changes; that is a
// different property from detecting a duplicate derivation.
// ======================================================================

/// Bind a freshly-generated iroh identity to `peer_id` and return the per-peer lock
/// key the daemon would take for it.
///
/// The key is derived with the production helper rather than by re-spelling the
/// endpoint id here: a test that computes the key its own way would pass against
/// a probe that computes it a third way, which is the exact failure mode #3550
/// is about.
async fn bind_peer_and_lock_key(pool: &sqlx::SqlitePool, peer_id: &str) -> String {
    let endpoint_id = agaric_sync::transport::SecretKey::generate()
        .public()
        .to_string();
    peer_refs::upsert_peer_ref(pool, peer_id).await.unwrap();
    peer_refs::bind_endpoint_id(pool, peer_id, &endpoint_id)
        .await
        .unwrap();
    agaric_sync::sync_daemon::peer_lock_key_from_stored(&endpoint_id).unwrap()
}

/// The session already running is the sync the caller asked for, so busy
/// is an answer, not an error, and it leaves no channel behind for the next,
/// unrelated session to stream into.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_reports_in_progress_while_the_daemon_holds_the_peer_lock() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    let lock_key = bind_peer_and_lock_key(&pool, "peer-1").await;

    // Stand in for a daemon mid-session: hold the per-peer lock under exactly the key
    // `try_sync_with_peer` / `handle_incoming_sync` take it under.
    let _daemon_session = scheduler
        .try_lock_peer(&lock_key)
        .expect("the daemon's per-peer lock must be free before the test takes it");
    let rounds_asked = scheduler.change_count();

    let info = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-1".into(),
        true,
        Box::new(|sink| sink),
    )
    .await
    .expect("a peer already syncing is not a failure");

    assert_eq!(info.state, "in_progress");
    assert!(
        scheduler.take_channel("peer-1").is_none(),
        "no session was queued, so no channel is left for the next one to take"
    );
    assert_eq!(
        scheduler.change_count(),
        rounds_asked,
        "the running session is the sync; no other round is asked for"
    );
}

/// A press on Sync asks the peer again for the files whose copy was refused,
/// which it may have repaired since; a scheduled sync does not (#7765).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_press_on_sync_forgets_the_peers_refused_files() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    let lock_key = bind_peer_and_lock_key(&pool, "peer-1").await;
    let refused = scheduler.refused_offers(&lock_key);

    for (user_initiated, kept) in [(false, true), (true, false)] {
        start_sync_inner(
            &pool,
            &scheduler,
            "device-local",
            "peer-1".into(),
            user_initiated,
            Box::new(|sink| sink),
        )
        .await
        .unwrap();
        assert_eq!(
            std::sync::Arc::ptr_eq(&refused, &scheduler.refused_offers(&lock_key)),
            kept,
            "user_initiated: {user_initiated}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_probes_the_key_the_daemon_locks_under() {
    // The collision above must come from the *endpoint-id* key and nothing else.
    // Holding the lock under the peer's device id instead — which is what the
    // pre-#3550 probe used — must NOT be observed, because that is not a key the
    // daemon ever locks under.
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    let lock_key = bind_peer_and_lock_key(&pool, "peer-1").await;
    assert_ne!(
        lock_key, "peer-1",
        "fixture is meaningless unless the two keys differ"
    );

    let _device_keyed = scheduler
        .try_lock_peer("peer-1")
        .expect("device-id-keyed lock must be free");

    let result = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-1".into(),
        true,
        Box::new(|sink| sink),
    )
    .await;
    assert!(
        result.is_ok(),
        "a lock held under the device id is not the daemon's lock; \
         start_sync must not report busy, got: {:?}",
        result.err()
    );

    // And the endpoint-keyed lock is genuinely free afterwards: the probe took
    // it and dropped it, so it does not leak an acquisition into the daemon.
    assert!(
        scheduler.try_lock_peer(&lock_key).is_some(),
        "the probe must release the per-peer lock before returning"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_succeeds_when_a_different_peer_is_syncing() {
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    let busy_key = bind_peer_and_lock_key(&pool, "peer-busy").await;
    let _idle_key = bind_peer_and_lock_key(&pool, "peer-idle").await;

    let _daemon_session = scheduler.try_lock_peer(&busy_key).unwrap();

    let result = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "peer-idle".into(),
        true,
        Box::new(|sink| sink),
    )
    .await;
    assert!(
        result.is_ok(),
        "the busy probe is per-peer, not a global sync mutex; got: {:?}",
        result.err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_succeeds_for_a_peer_with_no_bound_endpoint_id() {
    // A peer paired before the iroh cutover has `endpoint_id = None`. The probe
    // is skipped rather than substituting some other key, and `start_sync` must
    // still succeed — an unbound peer stays triggerable, which is how it reaches
    // the TOFU path that binds its key in the first place.
    //
    // This pins the skip, NOT a claim that such a peer is idle: see
    // `start_sync_inner`'s comment — a peer with a NULL `endpoint_id` that is
    // announcing on mDNS can be mid-session under the announced key, which this
    // probe cannot see. The gap is accepted and self-closing, not absent.
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    peer_refs::upsert_peer_ref(&pool, "legacy-peer")
        .await
        .unwrap();

    let result = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "legacy-peer".into(),
        true,
        Box::new(|sink| sink),
    )
    .await;
    assert!(
        result.is_ok(),
        "an unbound peer must still be triggerable, got: {:?}",
        result.err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_start_sync_rejects_a_corrupt_stored_endpoint_id() {
    // The `?` on `peer_lock_key_from_stored` is a NEW failure mode —
    // before the fix, `start_sync_inner` never read `peer_refs` and so could not
    // fail on its contents. This pins where that lands.
    //
    // The row is planted with raw SQL, and that is now the *only* way it can arise:
    // #3561 taught `bind_endpoint_id` to parse, so the API no longer admits
    // `deadbeef…`. What it does not stop is a row written around the API or one
    // written before that landed — migration 0107's column CHECK still accepts this
    // value, because a SQLite CHECK has no curve arithmetic and can only restate the
    // hex shape. So the storage layer can still *hold* a value that makes the probe
    // fail, which is why this exit has to keep existing; the `execute` succeeding
    // below is half the assertion.
    let (pool, _dir) = test_pool().await;
    let scheduler = SyncScheduler::new();
    let corrupt = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";

    peer_refs::upsert_peer_ref(&pool, "corrupt-peer")
        .await
        .unwrap();
    sqlx::query("UPDATE peer_refs SET endpoint_id = ? WHERE peer_id = ?")
        .bind(corrupt)
        .bind("corrupt-peer")
        .execute(&pool)
        .await
        .expect("the column CHECK admits this value — that is the point");

    let err = start_sync_inner(
        &pool,
        &scheduler,
        "device-local",
        "corrupt-peer".into(),
        true,
        Box::new(|sink| sink),
    )
    .await
    .expect_err("an unparseable stored endpoint id must not be silently skipped");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "a corrupt row must surface as a Validation error, not a lock result or a \
         success; got: {err:?}"
    );

    // And it must not have taken a lock on its way out.
    assert!(
        scheduler.try_lock_peer(corrupt).is_some(),
        "the failing path must not leave a peer lock held"
    );
}

// ======================================================================
// Sync — cancel_sync
// ======================================================================

#[test]
fn sync_cancel_sync_sets_flag_while_session_active() {
    let flag = AtomicBool::new(false);
    let scheduler = SyncScheduler::new();
    // The cancel only latches while a session is live.
    let _activity = scheduler.begin_session_activity();
    let result = cancel_sync_inner(&flag, &scheduler);
    assert!(result.is_ok(), "cancel_sync must succeed");
    assert!(
        flag.load(Ordering::Acquire),
        "cancel flag must be set after cancel_sync while a session is active"
    );
}

/// With NO live session there is nothing to cancel — and, crucially,
/// nothing that would ever reset the flag. `cancel_sync` must be a no-op so
/// the flag cannot latch and instantly fail every future inbound session.
#[test]
fn sync_cancel_sync_is_noop_without_active_session() {
    let flag = AtomicBool::new(false);
    let scheduler = SyncScheduler::new();
    let result = cancel_sync_inner(&flag, &scheduler);
    assert!(
        result.is_ok(),
        "cancel_sync must still succeed (idempotent no-op)"
    );
    assert!(
        !flag.load(Ordering::Acquire),
        "#2537: cancel with no active session must NOT latch the shared flag"
    );
}

// ======================================================================
// set_peer_address — manual peer address management
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_peer_address_stores_address() {
    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "peer-1").await.unwrap();

    set_peer_address_inner(&pool, "peer-1".into(), "192.168.1.100:9090".into())
        .await
        .unwrap();

    let peer = peer_refs::get_peer_ref(&pool, "peer-1")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        peer.last_address.as_deref(),
        Some("192.168.1.100:9090"),
        "peer address should be updated"
    );
}

/// A hostname is refused and the address kept: discovery dials only an IP
/// address and port, so a stored name would never be used.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_peer_address_refuses_a_hostname() {
    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "peer-1").await.unwrap();
    set_peer_address_inner(&pool, "peer-1".into(), "192.168.1.100:9090".into())
        .await
        .unwrap();

    let result = set_peer_address_inner(&pool, "peer-1".into(), "laptop.local:9090".into()).await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "got {result:?}"
    );
    let peer = peer_refs::get_peer_ref(&pool, "peer-1")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(peer.last_address.as_deref(), Some("192.168.1.100:9090"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_peer_address_rejects_invalid_address() {
    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "peer-1").await.unwrap();

    let result = set_peer_address_inner(&pool, "peer-1".into(), "not-an-address".into()).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid address should return Validation error"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_peer_address_rejects_unknown_peer() {
    let (pool, _dir) = test_pool().await;

    let result =
        set_peer_address_inner(&pool, "nonexistent".into(), "192.168.1.1:9090".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "unknown peer should return NotFound error"
    );
}

// ======================================================================
// Sync — list_quarantined_sync_slots
// ======================================================================

use agaric_sync::sync_protocol::loro_sync_quarantine::{
    QUARANTINE_AFTER_BOOTS, SlotDisposition, note_unresolved_slot,
};

/// Admit one inbox slot and spend its whole boot budget through the boot walk's
/// own accounting, so it lands in `loro_sync_quarantine` the production way.
async fn quarantine_slot(pool: &SqlitePool, space_id: &str, bytes: &[u8], created_at: i64) -> i64 {
    let inbox_id: i64 = sqlx::query_scalar(
        "INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, ?) RETURNING id",
    )
    .bind(space_id)
    .bind(bytes)
    .bind(created_at)
    .fetch_one(pool)
    .await
    .expect("seed inbox slot");
    let mut last = SlotDisposition::Gone;
    for _ in 0..QUARANTINE_AFTER_BOOTS {
        last = note_unresolved_slot(pool, inbox_id, &[], &format!("stuck in {space_id}"))
            .await
            .expect("note_unresolved_slot");
    }
    assert_eq!(
        last,
        SlotDisposition::Quarantined {
            unresolved_boots: QUARANTINE_AFTER_BOOTS
        },
        "precondition: the slot spent its budget and moved"
    );
    inbox_id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_quarantined_sync_slots_returns_newest_first_with_every_field() {
    let (pool, _dir) = test_pool().await;
    let before = agaric_store::db::now_ms();
    // `created_at` out of quarantine order, so neither insertion order nor a
    // `first_seen` sort passes for the real one.
    let first = quarantine_slot(&pool, "SPACE_A", &[1; 10], 3_000).await;
    let second = quarantine_slot(&pool, "SPACE_B", &[2; 20], 1_000).await;
    let third = quarantine_slot(&pool, "SPACE_C", &[3; 30], 2_000).await;
    let after = agaric_store::db::now_ms();

    let list = list_quarantined_sync_slots_inner(&pool, 100).await.unwrap();

    assert_eq!(list.total, 3, "total counts every quarantined row");
    let got: Vec<(i64, &str, i64, i64, &str, i64, &str)> = list
        .slots
        .iter()
        .map(|s| {
            (
                s.inbox_id,
                s.space_id.as_str(),
                s.byte_len,
                s.first_seen_at_ms,
                s.last_reason.as_str(),
                s.unresolved_boots,
                s.declared_end_vv.as_str(),
            )
        })
        .collect();
    assert_eq!(
        got,
        vec![
            (third, "SPACE_C", 30, 2_000, "stuck in SPACE_C", 5, "[]"),
            (second, "SPACE_B", 20, 1_000, "stuck in SPACE_B", 5, "[]"),
            (first, "SPACE_A", 10, 3_000, "stuck in SPACE_A", 5, "[]"),
        ],
        "newest quarantine first, each row carrying its own provenance"
    );
    for slot in &list.slots {
        assert!(
            (before..=after).contains(&slot.quarantined_at_ms),
            "quarantined_at_ms {} is stamped at the move, within [{before}, {after}]",
            slot.quarantined_at_ms
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_quarantined_sync_slots_caps_the_rows_but_not_the_total() {
    let (pool, _dir) = test_pool().await;
    quarantine_slot(&pool, "SPACE_A", &[1; 4], 1_000).await;
    let second = quarantine_slot(&pool, "SPACE_B", &[2; 4], 2_000).await;
    let third = quarantine_slot(&pool, "SPACE_C", &[3; 4], 3_000).await;

    let list = list_quarantined_sync_slots_inner(&pool, 2).await.unwrap();

    let inbox_ids: Vec<i64> = list.slots.iter().map(|s| s.inbox_id).collect();
    assert_eq!(
        inbox_ids,
        vec![third, second],
        "limit 2 returns the two newest rows"
    );
    assert_eq!(list.total, 3, "total still counts the row past the limit");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_quarantined_sync_slots_rejects_an_out_of_range_limit() {
    let (pool, _dir) = test_pool().await;
    for limit in [0, 101] {
        let result = list_quarantined_sync_slots_inner(&pool, limit).await;
        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "limit {limit} must be rejected as Validation, not clamped; got {result:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_quarantined_sync_slots_is_empty_on_a_fresh_db() {
    let (pool, _dir) = test_pool().await;
    let list = list_quarantined_sync_slots_inner(&pool, 100).await.unwrap();
    assert_eq!(
        list,
        QuarantinedSlotList {
            slots: vec![],
            total: 0
        },
        "nothing quarantined lists nothing and counts zero"
    );
}

// ======================================================================
// Sync — readmit_quarantined_sync_slot
// ======================================================================

async fn inbox_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
        .fetch_one(pool)
        .await
        .expect("count inbox rows")
}

async fn quarantine_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_quarantine")
        .fetch_one(pool)
        .await
        .expect("count quarantine rows")
}

/// The id of the one row `loro_sync_quarantine` holds.
async fn only_quarantined_id(pool: &SqlitePool) -> i64 {
    let list = list_quarantined_sync_slots_inner(pool, 100).await.unwrap();
    assert_eq!(list.total, 1, "precondition: exactly one quarantined row");
    list.slots[0].id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn readmit_quarantined_sync_slot_moves_the_row_back_with_one_boot_left() {
    let (pool, _dir) = test_pool().await;
    // Structured bytes, so a truncating or re-encoding move would show.
    let payload: Vec<u8> = (0u8..=255).rev().take(48).collect();
    quarantine_slot(&pool, "SPACE_A", &payload, 1_234).await;
    let id = only_quarantined_id(&pool).await;
    assert_eq!(
        inbox_count(&pool).await,
        0,
        "precondition: the inbox is empty"
    );

    readmit_quarantined_sync_slot_inner(&pool, id)
        .await
        .unwrap();

    assert_eq!(
        quarantine_count(&pool).await,
        0,
        "the row leaves the quarantine"
    );
    let rows: Vec<(String, Vec<u8>, i64, i64)> =
        sqlx::query_as("SELECT space_id, bytes, unresolved_boots, created_at FROM loro_sync_inbox")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![(
            "SPACE_A".to_string(),
            payload,
            QUARANTINE_AFTER_BOOTS - 1,
            1_234
        )],
        "one inbox row: the same space and bytes, one boot of budget left, and \
         first_seen_at_ms as its created_at"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn readmit_quarantined_sync_slot_unknown_id_is_not_found() {
    let (pool, _dir) = test_pool().await;
    quarantine_slot(&pool, "SPACE_A", &[7; 16], 1_000).await;
    let id = only_quarantined_id(&pool).await;

    let result = readmit_quarantined_sync_slot_inner(&pool, id + 1).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "an unknown id must be NotFound; got {result:?}"
    );
    assert_eq!(
        inbox_count(&pool).await,
        0,
        "nothing is inserted into the inbox"
    );
    assert_eq!(
        quarantine_count(&pool).await,
        1,
        "the quarantined row stays where it is"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retried_slot_that_still_fails_is_quarantined_again_after_one_boot() {
    let (pool, _dir) = test_pool().await;
    // Not a Loro blob: every boot replay fails to import it.
    let garbage = b"agaric #6057: not a loro blob".to_vec();
    quarantine_slot(&pool, "SPACE_A", &garbage, 1_500).await;
    let id = only_quarantined_id(&pool).await;
    readmit_quarantined_sync_slot_inner(&pool, id)
        .await
        .unwrap();

    let mat = Materializer::new(pool.clone());
    let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();
    let replayed = agaric_sync::recovery::replay_sync_inbox(&pool, &registry, DEV, &mat)
        .await
        .expect("one boot replay");
    mat.shutdown();

    assert_eq!(replayed, 0, "the garbage blob cannot apply");
    let list = list_quarantined_sync_slots_inner(&pool, 100).await.unwrap();
    assert_eq!(
        list.total, 1,
        "one failed boot puts the retried slot back in the list"
    );
    let slot = &list.slots[0];
    assert!(
        slot.last_reason.starts_with("replay failed"),
        "the boot records a fresh reason; got {:?}",
        slot.last_reason
    );
    assert_eq!(
        (slot.first_seen_at_ms, slot.byte_len, slot.unresolved_boots),
        (
            1_500,
            i64::try_from(garbage.len()).unwrap(),
            QUARANTINE_AFTER_BOOTS
        ),
        "first seen survives the round trip, with the same bytes and a spent budget"
    );
    assert_eq!(
        inbox_count(&pool).await,
        0,
        "the slot moved, it was not copied"
    );
}
