import { useCallback, useEffect, useRef, useState } from 'react'

import { mapBackendState, pressedSyncPeers } from '@/hooks/useSyncEvents'
import { announce } from '@/lib/announcer'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { PeerRef, SyncProgressUpdate } from '@/lib/bindings'
import { i18n } from '@/lib/i18n'
import { startSync } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { peerDisplayName, peerName } from '@/lib/peer-display-name'
import { lastSyncActivityAt } from '@/lib/peer-sync-activity'
// #3715 — moved down to `lib` when the pairing mutation queue became its
// second caller; a lib module may not import a hook (tier layering).
import { runWithTimeout } from '@/lib/promise-timeout'
import type { PeerInfo } from '@/stores/sync'
import { useSyncStore } from '@/stores/sync'

/**
 * Maps a backend `PeerRef` to the store-facing `PeerInfo` shape (#1076).
 *
 * Single source of truth for the row → store mapping so `useSyncStore.peers`
 * — consumed by `StatusPanel` (Sync panel) and `AppSidebar` (Sync row) —
 * reflects the SAME paired devices the working `PairingDialog` /
 * `DeviceManagement` components read via `listPeerRefs()`.
 *
 * The source is backend epoch-ms (or null); `PeerInfo.lastSyncedAt` is the
 * ISO-string form the store documents and its tests assert.
 *
 * #4084: it reads `MAX(synced_at, streamed_at)`, matching the device list.
 * `synced_at` alone is the puller's clock — a device that only ever succeeds
 * as responder never advances it (#610 forbids the streamer touching it), so
 * the StatusPanel and sidebar Sync row showed "never synced" for a peer that
 * was syncing on every tick.
 */
export function mapPeerRefToInfo(row: PeerRef): PeerInfo {
  const lastActivity = lastSyncActivityAt(row)
  return {
    peerId: row.peer_id,
    lastSyncedAt: lastActivity != null ? new Date(lastActivity).toISOString() : null,
    resetCount: row.reset_count,
    name: peerName(row),
  }
}

// Frontend periodic-sync cadence and exponential-backoff caps.
//
// NOTE on dual schedulers: the backend (`src-tauri/agaric-sync/src/sync_scheduler.rs`)
// runs its own per-peer exponential backoff (1s → 60s) and is the
// authoritative scheduler — it owns retries, per-peer mutexes, jitter,
// and silent rejection of redundant invocations. This frontend trigger
// is a coarse "wake the scheduler" hint at a slower cadence
// (60s → 600s on failure). The two schedulers do not coordinate: when
// the backend is mid-backoff, a scheduled `startSync()` from here dials
// nothing and resolves with state `backoff`, which is the peer waiting and
// not a failure (#6523). Only a press clears that backoff. Do not add
// cross-scheduler coordination here without first reading
// `sync_scheduler.rs` end-to-end.
const BASE_INTERVAL_MS = 60_000
const MAX_INTERVAL_MS = 600_000 // 10 minutes
const SYNC_TIMEOUT_MS = 60_000

/**
 * Returns true when the browser reports the network as offline.
 *
 * Guarded for non-browser contexts (SSR, tests without a `navigator` global).
 */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && !navigator.onLine
}

/**
 * Computes the next resync interval following an exponential-backoff policy.
 *
 * - On success (`hadFailure = false`): resets to `BASE_INTERVAL_MS`.
 * - On failure (`hadFailure = true`): doubles `current`, capped at `MAX_INTERVAL_MS`.
 */
export function computeNextSyncDelay(current: number, hadFailure: boolean): number {
  if (!hadFailure) return BASE_INTERVAL_MS
  return Math.min(current * 2, MAX_INTERVAL_MS)
}

/**
 * How a session started by `start_sync` ended, read off its channel's terminal
 * update. `reported` is a failure `sync:error` already answered, or the user's
 * own cancel: `useSyncEvents` set the store to `error` / `idle` first.
 */
type SessionEnd = 'complete' | 'failed' | 'reported'

/** `busy`: a session with the peer was already running, so none was queued (#7457). */
type PeerSyncOutcome = 'synced' | 'busy' | 'failed'

