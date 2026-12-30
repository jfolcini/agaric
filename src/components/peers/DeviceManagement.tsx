/**
 * DeviceManagement — panel for managing device identity and paired peers.
 *
 * The body of Settings › Sync & devices, below the sync status card. Shows, in
 * order (the main action first, the device ID last):
 *  - `t('device.pairNewDeviceButton')` button (opens PairingDialog)
 *  - List of paired peers (with last-synced time, reset count),
 *    `t('device.syncNowButton')` and `t('device.unpairButton')` per peer
 *  - The internet-fallback switch
 *  - This device's sync address
 *  - Local device ID
 *
 * Follows StatusPanel.tsx layout patterns.
 */

import { Copy, Globe, MonitorSmartphone, RefreshCw, X } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { ListErrorState, ListViewState } from '@/components/common/ListViewState'
import { PairingDialog } from '@/components/dialogs/PairingDialog'
import { RenameDialog } from '@/components/dialogs/RenameDialog'
import { UnpairConfirmDialog } from '@/components/dialogs/UnpairConfirmDialog'
import { InternetRelaySetting } from '@/components/peers/InternetRelaySetting'
import { LocalSyncAddress } from '@/components/peers/LocalSyncAddress'
import { PeerListItem } from '@/components/peers/PeerListItem'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { IconButton } from '@/components/ui/icon-button'
import { SectionHeading } from '@/components/ui/section-heading'
import { SettingRow } from '@/components/ui/setting-row'
import { useBindExposure } from '@/hooks/useBindExposure'
import { useIpcCommand } from '@/hooks/useIpcCommand'
import { useMdnsStatus } from '@/hooks/useMdnsStatus'
import { mapPeerRefToInfo, notifyPeerNotFound } from '@/hooks/useSyncTrigger'
import { useSyncWithTimeout } from '@/hooks/useSyncWithTimeout'
import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { unwrap } from '@/lib/app-error'
import type { PeerRef } from '@/lib/bindings'
import { commands, EVENT_SYNC_COMPLETE } from '@/lib/bindings'
import { writeText } from '@/lib/clipboard'
import { formatErrorForDisplay } from '@/lib/error-display'
import type { UiCopy } from '@/lib/i18n'
import { startSync } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { peerDisplayName, peerDisplayNameOrId } from '@/lib/peer-display-name'
import { comparePeers } from '@/lib/peer-sync-activity'
import { PREFERENCES, usePreference } from '@/lib/preferences'
import { reportIpcError } from '@/lib/report-ipc-error'
import { useSyncStore } from '@/stores/sync'

// The backend keeps one progress channel per peer, the last one registered, so
// a press that passed none would silence that peer's row for its session.
// `in_progress` says that the peer's own session runs, so the press started none:
// `start_sync` answers it, or the channel tells it once the queued dial finds out.
async function startSyncReportingProgress(peerId: string, onBusy?: () => void) {
  const { state } = await startSync(
    peerId,
    (update) => {
      useSyncStore.getState().recordPeerProgress(peerId, update)
      if (update.kind === 'sync' && update.state === 'not_found') notifyPeerNotFound(peerId)
      if (update.kind === 'sync' && update.state === 'in_progress') onBusy?.()
    },
    true,
  )
  if (state === 'in_progress') onBusy?.()
}

