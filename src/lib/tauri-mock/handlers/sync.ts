/**
 * Tauri mock handlers -- Peer sync/pairing and MCP status/control.
 *
 * Split out of the former monolithic `handlers.ts` (#2931). Every handler
 * body below is UNCHANGED from the original -- only relocated. Shared
 * mutable mock state (`blocks`, `opLog`, `properties`, ...) and cross-domain
 * helpers come from `./shared` / `@/lib/tauri-mock/seed`, the single source
 * every domain module reads and writes -- there is no per-domain copy of any
 * store.
 */

import type { McpAgent, McpAgentMode, ValidationCode } from '@/lib/bindings'
import { compareNocase, compareUtf8Bytes, foldAsciiUppercase } from '@/lib/sqlite-collation'
import {
  type TypedHandlers,
  appErrorRejection,
  isLiveSpace,
  notFoundRejection,
  returnNull,
  returnUndefined,
  validationRejection,
} from '@/lib/tauri-mock/handlers/shared'
import {
  appSettings,
  fakeId,
  mcpAgents,
  mcpEnabled,
  pairingPeerReveal,
  peerRefs,
  syncQuarantine,
} from '@/lib/tauri-mock/seed'

/** `MAX_QUARANTINED_SYNC_SLOTS` in `commands/sync_cmds.rs`. */
const MAX_QUARANTINED_SYNC_SLOTS = 100

/** #4549 — the `app_settings` key `get_sync_relay_settings_inner` reads; `'1'` = on. */
const INTERNET_RELAY_KEY = 'sync.internet_relay'

// #3469 (review) — how many `list_peer_refs` reads must elapse after a
// `confirm_pairing` before the mock materializes the pinned peer row.
//
// Three, because the joiner makes exactly two reads before its poll loop
// starts ticking and BOTH must still be peer-free:
//   1. the authoritative baseline snapshot `PairingDialog` takes inside
//      `executePair`'s `call`, immediately after `confirm_pairing`
//      resolves. A peer present here lands in the baseline set, so the
//      success effect can never see it as new and the wait DEADLOCKS
//      until the 5-minute TTL.
//   2. the immediate fetch `usePollingQuery` fires the instant `enabled`
//      flips true (usePollingQuery.ts:108 — the effect calls `load()`
//      before arming its interval). A peer present here resolves the wait
//      in the same frame it opened, which is the pre-#3469 "claim success
//      the moment `pair()` returned" lie wearing a poll's clothes.
// The third read is the first 2s interval tick, and that is where the
// peer legitimately appears — one full poll interval of honest waiting.
//
// ASSUMPTION this count depends on (#3499 review): the counter is mutated
// on READ, so `3` silently encodes "the pairing dialog is the only caller
// of `list_peer_refs` during the wait". True today — `DeviceManagement`'s
// load is mount/close-driven and `src/hooks/useSyncTrigger.ts:239` / `src/App.tsx:355`
// are event-driven — but any added interval refresh of the device list
// consumes a read, shifting the reveal one tick earlier and turning the
// E2E spec's "waiting state persists" assertion into an instant success.
// Add a reader, re-derive this number. Mock-only; no production risk.
const PAIRING_PEER_REVEAL_READS = 3

// `list_peer_refs` is `ORDER BY synced_at DESC` on the backend; SQLite sorts
// NULLs last under DESC, so a never-synced peer sorts after every synced one.
function bySyncedAtDesc(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const sa = a['synced_at'] as number | null
  const sb = b['synced_at'] as number | null
  if (sa == null) return sb == null ? 0 : 1
  if (sb == null) return -1
  return sb - sa
}

// #4297/#5057 — a pairing act, in EITHER role, makes the same durable write:
// `clear_unpaired_by_peer_all` drops the "this peer says we are not paired"
// flag from EVERY row, because neither role has a peer id at this point. The
// mock wrote nothing at all, so a device that had recorded a refusal kept
// prompting to re-pair straight after the user paired. The backend models it
// as one helper behind both call sites too
// (`clear_unpaired_flags_on_pairing_act`, agaric-sync/src/pairing.rs).
function clearUnpairedFlagsOnPairingAct(): void {
  for (const row of peerRefs.values()) row['unpaired_by_peer_at_ms'] = null
}

/** `mcp::agents::MAX_AGENT_NAME_LEN`: the longest agent name, in chars. */
const MAX_AGENT_NAME_LEN = 128

function agentRejection(code: ValidationCode, message: string): Error {
  return appErrorRejection({ kind: 'validation', code, message })
}

