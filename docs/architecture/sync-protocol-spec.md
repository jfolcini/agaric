<!-- markdownlint-disable MD060 -->
# Sync Protocol Wire-Format Spec

Low-level companion to [`sync-and-network.md`](sync-and-network.md). Where
that document covers the high-level design (discovery, pairing, transport,
daemon, backoff), this one is the source-of-truth for the **wire format**:
every message variant and its serialized shape, the ordered message
exchanges (handshake, reconnect, snapshot fallback), the Loro version-vector
exchange, the attachment-transfer sub-protocol, and the per-session state
machine.

This is an extraction of the implementation as it stands; it does not
propose new behavior. The canonical source is the code, primarily:

- `src-tauri/agaric-sync/src/sync_protocol/types.rs` — the `SyncMessage` envelope and
  `SyncState`.
- `src-tauri/agaric-sync/src/sync_protocol/loro_sync_types.rs` — the `LoroSyncMessage`
  payload and `LORO_SYNC_PROTOCOL_VERSION`.
- `src-tauri/agaric-sync/src/sync_protocol/session_state_machine.rs` — the per-session
  `SyncOrchestrator` state machine.
- `src-tauri/agaric-sync/src/sync_protocol/loro_sync.rs` — `prepare_outgoing` /
  `apply_remote` and the version-vector reachability check.
- `src-tauri/agaric-sync/src/sync_daemon/session_supervisor.rs` — the initiator-side session
  driver (`run_sync_session`).
- `src-tauri/agaric-sync/src/sync_daemon/server.rs` — the responder-side session driver
  (`handle_incoming_sync`).
- `src-tauri/agaric-sync/src/sync_daemon/snapshot_transfer.rs` — the snapshot catch-up
  sub-flow.
- `src-tauri/agaric-sync/src/sync_files.rs` — the attachment-transfer sub-protocol.
- `src-tauri/agaric-sync/src/sync_constants.rs` — shared protocol constants.
- `src-tauri/agaric-sync/src/transport/session.rs` — QUIC framing of `SyncMessage`
  (length prefix, `MAX_FRAME_SIZE`), and a `LoroSync`'s raw bytes after its header
  frame.
- `src-tauri/agaric-sync/src/transport/bulk.rs` — attachment byte transfer on the same
  stream.
- `src-tauri/agaric-sync/src/transport/driver.rs` — the shared session loop and its
  `SessionLimits`.
- `src-tauri/agaric-sync/src/transport/service.rs` — the ALPN, admission control, and
  connection-setup bounds.

## Envelope encoding

Two distinct serde-tagged enums travel on the wire:

- The session envelope `SyncMessage` is serialized as JSON and written to a
  QUIC bi-stream as a `u32` big-endian length prefix followed by the JSON body
  (`transport::session::send_sync_message` / `recv_sync_message`). Its serde
  attribute is `#[serde(tag = "type")]`, so each variant is a JSON object
  with a `"type"` discriminant plus the variant's fields, e.g.
  `{"type":"HeadExchange","heads":[…]}`. A session is many messages on one
  bi-stream; the transport owes the protocol only the message boundary.
- The streaming payload's header `LoroSyncChunkedHeader` is nested inside
  `SyncMessage::LoroSyncChunked` and uses
  `#[serde(tag = "kind", rename_all = "snake_case")]`, producing
  `{"kind":"snapshot",…}` / `{"kind":"update",…}`. The `LoroSyncMessage` it
  describes never travels as JSON: its bytes follow the frame raw.

Two payloads are **not** JSON. They are written as raw bytes on the same
bi-stream, each after the JSON message that announces its length:

- A `LoroSync`'s Loro bytes follow its `LoroSyncChunked` header frame
  (`transport::session`) — see
  [`SyncMessage::LoroSyncChunked`](#syncmessagelorosyncchunked). Snapshots and
  updates alike; the catch-up's snapshots are `LoroSync` messages too.
- Attachment file bytes follow a `FileOffer`, copied through one fixed
  `BULK_COPY_BYTES` (5 MB) buffer (`transport::bulk`) — see
  [Binary-frame transfer](#binary-frame-transfer).

**There is no chunking layer and no wire compression (#3512).** A QUIC stream
has no message boundary and no length ceiling, so nothing is chunked. An
oversized `OpLogBatch` travels as one inline frame. `LoroSyncChunked` is how
every `LoroSync` travels.

### Transport limits

Defined in `src-tauri/agaric-sync/src/sync_constants.rs` and, for the ones the
transport owns, in `src-tauri/agaric-sync/src/transport/`:

| Constant | Value | Meaning |
| --- | --- | --- |
| `SYNC_ALPN` | `agaric/sync/0` | The ALPN both ends negotiate (`transport/service.rs`). A mismatch fails the QUIC handshake before any application data moves; bumping it strands a device that has not upgraded. |
| `transport::session::MAX_FRAME_SIZE` | 256 MB (= `MAX_LORO_SYNC_PAYLOAD_SIZE`) | Hard cap on one framed `SyncMessage`, checked on send and, on receive, **before** a buffer is allocated. |
| `BINARY_FRAME_CHUNK_SIZE` | 5,000,000 bytes | It is the receive buffer's growth step in `transport::session`, for a frame and for a `LoroSync`'s raw bytes alike — a buffer is reserved as bytes actually land, so a 4-byte prefix cannot commit 256 MB — and it is `BULK_COPY_BYTES`, the single fixed buffer bulk transfer copies through. |
| `OP_LOG_BATCH_INLINE_MAX_BYTES` | 2,400,000 bytes | The size `batch_ops_for_wire` partitions the outgoing op records by; a lone record above it ships in a batch of its own (see [`OpLogBatch`](#syncmessageoplogbatch)). |
| `MAX_OP_LOG_BATCH_PAYLOAD_SIZE` | 256 MB | Batches serialising larger than this are dropped from the reply entirely (state still converges via `LoroSync`). |
| `MAX_LORO_SYNC_PAYLOAD_SIZE` | 256 MB | The crate's answer to "the largest protocol payload we will allocate for before we have seen the bytes": the most raw Loro bytes one `LoroSync` may announce, refused as a validation error before any read. `MAX_FRAME_SIZE` is deliberately this value rather than a new number. |
| `HANDSHAKE_TIMEOUT` | 120 s | Per-`handle_message` budget, applied by `SessionLimits::dispatch` in `transport/driver.rs`. |
| `transport::session::RECV_TIMEOUT` | 180 s | Per-awaited-message receive guard, applied by `recv_sync_message_within`; `SessionLimits::recv`, the session driver's default, is this constant. |
| `CONNECTION_SETUP_TIMEOUT` | 10 s | Budget for the QUIC handshake alone (`transport/service.rs`), spent in a spawned `AdmittedConnection::establish` so one stalled peer costs one slot rather than the whole accept queue. |
| `FIRST_FRAME_TIMEOUT` | 180 s | Budget for the peer's *first* frame, which it cannot send until `orch.start()` has read local heads and version vectors out of the database. Deliberately not the handshake budget. |
| `CLOSE_WAIT` | 10 s | How long the side that wrote the final frame waits for the peer's close (`transport/driver.rs`). |
| `BULK_IDLE_TIMEOUT` | 180 s | **Idle** bound on bulk transfer, reset per read (`transport/bulk.rs`) — not a bound on the whole transfer. |
| `CONNECT_TIMEOUT` | 10 s | Whole-dial budget on the initiator. iroh races every candidate path, so one budget covers all of them — but UDP gives no `ECONNREFUSED`, so a dial to a departed peer burns the full 10 s (#3515). |
| `MAX_CONCURRENT_RESPONDER_SESSIONS` | 16 | Admission cap (`sync_constants.rs`); over-capacity connections are refused, not queued. Sized against the 6-connection DB pool the sessions draw on, not against handshake cost. |
| `LORO_SYNC_PROTOCOL_VERSION` | 1 | Envelope version on `LoroSyncMessage` (`loro_sync_types.rs`); distinct from Loro's own payload format version. |

## Message types

All variants below are arms of the `SyncMessage` enum in
`src-tauri/agaric-sync/src/sync_protocol/types.rs`, unless noted as belonging to
`LoroSyncMessage` (`src-tauri/agaric-sync/src/sync_protocol/loro_sync_types.rs`).

### `SyncMessage::HeadExchange`

```text
HeadExchange { heads: Vec<DeviceHead>,
               loro_vvs: Vec<SpaceVersionVector>,   // #[serde(default)]
               engine_format_version: u32,           // #[serde(default)]
               op_log_replication: bool,             // #[serde(default)] retired, sent true
               op_log_batch_chunked: bool,           // #[serde(default)] retired, sent true
               pairing_proof: Option<String>,        // #[serde(default)]
               device_name: Option<String>,          // #[serde(default)]
               sender_device_id: Option<String> }    // #[serde(default)]
```

Every field after `heads` is `#[serde(default)]`, so an absent field
deserializes as the zero value. The two `bool`s are retired capability flags:
every build since the iroh transport sends both `true` and this one never reads
them. They stay on the wire because a released build (1.0.10 among them) streams
its `OpLogBatch` audit tail, and batches above `OP_LOG_BATCH_INLINE_MAX_BYTES`,
only to a peer that sent them.

The first message of every session, sent by the **initiator only**, exactly
once. The responder does **not** reply with its own `HeadExchange` — it
replies with the streaming phase directly (see
[Handshake sequence](#handshake-sequence)). `DeviceHead` (a `struct` in
`types.rs`) is the per-device frontier:

```text
DeviceHead { device_id: String, seq: i64, hash: String }
```

`heads` is the latest `(device_id, seq, hash)` tuple per device known to the
sender's op log, computed by `operations::get_local_heads`.

`loro_vvs` carries the initiator's per-space Loro version vectors so the
responder can stream an incremental `LoroSyncMessage::Update` (the delta
since the initiator's vv) instead of a full snapshot (#1230). When it is absent the responder falls back to the persisted
per-peer floor, then to a full `Snapshot` per space.

`engine_format_version` advertises the sender's
`loro::engine::ENGINE_FORMAT_VERSION` so the responder can reject an
incompatible peer up front, before any raw-byte Loro merge (#2130).

The rejection emits `SyncEvent::Error` with `code: "engine_format_mismatch"`
(#5728) and `peer_is_older` (#6523); `message` keeps the English "peer engine
format vN incompatible with local vM" for logs. The responder then answers the
`HeadExchange` with one `Error` frame worded for the initiator: "the other
device runs a newer version of Agaric; update Agaric on this device", or "…an
older version…; update Agaric on the other device". The initiator maps those two
fixed strings back to the same code, with `peer_is_older` from its own side, so
both devices say which one to update: "Pixel 8 runs an older version of Agaric.
Update Agaric on Pixel 8, then sync again." The two strings are wire text: the
initiator matches them exactly, so rewording one reaches it as an uncoded
failure. A responder that ends the session without a frame right after a
`HeadExchange`, from a peer the initiator has synced with before, is coded
`handshake_unanswered`, which the frontend words as "could not start; if this
repeats, check that both devices run the same version".

`pairing_proof: Option<String>` (#855) is present only while the initiator is
mid-pairing (its pending-pairing marker holds the proof). It is the
domain-separated blake3 of the pairing passphrase (`pairing::pairing_proof`).
The responder admits an **unpaired** device during the pairing window (the #1519
first-connect bridge) **only** when this matches, under `constant_time_eq`, the
proof it stored when it armed/confirmed the pairing; the peer's
handshake-authenticated `EndpointId` is bound to the row only after the session
settles a device id.

`admitted_by_proof: Option<bool>` is the responder's answer to it. It is not a
field of a message: the responder adds the key to the JSON object of the
**first frame of its reply**, whichever message that is (`LoroSyncChunked`,
`OpLogBatch`, `SyncComplete`, `ResetRequired`), and to no later frame
(`transport::session::send_first_reply`). `true` says it admitted the caller by
the passphrase proof: an unpaired key whose proof matched, or a key it already
holds whose caller offered the proof of the window open on the responder
(one side removed the other and the two are pairing again). `false` says it
admitted the caller on a key it already holds and nothing else.

The initiator reads it before it dispatches that frame
(`SyncOrchestrator::accept_admission`):

| Answer | Initiator has no row for the peer | Initiator lists the peer |
|---|---|---|
| `true` | binds the key, closes its pairing window | syncs, closes its pairing window |
| `false` | ends the session with nothing merged or sent; no row, no failure booked, window left open | syncs, binds the key if the row had none; window left open |
| absent | binds the key, closes its pairing window | syncs; a bind closes the window |

The `false` column is a device the user removed here that still lists this one:
it must not be paired again by a window opened for another device. A responder
that predates the key omits it and an initiator that predates it ignores it
(frames are decoded without `deny_unknown_fields`), so a pair with one
not-yet-updated device behaves as the last row, which is what every pair did
before the key existed.

The handshake proves only *which key* dialled — anyone can generate a
keypair — so without the proof the pairing window would admit, and bind,
whichever endpoint happened to connect during it.

It is `#[serde(default)]` (→ `None`): an already-paired peer
omits it on every normal sync (the responder consults it only on the
unpaired-pending-pairing path). The
proof travels only over the QUIC channel's TLS 1.3 encryption; a full
man-in-the-middle relay is out of the paired-device threat model
(AGENTS.md §"Threat Model").

`device_name: Option<String>` (#4298) is what the initiator calls itself — its
OS hostname — so the responder can render the paired device as
`javier-thinkpad` rather than `e3d48f0a-45a…`. The responder persists it as
`peer_refs.remote_device_name`, **never** as `peer_refs.device_name`, which is
the local user's override and outranks it (see
[sync-and-network.md](sync-and-network.md#peer_refs-table)). It is re-sent on
every session rather than once at pairing, because a device can be renamed at
any time and no other frame would carry the update; the write is conditional on
a change, so a steady-state session costs a read and no write.

It is untrusted display text. `clamp_device_name` strips display-hostile
characters, trims, caps it at `MAX_DEVICE_NAME_CHARS`, and maps
empty/whitespace-only to `None` — applied on send *and* again on receive, since
nothing a well-behaved sender does can be assumed of a hostile one.

When it is `None` the responder keeps whatever name it already had. `None` is
what a peer sends when its OS reports no hostname that names it in
particular — stock Android reports `localhost` for every device, so that value
is filtered at the boot refresh (`identifying_hostname` in `lib.rs`) rather
than advertised, and every consumer falls through to the truncated id.

Initiator-only, because `HeadExchange` is: the responder has no equivalent
one-shot frame and does not answer with its own name. The gap closes on its
own — roles are not fixed, every device dials its peers on the resync
scheduler, so each side initiates some session and the pair converges on both
names within a resync interval.

**Privacy note.** `HeadExchange` is the opening frame, and during the pairing
window a joiner dials *every* mDNS-discovered device on the LAN — so a hostname
(which often embeds the user's real name) reaches devices that go on to reject
the session. A real but marginal exposure: `pairing_proof` and
`sender_device_id` travel the same frame to the same over-broad audience, and a
v4 UUID is less sensitive than the hostname.

`sender_device_id: Option<String>` (#4380) is the device id the sender states
for **itself**.

The responder binds the joiner's endpoint key to the `peer_refs` row this id
names. It cannot read the joiner's identity off `heads`: a peer advertises the
frontier of *every* device it holds, `ORDER BY device_id`, so the first
non-self head is the joiner's own id only by coincidence, and the bind is
permanent (`bind_endpoint_id` refuses to re-point a key).

**It is a claim, not a credential.** Nothing signs it, and it grants a peer no
reach it did not already have — `heads` is unauthenticated wire data too, so
anything a hostile peer could state here it could equally have advertised as a
head. The gates that make a claim harmless are unchanged and elsewhere: the
passphrase proof of #855 to be admitted at all, `peer_is_bound_to_another_key`
at the bind, and the guard on the session's bookkeeping. There is no
useful cross-check against `heads`: a joiner that has replicated a peer's ops
but authored none of its own legitimately advertises a frontier it is not in,
so requiring membership would false-reject a real device.

Normalised on receive by `accept_stated_device_id`, which **rejects** rather
than truncates — unlike `clamp_device_name`. A shortened name is still the same
name; a shortened id is a *different* id, naming a different row, which is the
mis-bind this field exists to close.

When it is `None`, the responder falls back to the heads-derived guess, and
at the bind refuses outright when the heads are *provably* ambiguous (more than
one non-self frontier), leaving the peer unbound rather than binding one at
random. The session still runs and the pairing window stays open — only a bind
consumes it — so the pair completes through the responder's own initiator pass,
which binds against the id the peer announced over mDNS. A single non-self head
is not refused: that is the ordinary two-device first pair, and it is
unambiguous.

Initiator-only, because `HeadExchange` is. The initiator needs no reverse
direction: it dialled a peer it had already resolved to a `peer_id`, so it
never had to guess.

**The per-peer lock is keyed on `EndpointId`, not on a device id (#3511, #3529).** The
per-peer lock must be taken before the session runs, when the responder holds
only the handshake-authenticated `EndpointId`; a wire field such as
`sender_device_id` arrives with the first frame, after the connection is
accepted. Both roles key on it (`sync_daemon::peer_lock_key`): the responder has
it from the QUIC/TLS 1.3 handshake, and the initiator must have it to dial at
all. An `EndpointId` is 1:1 with an *install*, so the lock admits one concurrent
session per install; `device_id` remains the durable identity everything else is
keyed on.

**Frontier semantics — Loro VVs are the sole state-causality signal
(#2502).** The op-log `heads` and the Loro `loro_vvs` answer different
questions. No foreign op is applied from the op log; it carries *foreign*
device records and frontiers as append-only audit metadata — so `heads` is an **audit/replication cursor** ("which of your op
records do I already hold"), never a state-causality signal. All
state-reset decisions are made from Loro VVs:

- The receiver-side `from_vv`-reachability gate in `apply_remote` catches an
  unbridgeable incremental-`Update` gap (the peer's declared floor is ahead
  of the receiver's `oplog_vv()`) — see
  [`SnapshotFallbackRequested`](#snapshotfallbackrequested).
- The streamer-side, handshake-time `operations::check_reset_required`
  detects **own-lineage loss**: it compares the peer's advertised `loro_vvs`
  against the local engine's per-space VVs for **our own current-epoch Loro
  `PeerID`** only. A peer claiming more of *our own* authored ops than our
  engine can produce means we lost our own tail (compaction/history loss,
  older-backup restore) → `ResetRequired`. A power cut does not lose a tail
  the peer holds: the streamer makes its commits durable before it sends
  (#6524, [`sync-and-network.md` § Durable before send](sync-and-network.md#durable-before-send)). The peer being ahead for *other*
  peer ids is a normal pull, never a reset. Restricting to our own peer id
  also prevents a post-reset device (fresh-epoch `PeerID` at counter 0) from
  looping.

Both funnel into the single `ResetRequired` → snapshot-catch-up recovery
path. The catch-up does not heal own-lineage loss on a device whose engine
still holds ops of its own: the snapshot then forks its `(peer, counter)` space,
`apply_remote`'s guard turns it away (#792), and the session fails with
`code: "own_history_fork"` (#6523). A peer dialling that device is offered a
snapshot that reuses op ids it holds with other content; Loro refuses the
import and its session fails with `code: "peer_history_fork"` (#7065). After
either failure the daemon dials that peer again only on a press on Sync, a
pairing act or a restart, not on its backoff or its resync tick.
`heads` makes no reset decision; besides the audit cursor its one other job is
remote-device identification.

**Persisted per-peer version vectors (`peer_refs.loro_vv_bytes`, #2502).**
On session completion the streamer persists the peer's advertised
per-space `loro_vvs` (a serialized `Vec<SpaceVersionVector>`) to
`peer_refs.loro_vv_bytes` (migration 0100, a nullable BLOB — never on the
wire). On the next session, when the initiator advertises *no* vv for a
space (an older peer, or the every-tick churn case), the streamer falls
back to this persisted frontier as the incremental-`Update` export floor
instead of shipping a full `Snapshot` (#610). A stale/ahead persisted floor is safe: the
receiver's reachability gate catches an unbridgeable delta and falls back
to a snapshot.

### `SyncMessage::LoroSync`

```text
LoroSync { msg: LoroSyncMessage, is_last: bool }
```

The sole streaming-phase payload. Carries one `LoroSyncMessage` per
`SpaceId`, sent zero-or-more times by the **responder only** (the streamer;
see the pull-model note under [Handshake sequence](#handshake-sequence)).
`is_last: true` marks the final per-space message of a batch and tells the
receiver to transition to completion.

`LoroSyncMessage` (in `loro_sync_types.rs`) has two variants:

```text
Snapshot { protocol_version: u8, space_id: SpaceId, bytes: Vec<u8> }
Update   { protocol_version: u8, space_id: SpaceId,
           from_vv: LoroVersionVector, bytes: Vec<u8> }
```

- `protocol_version` is locked to `LORO_SYNC_PROTOCOL_VERSION` (currently
  `1`) at send time. `apply_remote` rejects any other value with a
  validation error — a version mismatch is a non-retryable failure.
- `Snapshot.bytes` is the output of `LoroDoc::export(ExportMode::Snapshot)`;
  the receiver imports it unconditionally (used for initial sync / no prior
  state for `space_id`).
- `Update.bytes` is the output of
  `LoroDoc::export(ExportMode::updates(&peer_vv))`; the receiver imports it
  against existing engine state.
- `from_vv` is the encoded peer version vector used as the `from` floor of
  the update (see [Version vectors](#version-vector-format-and-exchange)).
- `LoroVersionVector` is a type alias for `Vec<u8>` — opaque Loro-encoded
  version-vector bytes, not parsed by the wire layer.

### `SyncMessage::LoroSyncChunked`

```text
LoroSyncChunked { header: LoroSyncChunkedHeader, is_last: bool }
<header.size_bytes raw Loro bytes>

LoroSyncChunkedHeader (serde tag "kind", snake_case):
  Snapshot { protocol_version: u8, space_id: SpaceId, size_bytes: u64 }
  Update   { protocol_version: u8, space_id: SpaceId,
             from_vv: LoroVersionVector, size_bytes: u64 }
```

**How every `LoroSync` travels.** `transport::session::send_sync_message`
writes a `LoroSync` as this frame, which is the `LoroSyncMessage` without its
`bytes` (`LoroSyncChunkedHeader::split`), then the bytes themselves, raw, on the
same stream; it refuses bytes over `MAX_LORO_SYNC_PAYLOAD_SIZE` before writing
anything. `recv_sync_message` reads the frame, refuses a `size_bytes` over
`MAX_LORO_SYNC_PAYLOAD_SIZE` (256 MB) as a validation error before it reads or
reserves anything, reads exactly `size_bytes` into the buffer the engine imports
from, and returns the `LoroSync`. A stream that ends first is an error, never a
short payload. Neither the orchestrator nor the snapshot catch-up sees the
split; `handle_message` fails the session on a `LoroSyncChunked` that reaches
it, since its bytes were never read. `protocol_version` is validated by
`apply_remote` once the bytes are in.

Every payload takes this path, `Update` deltas included; there is no size
threshold. Why the bytes left the JSON is in the `transport::session` module
docs, and `benches/groups/loro_wire_bench.rs` times one send and receive of a
100K-block snapshot and of a one-edit update over loopback QUIC, and prints the
peak heap of each.

**Compatibility.** A peer on an engine format from before this framing would
read the raw bytes as a frame; `ENGINE_FORMAT_VERSION` moved with the change, so
the responder refuses such a peer at `HeadExchange` with the
`EngineFormatMismatch` code.

### `SyncMessage::SyncComplete`

```text
SyncComplete { last_hash: String }
```

Terminal of the delta phase, sent once by the **puller** (the initiator)
after it has applied the responder's final `LoroSync { is_last: true }` —
or directly by a responder with zero registered spaces (the empty-stream
short-circuit). `last_hash` is the sender's new frontier-of-record; the
puller records `synced_at` + the bookmark in `peer_refs` (#610 — the
streamer deliberately does *not*, so the reverse-direction session stays
due).

### `SyncMessage::OpLogBatch`

```text
OpLogBatch { records: Vec<OpTransfer>, is_last: bool }   // streamer → puller
```

Audit-only op-log replication (#2481 phase 1). The **streamer** appends these
to the tail of its streaming reply — *after* the per-space `LoroSync` deltas —
carrying the op records the puller lacks (`seq >` the puller's advertised
per-device frontier from `HeadExchange.heads`, computed by
`operations::collect_ops_for_peer` and partitioned under
`OP_LOG_BATCH_INLINE_MAX_BYTES` by `batch_ops_for_wire`). Each record is hash-verified and stored by the puller
via `dag::insert_replicated_op` with `is_replicated = 1` — append-only **audit
metadata that is never applied to state** (state flows exclusively through Loro
CRDT sync). A corrupt record (hash mismatch) is logged and skipped best-effort,
never faulting the pull.

The puller **buffers** received records during the stream and ingests them once,
at session completion (`complete_pull_session`), after it fires the debounced
inbound-sync cache rebuild the just-applied `LoroSync` armed and flushes the
materializer. The inline write would otherwise contend with that rebuild —
SQLite is single-writer, and an oversized-block FTS rebuild can hold the write
lock past the 5 s `busy_timeout` (#611). Draining it first also makes `page_id`
current, which the projection leaves NULL on a synced-in block and stale on a
moved one, so each ingested op raises the `pages_cache.last_edited_ms` of the
page its block is on now (#6048).

The batches ride the **same streaming phase and drain** (`next_message`) as the
`LoroSync` deltas, so the receiver ingests them in its normal `handle_message`
loop; the single final message across the whole stream — the last `OpLogBatch`,
or the last `LoroSync` when there are none — carries `is_last: true` and drives
the puller to `Complete`. This is single-direction per session (streamer →
puller, mirroring state sync); the reverse propagates when roles swap (#610). A
streamer that receives an `OpLogBatch` (it should only send them) fails the
session — the direction is enforced, not just conventional.

Every `OpLogBatch` rides the plain inline shape on a QUIC frame, bounded only by
the 256 MB `MAX_FRAME_SIZE`; a single record can exceed
`OP_LOG_BATCH_INLINE_MAX_BYTES` when a sync-applied or imported op's `payload`
carries a large block `content`, and then ships in a batch of its own. A batch
over `MAX_OP_LOG_BATCH_PAYLOAD_SIZE` (256 MB) is skipped by
`collect_op_batches_for_peer` with a warning; state still converges via
`LoroSync`, only that audit record is lost.

### `SyncMessage::ResetRequired`

```text
ResetRequired { reason: String }
```

Terminal side-exit in place of `SyncComplete`. Issued when a delta replay is
impossible — either the responder detects own-lineage loss from the
initiator's advertised `loro_vvs` (`operations::check_reset_required`, see
*Frontier semantics* under [`HeadExchange`](#syncmessageheadexchange)), or
`apply_remote` returns `SnapshotFallbackRequested` (see
[`SnapshotFallbackRequested`](#snapshotfallbackrequested)). Triggers the
snapshot sub-flow; the per-session state machine accepts no further delta
messages after this point.

### Snapshot sub-flow variants

There are none. The catch-up is a one-way stream of `LoroSync { Snapshot }`
messages driven by `src-tauri/agaric-sync/src/sync_daemon/snapshot_transfer.rs`,
with no control messages of its own.

### Attachment sub-flow variants

Driven by `src-tauri/agaric-sync/src/sync_files.rs`, also outside the per-session
orchestrator:

```text
FileRequest  { attachment_ids: Vec<String> }
FileOffer    { attachment_id: String, size_bytes: u64, blake3_hash: String,
               content_hash: Option<String> }   // #[serde(default)]
FileReceived { attachment_id: String }
FileTransferComplete
```

See [Attachment-transfer sub-protocol](#attachment-transfer-sub-protocol).

### `SyncMessage::Error`

```text
Error { message: String }
```

Any side may send at any point to abort. The receiver transitions to
`SyncState::Failed`; the connection closes and the daemon retries on the
next scheduled tick.

## State machine

The per-session state machine is `SyncOrchestrator`
(`src-tauri/agaric-sync/src/sync_protocol/session_state_machine.rs`); its phase enum is
`SyncState` (`src-tauri/agaric-sync/src/sync_protocol/types.rs`).

`SyncState` variants: `Idle`, `ExchangingHeads`, `StreamingOps`,
`ApplyingOps`, `Merging`, `TransferringFiles`, `Complete`, `ResetRequired`,
`Failed(String)`. (Some names — `Merging`, `TransferringFiles` — predate the
Loro-CRDT streaming model and survive for observers; the active delta path
moves `ExchangingHeads → StreamingOps → ApplyingOps → Complete`.)

```text
Idle
  │ start() emits HeadExchange
  ▼
ExchangingHeads
  │ on remote HeadExchange:
  │   ├─ check_reset_required == true ─────────────► ResetRequired
  │   ├─ no registered spaces (empty stream) ──────► Complete (SyncComplete)
  │   └─ else emit first LoroSync (+ queue rest)
  ▼
StreamingOps
  │ each inbound LoroSync → apply_remote:
  │   ├─ ApplyOutcome::Imported ─────► ApplyingOps (transient), back to StreamingOps
  │   └─ ApplyOutcome::SnapshotFallbackRequested ──► ResetRequired
  │ each inbound OpLogBatch (#2481) → buffer records (audit-only),
  │   stay in StreamingOps while is_last:false
  │ inbound message with is_last:true (last LoroSync, or last OpLogBatch) ─► flush +
  │   insert_replicated_op the buffered records ─► Complete (emit SyncComplete)
  ▼
ApplyingOps  (per-message engine-import phase; SQL projection + cache rebuild enqueue)
  ▼
Complete   (terminal: peer_refs bookkeeping committed)

Side-exits from any non-terminal state:
  • inbound Error{message} ──────────► Failed(message)
  • out-of-order message  ──────────► Failed(reason)
  • ResetRequired (own or peer) ─────► ResetRequired (hand off to snapshot sub-flow)
```

Terminal classification (orchestrator predicates):

- `is_succeeded()` — `true` only for `Complete`.
- `is_terminal()` — `true` for `Complete`, `Failed(_)`, or `ResetRequired`.

State validation lives in `SyncOrchestrator::validate_state_for_message`. Notable rules:

- `Complete` / `Failed(_)` reject every message.
- `Error` and `ResetRequired` are accepted in any state (protocol signals).
- `HeadExchange` is valid only in `Idle` / `ExchangingHeads`; a second one
  mid-session transitions to `Failed`.
- `LoroSync` and `SyncComplete` are valid in `StreamingOps` and also in
  `ExchangingHeads` (the latter absorbs the empty-stream short-circuit where
  a peer with no registered spaces replies `SyncComplete` directly).
- `OpLogBatch` (#2481) is valid in `StreamingOps` / `ExchangingHeads` — the
  same states as `LoroSync`, since it rides the tail of the same stream — and
  is ingested by the dispatch body (`dag::insert_replicated_op`), unlike the
  file-transfer variants below.
- The four file-transfer variants pass state validation but are rejected by
  the dispatch body — they are handled by the daemon-layer sub-flows, never the
  orchestrator. Implementation detail in
  `src-tauri/agaric-sync/src/sync_protocol/session_state_machine.rs`.

The surrounding daemon (`src-tauri/agaric-sync/src/sync_daemon`) owns everything outside
the per-session machine: discovery, scheduling, per-peer locking, connection
setup, TOFU binding of the peer's `EndpointId`, dormant/active mode, and the post-`ResetRequired`
and post-`Complete` sub-flows.

## Handshake sequence

The initiator side is driven by `run_sync_session`
(`sync_daemon/session_supervisor.rs`); the responder side by `handle_incoming_sync`
(`sync_daemon/server.rs`). Both share the same exchange-until-terminal loop
with a `HANDSHAKE_TIMEOUT` per `handle_message` call.

### Normal (delta) flow

A session is a **pull**: data flows responder → initiator only (#610). The
initiator advertises its frontier; the responder streams the delta; the
initiator applies and confirms. Bidirectional convergence comes from the
*reverse* session — each daemon initiates its own pull on its own schedule —
not from bidirectional streaming within one session.

```text
Initiator (puller)                         Responder (streamer)
   │                                           │
   │ start() → HeadExchange                    │
   │   { heads, loro_vvs, engine_format_v }    │
   ├──────────────────────────────────────────►
   │            (responder has already authorized the key and locked the
   │             peer before this frame is dispatched; the FSM then gates
   │             engine_format_version, checks heads against
   │             expected_remote_id when one is set, and runs
   │             check_reset_required on its own peer id in loro_vvs)
   │                                           │
   │      LoroSync { msg, is_last:false } ...  │  one per SpaceId:
   ◄──────────────────────────────────────────┤  incremental Update against
   │      LoroSync { msg, is_last:false }      │  the initiator's advertised
   ◄──────────────────────────────────────────┤  vv; full Snapshot for a
   │ (applies each via apply_remote)           │  space it didn't advertise
   │                                           │
   │      OpLogBatch { records, is_last:true } │  #2481 audit tail: op records
   ◄──────────────────────────────────────────┤  the puller lacks, when there
   │ (ingests each via insert_replicated_op)   │  are any
   │                                           │
   │ SyncComplete { last_hash }                │  puller records synced_at +
   ├──────────────────────────────────────────►  peer_refs bookmark; the
   │              [ file-transfer phase ]      │  streamer does not (#610)
```

(When the puller lacks no op records, no `OpLogBatch` is appended and the last
`LoroSync` carries `is_last:true`.)

Mechanics worth pinning:

- The initiator sends the session's only `HeadExchange`. The responder checks it
  against `expected_remote_id`. `handle_incoming_sync_inner` sets it **only** from a peer row already bound
  to the handshake-authenticated `EndpointId`, where it is authoritative, and
  the FSM then rejects a `HeadExchange` that disagrees with it. It is
  deliberately *not* set from the heads-derived id: the first non-self head is
  not reliably the peer's own identity, so a mismatch would false-fail a
  legitimate multi-device peer. With it unset — during the pairing window, or
  before a migrated install has re-bound — the FSM falls back to the
  heads-derived id.
- Authorization happens **before** the frame is dispatched, not before it is
  received. The responder's caller does `recv → authorize → dispatch`: it reads
  the opening frame itself, checks the unpaired-device gate, the #855 proof and the per-peer lock, and only then
  hands the frame to `run_session` as `Role::Responder { opening }`. The driver
  never reads an opening frame of its own, so there is no path by which one
  reaches `handle_message` unauthorized. The order cannot be
  tightened further: the #855 proof rides *inside* `HeadExchange`, so for an
  unpaired peer there is nothing to authorize against until the frame arrives.
- A first message that is not a `HeadExchange` is rejected outright before any
  of the above.
- On receiving the `HeadExchange`, the responder calls
  `head_exchange_outgoing_loro`, which builds one `LoroSync` per registered
  space — an incremental `Update` against the initiator's advertised
  version vector for that space, or a full `Snapshot` for a space the
  initiator didn't advertise (#1230) — and queues all but the first into
  `pending_loro_messages`. The driver loop drains the queue via
  `next_message()` after each `handle_message`. Each `LoroSync` travels as a
  `LoroSyncChunked` header frame and its raw bytes (`transport::session`).
- #2481 audit tail: `head_exchange_outgoing_loro` also queues the op records the puller lacks
  (`collect_ops_for_peer` → `batch_ops_for_wire`) into `pending_op_batches`,
  drained after the `LoroSync` messages by the same `next_message()` loop. The
  `is_last` flag moves to the final message across *both* queues, so the puller
  completes only after state deltas AND audit records have arrived.
- Empty-stream short-circuit: a responder with zero registered spaces
  replies `SyncComplete` directly from `ExchangingHeads` rather than
  emitting a zero-byte `LoroSync`; the initiator (which never streamed)
  records the pull.
- `is_last: true` on the final per-space `LoroSync` drives the initiator to
  `Complete` and prompts its `SyncComplete`, which carries the local head
  hash and is recorded into `peer_refs` inside a single `BEGIN IMMEDIATE`
  transaction (`upsert_peer_ref_in_tx` + `complete_sync_in_tx`).
- `synced_at` bookkeeping is puller-only (#610): a responder that streamed
  must not advance `synced_at` for the initiator, or it would starve the
  reverse-direction session's scheduling.

### Reconnect flow

There is no separate reconnect message. A reconnect is simply a new session
that reuses the previously bound key and the `peer_refs` bookmark:

- The daemon (`daemon_loop`) reconnects on a discovery event, a debounced
  change trigger, or a periodic resync tick. A dial names the peer's bound
  `peer_refs.endpoint_id`; every address mDNS advertised goes into the
  `EndpointAddr` at once and iroh races them under a single `CONNECT_TIMEOUT`.
  If mDNS cannot resolve the peer, the fallback needs the cached
  `peer_refs.last_address` **and** a bound `endpoint_id` — an address without a
  key resolves a peer nothing can dial; with the internet fallback on, a bound
  key alone suffices. An announcement whose key disagrees with
  the bound one is refused rather than re-bound.
- The session itself is identical to the normal flow above: a fresh
  `HeadExchange` advertises the current frontier, and the delta is whatever
  has accumulated since the last `SyncComplete` bookmark. The protocol is
  stateless between sessions — the `last_hash` / per-space engine state in
  the DB is the only carried-over context.

### Snapshot-fallback flow

This catch-up is a **Loro-snapshot merge**, not a wipe-and-replace (#2503).
When the responder cannot satisfy the initiator's version vectors with a delta
replay, the session exits the delta loop in `ResetRequired` and hands
off to `snapshot_transfer.rs`. The responder ships its per-space `LoroDoc`
snapshots (the engine's truth) and the initiator *merges* them into its own
engine, then reprojects SQL from the merged state. The initiator's unsynced
local content **survives** (#2474).

The initiator runs `try_receive_snapshot_catchup` (which dispatches on the
first message); the responder runs `try_offer_loro_snapshot_catchup`.

```text
Initiator                                  Responder
   │ HeadExchange { heads, loro_vvs }          │
   ├──────────────────────────────────────────►
   │                                           │  check_reset_required == true
   │      ResetRequired { reason }             │  (own-lineage VV loss, #2502)
   ◄──────────────────────────────────────────┤
   │ (delta loop breaks; both enter sub-flow)  │
   │                                           │  for each registered space:
   │                                           │    prepare_outgoing(None) →
   │                                           │    LoroSyncMessage::Snapshot
   │   LoroSync { Snapshot, is_last } × spaces │  send_sync_message (header
   ◄──────────────────────────────────────────┤   frame, then raw bytes)
   │ apply_remote() per space:                 │
   │   engine.import(snapshot)  ← MERGE        │
   │   reproject changed blocks → SQL          │
   │ (unsynced local content preserved)        │
   │ advance peer_refs.last_hash (a PULL;      │
   │   NO reset_count bump, NO engine wipe)    │
```

Notes:

- The responder always sends **full snapshots** (`prepare_outgoing` with
  `peer_vv = None`): `ResetRequired` means the initiator's VV is unreachable,
  so an incremental `Update` could not be applied — a full snapshot merges
  cleanly against any receiver state.
- No covering check or reject message is needed: a Loro merge is monotonic
  (it never rolls the receiver back).
- If the responder has no exportable space state, it sends a terminal
  `SyncComplete` and the session closes with no catch-up (a non-progress
  event; the next scheduled sync retries).
- A snapshot is a `LoroSync` like any other: a `LoroSyncChunked` header frame
  followed by the raw bytes (`transport::session`), bounded by
  `MAX_LORO_SYNC_PAYLOAD_SIZE` (256 MB) on both ends.
- No `op_log` wipe, no engine registry reload, no peer-epoch bump: the merge
  is applied against the live engines in place.
- The initiator's wait for each snapshot ends on the session's cancel flag
  (`cancel_sync`). A snapshot that has arrived merges whole first, and the
  spaces merged before the cancel stay merged.

#### Fate of the initiator's local state (#2474)

The Loro-merge path is the only catch-up path, and it is **not** a reset: the
initiator's unsynced local content is preserved by Loro's merge semantics. A
responder always streams `LoroSync { Snapshot }`;
`try_receive_snapshot_catchup` accepts that and nothing else. The one way to
lose local history (page history, activity feed, undo/redo, per-op origin
attribution) is op-log compaction past its retention window (default 90 days),
documented in [`crdt-and-recovery.md § Op-log compaction`](crdt-and-recovery.md).

## Version-vector format and exchange

The version vector is Loro-internal and opaque to the wire layer. The type
alias `LoroVersionVector = Vec<u8>` (`loro_sync_types.rs`) carries the output
of Loro's `VersionVector::encode()`; only the engine decodes it.

How peers compare and request missing ops:

- **Sender** (`loro_sync::prepare_outgoing`): with `peer_vv == None` it
  exports a full `Snapshot`; with `peer_vv == Some(vv)` it exports an
  `Update` covering ops since `vv` (`export_update_since`) and stamps
  `from_vv = vv` onto the message. The orchestrator drives `peer_vv` per space from the initiator's
  advertised version vectors. The initiator collects its per-space VVs
  (`collect_local_loro_vvs`) and ships them in `HeadExchange.loro_vvs`; the
  responder looks up each space's advertised vv and passes
  `peer_vv = Some(vv)` to emit an incremental `Update`. For a space the
  initiator did not advertise, the responder falls back to the peer's
  **persisted** frontier from `peer_refs.loro_vv_bytes` (the vv it advertised
  at the last completed session, #2502/#610) as the export floor, and only
  when neither is available does it ship a full `Snapshot` (`peer_vv = None`)
  (`src-tauri/agaric-sync/src/sync_protocol/session_state_machine.rs`, `loro_sync.rs`).
- **Receiver** (`loro_sync::apply_remote`): for an `Update`, before any
  engine import it reads the local engine's current version vector
  (`version_vector()`) and runs `classify_from_vv_reachability` against the
  message's `from_vv`. "Reachable" means: for every `(peer_id, counter)`
  entry in `from_vv` (counter `0` entries skipped), the local vv has an entry
  for the same `peer_id` with a counter `>=` the peer's. A `Snapshot` skips
  this check and imports unconditionally.
- If any entry is missing or the local counter lags, the update cannot be
  applied without losing ops; the receiver short-circuits with
  `ApplyOutcome::SnapshotFallbackRequested` (next section) rather than let
  the engine surface an opaque decode error.

`LORO_SYNC_PROTOCOL_VERSION` (`u8`, currently `1`) versions the envelope
carrying these bytes, distinct from Loro's own binary format version on the
payload. Bumping it is a deliberate wire-format break; a `#[cfg(test)]` test
in `loro_sync_types.rs` pins the constant and the serde round-trip shape.

## `SnapshotFallbackRequested`

`SnapshotFallbackRequested` is a variant of `ApplyOutcome`
(`src-tauri/agaric-sync/src/sync_protocol/loro_sync.rs`), the return type of
`apply_remote`:

```text
ApplyOutcome::Imported { space_id: SpaceId, changed_blocks: Vec<BlockId>,
                         changed_page_ids: Vec<String>, kept: Vec<KeptLocalText>,
                         changed_property_defs: usize }
ApplyOutcome::SnapshotFallbackRequested { space_id: SpaceId, reason: String }
```

**Trigger.** It is returned only for a `LoroSyncMessage::Update` whose
`from_vv` fails the reachability check above — i.e. the peer's declared
floor is ahead of (or concurrent with) the receiver's `oplog_vv()`. The
engine import is **not** attempted; no SQL transaction is opened, so the miss
is side-effect-free.

**Handling.** The orchestrator's `LoroSync` dispatch matches this outcome and
translates it into a `SyncMessage::ResetRequired { reason }` reply (with the
space id folded into `reason`), transitioning the session to
`SyncState::ResetRequired`. From there it is identical to the
own-lineage-loss path: the daemon layer drives the snapshot catch-up sub-flow
described in [Snapshot-fallback flow](#snapshot-fallback-flow), so both cases
share one recovery path.

## Attachment-transfer sub-protocol

After the delta phase reaches `Complete`, the session runs a bidirectional
attachment transfer (`src-tauri/agaric-sync/src/sync_files.rs`). It is driven directly
off the wire by `run_file_transfer_initiator` / `run_file_transfer_responder`
and never enters the per-session orchestrator. File-transfer failure is
non-fatal — it is logged and does not abort the (already-successful) sync.

The exchange runs in two halves so each side can pull missing attachments. In
each half the puller sends `FileRequest`, the pusher answers with a
`FileOffer` + binary frames + a `FileReceived` ACK per file, and ends with
`FileTransferComplete`:

```text
Side A (puller)                            Side B (pusher)
   │ FileRequest { attachment_ids }           │  (ids A is missing)
   ├──────────────────────────────────────────►
   │      FileOffer { attachment_id,           │  per requested file
   │                  size_bytes, blake3_hash }│
   ◄──────────────────────────────────────────┤
   │      <size_bytes of raw stream bytes>     │  send_bulk, streamed off disk
   ◄──────────────────────────────────────────┤  hash verified as it arrives
   │ FileReceived { attachment_id }            │  ACK: file stored, or skipped
   ├──────────────────────────────────────────►
   │                 ...                       │
   │      FileTransferComplete                 │  sentinel: no more files
   ◄──────────────────────────────────────────┤
   │ (roles swap: B pulls, A pushes)           │
```

Mechanics:

- `FileOffer` carries `size_bytes` and the `blake3_hash` ahead of the bytes.
  The receiver cross-checks `size_bytes` against its own attachments DB row
  and skips the file on disagreement, and verifies the running
  `blake3` hash as it streams chunks to a `<final>.tmp-<random>` file before
  the atomic rename; bytes that fail it are skipped too. The optional `content_hash` (#1993) mirrors
  `blake3_hash` so a future receiver can reason about content-addressing
  independently of the transfer hash; the actual skip-transfer decision is
  taken receiver-side in `find_missing_attachments` — a file whose hash
  already has a local blob is never requested, so it is never offered.
- The `add_attachment` op carries the bytes' `content_hash` (#5728), so a
  row a peer added holds the hash it was added with. That is what lets
  `find_missing_attachments` link bytes the device already holds under
  another attachment instead of requesting them, and it is what an offer is
  held to: a `blake3_hash` that differs from the row's hash is refused before
  any byte is stored or a blob is linked, and the file is skipped. A row with no hash accepts the offer's own hash.
- Binary data rides the same QUIC stream as the JSON control messages, copied
  through one `BULK_COPY_BYTES` (5 MB) buffer. A zero-length file sends **no bytes at all**.
- `FileReceived` tells the sender to move on to the next file. It follows a
  file that was written and hash-verified, and equally one the receiver
  skipped (no row for it, a size or hash it refuses, a temp file that could
  not be opened or committed): the offered bytes are drained and nothing is
  stored. A skipped file is still missing, and the files after it in the round
  transfer meanwhile. An error while the bytes themselves are being read or
  written still ends the file phase.
- A file refused for its size or hash is left out of the next `FileRequest` to
  the peer that offered it: that peer's copy is damaged, and every request
  would have it sent in full to be discarded. The record is memory only
  (`sync_files::RefusedOffers`, one per peer in `SyncScheduler`) and names the
  row's size and hash the offer was refused against, so the file is asked for
  again from another peer, once its row's size or hash changes, from the
  same peer after a press on Sync, and from every peer after a restart. A file skipped for any other reason is requested again
  by the next sync.
- `FileTransferComplete` concludes one half; a side with nothing to offer
  still sends it (and an empty `FileRequest` means "I need nothing").
- The `cancel` flag is checked between files so a large transfer can be
  aborted mid-stream.

### Binary-frame transfer

Attachment files use the bulk path in
`src-tauri/agaric-sync/src/transport/bulk.rs`; a snapshot is a `LoroSync`, whose
raw bytes `transport::session` reads (see
[`SyncMessage::LoroSyncChunked`](#syncmessagelorosyncchunked)). There is no chunking layer: a QUIC
stream is a reliable, ordered, flow-controlled byte stream, so `send_bulk` copies
the payload straight onto the same bi-stream the JSON control messages use, and
`recv_bulk` reads exactly `size_bytes` back off it.

What the layer owes the protocol:

- **It bounds before it trusts.** `total_size` comes from the peer and is checked
  against a caller-supplied cap *before* any read. The two caps (this and
  `transport::session`'s prefix refusal) look redundant and are not, because the session cap bounds a frame and this one
  bounds a declared transfer.
- **Allocation is constant, not proportional.** Every read is sized from the fixed
  `BULK_COPY_BYTES` buffer's own length rather than from a constant, so an
  over-sized allocation surfaces as an over-sized *request* — the property is
  pinned at the trait seam rather than by an allocator probe, which would not have
  caught it (an 8 GB `alloc_zeroed` is lazily mapped on an overcommitting kernel).
- **Progress is cumulative and ticked per 5 MB buffer**, not per read: a QUIC
  stream returning 64 KB at a time would otherwise turn one buffer into dozens of
  Tauri events. A zero-size transfer still ticks once.
- **`BULK_IDLE_TIMEOUT` (180 s) is an idle bound reset per read**, not a bound on
  the whole transfer — a cap-sized attachment does not have to fit in 180 s.

Overrun is not detected: the loop never requests more than it is still owed,
so a peer's surplus bytes stay in the stream and corrupt the next frame's length
prefix instead of being named (#3489, declined).

## See also

- [`sync-and-network.md`](sync-and-network.md) — high-level sync design,
  discovery, pairing, transport, daemon, backoff, `peer_refs`.
- [`crdt-and-recovery.md`](crdt-and-recovery.md) — the Loro engine and
  snapshot atomicity.
- [`docs/features/sync.md`](../features/sync.md) — user-facing perspective.
