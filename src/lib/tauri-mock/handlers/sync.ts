/**
 * Tauri mock handlers -- Peer sync/pairing and MCP status/control.
 *
 * Split out of the former monolithic `handlers.ts`. Every handler
 * body below is UNCHANGED from the original -- only relocated. Shared
 * mutable mock state (`blocks`, `opLog`, `properties`, ...) and cross-domain
 * helpers come from `./shared` / `@/lib/tauri-mock/seed`, the single source
 * every domain module reads and writes -- there is no per-domain copy of any
 * store.
 */

import {
  EVENT_SYNC_PAIRED,
  type McpAgent,
  type McpAgentMode,
  type ValidationCode,
} from '@/lib/bindings'
import { compareNocase, compareUtf8Bytes, foldAsciiUppercase } from '@/lib/sqlite-collation'
import { emitEvent } from '@/lib/tauri-mock/events'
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
  peerRefs,
  pendingPairing,
  syncQuarantine,
} from '@/lib/tauri-mock/seed'

/** `MAX_QUARANTINED_SYNC_SLOTS` in `commands/sync_cmds.rs`. */
const MAX_QUARANTINED_SYNC_SLOTS = 100

/** A picture of a QR code that scans as nothing: three finder squares and fixed modules. */
function mockQrSvg(): string {
  const size = 21
  let path = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // The distance to the nearest finder's centre: rings 2 and 4 are its light gaps.
      const ring = Math.min(
        ...[
          [3, 3],
          [size - 4, 3],
          [3, size - 4],
        ].map(([cx = 0, cy = 0]) => Math.max(Math.abs(x - cx), Math.abs(y - cy))),
      )
      const dark = ring <= 4 ? ring !== 2 && ring !== 4 : (x * x * 3 + x * y * 5 + y * 7) % 11 < 5
      if (dark) path += `M${x} ${y}h1v1h-1z`
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="-2 -2 25 25" shape-rendering="crispEdges"><rect x="-2" y="-2" width="25" height="25" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
}

/** #4549 — the `app_settings` key `get_sync_relay_settings_inner` reads; `'1'` = on. */
const INTERNET_RELAY_KEY = 'sync.internet_relay'

/** How long after a `confirm_pairing` the other device "answers": a wait worth showing. */
const PAIRING_ANSWER_MS = 2000

/** The other device answers: its row is bound and the backend says the pairing completed. */
function completePairing(): void {
  pendingPairing.timer = undefined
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
    // The mock's local override is unset, exactly as a real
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
  emitEvent(EVENT_SYNC_PAIRED, { type: 'paired', remote_device_id: peerId })
}

/** The other device answers the pairing under way, if it has not yet, for a test the wait is no part of. */
export function answerMockPairing(): void {
  if (pendingPairing.timer === undefined) return
  clearTimeout(pendingPairing.timer)
  completePairing()
}

// `list_peer_refs` is `ORDER BY synced_at DESC` on the backend; SQLite sorts
// NULLs last under DESC, so a never-synced peer sorts after every synced one.
function bySyncedAtDesc(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const sa = a['synced_at'] as number | null
  const sb = b['synced_at'] as number | null
  if (sa == null) return sb == null ? 0 : 1
  if (sb == null) return -1
  return sb - sa
}

// A pairing act, in EITHER role, makes the same durable write:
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

