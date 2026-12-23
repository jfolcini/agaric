/**
 * StatusPanel — the Settings › App health tab: one sentence on whether the
 * app has caught up, then the integrity check (its children), then the
 * materializer's counters, folded, for a bug report. It renders no `<h1>` of
 * its own: SettingsView owns the page heading. Polls getStatus() every 5
 * seconds.
 *
 * Two of the counters are writes the sync engine missed
 * (`sql_only_fallback_count`, `descendant_fanout_dropped`). They stay at zero
 * unless a block has stopped syncing, so the sentence names them when they
 * do not.
 *
 * SyncStatusCard — the overall sync state, at the top of Settings › Sync &
 * devices (below any quarantined sync changes) once a device is paired.
 * Status only: the device list below owns every sync action. It
 * lives here because it shares the metric-card helpers.
 *
 * ExportRefusedNotice — names the spaces whose changes are not being sent to
 * other devices, in both cards.
 */

import type { TFunction } from 'i18next'
import { AlertCircle, CheckCircle2, Clock, RefreshCw } from 'lucide-react'
import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Alert } from '@/components/ui/alert'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { InfoPopover } from '@/components/ui/info-popover'
import { MetricCard } from '@/components/ui/metric-card'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { usePollingQuery } from '@/hooks/usePollingQuery'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { StatusInfo } from '@/lib/bindings'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { waitingForPeerLabel } from '@/lib/sync-waiting-label'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'
import { type SyncState, useSyncStore } from '@/stores/sync'

function queueHealthClasses(depth: number): string {
  return depth > 10 ? 'border-status-pending text-status-pending-foreground' : ''
}

/**
 * Assemble the comma-joined error summary line. Pure helper so the component
 * body doesn't carry the `&&` chain (keeps its cyclomatic complexity under
 * the lint ceiling).
 *
 * The former `fgPanics` / `bgPanics` terms are gone with the counters
 * that fed them. `panic = "abort"` in the release profile means a handler
 * panic aborts the process, so those two numbers were zero in every shipped
 * build no matter what happened — a panel that reassured rather than reported.
 * A panic that a debug build can still observe now arrives as an error.
 */
function errorSummaryText(counts: { fgErrors: number; bgErrors: number }, t: TFunction): string {
  return [
    counts.fgErrors > 0 && t('status.foregroundErrorsMessage', { count: counts.fgErrors }),
    counts.bgErrors > 0 && t('status.backgroundErrorsMessage', { count: counts.bgErrors }),
  ]
    .filter(Boolean)
    .join(', ')
}

function MetricLabel({ label, info }: { label: string; info: string }): React.ReactElement {
  return (
    <dt className="status-metric-label text-sm text-muted-foreground">
      <InfoPopover content={info}>{label}</InfoPopover>
    </dt>
  )
}

function syncStateLabel(state: SyncState, t: (key: string) => string): string {
  switch (state) {
    case 'idle': {
      return t('status.syncIdle')
    }
    case 'syncing': {
      return t('status.syncSyncing')
    }
    case 'waiting': {
      return t('status.syncWaiting')
    }
    case 'error': {
      return t('status.syncError')
    }
    case 'offline': {
      return t('status.syncOffline')
    }
    default: {
      return state
    }
  }
}

function syncStateDotClasses(state: SyncState): string {
  switch (state) {
    case 'idle': {
      return 'bg-status-done-foreground'
    }
    case 'syncing': {
      return 'bg-status-pending-foreground'
    }
    case 'error': {
      return 'bg-destructive'
    }
    case 'offline': {
      return 'bg-muted-foreground'
    }
    case 'waiting': {
      return 'bg-muted-foreground'
    }
  }
}

/**
 * Per-state icon next to the sync-state dot. Adds a non-color signal so
 * states are distinguishable beyond colour. The icon is decorative — the
 * adjacent text label carries the canonical state name for assistive
 * Tech, so we mark it `aria-hidden`. See.
 *
 * The `discovering` / `pairing` branches were removed alongside
 * those (dead, never-written) SyncState members.
 */
function SyncStateIcon({ state }: { state: SyncState }): React.ReactElement {
  const className = 'sync-state-icon h-3 w-3 shrink-0 text-muted-foreground'
  switch (state) {
    case 'syncing': {
      return (
        <RefreshCw
          className={cn(className, 'animate-spin')}
          data-testid="sync-state-icon-syncing"
          aria-hidden="true"
        />
      )
    }
    case 'waiting': {
      return (
        <Clock className={className} data-testid="sync-state-icon-waiting" aria-hidden="true" />
      )
    }
    case 'error':
    case 'offline': {
      return (
        <AlertCircle
          className={cn(className, 'text-destructive')}
          data-testid={`sync-state-icon-${state}`}
          aria-hidden="true"
        />
      )
    }
    case 'idle': {
      return (
        <CheckCircle2
          className={className}
          data-testid={`sync-state-icon-${state}`}
          aria-hidden="true"
        />
      )
    }
  }
}

