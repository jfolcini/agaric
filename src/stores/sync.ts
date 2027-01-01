/**
 * Sync store: the sync lifecycle (idle, syncing, waiting, error, offline),
 * connected peers, op counters, and each peer's in-flight session progress.
 * Add a `state` member only together with something that writes it.
 */

import { create } from 'zustand'

import type { SyncProgressUpdate } from '@/lib/bindings'

/** `waiting`: a paired device is away, which is no failure. */
export type SyncState = 'idle' | 'syncing' | 'waiting' | 'error' | 'offline'

export interface PeerInfo {
  peerId: string
  lastSyncedAt: string | null
  resetCount: number
  /** What the user calls the device (`peerName`), or `null` when unnamed. */
  name: string | null
}

/**
 * What one peer's running session has reported so far, keyed by peer id in
 * `peerProgress`. Ops come first; the attachment exchange follows a completed
 * op sync, one `receiving` and one `sending` pass, each with its own totals.
 */
export type PeerSyncProgress =
  | { phase: 'ops'; opsSent: number; opsReceived: number }
  | {
      phase: 'sending' | 'receiving'
      filesDone: number
      filesTotal: number
      bytesDone: number
      bytesTotal: number
    }

/**
 * The op states a session ends on, or that say none started: `in_progress` for a
 * dial skipped because the peer's own session is running, `not_found` for a peer
 * that is away.
 */
const TERMINAL_OP_STATES: ReadonlySet<string> = new Set([
  'complete',
  'error',
  'in_progress',
  'not_found',
])

/**
 * `null` ends the peer's progress: a terminal op state, or the file exchange's
 * `complete` or `failed` tick.
 */
function toPeerProgress(update: SyncProgressUpdate): PeerSyncProgress | null {
  if (update.kind === 'sync') {
    if (TERMINAL_OP_STATES.has(update.state)) return null
    return { phase: 'ops', opsSent: update.ops_sent, opsReceived: update.ops_received }
  }
  if (update.phase !== 'sending' && update.phase !== 'receiving') return null
  return {
    phase: update.phase,
    filesDone: update.files_done,
    filesTotal: update.files_total,
    bytesDone: update.bytes_done,
    bytesTotal: update.bytes_total,
  }
}

interface SyncStore {
  state: SyncState
  error: string | null
  /** The device whose `sync:error` set `error`; `null` when none was named. */
  errorPeerId: string | null
  /**
   * The failure of each device whose last sync failed, the latest one last. It
   * stays through every other device's syncs: `dropPeerErrors`, `setWaiting` for
   * that device and `setPeers` without it are what end it.
   */
  peerErrors: Record<string, string>
  /** The peer the `waiting` state waits for; `null` in every other state. */
  waitingFor: string | null
  /** When each device was last found away, in epoch ms: a later sync with it outdates the entry. */
  awaySince: Record<string, number>
  peers: PeerInfo[]
  /** The latest sync known: this session's, or one a paired device's row stored. */
  lastSyncedAt: string | null
  peerProgress: Record<string, PeerSyncProgress>

  /** `idle` reads as `error` while a device has one; an `error` naming a device is kept for it. */
  setState: (state: SyncState, error?: string | null, errorPeerId?: string | null) => void
  setWaiting: (peerId: string) => void
  /** Forgets the device errors `matches` picks. */
  dropPeerErrors: (matches: (peerId: string, message: string) => boolean) => void
  /** Also forgets the error of a device that is not in `peers`. */
  setPeers: (peers: PeerInfo[]) => void
  updateLastSynced: (timestamp: string) => void
  /** Also sets `waiting` for a peer the daemon says it did not find. */
  recordPeerProgress: (peerId: string, update: SyncProgressUpdate) => void
  reset: () => void
}

const INITIAL_STATE = {
  state: 'idle' as SyncState,
  error: null as string | null,
  errorPeerId: null as string | null,
  peerErrors: {} as Record<string, string>,
  waitingFor: null as string | null,
  awaySince: {} as Record<string, number>,
  peers: [] as PeerInfo[],
  lastSyncedAt: null as string | null,
  peerProgress: {} as Record<string, PeerSyncProgress>,
}

type PeerErrors = SyncStore['peerErrors']

function withoutErrors(
  peerErrors: PeerErrors,
  matches: (peerId: string, message: string) => boolean,
): PeerErrors {
  return Object.fromEntries(Object.entries(peerErrors).filter(([id, text]) => !matches(id, text)))
}

/** What the store reads with nothing running: a device's error, then a wait, then idle. */
function atRest(peerErrors: PeerErrors, waitingFor: string | null = null) {
  const latest = Object.entries(peerErrors).at(-1)
  if (latest !== undefined) {
    const [errorPeerId, error] = latest
    return { peerErrors, state: 'error' as const, error, errorPeerId, waitingFor: null }
  }
  const state: SyncState = waitingFor === null ? 'idle' : 'waiting'
  return { peerErrors, state, error: null, errorPeerId: null, waitingFor }
}

/** `peerErrors` replaces the store's; a shown error that is not in it any more goes too. */
function replacePeerErrors(s: SyncStore, peerErrors: PeerErrors) {
  const shownIsGone = s.errorPeerId !== null && !(s.errorPeerId in peerErrors)
  return shownIsGone ? atRest(peerErrors) : { peerErrors }
}

export const useSyncStore = create<SyncStore>((set, get) => ({
  ...INITIAL_STATE,

  setState: (state: SyncState, error?: string | null, errorPeerId?: string | null) => {
    set((s) => {
      if (state === 'idle') return atRest(s.peerErrors)
      const shown = {
        state,
        error: error ?? null,
        errorPeerId: errorPeerId ?? null,
        waitingFor: null,
      }
      if (error == null || errorPeerId == null) return shown
      const others = withoutErrors(s.peerErrors, (id) => id === errorPeerId)
      return { ...shown, peerErrors: { ...others, [errorPeerId]: error } }
    })
  },

  setWaiting: (peerId: string) => {
    set((s) => ({
      ...atRest(
        withoutErrors(s.peerErrors, (id) => id === peerId),
        peerId,
      ),
      awaySince: { ...s.awaySince, [peerId]: Date.now() },
    }))
  },

  dropPeerErrors: (matches) => {
    set((s) => replacePeerErrors(s, withoutErrors(s.peerErrors, matches)))
  },

  setPeers: (peers: PeerInfo[]) => {
    // A peer's stored sync time outlives a restart; this session's
    // `lastSyncedAt` starts empty.
    const listed = new Set(peers.map((p) => p.peerId))
    set((s) => ({
      ...replacePeerErrors(
        s,
        withoutErrors(s.peerErrors, (id) => !listed.has(id)),
      ),
      peers,
      lastSyncedAt: peers.reduce(
        (latest, { lastSyncedAt }) =>
          lastSyncedAt !== null &&
          (latest === null || Date.parse(lastSyncedAt) > Date.parse(latest))
            ? lastSyncedAt
            : latest,
        s.lastSyncedAt,
      ),
    }))
  },

  updateLastSynced: (timestamp: string) => {
    set({ lastSyncedAt: timestamp })
  },

  recordPeerProgress: (peerId, update) => {
    set((s) => {
      const { [peerId]: _ended, ...others } = s.peerProgress
      const progress = toPeerProgress(update)
      return { peerProgress: progress == null ? others : { ...others, [peerId]: progress } }
    })
    if (update.kind === 'sync' && update.state === 'not_found') get().setWaiting(peerId)
  },

  reset: () => {
    set({ ...INITIAL_STATE })
  },
}))