// `confirm_pairing` does NOT compare the typed passphrase against anything
// held locally, on the backend either — the joiner arms a local "pending
// pairing" proof from whatever the user typed, and a WRONG passphrase is only
// discovered later, on the wire, when the two devices' proofs fail to match
// during the actual sync handshake. So a resolved promise from this handler
// does NOT mean the passphrase was correct — it means a confirm request was
// accepted for processing. There is no `pairing.passphrase.mismatch` tag; the
// backend never emits it.
//
// Modelling that wire-level proof mismatch is out of scope for this
// single-process browser mock — there is no peer transport for a wrong
// passphrase to fail against. If a sync/connect mock handler ever grows a
// notion of a remote peer, THAT is where a wrong-passphrase failure belongs,
// not here. Every input, right or wrong, empty or garbage, pairs: a moment
// after the confirm, never inside it, a peer row appears and `sync:paired`
// goes out, the one signal the FE may treat as success. Dev mode and E2E
// consequently exercise the waiting state and its success resolution; they
// cannot exercise rejection. That path is covered at the unit layer
// (`PairingDialog.test.tsx`, via the `useSyncStore` error signal).
//
// `confirm_pairing` also does NOT require a prior `start_pairing` call on
// this device: such a guard would be satisfiable only by a device that had
// itself called `start_pairing` — i.e. only by a host — so every pure joiner
// would fail on every real attempt. The FE's own "Pair disabled while any
// word is empty" is a pure client-side affordance and never reaches this
// handler.
export const syncHandlers = {
  // `ORDER BY synced_at DESC`, and SQLite sorts NULLs last under DESC. The
  // mock answered insertion order until `query_peer_refs.json` pinned the
  // sort; `toSorted` is stable, so ties keep insertion order.
  // Copies, as the wire delivers: a live row that `update_peer_name` or
  // `set_peer_address` mutates keeps its identity, so a memoized row render
  // keeps showing the old values.
  list_peer_refs: () =>
    Array.from(peerRefs.values(), (row) => ({ ...row })).toSorted(bySyncedAtDesc),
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
    // The HOST half is a pairing act too.
    clearUnpairedFlagsOnPairingAct()
    // No device ever answers the mock's host half: a spec that needs one emits
    // `sync:paired` itself.
    // The mock binds no endpoint, so its code is the passphrase-only v1 shape.
    return {
      passphrase: 'alpha bravo charlie delta',
      qr_svg: mockQrSvg(),
      pairing_code: '{"v":1,"passphrase":"alpha bravo charlie delta"}',
    }
  },
  confirm_pairing: () => {
    clearTimeout(pendingPairing.timer)
    pendingPairing.timer = setTimeout(completePairing, PAIRING_ANSWER_MS)
    // And the one durable write anything READS.
    clearUnpairedFlagsOnPairingAct()
  },
  cancel_pairing: () => {
    // Cancelling disarms this device's pending-pairing marker on
    // the real backend (`cancel_pairing_inner` deletes the row), so nothing
    // can pair against it afterwards. The mock's stand-in for that armed
    // marker is the answer still to come, so cancel must stop it too.
    clearTimeout(pendingPairing.timer)
    pendingPairing.timer = undefined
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

  // MDNS-status backfill. The mock environment has no real mDNS
  // service, but its peer discovery is simply out of scope (not disabled)
  // — so the mock reports the healthy default the same way a real device
  // with working mDNS would.
  get_mdns_status: () => ({ disabled: false, reason: null }),

  // Internet-facing-bind status. The mock has no QUIC endpoint and
  // therefore no bind at all, which reports the same way a device on an
  // ordinary private LAN does: nothing to warn about.
  get_bind_exposure_status: () => ({ internet_facing: null }),

  // The mock has no QUIC endpoint, which reads as a daemon that has
  // bound nothing: no address row.
  get_local_sync_address: () => null,

  // The OS network-block status the pairing UI reads once it is
  // subscribed to `sync:network_blocked`.
  // Android's per-uid background firewall has no analogue in the mock (or on
  // any desktop host), so the honest answer is the one a device the OS has
  // said nothing about gives: not blocked, and therefore no banner key.
  get_os_network_block_status: () => ({ blocked: false, reason_key: null }),

  // Mirrors `get_sync_relay_settings_inner` / `set_sync_relay_settings_inner`:
  // one device-local `app_settings` row, off by default. Read through
  // the `appSettings` map so a fixture's `seed.app_settings` reaches it.
  get_sync_relay_settings: () => ({
    enabled: appSettings.get(INTERNET_RELAY_KEY) === '1',
  }),

  set_sync_relay_settings: (args) => {
    const a = args as { settings?: { enabled?: unknown } }
    appSettings.set(INTERNET_RELAY_KEY, a.settings?.enabled === true ? '1' : '0')
    return undefined
  },

  // Mirrors `list_quarantined_sync_slots_inner`: a validated limit,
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

  // Mirrors `readmit_quarantined_sync_slot_inner`: the row leaves the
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
    // The backend takes what parses as a `SocketAddr` with a non-zero port: an
    // IP address, v6 in brackets, and never a hostname.
    const cut = address.lastIndexOf(':')
    const host = cut === -1 ? '' : address.slice(0, cut)
    const rawPort = cut === -1 ? '' : address.slice(cut + 1)
    // Stricter than `Number`: the backend takes DIGITS only, so `80.0`, ` 80`,
    // `0x50` and `1e3` are refused there and would all parse here without the
    // digits test.
    const port = /^\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN
    const isIp = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:.]+\])$/.test(host)
    if (!isIp || !Number.isInteger(port) || port <= 0 || port > 65535) {
      throw validationRejection(`invalid peer address '${address}': expected IP:port`)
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
    listening: mcpEnabled.on,
    active_connections: 0,
  }),

  mcp_set_enabled: (args) => {
    const a = args as Record<string, unknown>
    mcpEnabled.on = (a['enabled'] as boolean) ?? false
    return mcpEnabled.on
  },

  mcp_disconnect_all: returnNull,

  // Activity-ring read surface. The mock server has no agent
  // traffic, so the recent-activity feed is always empty.
  get_mcp_recent_activity: () => [],

  // The device-local `mcp_agents` rows (`commands/mcp_agents.rs`).
  // `ORDER BY name, id`, and the name column is NOCASE.
  list_mcp_agents: () =>
    Array.from(mcpAgents.values(), (agent) => ({ ...agent })).toSorted(
      (a, b) => compareNocase(a.name, b.name) || compareUtf8Bytes(a.id, b.id),
    ),

  // Checks in the backend's order: the name, the spaces, then the clash the
  // insert's `ON CONFLICT(name)` finds. `SpaceId` uppercases on the wire.
  create_mcp_agent: (args) => {
    const a = args as {
      name: string
      mode: McpAgentMode
      spaceIds: string[] | null
      readOnlySpaceIds: string[]
    }
    const name = validAgentName(a.name)
    const spaceIds = a.spaceIds?.map((id) => id.toUpperCase()) ?? null
    if (spaceIds?.length === 0) {
      throw validationRejection('an agent needs at least one space, or every space')
    }
    const dead = spaceIds?.find((id) => !isLiveSpace(id))
    if (dead !== undefined) {
      throw validationRejection(`space ${dead} does not exist`)
    }
    const readOnlyIds = a.readOnlySpaceIds.map((id) => id.toUpperCase())
    const splits =
      a.mode === 'read_write' &&
      readOnlyIds.every((id) => spaceIds?.includes(id)) &&
      spaceIds?.some((id) => !readOnlyIds.includes(id))
    if (readOnlyIds.length > 0 && splits !== true) {
      throw validationRejection(
        "the spaces an agent only reads are some, not all, of a read-write agent's",
      )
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
      read_only_space_ids: readOnlyIds,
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
