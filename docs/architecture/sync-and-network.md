<!-- markdownlint-disable MD060 -->
# Sync, Networking, Android

Local-WiFi peer-to-peer sync over QUIC (iroh) carrying Loro CRDT messages. No cloud and no accounts; an internet relay is an opt-in fallback, off by default (the *Endpoint* bullet under Transport).

Companion to [`docs/features/sync.md`](../features/sync.md) (user perspective) and [`crdt-and-recovery.md`](crdt-and-recovery.md) (the Loro engine itself + snapshot atomicity).

## Stack

| Layer | Choice |
| --- | --- |
| Discovery | mDNS via `iroh-mdns-address-lookup` / `swarm-discovery` (pure Rust, no Avahi/Bonjour daemon required), added to the bound endpoint as an iroh address lookup |
| Pairing | EFF-wordlist 4-word passphrase OR QR code (v2 payload also carries the host's `device_id` + `endpoint_id` + bound `ip:port`, which the joiner dials, #4037); the passphrase proof rides inside the first `HeadExchange` (#855) |
| Transport | iroh QUIC over **UDP**; peer identity is an ed25519 `EndpointId` authenticated by the TLS 1.3 handshake inside the QUIC handshake |
| Protocol | `SyncMessage` enum carrying one `LoroSyncMessage::{Snapshot, Update}` |
| Scheduler | per-peer exponential backoff with jitter, lifecycle-gated |

## Discovery

mDNS service type `_agaricv1._udp.local.` (`src-tauri/agaric-sync/src/mdns.rs`). Each device publishes its iroh `endpoint_id` as the instance name and its `device_id` as iroh `UserData`, with the bound socket as the address; peers browse and resolve. **No Avahi dependency** — `swarm-discovery` does everything in-process. The lookup is added to the bound endpoint (`mdns::attach`), not to the builder, so `lan_only`'s `clear_address_lookup()` and its guard tests are untouched.

Both fields are load-bearing and neither is trusted. `endpoint_id` (the ed25519 public key) is the only part you can dial — the record supplies the rest of an iroh `EndpointAddr`. `device_id` is the op-log attribution key and what `peer_refs` rows are stored under, so a discovering peer can match a hit against a known row before spending a dial. A record with no `device_id` is ignored rather than surfaced: it addresses a peer without naming it. Anyone on the LAN can forge the `device_id`; the pin is checked against the handshake-authenticated `EndpointId`, so a forged record costs a failed dial, not a session.

Every service-name change is **a silent wire break**: a device on either side does not see one on the other — the browse key differs, so no event fires and no error is raised. `_agaric._tcp` → `_agaric._udp` (#3488, a QUIC endpoint is UDP) and `_agaric` → `_agaricv1` (#3464, the swap from `mdns-sd`; the crate default `irohv1` is shared with every other iroh app) both did this. The ALPN already forbids a cross-release *session*, which is what makes the break harmless, but it happens after the dial and so cannot report this one.

Cached-address fallback: `peer_refs.last_address` (`IP:port`, cached by the daemon and editable per row in `PeerListItem.tsx`) for **already-paired** peers that mDNS has not surfaced — a fresh start against a peer that has not announced yet. It is **not** a cross-subnet or VPN route: `lan_only` calls `clear_ip_transports()` and binds one subnet with `set_is_default_route(false)`, so iroh's longest-prefix egress match leaves an off-subnet destination with no socket at all (`transport/endpoint.rs`). Over IP the reachable set is the same subnet either way; the fallback only removes the dependency on multicast within it. With the opt-in internet fallback on, the same resolved peer is also dialled through the pinned relay: `dial_addr` (`sync_daemon/session_supervisor.rs`) names `ctx.relay_url` in every dial, whichever source resolved the peer, so `run_resync_round` dials a paired peer mDNS does not see through the relay on each due tick (`dial_addr`'s two arms are pinned by `absent_paired_peer_is_dialled_through_the_relay_only_when_the_fallback_is_on`). Under iroh this fallback needs **both halves** — `resolve_peer_address` (`sync_daemon/discovery.rs`) only builds a dialable peer when the row has a cached address *and* a bound `endpoint_id`, because a dial names a key and addresses are only candidate paths to it. The one exception is the internet fallback: a relay dial needs the key alone, so with it on a bound row with no address resolves a peer with no addresses (#6764). A row with an address and no key resolves a peer nothing can dial, which is worse than resolving nothing: `try_sync_with_peer` then bails before it records a failure or emits an event, so the peer silently never syncs.

This fallback does not exist for a *first-ever* pair: `endpoint_id` is bound by TOFU (`bind_endpoint_id`) only after a successful first sync, a first sync requires a dial, and a dial requires an `endpoint_id`. Both TOFU sites bind only after the session settles — `server.rs` on the responder, `session_supervisor.rs` on the initiator — so the key a dial needs cannot come from the session that dial would open. Before a session exists, the mDNS TXT record is the only carrier of a peer's `endpoint_id` (`mdns.rs`); the QUIC handshake also names one, but only once you have already reached the peer. `lan_only` calls `clear_address_lookup()`, so iroh has no discovery of its own. The pairing dialog's manual mode (`entryMode: 'manual' | 'scan'` in `PairingDialog.tsx`) is passphrase entry vs. QR scan, not an address field. **The QR is the one carrier that does not depend on multicast**, and it carries what a dial needs: payload v2 adds the host's `endpoint_id` and its bound `ip:port` candidates alongside the passphrase (`pairing::pairing_qr_payload`). The host resolves them from `SyncScheduler::publish_local_endpoint`, which `daemon_loop` writes the moment the QUIC endpoint binds — after the pairing marker is armed, because arming is what wakes a dormant daemon into binding at all.

**The joiner dials them.** `handleQrScan` keeps the v2 fields alongside the passphrase and hands them to `confirm_pairing`, which validates them into the same `DiscoveredPeer` an mDNS announcement produces (`ScannedPeerCandidate::into_discovered`) and publishes it on `SyncScheduler::publish_scanned_peer`. `daemon_loop` Branch B folds that one candidate into the round `peers_for_change_round` composes, on the same `pairing_pending` terms as an mDNS-discovered unpaired peer, and everything below it — the dial, the TOFU pin, the #855 proof — is unchanged and cannot tell the two sources apart. So the QR is an alternative *discovery source*, not an alternative dial path, and mDNS is untouched: a stale candidate loses a dial that fails in under a millisecond (`a_dial_naming_only_an_endpoint_id_fails_fast_instead_of_hanging`) and the mDNS round proceeds.

This is why the v2 payload carries `device_id` as well as `endpoint_id`. `DiscoveredPeers` is keyed by device id, and `try_sync_with_peer` uses it as both the orchestrator's `expected_remote_id` and the `peer_refs.peer_id` the TOFU pin binds — and `bind_endpoint_id` refuses to re-point a key afterwards, so a synthesised id would be permanent and would lock the real one out. An mDNS-discovered peer supplies its id in the TXT record; a QR-dialled peer has no announcement to read one from, so the QR must carry it. It is normalised on arrival by `accept_stated_device_id`, the same rejecting (never truncating) gate the wire's `sender_device_id` takes, for the same reason: it is untrusted text that becomes a `peer_refs.peer_id`.

The daemon's `discovered` map itself is still written by exactly one thing — a real mDNS event (`daemon_loop` Branch A; `start_with_lifecycle_seeded` is `cfg(test-util)`-gated). The scanned candidate is deliberately kept *out* of it: an entry in that map means that the peer announced itself and its announcement has not expired, which `mdns_last_seen` reads to decide whether a dial timeout is a captured LAN (#4299). A QR candidate is evidence of no such thing, so it joins the round without joining the map, and its `seen_at` is the honest `None`.

**Android mDNS requires a WifiManager `MulticastLock`** — Android disables multicast by default to save battery. `sync_daemon/android_multicast.rs` holds the lock (JNI bridge) while the daemon runs and the app is not suspended: the app's `Suspended` / `Resumed` handler in `wiring.rs` releases and retakes it, because Android drops a backgrounded app's packets and a lock held then only costs battery (#6526). Without it, Android peers can broadcast but not receive mDNS replies; symptom is "phones don't find each other on the same network".

The required Android manifest permissions are `ACCESS_WIFI_STATE` + `CHANGE_WIFI_MULTICAST_STATE`.

## Pairing

5-minute timer. The session establishes:

1. EFF-wordlist 4-word passphrase displayed on Device A. The QR encodes that passphrase plus Device A's `device_id`, `endpoint_id` and bound `ip:port` candidates (payload `v: 2`). A device with no bound endpoint to advertise emits the `v: 1` passphrase-only payload instead and the TS parser reads `passphrase` without checking `v`, so the two versions interoperate in both directions.
2. Device B enters the passphrase (camera scan or manual). Each side computes a domain-separated blake3 *proof* of the passphrase (`pairing::pairing_proof`, #855) — there is no derived symmetric key; the passphrase is never used to encrypt anything.
3. The QUIC handshake authenticates both ends' `EndpointId` (an ed25519 public key) before a single application byte moves, so identity is established by the transport rather than claimed in an application message. The initiator carries `HeadExchange.pairing_proof`; the responder admits the unpaired peer only when that proof matches the one it stored when it armed or confirmed the pairing, and *then* binds the handshake-authenticated key into `peer_refs.endpoint_id` (TOFU — first contact wins, `bind_endpoint_id`). **Which `peer_id` that key is bound to comes from `HeadExchange.sender_device_id` (#4380)** — the joiner stating which device it is, because its advertised `heads` carry every device frontier it holds and cannot name it. A peer too old to state an id is not bound at all when its heads name more than one candidate; the window stays open and the pair completes through the responder's own initiator pass.
4. After pairing, the passphrase is discarded. All subsequent connections are recognised by the bound key. Each device then emits `sync:paired`, the one signal its pairing dialog reads as success: the responder says on its first reply whether the proof admitted the peer (`admitted_by_proof`), and a responder too old to say it counts as admitting by proof only when this session bound its key.

**Identity is not authorization.** The handshake answers *which key is this*; it does not answer *may this key sync my vault* — anyone can generate a keypair. So the #855 proof authorizes a genuine but unknown key, and the unpaired-device gate, the per-peer lock, cancel ownership and the pending-pairing bridge keep their jobs.

**Rejected alternatives**: persistent shared passphrase (security: passphrase theft = forever access), SPAKE2 (no good Rust impl; complexity not worth it for the threat model).

If a peer's app data directory is wiped (a clean re-install), `sync-endpoint.key` is regenerated and the device comes back with a different `EndpointId`. The initiator's pinned-identity check (`try_sync_with_peer` step 4) refuses the announcement rather than re-binding, so you'll need to unpair and re-pair. Pairing isn't a recovery flow for "I lost my keys"; it's first-contact establishment.

**Migrated installs re-TOFU once (#3514).** Migration `0107_peer_refs_endpoint_id` adds the column but cannot backfill it — a cert hash does not yield an ed25519 key — so every pre-cutover pair upgrades with `endpoint_id IS NULL`. The responder recognises nobody until a binding exists; the bootstrap is the *initiator's*, which matches an mDNS-announced `device_id` against an existing row and binds the announced key. Both devices dial on the resync tick, so a pair re-binds within one tick. For the length of that window an mDNS record claiming a paired device's `device_id` could be bound instead of the real one. See [`threat-model.md`](threat-model.md) § B3 for the trust-boundary entry.

## Transport

Everything below lives in `src-tauri/agaric-sync/src/transport/`.

- **Endpoint** (`transport/endpoint.rs`). `lan_only` builds the iroh endpoint with relays disabled and IP transports and address lookup cleared, so there is no route by which the endpoint reaches n0's infrastructure; its guard tests inject a DNS resolver that records every lookup and assert none is made. The one departure is the opt-in internet fallback (`sync.internet_relay`, #4549): `lan_with_relay_with_host_addrs` builds the same confined endpoint with iroh's relay transport enabled against a single pinned relay (`internet_relay_url`, one of n0's production relays), and every dial names it, including a dial to a paired peer resolved from `peer_refs` rather than mDNS (*Cached-address fallback* above). The builder refuses a prefix broader than `MIN_IPV4_PREFIX_LEN` (`/8`) or `MIN_IPV6_PREFIX_LEN` (`/7`), and separately refuses a publicly-routable bind address the host does not itself hold (`bind_locality_ok`) — the prefix bounds how *broad* the confined block is, the second check bounds *where* it sits, and both are needed before "confined to a LAN" is true.
- **Identity** (`transport/identity.rs`). 32 raw ed25519 secret bytes, hex-encoded, one line, mode `0o600`, at `sync-endpoint.key` in the app data dir. Hex rather than raw bytes so a truncated file is *detectable* instead of silently decoding to a different, valid-looking key. There is no OS keychain / `keyring` dependency; OS full-disk encryption is the confidentiality boundary.
- **Admission control** (`transport/service.rs`). ALPN `agaric/sync/0` — both ends must agree or the handshake fails before any application data moves. `MAX_CONCURRENT_RESPONDER_SESSIONS` (16, `sync_constants.rs`) caps inbound sessions; its sizing is about the 6-connection DB pool those sessions draw on, not about handshake cost, which is why an over-capacity connection is **refused** (`Incoming::refuse`) rather than queued. The permit is taken *before* the handshake and released by `Drop`. Setup runs off the accept loop in a spawned `AdmittedConnection::establish`, bounded by `CONNECTION_SETUP_TIMEOUT` (10 s, the handshake) and `FIRST_FRAME_TIMEOUT` (180 s, the peer's first frame — which it cannot send until it has written the rows an earlier sync left owed and read its own heads out of the database).
- **Self-device guard.** Prevents talking to your own announced service in mDNS loopback scenarios: `should_attempt_sync_with_discovered_peer` drops a `device_id` equal to the local one, and the responder rejects a settled `remote_id` equal to its own.
- **Framing** (`transport/session.rs`). One `SyncMessage` is a `u32` big-endian length prefix plus a serde-JSON body on a QUIC bi-stream. `MAX_FRAME_SIZE` is `MAX_LORO_SYNC_PAYLOAD_SIZE` (256 MB) and is checked *before* a buffer is created; the buffer then grows in `BINARY_FRAME_CHUNK_SIZE` (5 MB) steps as bytes actually land, so a four-byte prefix cannot commit 256 MB. A QUIC stream is a flow-controlled byte stream, so the only thing the transport owes the protocol is where one message ends.
- **Loro bytes** (`transport/session.rs`). A `LoroSync` — every update, every snapshot, the catch-up's included — is a `LoroSyncChunked` frame holding everything but the bytes, then the bytes raw on the same stream. Both ends refuse more than `MAX_LORO_SYNC_PAYLOAD_SIZE` (256 MB) of Loro bytes, the sender before writing and the receiver before reading; the receiver reads exactly `size_bytes` into the buffer the engine imports from and hands every caller the `LoroSync` back.
- **Bulk** (`transport/bulk.rs`). Attachment files are a plain copy loop on the same stream — one fixed `BULK_COPY_BYTES` (5 MB) buffer, `total_size` bounded against a caller-supplied cap before any read, progress ticked per buffer rather than per read. `BULK_IDLE_TIMEOUT` (180 s) is an **idle** bound reset per read, not a transfer bound.
- **Timeouts** (`transport/driver.rs`). `SessionLimits` carries two: `recv` (`RECV_TIMEOUT`, 180 s per awaited message) and `close_wait` (10 s). `recv` bounds the initiator's wait for a responder that has only to send. Two waits have no clock. A `handle_message` dispatch is the device's own work, and on a first sync of a large vault the import and the write of its rows take minutes: cut there, the document had the import and the rows did not, and each retry did the same work to the same end. The responder's wait for the initiator's `SyncComplete` is a wait for that same work; it ends with the frame, a cancel, or the connection, which QUIC's keep-alive closes under a peer that is gone. An initiator that hangs with its connection alive holds one responder permit and that peer's lock until it exits. `a_save_longer_than_the_receive_clock_ends_the_session_on_both_devices` drives both waits past a shortened clock.

### What the port cost

The QUIC transport has costs worth naming.

- **No wire compression (#3512).** Loro payloads travel raw, one wire byte per byte of CRDT state, and an offer fails above `MAX_LORO_SYNC_PAYLOAD_SIZE` (256 MB) of Loro state.
- **Inbound is single-homed (#3513).** `lan_only` takes **one** bind address, so the daemon accepts on a single interface, with the prefix taken from its netmask. Which interface is `lan_interface::decide`'s call (see *Operator notes*). A desktop on both WiFi and Ethernet accepts on whichever `decide` ranks first: same-class candidates are separated by the off-default-route hint before enumeration order is consulted at all, so the picked NIC is usually the one carrying the default route, not the one that happened to enumerate first. Outbound, `EndpointAddr` carries every advertised address at once and iroh races them, so one `CONNECT_TIMEOUT` covers all candidates.
- **Dead peers cost 10 s (#3515).** UDP gives no response to a closed port, so a dial to a departed peer burns the full `CONNECT_TIMEOUT` (10 s).
- **The per-peer lock keys on the peer's `EndpointId`** (`sync_daemon::peer_lock_key`) in both roles, because during pairing it is the only identifier both hold unconditionally — the responder from the handshake, the initiator because it cannot dial without one; `device_id` stays the durable identity everywhere else (#3529).

## Protocol

`SyncMessage` (`src-tauri/agaric-sync/src/sync_protocol/types.rs`) is the envelope. The streaming-phase variant is `LoroSync { msg: LoroSyncMessage, is_last: bool }`. `LoroSyncMessage::{Snapshot, Update}` carries the actual CRDT bytes per `SpaceId`. `from_vv` (version-vector floor) lets the responder send only ops the initiator is missing.

**State machine.** `Idle → ExchangingHeads → StreamingOps → ApplyingOps → Merging → TransferringFiles → Complete`. The names predate Loro and survive even though the streaming phase no longer carries individual ops — they now wrap Loro messages.

`LORO_SYNC_PROTOCOL_VERSION` envelope guards cross-version peers; mismatched versions surface a non-retryable failure.

### Loro sync flow

1. **Head exchange.** The initiator sends its frontier (`{device_id → seq}`) **and** its Loro version vector (`HeadExchange.loro_vvs`, collected by `collect_local_loro_vvs`). The responder uses the advertised vv to pick an incremental `Update` (delta since that vv) over a full `Snapshot` — incremental sync is live, not aspirational.
2. **Engine computes delta.** Loro's `oplog_vv()` diff between local and peer-frontier yields the export envelope. No `compute_ops_to_send` — the engine owns it.
3. **Push.** Sender exports `LoroDoc::export(ExportMode::Snapshot | Updates(peer_vv))`, ships as `LoroSyncMessage`.
4. **Apply.** Receiver imports into its `LoroEngine`. Materializer projects engine state into SQL primary state post-import.
5. **`is_last: true`** transitions both sides to `SyncComplete`.
6. **File-transfer phase** streams attachment blobs on the same QUIC stream after op convergence, copied through one 5 MB buffer (`BULK_COPY_BYTES`).

### Durable before send

The database commits under `synchronous=NORMAL`, so a power cut can roll back a device's last commits ([`data-and-events.md` § Database](data-and-events.md#database)). If a peer already held the ops of those commits, the device would write its next ops under Loro counters and op-log seqs the peer holds for other content: the two could not merge, or would merge with the peer's copy overwritten and no error. So the places that send this device's ops call `db::make_commits_durable` first (#6524), once per stream, after everything the stream carries has been read and before its first frame:

- `SyncOrchestrator::head_exchange_outgoing_loro`, the responder's stream of `LoroSync` updates or snapshots and `OpLogBatch` records;
- `snapshot_transfer::try_offer_loro_snapshot_catchup`, the responder's snapshots of the catch-up below.

A barrier that fails fails the dispatch or the offer with its error: nothing is queued or sent, and the dialling device retries. The dialling device sends no ops of its own, only its frontiers (`HeadExchange`) and `SyncComplete`, so the round a local edit asks for needs no barrier; the attachment phase sends file bytes, not ops. A power cut can still lose edits no peer has received. A database put back by hand from an older copy remains the one way into the fork ([`features/sync.md` § Pitfalls](../features/sync.md#pitfalls-to-know)).

## Snapshot catch-up

When the responder cannot satisfy the initiator's advertised version vectors by delta replay, the session exits the delta loop into `ResetRequired` and hands off to `sync_daemon/snapshot_transfer.rs`.

The catch-up is a **Loro-snapshot merge**, not a wipe-and-replace: the responder exports its `LoroDoc` snapshot, the initiator *merges* it into its own engine and reprojects SQL from the merged state. Loro import is monotonic, so it never rolls the receiver back and the initiator's unsynced local content **survives**.

The merge cannot take a snapshot that carries the initiator's own `(peer, counter)` ops beyond what its engine holds while that engine holds any op of its own (#792): `apply_remote`'s fork guard turns it away, and `merge_one_snapshot` fails the session. `record_session_failure` reports that failure as `SyncErrorCode::OwnHistoryFork` under a constant text, so it is told once per failure streak, with the cause and the recovery in the frontend's words (#6523). The peer of such a device meets the fork from the other side when it dials: that device's responder asks for the reset and offers its snapshot, which reuses `(peer, counter)` ids the peer holds with other content. Loro refuses the import (`LoroError::UsedOpID`) and leaves the doc as it was; the engine names that refusal (`is_used_op_id`), `apply_remote` drops the blob's write-ahead slot, which no replay could import, `merge_one_snapshot` fails the session, and it is reported the same way as `SyncErrorCode::PeerHistoryFork`, with the recovery to do on the other device (#7065). Booking either failure holds the peer (`SyncScheduler::record_failure_and_take_report`): a retry would meet the same fork after being sent the whole snapshot again, so the daemon dials it only once a press on Sync or a pairing act has dropped its backoff entry, or after a restart. Healing it needs an engine-only reset, which does not exist (#2503).

There is no wipe-and-replace snapshot restore: compaction is a bare op-log purge (see [`crdt-and-recovery.md § Op-log compaction`](crdt-and-recovery.md)), and the wire-level detail of the catch-up is in [`sync-protocol-spec.md § Snapshot-fallback flow`](sync-protocol-spec.md).

## Daemon

`src-tauri/agaric-sync/src/sync_daemon/` runs a long-lived task with a `tokio::select!` over:

- **mDNS browse stream** — new peer announcements.
- **Requested round** (`SyncScheduler::wait_for_debounced_change`) — a round with every paired peer, asked for two ways. `notify_change` (Sync now, pairing, a pull-back) opens it after `DEFAULT_DEBOUNCE`. `notify_local_edit` (a local command committed ops, `CommandTx::commit_and_dispatch`) opens it after `LOCAL_EDIT_DEBOUNCE` of quiet, so a burst of commits is one round.
- **Periodic resync tick** — pulls from every peer not synced within the resync interval.
- **Foreground notify** — wakes the loop on app-foreground transition.

### An edit reaches the other device in two sessions

A session is a pull: data flows from the device that answers to the device that dialled. So the round a local edit asks for delivers nothing by itself. It shows the peer this device's version vectors, and a responder that served a peer holding ops it lacks (`SyncOrchestrator::peer_holds_news`) asks its own scheduler for a round once that session has ended, and pulls back. The dialling device has just pulled everything the responder holds, so the second session shows the first device nothing new and the exchange ends there. No wire message was added for this.

A gap a pull cannot close (an update parked on a missing dependency) would otherwise prompt a pull-back on every session. The responder compares the advertisement with the one this peer made at its last completed session (`peer_refs.loro_vv_bytes`) and pulls back only when it has moved since. The placement and repairs a device runs after an inbound session (`db::following_a_sync`) do not count as local edits; what they write reaches the peer on its next pull.

### Dormant mode

If no paired peers exist, the daemon defers mDNS browse + announce and the endpoint service entirely. Boot is cheaper on a fresh install; the daemon spawns a lightweight waiter that triggers full startup when the first pairing completes.

### The endpoint follows the network

The endpoint is not bound for the daemon's life (#6526). `daemon_loop` is an outer loop around `run_daemon`, one bound endpoint with its accept loop and its mDNS lookup, and binds again in three cases:

- **The endpoint stopped.** iroh stops an endpoint whose bound address leaves the host (an interface that went down, a network left): `accept` returns `None` within seconds, every dial fails with "endpoint stopping", `is_closed` stays `false`, and the same address coming back revives nothing. The accept loop ending is what the daemon sees (Branch F), so it binds again at once, after a one-second pause that also keeps endpoints that stop as they are bound from spinning the loop. Sessions on a stopped endpoint are already lost.
- **The bind policy picks another LAN address.** The periodic resync tick asks `lan_interface::select_bind_target` again, backgrounded or not, and compares its address with the bound one: Wi-Fi that came up after a launch on the loopback fallback, or a better interface. A decision with no LAN moves nothing, so an interface that reads as down for a moment does not take a working endpoint to loopback. A live endpoint is closed only when no session is active (`SyncScheduler::has_active_session`); otherwise the next tick asks again.
- **The bring-up failed.** It is retried from a fresh interface sweep, doubling from `MIN_BACKOFF` to `MAX_BACKOFF`.

Each new endpoint has the same identity (`endpoint_secret`) and, with the internet fallback on, the same relay; the old one is closed first, so two never run side by side. A rebind clears every peer's backoff but a held one's (`clear_backoff_for_new_network`), since failures booked on the old network say nothing about the new one and a history fork is not the network's, and the new loop's first tick dials the peers that are due. It also empties the `discovered` map, whose entries the closed endpoint's lookup will never expire, and starts each peer's silence over ([A peer that does not answer](#a-peer-that-does-not-answer)).

### Lifecycle-aware

`LifecycleHooks` gates the periodic resync tick on `is_foreground`. Backgrounded → skip ticks until `wake.notified()` fires on foreground, which spares Android's battery and Doze. A computer's daemon gets hooks that never background (`LifecycleHooks::never_backgrounded`), so it goes on while the window is hidden or minimised.

## Dual-backoff

Two independent schedules, **intentionally not coordinated**:

- **Backend** (`src-tauri/agaric-sync/src/sync_scheduler.rs`): per-peer exponential 2 s → 4 s → 8 s → 16 s → 32 s → `MAX_BACKOFF` (60 s) cap, with ±10 % jitter so two devices don't lock-step on resync ticks. A peer whose session failed as a history fork is held instead: its wait does not run out (#7065). A per-peer mutex prevents concurrent connections to the same peer.
- **Frontend** (`useSyncTrigger.ts`): coarse 60 s → 600 s cadence for the UI's "wake the scheduler" hint. Backend is authoritative: a scheduled `startSync()` for a peer in backoff dials nothing and resolves with state `backoff`, while a press on Sync clears that peer's backoff and dials at once, so the press reports the dial's own result (#6523).

The dual layer is deliberate: backend handles failure recovery; frontend handles "the user clicked Sync".

### A peer that does not answer

A paired peer that does not answer is away, `SyncErrorCode::PeerAway`, which the app shows as waiting and not as a failure, from its first unanswered dial on (#6523, #8281). The timeout is a failure once the peer is known to be there all the same (`silent_but_there`): still announced more than a `RESYNC_TICK` into its silence, or still pulling from us more than two resync intervals into it. The silence (`SyncScheduler::note_unanswered_dial`) ends with an answered dial, and outlives a press on Sync. A peer with no row, as in a pairing window, fails at once.

## `peer_refs` table

One row per paired peer (`peer_id` PK, the peer's `device_id`):

- `endpoint_id` — the peer's iroh `EndpointId`, 64 lowercase hex characters, bound on first successful session (TOFU). This is the pinned identity the responder resolves an inbound peer by (the unpaired-device gate) and the initiator checks an mDNS announcement against. Nullable: migration `0107` could not backfill it, so a migrated install starts with `NULL` here (see the re-TOFU note under Pairing). A column-level CHECK rejects the uppercase, base32 and `fmt_short()` spellings, because `FromStr` is deliberately laxer than `Display`. The CHECK can only ever restate the *shape*, though — SQLite has no curve arithmetic, and roughly half of all 64-hex strings are not decompressible ed25519 points. So the write path (`bind_endpoint_id`) parses the value into an `EndpointId` before storing it. Reads stay tolerant — `get_peer_ref` and `list_peer_refs` hand the column back verbatim — so a row written around the API stays visible and unpairable instead of becoming unreadable.
- `cert_hash` — the retired transport's pinned TLS hash. **Dead**: nothing in production reads it; migrations are append-only, so it stays until a migration retires it.
- `last_address` — the cached `IP:port` of the last address that reached the peer: written when a session completes or is refused `Busy`. The dialling side writes the address it dialled. The answering side writes the address the session's direct path came from (`server.rs`, #6764), since a session is a pull and it has to dial back to receive anything; at the bind that pairs a host it scanned, it writes the QR's address instead. A manual `IP:port` typed in the peer's row (`set_peer_address`, which refuses a hostname) writes the same column, so the next completed session replaces it. Still read, but only as one half of the mDNS-independent fallback: a row needs a bound `endpoint_id` too before it resolves a dialable peer.
- `last_hash` — the peer's frontier recorded at the last completed session (`SyncComplete.last_hash`).
- `device_name` — the **local user's override**, typed into the rename dialog on *this* device (`update_peer_name`). Nothing on the wire may write it.
- `remote_device_name` — what the peer **claimed** it is called, over the wire: the OS hostname it advertised on `HeadExchange.device_name` (#4298, migration `0114`). Untrusted display text — clamped and normalised by `clamp_device_name` on receive as well as on send — and kept in its own column precisely so a peer can never overwrite the user's override. Re-read on every session and rewritten only on a change, so a rename on the far device propagates on the next sync. Stays `NULL` when the peer advertises nothing, which includes a peer whose OS reports no *identifying* hostname: stock Android reports `localhost` for every device, so the boot refresh (`identifying_hostname` in `wiring.rs`) declines to advertise it rather than making every Android peer claim the same name.
- Display precedence is `device_name` → `remote_device_name` → truncated `device_id`, resolved in one place (`peerDisplayName`, `src/lib/peer-display-name.ts`) so no two surfaces can call the same peer different things. Where a name is shown, the truncated id stays on the row as a subtitle — two devices that legitimately share a name are still tellable apart.
- `reset_count` + `last_reset_at` — count + timestamp of how many times the peer issued a `ResetRequired` (forces full re-sync; useful for diagnostics).

## Tauri commands

Pairing + sync lifecycle:

- `start_pairing` / `confirm_pairing` / `cancel_pairing` — passphrase exchange.
- `start_sync` / `cancel_sync` — manual trigger / abort.
- `update_peer_name` / `set_peer_address` — peer rename + manual address.
- `get_local_sync_address` — this device's bound `ip:port`, or that it is on the loopback fallback.

These plus their `*_inner` testable bodies live in `sync_cmds.rs`; the canonical list is `agaric_commands!` in `command_list.rs`.

## Android specifics

Same Rust backend + WebView shell as desktop (Tauri 2 mobile). Architectural deltas:

- **mDNS multicast lock** as above.
- **Foreground-only sync on Android** — Android Doze + battery saver kill background network connections aggressively and a QUIC/UDP session does not survive them. The daemon defers all work via `LifecycleHooks` when backgrounded; sync resumes on foreground.
- **ABI matrix**: ARM64 device + x86_64 emulator. 32-bit ABIs (armv7, i686) are intentionally not supported.
- **DB path**: `/data/data/com.agaric.app/notes.db` (Android-managed app-private storage; no sdcard).
- **QR scanner**: `html5-qrcode` over the webview's `getUserMedia`. On Android wry's `WebChromeClient` asks the OS for `CAMERA` at runtime and grants the webview's video capture; on Linux WebKitGTK denies a permission request nobody answers, so `allow_capture_permission` (`lib.rs`) grants the camera and microphone and leaves every other request to WebKitGTK's default, and a real camera needs WebKitGTK's GStreamer capture plugins, which the AppImage bundles ([BUILD.md](../BUILD.md#linux)). Manual 4-word passphrase fallback always works.

## Operator notes

Local firewall must allow inbound **UDP** — QUIC is UDP, so a rule written for TCP lets nothing through and the symptom looks like a sync bug rather than a firewall one. mDNS additionally needs UDP 5353.

The port is **kept across launches** (#6526): the first bind takes the port the OS assigns, `bring_up_endpoint` stores it under the `app_settings` key `sync.endpoint_port`, and every later bind, at launch or after a network change, asks for it again. When it is taken the bind falls back to an OS-assigned port and stores that one. So a peer's cached address survives a restart of this device, and a firewall rule can name the port, which Settings › Sync & devices shows as this device's address (`get_local_sync_address`, read from the bound endpoint). There is no setting to choose the port. The rule still has to allow **UDP**; where the port may yet move (another program took it), the interface-and-subnet form in the [`sync.md`](../features/sync.md) pitfall keeps working. `lan_bind_target` also picks **one** interface (#3513). It does not pick the first RFC 1918 address, which skips a LAN in public address space that looks private and binds a Docker bridge instead (#3853). Selection runs `lan_interface::decide`, which classifies every enumerated address (physical before cellular before virtual, CGNAT deprioritised) and uses the default route only to break ties *within* a class — deliberately not as the primary key, because with a VPN up the default route points away from the LAN and would pick the tunnel. The loopback fallback survives for the case where nothing usable is found at all, and still binds and accepts nothing from outside.

**QUIC/UDP on restrictive WiFi is unverified**: AP/client isolation, multicast disabled, or two subnets have not been exercised, on any platform, and a VPN or a host firewall stops a session outright.

The user-facing setup snippets live in [`docs/features/sync.md § Pitfalls`](../features/sync.md).