/**
 * Syncs a single peer with a timeout guard.
 *
 * #6870: while a pressed sync runs its peer is in `pressedSyncPeers`, so a
 * failure the backend reports on `sync:error` is toasted there; one it does not
 * report is toasted here.
 *
 * #6551: `start_sync` resolves once the daemon is woken, before any session
 * ran, and resolves just the same with the peer switched off. With
 * `pressed`, success is the terminal `complete` on the channel this call
 * opened, within the same `SYNC_TIMEOUT_MS`; a terminal `error` is a failure.
 * Without it (the scheduled tick, which does not answer anyone) success only
 * means the daemon was asked.
 *
 * #6523: `pressed` also tells the backend to dial a peer it is backing off
 * from, so the press reports that dial. The tick leaves the backoff alone.
 *
 * #7457: a peer the daemon is already syncing with is answered `in_progress`
 * and gets no channel, so a press is answered at once and is no failure.
 *
 * Per-peer failures are transient (network, peer-offline, timeout)
 * so the failure toast carries a Retry action that re-runs `startSync`
 * for the same peer. Permanent failures (protocol mismatch, etc.) are
 * surfaced via separate channels and not routed through this helper.
 *
 * #748: `shouldToast` lets the caller suppress the failure toast for a
 * run that has been invalidated (e.g. an Android WebView suspended the
 * sync in the background; on resume the throttled `runWithTimeout` timer
 * fires late and rejects with "Sync timeout"). A fresh resume-triggered
 * run supersedes the stale one, so surfacing its timeout would be a
 * spurious toast. Defaults to always toasting.
 */
async function syncOnePeerWithToast(
  peer: PeerRef,
  shouldToast: () => boolean = () => true,
  pressed = false,
): Promise<PeerSyncOutcome> {
  const peerId = peer.peer_id
  if (pressed) pressedSyncPeers.add(peerId)
  try {
    const store = useSyncStore.getState()
    let endSession: (ending: SessionEnd) => void = () => {}
    const sessionEnd = new Promise<SessionEnd>((resolve) => {
      endSession = resolve
    })
    const run = async (): Promise<SessionEnd | 'busy'> => {
      const onProgress = (update: SyncProgressUpdate) => {
        store.recordPeerProgress(peerId, update)
        if (update.kind === 'sync') {
          const unanswered = useSyncStore.getState().state === 'syncing'
          // The terminal `error` follows the `sync:error` event of the same outcome
          // (`useSyncEvents`), which set `error` for a failure and `idle` for a cancel
          // (#5739): it must not undo that. It only ends a `syncing` no event ended,
          // a failure whose report was suppressed (#4120).
          if (update.state !== 'error' || unanswered) {
            store.setState(mapBackendState(update.state))
          }
          store.setOpsReceived(update.ops_received)
          store.setOpsSent(update.ops_sent)
          if (update.state === 'complete') endSession('complete')
          if (update.state === 'error') endSession(unanswered ? 'failed' : 'reported')
        }
      }
      const { state } = await startSync(peerId, onProgress, pressed)
      if (state === 'in_progress') return 'busy'
      return pressed ? sessionEnd : 'complete'
    }
    const ending = await runWithTimeout(run(), SYNC_TIMEOUT_MS, new Error('Sync timeout'))
    if (ending === 'busy') {
      if (pressed) {
        notify.info(i18n.t('sync.alreadySyncing', { name: peerDisplayName(peer) }), {
          id: `sync-peer-busy:${peerId}`,
        })
      }
      return 'busy'
    }
    if (ending === 'reported') return 'failed'
    if (ending === 'failed') throw new Error('Sync session failed')
    return 'synced'
  } catch {
    // #748: a superseded (resume-invalidated) run swallows its toast but
    // still reports failure so the caller's backoff bookkeeping is honest.
    if (!pressed || !shouldToast()) return 'failed'
    notify.error(i18n.t('sync.failedForDevice', { name: peerDisplayName(peer) }), {
      // One toast per peer: a second press on a peer that still fails
      // updates it rather than stacking another.
      id: `sync-peer-error:${peerId}`,
      duration: 5000,
      action: {
        label: i18n.t('sync.retryAction'),
        onClick: () => {
          // Fire-and-forget — a fresh toast surfaces on subsequent failure.
          void syncOnePeerWithToast(peer, undefined, true)
        },
      },
    })
    return 'failed'
  } finally {
    if (pressed) pressedSyncPeers.delete(peerId)
  }
}

/**
 * Syncs every peer at once.
 *
 * #6551: at once, not one by one, because one `start_sync` wakes a daemon round
 * with every paired peer. Every peer's channel is registered before that round
 * starts; one by one, a later peer's session from the first round could still
 * be running, which answers its `start_sync` `in_progress` with no channel.
 */