/**
 * Bounded-staleness cue. Cache-backed reads — search (`fts_blocks`),
 * the agenda, backlinks, and per-page/per-tag counts — can lag primary state
 * by up to the materializer's 1h retry-queue backoff cap after a background
 * rebuild is dropped and persisted. This notice makes that otherwise-silent
 * degraded state visible: a search missing a recent edit is no longer
 * indistinguishable from the note not existing.
 *
 * Rendered only when a background rebuild has been dropped this session
 * (`bg_dropped > 0`) AND rows are still waiting in the persistent retry queue
 * (`retry_queue_pending > 0`). Gating on the live pending count rather than
 * the monotonic `bg_dropped` alone means a drop that has since flushed clears
 * the notice instead of leaving it stuck lit. Extracted as its own component
 * so its conditional stays out of `StatusPanel`'s body (complexity ceiling).
 */
function BoundedStalenessNotice({ status }: { status: StatusInfo }): React.ReactElement | null {
  const { t } = useTranslation()
  const bgDropped = status.bg_dropped
  const retryPending = status.retry_queue_pending ?? 0
  if (bgDropped <= 0 || retryPending <= 0) return null

  return (
    <Alert
      tone="warning"
      className="status-panel-stale"
      data-testid="status-panel-stale"
      title={t('status.bgStaleMessage', { count: retryPending })}
    >
      {t('status.bgStaleHint')}
    </Alert>
  )
}

function ExportRefusedNotice(): React.ReactElement | null {
  const { t } = useTranslation()
  const refused = useSyncStore((s) => s.exportRefusedSpaces)
  const spaces = useSpaceStore((s) => s.availableSpaces)
  if (refused.length === 0) return null
  const names = refused.map((id) => spaces.find((space) => space.id === id)?.name ?? id)

  return (
    <Alert
      tone="warning"
      data-testid="export-refused-notice"
      title={t('status.exportRefusedMessage', { count: names.length, spaces: names.join(', ') })}
    >
      {t('status.exportRefusedHint')}
    </Alert>
  )
}

/** What the poll says in one sentence. An alert takes its place, but for the missed changes, which no alert names. */
function healthSentence(status: StatusInfo, missed: number, t: TFunction): string {
  if (missed > 0) return t('status.missedChanges', { count: missed })
  const pending =
    status.foreground_queue_depth +
    status.background_queue_depth +
    (status.retry_queue_pending ?? 0)
  return pending > 0 ? t('status.workingThrough', { count: pending }) : t('status.upToDate')
}

function StatusCounters({ status }: { status: StatusInfo }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <dl className="grid grid-cols-2 gap-4">
      <MetricCard
        className={cn('status-metric', queueHealthClasses(status.foreground_queue_depth))}
        value={<span className="status-metric-value">{status.foreground_queue_depth}</span>}
        labelSlot={
          <MetricLabel
            label={t('status.foregroundQueueLabel')}
            info={t('status.foregroundQueueInfo')}
          />
        }
        footer={
          <>
            {t('status.peakLabel')} {status.fg_high_water}
          </>
        }
      />

      <MetricCard
        className={cn('status-metric', queueHealthClasses(status.background_queue_depth))}
        value={<span className="status-metric-value">{status.background_queue_depth}</span>}
        labelSlot={
          <MetricLabel
            label={t('status.backgroundQueueLabel')}
            info={t('status.backgroundQueueInfo')}
          />
        }
        footer={
          <>
            {t('status.peakLabel')} {status.bg_high_water}
          </>
        }
      />

      <MetricCard
        className="status-metric"
        value={
          <span className="status-metric-value">
            {/* Grand total: foreground ops + background tasks dispatched
                      (the next card breaks out the background-only figure). */}
            {status.total_ops_dispatched + status.total_background_dispatched}
          </span>
        }
        labelSlot={
          <MetricLabel
            label={t('status.opsDispatchedLabel')}
            info={t('status.opsDispatchedInfo')}
          />
        }
      />

      <MetricCard
        className="status-metric"
        value={<span className="status-metric-value">{status.total_background_dispatched}</span>}
        labelSlot={
          <MetricLabel
            label={t('status.backgroundDispatchedLabel')}
            info={t('status.backgroundDispatchedInfo')}
          />
        }
      />

      <MetricCard
        className="status-metric"
        value={<span className="status-metric-value">{status.sql_only_fallback_count}</span>}
        labelSlot={
          <MetricLabel
            label={t('status.sqlOnlyFallbackLabel')}
            info={t('status.sqlOnlyFallbackInfo')}
          />
        }
      />

      <MetricCard
        className="status-metric"
        value={<span className="status-metric-value">{status.descendant_fanout_dropped}</span>}
        labelSlot={
          <MetricLabel
            label={t('status.fanoutDroppedLabel')}
            info={t('status.fanoutDroppedInfo')}
          />
        }
      />
    </dl>
  )
}