export function DeviceManagement(): React.ReactElement {
  const { t } = useTranslation()
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [peers, setPeers] = useState<PeerRef[]>([])
  // Loading from the first frame: the mount effect starts the load only after a paint.
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<UiCopy | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [pairingOpen, setPairingOpen] = useState(false)
  const [unpairPeerId, setUnpairPeerId] = useState<string | null>(null)
  const [syncingPeerId, setSyncingPeerId] = useState<string | null>(null)
  const [syncingAll, setSyncingAll] = useState(false)
  const [renamingPeerId, setRenamingPeerId] = useState<string | null>(null)
  const [renamePeerId, setRenamePeerId] = useState<string | null>(null)
  const { execute: executeSyncWithTimeout } = useSyncWithTimeout()
  const mdnsStatus = useMdnsStatus()

  // Internet-facing sync bind. Dismissal is stored as the
  // acknowledged *address*, so a later bind to a different public address
  // warns again; see `PREFERENCES.internetFacingBindAck` for why it is
  // dismissible at all and why the port is not part of the key.
  const internetFacingBind = useBindExposure()
  const [acknowledgedBindAddress, setAcknowledgedBindAddress] = usePreference(
    PREFERENCES.internetFacingBindAck,
  )
  // Narrowed to one nullable value rather than a boolean + a null check, so
  // the render has a single condition and no second guard that can never be
  // the reason the banner is hidden.
  const unacknowledgedBind =
    internetFacingBind !== null && internetFacingBind.address !== acknowledgedBindAddress
      ? internetFacingBind
      : null

  // Auto-clear stale errors after 10 seconds
  useEffect(() => {
    if (!error) return
    const id = setTimeout(() => setError(null), 10_000)
    return () => clearTimeout(id)
  }, [error])

  // Load device id + peer list in parallel via the shared
  // useIpcCommand hook. A failure stays on screen until a read succeeds: with no
  // device id there is nothing else to show.
  const { execute: executeLoadData } = useIpcCommand<void, [string, PeerRef[]]>({
    call: () =>
      Promise.all([
        commands.getDeviceId().then((r) => unwrap(r)),
        commands.listPeerRefs().then((r) => unwrap(r)),
      ]),
    module: 'DeviceManagement',
    errorLogMessage: 'Failed to load device info',
    onSuccess: ([id, peerList]) => {
      setLoadFailed(false)
      setDeviceId(id)
      // Sort a COPY (don't mutate the IPC payload) with a total-order
      // comparator: named devices first (alphabetical), then unnamed by
      // last sync activity desc (MAX(synced_at, streamed_at)), with
      // peer_id as the final stable tiebreak.
      const sorted = [...peerList].toSorted(comparePeers)
      setPeers(sorted)
      // Mirror the backend peer list into the shared sync store so
      // the StatusPanel Sync panel and the sidebar's Sync row reflect the
      // actual paired devices (they read `useSyncStore.peers`).
      useSyncStore.getState().setPeers(sorted.map(mapPeerRefToInfo))
    },
    onError: () => {
      setLoadFailed(true)
    },
  })

  const loadData = useCallback(async () => {
    setLoading(true)
    setError(null)
    setLoadFailed(false)
    await executeLoadData()
    setLoading(false)
  }, [executeLoadData])

  useEffect(() => {
    // `executeLoadData` consumes its own rejection (useIpcCommand).
    // oxlint-disable-next-line react/set-state-in-effect -- kicks off the device-id + peer-list IPC load; `loadData` sets its loading/error state around an await, an async system not a render-time derivation; see #4407
    void loadData()
  }, [loadData])

  // *Sync now* only starts a round: a row's "synced" time is new once the round has ended.
  useTauriEventListener(EVENT_SYNC_COMPLETE, () => void executeLoadData(), {
    enabled: '__TAURI_INTERNALS__' in window,
  })

  // Unpair a peer device. The success path filters the row
  // out of the local list and closes the confirm dialog; on error we
  // surface an inline error banner (no toast — matches existing flow).
  const { execute: executeUnpair } = useIpcCommand<{ peerId: string }, void>({
    call: ({ peerId }) =>
      commands.deletePeerRef(peerId).then((r) => {
        unwrap(r)
      }),
    module: 'DeviceManagement',
    errorLogMessage: 'Failed to unpair device',
    onSuccess: (_result, { peerId }) => {
      setPeers((prev) => prev.filter((p) => p.peer_id !== peerId))
      // Mirror the removal into the shared store so the sidebar
      // dot flips back to "no peers" the moment the last device unpairs.
      const shared = useSyncStore.getState()
      shared.setPeers(shared.peers.filter((p) => p.peerId !== peerId))
      setUnpairPeerId(null)
    },
    onError: () => {
      setError(t('device.unpairFailed'))
    },
  })

  const handleUnpair = useCallback(
    async (peerId: string) => {
      await executeUnpair({ peerId })
    },
    [executeUnpair],
  )

  const handleSyncNow = useCallback(
    async (peer: PeerRef) => {
      const peerId = peer.peer_id
      setSyncingPeerId(peerId)
      try {
        await executeSyncWithTimeout(async () => {
          await startSyncReportingProgress(peerId, () =>
            notify.info(t('sync.alreadySyncing', { name: peerDisplayName(peer) }), {
              id: `sync-peer-busy:${peerId}`,
            }),
          )
        })
        await loadData()
      } catch (err) {
        const message = formatErrorForDisplay(err, { fallback: t('device.syncFailed') })
        const displayMessage = message === 'Sync timed out' ? t('device.syncTimedOut') : message
        logger.error('DeviceManagement', 'Sync failed', undefined, err)
        setError(displayMessage)
      }
      setSyncingPeerId(null)
    },
    [executeSyncWithTimeout, loadData, t],
  )

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true)
    setError(null)
    const failures: string[] = []
    for (const peer of peers) {
      setSyncingPeerId(peer.peer_id)
      try {
        await executeSyncWithTimeout(async () => {
          // Silent about a busy device: the first call wakes a round with every device,
          // so a later one can be busy because of this very press.
          await startSyncReportingProgress(peer.peer_id)
        })
      } catch (err) {
        logger.error('DeviceManagement', `Sync failed for ${peer.peer_id}`, undefined, err)
        failures.push(peerDisplayName(peer))
      }
      setSyncingPeerId(null)
    }
    const failureMessage =
      failures.length > 0 ? t('device.syncFailedForList', { devices: failures.join(', ') }) : null
    await loadData()
    if (failureMessage) {
      setError(failureMessage)
    }
    setSyncingAll(false)
  }, [peers, executeSyncWithTimeout, loadData, t])

  const handlePairingClose = useCallback(
    (open: boolean) => {
      setPairingOpen(open)
      // `executeLoadData` consumes its own rejection; nothing to await.
      if (!open) void loadData()
    },
    [loadData],
  )

  const handleRename = useCallback(
    async (name: string) => {
      if (!renamePeerId) return
      setRenamingPeerId(renamePeerId)
      try {
        unwrap(await commands.updatePeerName(renamePeerId, name || null))
        await loadData()
      } catch (e) {
        setError(formatErrorForDisplay(e, { fallback: t('device.renameFailed') }))
      } finally {
        setRenamingPeerId(null)
        setRenamePeerId(null)
      }
    },
    [renamePeerId, loadData, t],
  )

  return (
    <div className="device-management space-y-6">
      <Card>
        <CardContent>
          {loading && !deviceId && (
            <div aria-busy="true">
              <LoadingSkeleton count={2} height="h-10" className="device-management-loading" />
            </div>
          )}

          {loadFailed && (
            <div className="mb-3">
              <ListErrorState error={t('device.loadFailed')} onRetry={() => void loadData()} />
            </div>
          )}

          {error && (
            <div
              className="device-management-error flex items-center gap-2 mb-3"
              aria-live="polite"
            >
              <p className="text-sm text-destructive flex-1">{error}</p>
              <Button variant="outline" size="sm" onClick={() => void loadData()}>
                {t('device.retryButton')}
              </Button>
              <IconButton
                variant="ghost"
                size="icon-sm"
                onClick={() => setError(null)}
                tooltip={t('device.dismissErrorLabel')}
                ariaLabel={t('device.dismissErrorLabel')}
              >
                <X />
              </IconButton>
            </div>
          )}

          {deviceId && (
            <>
              {/* #2506 — mDNS-disabled banner. Only rendered once the daemon
                  has actually reported a failed init (live event or
                  mount-time backfill); the hint below covers the
                  general "mDNS might be unavailable" case. */}
              {mdnsStatus.disabled && (
                <output
                  className="mdns-disabled-hint block text-xs text-destructive mb-4"
                  data-testid="mdns-disabled-hint"
                >
                  <Globe className="inline h-3 w-3 mr-1 align-text-bottom" />
                  {t('device.mdnsDisabledHint', { reason: mdnsStatus.reason ?? '' })}
                </output>
              )}

              {/* #3864 — internet-facing sync bind. Rendered only once the
                  daemon has reported a globally-routable bind AND the user has
                  not already acknowledged that exact address; a notice a user
                  cannot clear is a notice they stop reading, and the reporting
                  maintainer's own desktop hits this branch on every boot. */}
              {unacknowledgedBind !== null && (
                <Alert
                  tone="warning"
                  className="internet-facing-bind-hint mb-4"
                  data-testid="internet-facing-bind-hint"
                  action={
                    <Button
                      variant="alert"
                      size="sm"
                      className="internet-facing-bind-dismiss"
                      onClick={() => setAcknowledgedBindAddress(unacknowledgedBind.address)}
                      aria-label={t('device.internetFacingBindAckLabel')}
                      data-testid="internet-facing-bind-dismiss"
                    >
                      {t('device.internetFacingBindAck')}
                    </Button>
                  }
                >
                  {t('device.internetFacingBindHint', {
                    address: unacknowledgedBind.address,
                    port: unacknowledgedBind.port,
                  })}
                </Alert>
              )}

              {peers.length > 0 && (
                <p className="manual-ip-hint text-xs text-muted-foreground mb-4">
                  <Globe className="inline h-3 w-3 mr-1 align-text-bottom" />
                  {t('status.manualIpHint')}
                </p>
              )}

              {/* Pair New Device button */}
              <Button
                size="sm"
                onClick={() => setPairingOpen(true)}
                className="device-pair-btn mb-4"
              >
                {t('device.pairNewDeviceButton')}
              </Button>

              {/* Paired peers list */}
              <div className="device-peers mb-4">
                <SectionHeading
                  level={2}
                  size="sub"
                  className="mb-2"
                  count={peers.length}
                  action={
                    peers.length >= 2 && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="device-sync-all-btn"
                        onClick={() => void handleSyncAll()}
                        loading={syncingAll}
                        disabled={syncingPeerId !== null}
                        aria-label={t('device.syncAllLabel')}
                      >
                        <RefreshCw />
                        {t('device.syncAllButton')}
                      </Button>
                    )
                  }
                >
                  {t('device.pairedDevicesTitle')}
                </SectionHeading>

                <ListViewState
                  loading={loading}
                  items={peers}
                  skeleton={null}
                  empty={
                    <div data-testid="device-no-peers">
                      <EmptyState
                        compact
                        headingLevel="p"
                        icon={MonitorSmartphone}
                        message={t('device.noPairedDevices')}
                      />
                    </div>
                  }
                >
                  {(items) => (
                    <div className="space-y-2">
                      {items.map((peer) => (
                        <PeerListItem
                          key={peer.peer_id}
                          peer={peer}
                          syncingPeerId={syncingPeerId}
                          syncingAll={syncingAll}
                          renamingPeerId={renamingPeerId}
                          onSyncNow={() => void handleSyncNow(peer)}
                          onPairAgain={() => setPairingOpen(true)}
                          onUnpair={(peerId) => setUnpairPeerId(peerId)}
                          onRename={(peerId) => setRenamePeerId(peerId)}
                          onAddressUpdated={() => void loadData()}
                        />
                      ))}
                    </div>
                  )}
                </ListViewState>
              </div>

              {/* #4549 — the opt-in internet fallback. */}
              <InternetRelaySetting />

              <LocalSyncAddress />

              {/* The copy icon is small enough to stay beside the ID on phones too. */}
              <SettingRow
                className="flex-row items-center gap-4 sm:flex-nowrap"
                label={
                  <span data-testid="local-device-id-label">{t('device.localDeviceIdLabel')}</span>
                }
                description={
                  <span className="font-mono break-all" data-testid="local-device-id-value">
                    {deviceId}
                  </span>
                }
              >
                <IconButton
                  variant="ghost"
                  size="icon-sm"
                  onClick={() =>
                    void (async () => {
                      try {
                        await writeText(deviceId)
                        notify.success(t('device.deviceIdCopied'))
                      } catch (err) {
                        reportIpcError('DeviceManagement', 'device.copyFailed', err, t)
                      }
                    })()
                  }
                  tooltip={t('device.copyDeviceIdLabel')}
                  ariaLabel={t('device.copyDeviceIdLabel')}
                >
                  <Copy />
                </IconButton>
              </SettingRow>
            </>
          )}

          {/* Screen reader status announcements */}
          <div aria-live="polite" className="sr-only">
            {loading && !deviceId && t('device.loadingMessage')}
            {syncingPeerId &&
              t('device.syncingMessage', {
                name: peerDisplayNameOrId(
                  peers.find((p) => p.peer_id === syncingPeerId),
                  syncingPeerId,
                ),
              })}
            {syncingAll && t('device.syncingAllMessage')}
            {error && t('device.syncErrorMessage', { error })}
          </div>
        </CardContent>
      </Card>

      {/* Pairing Dialog */}
      <PairingDialog open={pairingOpen} onOpenChange={handlePairingClose} />

      {/* Unpair confirmation dialog */}
      <UnpairConfirmDialog
        peerId={unpairPeerId}
        peers={peers}
        onOpenChange={(o) => {
          if (!o) setUnpairPeerId(null)
        }}
        onConfirm={() => {
          // `executeUnpair` consumes its own rejection; nothing to await.
          if (unpairPeerId) void handleUnpair(unpairPeerId)
        }}
        className="device-unpair-confirm"
      />

      {/* Rename dialog (#422) */}
      <RenameDialog
        open={!!renamePeerId}
        onOpenChange={(o) => {
          if (!o) setRenamePeerId(null)
        }}
        onConfirm={(name) => void handleRename(name)}
        /*
          #4298: seeded from the user's override ALONE, not the display
          precedence. The dialog edits `device_name`, and pre-filling it with
          the peer-supplied name would turn "open the dialog and press save"
          into a silent promotion of the peer's claim into a local override —
          after which clearing the field could no longer fall back to it.
          An empty field on a peer-named device is correct: it says "you have
          not overridden this", which is the fact the dialog is about.
        */
        currentName={peers.find((p) => p.peer_id === renamePeerId)?.device_name ?? ''}
      />
    </div>
  )
}