async function syncAllPeers(
  peers: ReadonlyArray<PeerRef>,
  shouldToast: () => boolean,
  pressed: boolean,
): Promise<PeerSyncOutcome[]> {
  return Promise.all(peers.map((peer) => syncOnePeerWithToast(peer, shouldToast, pressed)))
}

/**
 * Manages automatic and manual sync triggering.
 *
 * - Syncs all peers once on mount (sync-on-open, #377).
 * - Re-syncs with exponential backoff on failure (#418).
 * - Exposes `syncAll` for manual trigger (#376).
 */
export function useSyncTrigger() {
  const [syncing, setSyncing] = useState(false)
  const mountedRef = useRef(true)
  const syncInProgressRef = useRef(false)
  const intervalRef = useRef(BASE_INTERVAL_MS)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Run-generation counter (pattern). A monotonic run id, deliberately a
  // `useRef` (mutable, non-reactive) rather than React state.
  //
  // Why a ref, not state:
  //   - A resume (visibilitychange→visible) must invalidate an in-flight run
  //     that was suspended in the background, and it must do so WITHOUT a
  //     re-render: the value is read by an already-captured async closure
  //     (`shouldToast`, below), not rendered. `useState` would be wrong here —
  //     it would schedule a needless re-render, and the in-flight closure has
  //     already captured the old state value anyway.
  //   - Direct mutation (`syncGenerationRef.current++`, on resume) is therefore
  //     intentional and correct.
  //
  // Invariant: a run surfaces user-facing state/toasts ONLY while
  // `syncGenerationRef.current === myGeneration` (snapshotted per-run in
  // `syncAll`). Once a superseding run bumps the counter, it owns the
  // user-facing state and the stale run goes silent.
  //
  // #748 (Android background-suspend recovery): the bump makes a late
  // `runWithTimeout` rejection from the suspended run swallow its spurious toast.
  const syncGenerationRef = useRef(0)
  const setState = useSyncStore((s) => s.setState)

  // #4305 — `syncAll` is BOTH the 60 s scheduled tick and the user pressing
  // Sync; only the press is answered (`pressedSyncPeers`).
  const syncAll = useCallback(
    async (options?: { userInitiated?: boolean }) => {
      const userInitiated = options?.userInitiated === true
      // Skip sync when offline — set state so UI can reflect it (#429, #667)
      if (isOffline()) {
        setState('offline')
        return
      }
      if (syncInProgressRef.current) return
      syncInProgressRef.current = true
      setSyncing(true)
      // #6551 — a scheduled tick only wakes the daemon and does not wait for the
      // session, so the store is the session's own updates' to write. It only
      // drops an `offline` the network's return has made untrue.
      if (userInitiated) {
        setState('syncing')
        // #4305 — same reasoning as the completion announcement below.
        announce(i18n.t('announce.syncStarted'))
      } else if (useSyncStore.getState().state === 'offline') {
        setState('idle')
      }

      // #748: snapshot this run's generation. If a resume bumps the counter
      // while we're mid-flight (background-suspended), a late timeout from
      // this run must not surface a toast — the resume already kicked a
      // fresh sync that supersedes it.
      const myGeneration = syncGenerationRef.current
      const shouldToast = () => syncGenerationRef.current === myGeneration

      let hadFailure = false

      try {
        const peers = unwrap(await commands.listPeerRefs())
        // #1076: reflect the authoritative backend peer list into the store
        // so `StatusPanel`'s Sync panel and `AppSidebar`'s Sync row (both
        // gated on `useSyncStore.peers`) become correct. Runs for the empty
        // case too, clearing any stale peers when the last device unpairs.
        useSyncStore.getState().setPeers(peers.map(mapPeerRefToInfo))
        if (peers.length === 0) {
          setState('idle')
          return
        }
        const outcomes = await syncAllPeers(peers, shouldToast, userInitiated)
        hadFailure = outcomes.includes('failed')
        if (!mountedRef.current) return
        intervalRef.current = computeNextSyncDelay(intervalRef.current, hadFailure)
        // #4305 — the confirmation belongs to the button press, not to the
        // clock. `announce` is likewise gated: a screen-reader user does not
        // want "Sync completed" read out once a minute either.
        if (userInitiated && !hadFailure) {
          setState('idle')
          // A peer still syncing has its own toast; its session has not completed.
          if (!outcomes.includes('busy')) notify.success(i18n.t('device.syncComplete'))
        } else if (userInitiated && useSyncStore.getState().state === 'syncing') {
          // A session that never reported (timed out) leaves the press's own `syncing`.
          setState('idle')
        }
      } catch {
        if (mountedRef.current) {
          intervalRef.current = computeNextSyncDelay(intervalRef.current, true)
          // #748: a resume-invalidated run stays silent — the superseding
          // run owns the user-facing state/toast.
          if (shouldToast()) {
            setState('error', i18n.t('device.syncFailed'))
            // The run-level throw (`listPeerRefs` failed); per-peer failures
            // are `syncOnePeerWithToast`'s.
            if (userInitiated) {
              notify.error(i18n.t('device.syncFailed'), { id: 'sync-error' })
            }
          }
        }
      } finally {
        syncInProgressRef.current = false
        if (mountedRef.current) {
          setSyncing(false)
        }
      }
    },
    [setState],
  )

  const scheduleNext = useCallback(
    function scheduleNext() {
      if (!mountedRef.current) return
      // #748: cancel any pending timer before arming so there is never more
      // than one live chain. Without this, a resume that re-arms while a
      // prior `scheduleNext` timer is mid-`syncAll()` (fired, not yet
      // re-armed) would leak a second concurrent chain when that run's
      // `.then(scheduleNext)` resolves.
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        // `syncAll` catches its own failure; never rejects.
        void syncAll().then(() => {
          if (mountedRef.current) scheduleNext()
        })
      }, intervalRef.current)
    },
    [syncAll],
  )

  // Sync on mount + recursive scheduled resync
  useEffect(() => {
    mountedRef.current = true

    // Sync on open (#377) — small delay to let the app finish booting.
    // #748: tracked in `timerRef` (the single "next pending sync timer"
    // handle) so a resume during the boot window cancels it instead of
    // letting it fire and arm a SECOND concurrent chain alongside the
    // resume-armed one.
    timerRef.current = setTimeout(() => {
      // `syncAll` catches its own failure; never rejects.
      void syncAll().then(() => {
        if (mountedRef.current) scheduleNext()
      })
    }, 2_000)

    return () => {
      mountedRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [syncAll, scheduleNext])

  // Trigger immediate sync when coming back online (#667). The Sync button
  // says the network is back; no toast (#6870).
  useEffect(() => {
    const handleOnline = () => {
      // `syncAll` catches its own failure; never rejects.
      void syncAll()
    }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [syncAll])

  // #748: recover sync on resume from a backgrounded/suspended WebView.
  //
  // Android WebViews throttle/suspend background timers, so the
  // self-rescheduling `setTimeout` chain stalls while hidden — on resume
  // the user sees stale data for up to `MAX_INTERVAL_MS`, and a sync that
  // was suspended mid-flight trips the `runWithTimeout` race late,
  // producing a spurious "Sync timeout" toast. The `online` listener does
  // NOT fire on a plain foreground/background transition, so it can't
  // cover this.
  //
  // - visible: invalidate any in-flight (suspended) run via the generation
  //   bump so its late timeout is silent, re-arm the timer chain (clearing
  //   the existing timer first so we never run two concurrent chains), and
  //   kick an immediate `syncAll()`. `syncAll`'s own `syncInProgressRef`
  //   guard prevents overlapping a run that's genuinely still active.
  // - hidden: `flushAllDrafts()` so up to ~2s of unsaved typing survives
  //   the OS killing the backgrounded process (the satellite LOW fix —
  //   previously drafts flushed only at boot + pre-update).
  useEffect(() => {
    if (typeof document === 'undefined') return

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        // Invalidate any background-suspended run so its late timeout toast
        // is swallowed; the fresh run below supersedes it.
        syncGenerationRef.current++
        // Re-arm cleanly: cancel the (possibly throttled) pending timer so
        // we don't end up with two concurrent self-rescheduling chains.
        if (timerRef.current) clearTimeout(timerRef.current)
        scheduleNext()
        // `syncAll` no-ops if one is already in flight (overlap guard).
        void syncAll()
      } else {
        // hidden — best-effort flush; failures are non-fatal here (boot
        // recovery re-flushes any orphans on next launch).
        void commands
          .flushAllDrafts()
          .then(unwrap)
          .catch((err: unknown) => {
            logger.warn('useSyncTrigger', 'background draft flush failed', undefined, err)
          })
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [syncAll, scheduleNext])

  return { syncing, syncAll }
}
