/**
 * useSyncEvents — listens to Tauri sync events and updates the sync store.
 *
 * Handles three events from the Rust backend:
 * - sync:complete — resets to idle, or to another device's error, and reloads
 *   blocks if data changed; it ends the device's own error if this device pulled
 * - sync:error — sets the device's error; a user cancel ends it, and an away
 *   peer sets the neutral waiting state
 * - blocks:changed — reloads the pages an out-of-band local write touched
 *
 * Per-state-transition progress arrives on the `startSync` channel, consumed
 * by `useSyncTrigger`; the listeners here carry the post-sync side effects.
 *
 * No-op in browser mode (when Tauri APIs are unavailable).
 * Call once at app root (App.tsx).
 */

import { invalidateDerivedCaches, invalidateDomains } from '@/hooks/derived-caches'
import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import {
  type BlocksChangedEvent,
  EVENT_BLOCKS_CHANGED,
  EVENT_SYNC_COMPLETE,
  EVENT_SYNC_ERROR,
  type SyncEvent,
} from '@/lib/bindings'
import { RELEASES_URL } from '@/lib/config'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { openUrl } from '@/lib/open-url'
import { isPairingWindowRejection } from '@/lib/pairing-rejections'
import { isMobilePlatform } from '@/lib/platform'
import { dispatchPropertyChange } from '@/lib/property-change-dispatch'
import { forEachLivePageStoreGroup } from '@/stores/page-blocks'
import { retitleHeldPages } from '@/stores/page-rename'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useSyncStore } from '@/stores/sync'
import { useUndoStore } from '@/stores/undo'

// The payloads and event names are generated from Rust (`SyncEvent`,
// `BlocksChangedEvent`, `sync_events.rs`), where each field is documented.
type SyncComplete = Extract<SyncEvent, { type: 'complete' }>
type SyncError = Extract<SyncEvent, { type: 'error' }>

/**
 * Peers whose sync the user pressed and is waiting on: `useSyncTrigger` holds a
 * peer here for the length of its pressed session. Only a press is answered
 * with a toast; background sync's outcome is the Sync button's dot, icon and
 * description.
 */
export const pressedSyncPeers = new Set<string>()

/** i18n keys for a coded failure's sentence: with the peer's name, and without. */
function codedSyncErrorKeys(payload: SyncError): [named: string, unnamed: string] | null {
  if (payload.code === 'handshake_unanswered') {
    return ['sync.handshakeUnanswered', 'sync.handshakeUnansweredUnnamed']
  }
  if (payload.code === 'own_history_fork') {
    return ['sync.ownHistoryFork', 'sync.ownHistoryForkUnnamed']
  }
  if (payload.code === 'peer_history_fork') {
    return ['sync.peerHistoryFork', 'sync.peerHistoryForkUnnamed']
  }
  if (payload.code !== 'engine_format_mismatch') return null
  return payload.peer_is_older === true
    ? ['sync.versionMismatchUpdatePeer', 'sync.versionMismatchUpdatePeerUnnamed']
    : ['sync.versionMismatchUpdateThisDevice', 'sync.versionMismatchUpdateThisDeviceUnnamed']
}

/**
 * The sentence for a coded sync error, naming the peer when this
 * device knows its name; `null` for an uncoded error, which shows `message`.
 */
export function codedSyncErrorMessage(payload: SyncError): string | null {
  const keys = codedSyncErrorKeys(payload)
  if (keys === null) return null
  const peer = useSyncStore.getState().peers.find((p) => p.peerId === payload.remote_device_id)
  return peer?.name ? i18n.t(keys[0], { peer: peer.name }) : i18n.t(keys[1])
}

/**
 * The shared targeted page-store reload. Given the set of owning-page ids
 * touched by an out-of-band write (a remote sync session or an MCP write),
 * reload and undo-re-anchor (unless `reanchorUndo: false`) ONLY the mounted
 * page stores whose id is in the set, then run one resolve-cache preload and
 * `invalidateDerivedCaches`. `recordOffPage` calls it for a write made outside its pages.
 *
 * FALLBACK: when `changedPageIds` is absent or empty (an older peer, the
 * snapshot-catch-up path, or an MCP write whose block had no resolvable page
 * ancestor) reload EVERY mounted store plus a full preload — when in doubt we
 * fall back rather than risk a missed update.
 *
 * `reanchorUndo: false` keeps each page's undo and redo, for a write that
 * gives no page an op of its own to undo: a sync session's (a peer's replicated
 * ops), or a local write whose op belongs to no page (a space's option
 * rename).
 */