/**
 * `valid_agent_name` (`commands/mcp_agents.rs`): Rust's `trim` strips
 * `White_Space`, `is_control` is category `Cc`, and the cap counts chars.
 */
function validAgentName(raw: string): string {
  const name = raw.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
  const reason =
    name === ''
      ? 'an agent needs a name'
      : /\p{Cc}/u.test(name)
        ? 'an agent name cannot hold a control character'
        : Array.from(name).length > MAX_AGENT_NAME_LEN
          ? `an agent name is at most ${MAX_AGENT_NAME_LEN} characters`
          : null
  if (reason !== null) throw agentRejection('InvalidAgentName', reason)
  return name
}

// #3463 — the mock used to accept ANY passphrase (`confirm_pairing:
// returnUndefined`), an unconditional no-op success that hid the real bug
// (the FE unconditionally started a competing pairing session on every
// device that opened the dialog, so real two-device pairing was structurally
// impossible) from dev mode and every frontend test for months.
//
// As landed on the backend (#3463), `confirm_pairing` does NOT compare the
// typed passphrase against anything held locally — the joiner arms a local
// "pending pairing" proof from whatever the user typed, and a WRONG
// passphrase is only discovered later, on the wire, when the two devices'
// proofs fail to match during the actual sync handshake. So a resolved
// promise from this handler does NOT mean the passphrase was correct — it
// means a confirm request was accepted for processing. There is no `pairing.
// passphrase.mismatch` tag any more; the backend never emits it.
//
// Modelling that wire-level proof mismatch faithfully is out of scope for
// this single-process browser mock — there is no peer transport for a wrong
// passphrase to fail against. If a sync/connect mock handler ever grows a
// notion of a remote peer, THAT is where a wrong-passphrase failure belongs,
// not here. (#3469: this remains true — `confirm_pairing` below still
// succeeds unconditionally for any input. What #3469 adds is that a peer
// row eventually appears in the `peerRefs` mock store, mimicking the real
// TOFU pin on first authenticated connection, so the FE's post-confirm
// `list_peer_refs` poll — the honest "did the peer actually appear" signal
// — has something to observe under dev mode / E2E instead of a static
// `[]`.
//
// What this mock therefore DOES represent: the SHAPE of a successful
// outcome — a peer that was absent when the proof was armed and present a
// couple of reads later, which is the only evidence the FE is allowed to
// treat as success. What it does NOT represent: any judgement about the
// passphrase. Every input, right or wrong, empty or garbage, reaches the
// same success path here, because the thing that would distinguish them —
// a peer comparing proofs over a transport — does not exist in a
// single-process browser mock. Dev mode and E2E consequently exercise the
// waiting state and its success resolution; they cannot exercise
// rejection. That path is covered at the unit layer
// (`PairingDialog.test.tsx`, via the `useSyncStore` error signal).
//
// The reveal is deliberately NOT synchronous inside `confirm_pairing`.
// See `PAIRING_PEER_REVEAL_READS` above for why both of the joiner's
// pre-tick reads must still be peer-free — a synchronous insert breaks
// the flow in BOTH directions (instant false success, or a permanently
// deadlocked wait, depending on which side of the baseline read it lands).
//
// `confirm_pairing` also does NOT require a prior `start_pairing` call on
// this device any more. It briefly did (`pairing.no_active_session`, a
// UI-state guard), but that guard was satisfiable only by a device that had
// itself called `start_pairing` — i.e. only by a host — so it made every
// pure joiner fail on every real attempt, which is exactly the role
// confusion #3463 exists to fix. It was removed from the backend, and
// `pairing.no_active_session` is not returned by `confirm_pairing` at all
// any more (the tag itself still exists and is used elsewhere). This mock
// therefore succeeds unconditionally for any input, including an empty
// passphrase — there is no backend-side check left to model here. (The FE's
// own "Pair disabled while any word is empty" is a pure client-side
// affordance and never reaches this handler.)
export const syncHandlers = {
  list_peer_refs: () => {
    // #3469 (review) — a `confirm_pairing` arms a pending reveal; the peer
    // materializes here, on a LATER read, never inside the confirm call.
    if (pairingPeerReveal.readsRemaining > 0) {
      pairingPeerReveal.readsRemaining -= 1
      if (pairingPeerReveal.readsRemaining === 0) {
        const peerId = fakeId()
        peerRefs.set(peerId, {
          peer_id: peerId,
          last_hash: null,
          last_sent_hash: null,
          streamed_at: null,
          synced_at: null,
          reset_count: 0,
          last_reset_at: null,
          cert_hash: 'mock-cert-hash',
          // #4298: the mock's local override is unset, exactly as a real
          // freshly-paired row's is — the name below is the one the peer
          // supplied over the wire, which is what the device list now renders
          // instead of a truncated UUID. Keeping the override null is what
          // makes the mock exercise the interesting half of the precedence.
          device_name: null,
          remote_device_name: 'Paired Device',
          last_address: null,
          endpoint_id: null,
          unpaired_by_peer_at_ms: null,
        })
      }
    }
    // `ORDER BY synced_at DESC`, and SQLite sorts NULLs last under DESC. The
    // mock answered insertion order until `query_peer_refs.json` pinned the
    // sort (#3830); `toSorted` is stable, so ties keep insertion order.
    // Copies, as the wire delivers: a live row that `update_peer_name` or
    // `set_peer_address` mutates keeps its identity, so a memoized row render
    // keeps showing the old values.
    return Array.from(peerRefs.values(), (row) => ({ ...row })).toSorted(bySyncedAtDesc)
  },
  delete_peer_ref: (args) => {
    const a = args as Record<string, unknown>
    const peerId = a['peerId'] as string
    // `peer_refs` carries no tombstone, so the row goes outright — but an
    // unknown peer is NotFound rather than a silent no-op. All three writers
    // agree on that.
    if (!peerRefs.has(peerId)) throw notFoundRejection(`peer_refs (${peerId})`)
    peerRefs.delete(peerId)
  },
  get_device_id: () => 'mock-device-id-0000',

  start_pairing: () => {
    // #5057 — the HOST half is a pairing act too.
    clearUnpairedFlagsOnPairingAct()
    // Deliberately NOT arming `pairingPeerReveal`. The host's peer does arrive
    // by TOFU as well, but a reveal only materializes on the THIRD
    // `list_peer_refs` read (`PAIRING_PEER_REVEAL_READS`), so the one-read
    // fixture beside this cannot tell an armed reveal from an unarmed one.
    // Leaving it unarmed keeps the mock from asserting a claim nothing tests.
    // The mock binds no endpoint, so its code is the passphrase-only v1 shape.
    return {
      passphrase: 'alpha bravo charlie delta',
      qr_svg: '<svg></svg>',
      pairing_code: '{"v":1,"passphrase":"alpha bravo charlie delta"}',
    }
  },
  confirm_pairing: () => {
    // #3469 — arms this device's local proof, exactly as the backend does.
    // In particular it does not pin a peer: the real TOFU pin happens later,
    // on the first authenticated connection, and the joiner learns about it
    // only by re-reading `list_peer_refs`. Arming a pending reveal (rather
    // than inserting the row here) is what keeps the mock from re-asserting
    // the very claim #3469 deletes — see `PAIRING_PEER_REVEAL_READS`.
    pairingPeerReveal.readsRemaining = PAIRING_PEER_REVEAL_READS
    // #4297 — and the one durable write anything READS.
    clearUnpairedFlagsOnPairingAct()
  },
  cancel_pairing: () => {
    // #3493 — cancelling disarms this device's pending-pairing marker on
    // the real backend (`cancel_pairing_inner` deletes the row), so nothing
    // can pair against it afterwards. The mock's stand-in for that armed
    // marker is the pending peer reveal above, so cancel must clear it too.
    // Left as `returnUndefined`, the mock would keep counting down and pin
    // a peer several `list_peer_refs` reads AFTER the user cancelled —
    // dev mode and E2E would show a device pairing itself out of a
    // cancelled attempt, which is the exact behaviour #3493 removes.
    pairingPeerReveal.readsRemaining = 0
  },

  start_sync: (args) => {
    const a = args as Record<string, unknown>
    return {
      state: 'queued',
      local_device_id: 'mock-device-id-0000',
      remote_device_id: a['peerId'],
      ops_received: 0,
      ops_sent: 0,
    }
  },

  cancel_sync: returnUndefined,

  // #2506 — mDNS-status backfill. The mock environment has no real mDNS
  // service, but its peer discovery is simply out of scope (not disabled)
  // — so the mock reports the healthy default the same way a real device
  // with working mDNS would.
  get_mdns_status: () => ({ disabled: false, reason: null }),

  // #3864 — internet-facing-bind status. The mock has no QUIC endpoint and
  // therefore no bind at all, which reports the same way a device on an
  // ordinary private LAN does: nothing to warn about.
  get_bind_exposure_status: () => ({ internet_facing: null }),

  // #6526 — the mock has no QUIC endpoint, which reads as a daemon that has
  // bound nothing: no address row.
  get_local_sync_address: () => null,

  // #4035 — the OS network-block status the pairing UI reads once it is
  // subscribed to `sync:network_blocked`.
  // Android's per-uid background firewall has no analogue in the mock (or on
  // any desktop host), so the honest answer is the one a device the OS has
  // said nothing about gives: not blocked, and therefore no banner key.
  get_os_network_block_status: () => ({ blocked: false, reason_key: null }),

  // Mirrors `get_sync_relay_settings_inner` / `set_sync_relay_settings_inner`
  // (#4549): one device-local `app_settings` row, off by default. Read through
  // the `appSettings` map so a fixture's `seed.app_settings` reaches it.
  get_sync_relay_settings: () => ({
    enabled: appSettings.get(INTERNET_RELAY_KEY) === '1',
  }),

  set_sync_relay_settings: (args) => {
    const a = args as { settings?: { enabled?: unknown } }
    appSettings.set(INTERNET_RELAY_KEY, a.settings?.enabled === true ? '1' : '0')
    return undefined
  },

  // Mirrors `list_quarantined_sync_slots_inner` (#6057): a validated limit,
  // `ORDER BY quarantined_at_ms DESC, id DESC LIMIT ?`, and `total` over every
  // row. Copies, as the wire delivers.
  list_quarantined_sync_slots: (args) => {
    const limit = (args as { limit: number }).limit
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_QUARANTINED_SYNC_SLOTS) {
      throw validationRejection(
        `list_quarantined_sync_slots limit must be in [1, ${MAX_QUARANTINED_SYNC_SLOTS}]; got ${limit}`,
      )
    }
    const slots = Array.from(syncQuarantine.values(), (row) => ({ ...row }))
      .toSorted((a, b) => b.quarantined_at_ms - a.quarantined_at_ms || b.id - a.id)
      .slice(0, limit)
    return { slots, total: syncQuarantine.size }
  },

  // Mirrors `readmit_quarantined_sync_slot_inner` (#6057): the row leaves the
  // quarantine (the mock models no inbox, so the next boot's retry is the real
  // backend's), and an unknown id is NotFound.
  readmit_quarantined_sync_slot: (args) => {
    const id = (args as { id: number }).id
    if (!syncQuarantine.delete(id)) throw notFoundRejection(`quarantined sync slot ${id}`)
  },

  // ---------------------------------------------------------------------------
  // Task properties (todo/priority/due/scheduled)
  // ---------------------------------------------------------------------------

  update_peer_name: (args) => {
    const a = args as Record<string, unknown>
    const peerId = a['peerId'] as string
    const row = peerRefs.get(peerId)
    if (!row) throw notFoundRejection(`peer_refs (${peerId})`)
    // The LOCAL override only. `remote_device_name` is what the peer calls
    // itself and is deliberately left alone; a null name CLEARS the override
    // rather than storing an empty string.
    row['device_name'] = (a['deviceName'] as string | null | undefined) ?? null
  },

  // ---------------------------------------------------------------------------
  // Page alias commands
  // ---------------------------------------------------------------------------

  set_peer_address: (args) => {
    const a = args as Record<string, unknown>
    const peerId = a['peerId'] as string
    const address = a['address'] as string
    // Shape only — nothing resolves the host here. `rsplit_once(':')` on the
    // backend, so the host must be non-empty and the port a non-zero u16.
    const cut = address.lastIndexOf(':')
    const host = cut === -1 ? '' : address.slice(0, cut)
    const rawPort = cut === -1 ? '' : address.slice(cut + 1)
    // `u16::from_str` on the backend, which is stricter than `Number`: it takes
    // DIGITS only, so `80.0`, ` 80`, `0x50` and `1e3` are refused there and
    // would all parse here without the digits test.
    // `+?`: `u16::from_str` accepts a leading plus, so `host:+80` parses to 80
    // on the backend. A digits-only test refused it — the same divergence class
    // this guard exists to close, pointing the other way.
    const port = /^\+?\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN
    if (host === '' || !Number.isInteger(port) || port <= 0 || port > 65535) {
      throw validationRejection(`invalid peer address '${address}': expected host:port`)
    }
    const row = peerRefs.get(peerId)
    if (!row) throw notFoundRejection(`peer_refs (${peerId})`)
    row['last_address'] = address
  },

  // ---------------------------------------------------------------------------
  // Page links for graph view
  // ---------------------------------------------------------------------------

  get_mcp_status: () => ({
    enabled: mcpEnabled.on,
    socket_path: '/mock/agaric/mcp.sock',
    bridge_command: '/mock/agaric/agaric-mcp',
    bridge_args: [],
    foreign_path_bridge: null,
    active_connections: 0,
  }),

  mcp_set_enabled: (args) => {
    const a = args as Record<string, unknown>
    mcpEnabled.on = (a['enabled'] as boolean) ?? false
    return mcpEnabled.on
  },

  mcp_disconnect_all: returnNull,

  // #695 — activity-ring read surface. The mock server has no agent
  // traffic, so the recent-activity feed is always empty.
  get_mcp_recent_activity: () => [],

  // #5667 — the device-local `mcp_agents` rows (`commands/mcp_agents.rs`).
  // `ORDER BY name, id`, and the name column is NOCASE.
  list_mcp_agents: () =>
    Array.from(mcpAgents.values(), (agent) => ({ ...agent })).toSorted(
      (a, b) => compareNocase(a.name, b.name) || compareUtf8Bytes(a.id, b.id),
    ),

  // Checks in the backend's order: the name, the spaces, then the clash the
  // insert's `ON CONFLICT(name)` finds. `SpaceId` uppercases on the wire.
  create_mcp_agent: (args) => {
    const a = args as { name: string; mode: McpAgentMode; spaceIds: string[] | null }
    const name = validAgentName(a.name)
    const spaceIds = a.spaceIds?.map((id) => id.toUpperCase()) ?? null
    if (spaceIds?.length === 0) {
      throw validationRejection('an agent needs at least one space, or every space')
    }
    const dead = spaceIds?.find((id) => !isLiveSpace(id))
    if (dead !== undefined) {
      throw validationRejection(`space ${dead} does not exist`)
    }
    const folded = foldAsciiUppercase(name)
    if ([...mcpAgents.values()].some((agent) => foldAsciiUppercase(agent.name) === folded)) {
      throw agentRejection('DuplicateAgentName', `an agent named '${name}' already exists`)
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    const agent: McpAgent = {
      id: fakeId(),
      name,
      mode: a.mode,
      space_ids: spaceIds,
      token: `agt_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`,
      created_at_ms: Date.now(),
      last_used_ms: null,
    }
    mcpAgents.set(agent.id, agent)
    return { ...agent }
  },

  revoke_mcp_agent: (args) => {
    const id = (args as { id: string }).id
    if (!mcpAgents.delete(id)) throw notFoundRejection(`mcp agent ${id}`)
  },

  // ---------------------------------------------------------------------------
  // Trash descendant counts
  //
  // Returns a map of root_id → number of cascade-deleted descendants.
  //
  // ── Semantic divergence from the Rust backend ─────────────────────────
  // The Rust impl in `src-tauri/src/commands/blocks/queries.rs`
  // (`trash_descendant_counts_inner` → `pagination::trash_descendant_counts`)
  // uses a SQL JOIN on the root's `deleted_at` timestamp, so it counts
  // only blocks deleted in the *same cascade-batch* as the root.
  //
  // The mock here counts ALL soft-deleted descendants of the root via a
  // BFS over `parent_id`, regardless of *when* they were deleted.
  //
  // For the current Playwright e2e seed-data flows the two converge,
  // because the seed deletes whole subtrees in a single batch. Revisit
  // this if a Playwright spec ever creates mixed-batch trash state
  // (e.g. partial restore-then-redelete) — at that point the mock will
  // need to track and join on `deleted_at` like the Rust impl.
  // ---------------------------------------------------------------------------
} satisfies Pick<
  TypedHandlers,
  | 'list_peer_refs'
  | 'delete_peer_ref'
  | 'get_device_id'
  | 'start_pairing'
  | 'confirm_pairing'
  | 'cancel_pairing'
  | 'start_sync'
  | 'cancel_sync'
  | 'get_mdns_status'
  | 'get_bind_exposure_status'
  | 'get_local_sync_address'
  | 'get_os_network_block_status'
  | 'get_sync_relay_settings'
  | 'set_sync_relay_settings'
  | 'list_quarantined_sync_slots'
  | 'readmit_quarantined_sync_slot'
  | 'update_peer_name'
  | 'set_peer_address'
  | 'get_mcp_status'
  | 'mcp_set_enabled'
  | 'mcp_disconnect_all'
  | 'get_mcp_recent_activity'
  | 'list_mcp_agents'
  | 'create_mcp_agent'
  | 'revoke_mcp_agent'
>