export function StatusPanel({ children }: { children?: React.ReactNode }): React.ReactElement {
  const { t } = useTranslation()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const queryFn = useCallback(() => commands.getStatus().then(unwrap), [])
  const {
    data: status,
    loading,
    error,
  } = usePollingQuery<StatusInfo>(queryFn, {
    intervalMs: 5000,
    errorMessage: t('status.loadFailed'),
  })
  const refused = useSyncStore((s) => s.exportRefusedSpaces.length > 0)

  const fgErrors = status?.fg_errors ?? 0
  const bgErrors = status?.bg_errors ?? 0
  const hasErrors = fgErrors > 0 || bgErrors > 0
  const missed = (status?.sql_only_fallback_count ?? 0) + (status?.descendant_fanout_dropped ?? 0)

  return (
    <div className="status-panel space-y-6">
      <div className="space-y-4">
        {loading && !status && (
          <LoadingSkeleton
            count={1}
            height="h-6"
            loading
            ariaLabel={t('status.loadingLabel')}
            className="status-panel-loading"
          />
        )}

        {error && <p className="status-panel-error text-sm text-destructive">{error}</p>}

        {status && (missed > 0 || (!hasErrors && !refused)) && (
          <output className="block font-medium" data-testid="status-sentence">
            {healthSentence(status, missed, t)}
          </output>
        )}

        {hasErrors && (
          <Alert
            tone="error"
            className="status-panel-errors"
            title={errorSummaryText({ fgErrors, bgErrors }, t)}
          >
            {bgErrors > 0 && t('status.cacheStaleHint')}
          </Alert>
        )}
        {status && <BoundedStalenessNotice status={status} />}

        <ExportRefusedNotice />
      </div>

      {children}

      {status && (
        <div className="space-y-2">
          <CollapsiblePanelHeader
            // Its chevron, not its padding, starts the edge.
            className="-ml-3 w-[calc(100%+0.75rem)]"
            isCollapsed={!detailsOpen}
            onToggle={() => setDetailsOpen((open) => !open)}
          >
            {t('status.details')}
          </CollapsiblePanelHeader>
          {detailsOpen && <StatusCounters status={status} />}
        </div>
      )}
    </div>
  )
}

export function SyncStatusCard(): React.ReactElement | null {
  const syncState = useSyncStore((s) => s.state)
  const syncError = useSyncStore((s) => s.error)
  const waitingFor = useSyncStore((s) => s.waitingFor)
  const syncPeers = useSyncStore((s) => s.peers)
  const syncLastSynced = useSyncStore((s) => s.lastSyncedAt)
  const now = useMinuteClock()

  const { t } = useTranslation()

  // With nothing paired the device list's empty state already says so.
  if (syncPeers.length === 0) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle className="sync-panel-title" data-testid="sync-panel-title">
          {t('status.syncStatusTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="sync-panel-details space-y-3">
          <div className="flex items-center gap-2">
            <output
              className={cn('sync-state-dot h-2 w-2 rounded-full', syncStateDotClasses(syncState))}
              aria-label={t('status.syncStateLabel', { state: syncStateLabel(syncState, t) })}
            />
            <SyncStateIcon state={syncState} />
            <span className="sync-state-label text-sm font-medium">
              {syncStateLabel(syncState, t)}
            </span>
          </div>

          {syncError && (
            <p className="sync-panel-error text-sm text-destructive" role="alert">
              {syncError}
            </p>
          )}

          {syncState === 'waiting' && waitingFor !== null && (
            <p className="text-sm text-muted-foreground" data-testid="sync-panel-waiting">
              {waitingForPeerLabel(syncPeers, waitingFor, t, now)}
            </p>
          )}

          <ExportRefusedNotice />

          <dl className="grid grid-cols-2 gap-4">
            <MetricCard
              value={<span className="sync-peer-count">{syncPeers.length}</span>}
              labelSlot={
                <MetricLabel
                  label={t('status.peerLabel', { count: syncPeers.length })}
                  info={t('status.peerCountInfo')}
                />
              }
            />

            <MetricCard
              value={
                <span className="sync-last-synced">
                  {syncLastSynced ? formatRelativeTime(syncLastSynced, t, now) : '--'}
                </span>
              }
              labelSlot={
                <MetricLabel
                  label={t('status.lastSyncedLabel')}
                  info={t('status.lastSyncedInfo')}
                />
              }
            />
          </dl>
        </div>
      </CardContent>
    </Card>
  )
}