export function reloadChangedPageStores(
  changedPageIds?: string[],
  { reanchorUndo = true }: { reanchorUndo?: boolean } = {},
): void {
  const reanchor = useUndoStore.getState().reanchorAfterRemoteOps
  const targeted =
    Array.isArray(changedPageIds) && changedPageIds.length > 0 ? new Set(changedPageIds) : null

  // Reload EVERY live provider store for a changed page, not only the
  // registry slot's: a page open in a tab AND embedded elsewhere has two, and
  // `forEachPageStore` hands out only the most recently mounted one.
  forEachLivePageStoreGroup((pageId, pageStores) => {
    // In targeted mode, skip stores whose page wasn't touched; in fallback
    // mode (`targeted == null`) reload every store.
    if (targeted && !targeted.has(pageId)) return
    // Drop this page's undo and redo entries BEFORE the reload: the
    // out-of-band ops are newer than all of them, so without this the next
    // Ctrl+Z would reverse an older op than the newest. Fired once
    // per page however many provider stores it has.
    if (reanchorUndo) reanchor(pageId)
    // The store's `load` logs its own failure; never rejects.
    for (const pageStore of pageStores) void pageStore.getState().load()
  })

  // Resolve-cache preload — a changed page's / tag's title may have moved.
  // Forwarding `targeted` lets the page half re-resolve just those ids; the
  // tag half always runs because tags carry no changed-id signal, and `null`
  // (the fallback branch) keeps the full scan.
  const refreshSpaceId = useSpaceStore.getState().currentSpaceId
  // `preload` catches its scan failures internally; never rejects.
  void useResolveStore
    .getState()
    .preload(refreshSpaceId ?? undefined, true, targeted ?? undefined)
    .then(() => {
      retitleHeldPages(targeted, refreshSpaceId)
    })
    .catch((err: unknown) => {
      logger.warn('useSyncEvents', 'retitling tabs and recents after sync failed', undefined, err)
    })

  // And everything derived from blocks: links, task state, properties,
  // names, attachments, the Pages list and the journal's day map.
  invalidateDerivedCaches()

  // And spaces: a peer can create, rename, recolour or delete one. The
  // refresh never rejects, and it moves off an active space a peer deleted.
  void useSpaceStore.getState().refreshAvailableSpaces()
}

/** Map backend state strings to frontend SyncState enum. */
export function mapBackendState(backendState: string): 'idle' | 'syncing' | 'error' {
  switch (backendState) {
    case 'connecting':
    case 'exchanging_heads':
    case 'streaming_ops':
    case 'applying_ops':
    case 'merging': {
      return 'syncing'
    }
    case 'complete': {
      return 'idle'
    }
    case 'failed':
    case 'reset_required': {
      return 'error'
    }
    default: {
      return 'idle'
    }
  }
}

/**
 * Listens to Tauri sync events and updates the sync store.
 * No-op in browser mode (when Tauri APIs are unavailable).
 * Call once at app root (App.tsx).
 *
 * Lifecycle (`listen()` → `unlisten()` + unmount race) lives
 * in `useTauriEventListener`; this hook owns the per-event handler
 * bodies and the Tauri-only gate (`enabled`).
 */
