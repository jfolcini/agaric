import type { PeerRef } from '@/lib/bindings'
import { peerName } from '@/lib/peer-display-name'

/**
 * The last time anything synced between us and a peer, in backend epoch-ms,
 * or `null` when nothing ever has.
 *
 * A sync session is one-directional: `synced_at` is the last time we pulled
 * from the peer and `streamed_at` the last time it pulled from us, and neither
 * session touches the other's column (the scheduler measures staleness from
 * `synced_at` alone). The later of the two orders the list and answers "when
 * did anything last sync" for the app as a whole. A device's own row shows
 * both, since the later one hides a direction that stopped (`PeerSyncTimes`).
 */
export function lastSyncActivityAt(peer: PeerRef): number | null {
  const { synced_at: synced, streamed_at: streamed } = peer
  if (synced == null) return streamed
  if (streamed == null) return synced
  return Math.max(synced, streamed)
}

/**
 * Total-order comparator for a rendered peer list.
 *
 * Sort intent: named devices first (alphabetical by name), then unnamed
 * devices ordered by most-recently-synced first. Every branch returns a
 * consistent numeric -1/0/1 and the keys are layered so the relation is
 * total and transitive (no comparator returns 0 unless two rows are truly
 * indistinguishable on all keys), which keeps the sort well-defined and
 * stable across engines.
 *
 * Keys, in priority order:
 *  1. has-name  (named before unnamed) : `peerName`, so a peer-supplied
 *     name counts as named
 *  2. display name, localeCompare (named only — both unnamed skip this)
 *  3. last sync activity desc (never => -Infinity, sorts last)
 *  4. peer_id, localeCompare (stable, deterministic final tiebreak)
 *
 * Key 3 is [`lastSyncActivityAt`] — `MAX(synced_at, streamed_at)` —
 * not `synced_at`. A device that only ever succeeds as RESPONDER never
 * advances `synced_at` (the streamer must not touch it), so sorting on
 * `synced_at` alone buried an actively-syncing peer at the bottom of the list
 * with the peers that genuinely never synced.
 *
 * # Why this lives here rather than at a call site
 *
 * `list_peer_refs` ends `ORDER BY synced_at DESC`, and SQLite sorts NULLs last
 * under DESC — so the backend order has exactly the defect above baked in, and
 * *every* surface that renders that list has to re-sort to undo it. The
 * comparator is therefore shared rather than owned by one component: the
 * device list (`DeviceManagement`) and the pairing dialog's list
 * (`PairingPeersList`) both apply it, so a responder-only peer cannot sort by
 * its activity on one surface and to the bottom on the other.
 *
 * The SQL was deliberately left alone. Its remaining consumers
 * (`should_start_active`, `peer_is_bound_to_another_key`,
 * `list_peer_refs_or_empty`) are all order-agnostic set/emptiness reads, the
 * display order they would need is not expressible as one `ORDER BY` anyway
 * (key 1 is the device *name*), and rewriting the query would touch the
 * offline `.sqlx` caches for no behavioural gain.
 */
export function comparePeers(a: PeerRef, b: PeerRef): number {
  // "has a name" is the DISPLAY precedence, not the `device_name`
  // column. A peer that told us its hostname is a named device — it renders as
  // "javier-thinkpad", not as hex — so sorting it with the anonymous rows would
  // put a legible name at the bottom of the list under the UUIDs. Sorting on
  // the same string the row renders is what keeps this key meaning what the
  // user sees.
  const aName = peerName(a)
  const bName = peerName(b)

  // 1. named devices before unnamed
  if ((aName != null) !== (bName != null)) return aName != null ? -1 : 1

  // 2. both named: alphabetical by name
  if (aName != null && bName != null) {
    const byName = aName.localeCompare(bName)
    if (byName !== 0) return byName
  }

  // 3. most-recent activity first (null => never synced => last)
  const aSynced = lastSyncActivityAt(a) ?? Number.NEGATIVE_INFINITY
  const bSynced = lastSyncActivityAt(b) ?? Number.NEGATIVE_INFINITY
  if (aSynced !== bSynced) return aSynced > bSynced ? -1 : 1

  // 4. deterministic final tiebreak so the order is total
  return a.peer_id.localeCompare(b.peer_id)
}