export function useSyncEvents(): void {
  // Only listen in Tauri context — browser dev sessions skip
  // registration entirely.
  const enabled = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  useTauriEventListener<SyncComplete>(
    EVENT_SYNC_COMPLETE,
    (event) => {
      try {
        const { changed_page_ids, changed_blocks, pulled, remote_device_id } = event.payload
        const store = useSyncStore.getState()
        // This device's own pull ends the device's error. A session that only
        // answered the other device's says nothing about what this one receives.
        if (pulled) store.dropPeerErrors((peerId) => peerId === remote_device_id)
        // The store writes are unconditional: `lastSynced` is the liveness signal
        // that makes silence safe.
        store.setState('idle')
        store.updateLastSynced(new Date().toISOString())

        // A converged sync that moved nothing reloads nothing: `changed_blocks`
        // is the backend stating that, where `ops_received > 0` is true on
        // every tick of a healthy pair (one message per space), and an empty
        // `changed_page_ids` would otherwise trigger the full reload.
        if (changed_blocks === 0) return

        // Reached whenever anything changed, including the snapshot catch-up
        // path (`changed_blocks: null` + empty page-id set), which is the
        // full-reload case.
        //
        // A session appends only the peer's ops, replicated rows the
        // positional undo never takes, so each page keeps its undo and
        // redo. A placement or repair after it says so on `blocks:changed`.
        reloadChangedPageStores(changed_page_ids, { reanchorUndo: false })
      } catch (err: unknown) {
        logger.error('useSyncEvents', 'sync:complete handler failed', undefined, err)
      }
    },
    {
      enabled,
      onError: (err) => {
        logger.warn('useSyncEvents', 'Failed to listen to sync:complete', undefined, err)
      },
    },
  )

  useTauriEventListener<SyncError>(
    EVENT_SYNC_ERROR,
    (event) => {
      try {
        // The user asked for this: the session ends, nothing failed.
        if (event.payload.code === 'cancelled') {
          const store = useSyncStore.getState()
          store.dropPeerErrors((peerId) => peerId === event.payload.remote_device_id)
          store.setState('idle')
          return
        }
        // The other device is away; the status says so, quietly.
        if (event.payload.code === 'peer_away') {
          useSyncStore.getState().setWaiting(event.payload.remote_device_id)
          return
        }
        const message = codedSyncErrorMessage(event.payload) ?? event.payload.message
        // The store update is unconditional: it is the signal `PairingDialog`
        // reads to turn a waiting joiner into an immediate "wrong code" (and,
        // by the device id, a scanned host that stopped pairing), and it is
        // also what the status panel reflects. Only the *toast* is
        // conditional below.
        useSyncStore.getState().setState('error', message, event.payload.remote_device_id)
        // A pairing-window refusal is the handshake working, not a failed
        // sync: both dialogs arm their marker on open, so both devices dial and
        // refuse each other before either user has typed a passphrase. The
        // dialog owns that story ("wrong code", its own countdown), so the
        // toast is suppressed here rather than by not emitting the event, which
        // is load-bearing (see the store write above).
        if (isPairingWindowRejection(message)) {
          logger.debug('useSyncEvents', 'suppressed a pairing-window rejection toast', { message })
          return
        }
        // A background session's failure is the Sync button's to show.
        if (!pressedSyncPeers.has(event.payload.remote_device_id)) return
        // Android does not update itself; a version mismatch there
        // is fixed by installing the newest APK, so the toast says where,
        // unless the other device is the one to update.
        const releasesAction =
          event.payload.code === 'engine_format_mismatch' &&
          event.payload.peer_is_older !== true &&
          isMobilePlatform()
            ? {
                action: {
                  label: i18n.t('help.updateOpenReleasesButton'),
                  onClick: () => void openUrl(RELEASES_URL),
                },
              }
            : {}
        notify.error(i18n.t('sync.failed', { message }), { id: 'sync-error', ...releasesAction })
      } catch (err: unknown) {
        logger.error('useSyncEvents', 'sync:error handler failed', undefined, err)
      }
    },
    {
      enabled,
      onError: (err) => {
        logger.warn('useSyncEvents', 'Failed to listen to sync:error', undefined, err)
      },
    },
  )

  // `blocks:changed` is the out-of-band local-write signal: an MCP read-write
  // tool commits and emits it, and no mounted store learns of the write
  // otherwise (it is local, so `sync:complete` never fires). It takes the
  // same targeted-reload path as `sync:complete`, with no toast or counter.
  // The backend also sends it after a sync session once its post-sync cache
  // rebuild has drained, so the graph and the Pages list refetch with
  // `page_id` / `page_link_cache` current. Undo re-anchors unless the event
  // says no local ops were appended.
  useTauriEventListener<BlocksChangedEvent>(
    EVENT_BLOCKS_CHANGED,
    (event) => {
      try {
        // The change feed's event for local commits: the page stores already
        // hold those writes, and a reload would remount the editor.
        if (event.payload.local_command === true) {
          invalidateDomains(event.payload.domains)
          for (const block_id of event.payload.defaults_given ?? []) {
            dispatchPropertyChange({ block_id, changed_keys: [] })
          }
          return
        }
        const { changed_page_ids, local_ops_appended } = event.payload
        reloadChangedPageStores(changed_page_ids, { reanchorUndo: local_ops_appended !== false })
      } catch (err: unknown) {
        logger.error('useSyncEvents', 'blocks:changed handler failed', undefined, err)
      }
    },
    {
      enabled,
      onError: (err) => {
        logger.warn('useSyncEvents', 'Failed to listen to blocks:changed', undefined, err)
      },
    },
  )
}
