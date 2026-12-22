/**
 * useRecoveryStatus — surface a degraded boot to the user.
 *
 * The backend's boot-time op-log replay can fail wholesale (a corrupted
 * `op_log`, a stuck foreground queue, or the multi-device hard-abort).
 * Previously that error was downgraded to a `tracing::warn!` and the app
 * booted into an incomplete/stale materialized view with ZERO UI signal —
 * the user kept editing/querying stale data, and writes layered on top
 * compounded the divergence.
 *
 * The backend now (a) records the failure in `RecoveryReport::replay_errors`,
 * (b) emits a durable `recovery:degraded` Tauri event, and (c) stores the
 * status in managed state for `get_recovery_status`. This hook consumes
 * both, exactly mirroring `useDeepLinkRouter`'s "emit + query-on-mount
 * backfill" shape: boot runs (and emits) before the webview registers its
 * listener, so the live event can be missed — the mount-time backfill via
 * `getRecoveryStatus()` covers that race.
 *
 * The signal is a PERSISTENT (`duration: Infinity`) warning toast, deduped
 * by a fixed id so the live event and the backfill collapse into a single
 * banner. Nothing is lost (the op log is canonical); the message tells the
 * user a restart usually re-runs recovery cleanly and to avoid large edits
 * until then.
 *
 * The same backfill also carries the boot's sync-quarantine count
 * (`showSyncQuarantinedToast`) and the restore it gave up
 * (`showRestoreGivenUpToast`).
 *
 * No-op outside Tauri (browser dev sessions without `__TAURI_INTERNALS__`).
 * Mount once in `App.tsx`.
 */

import { useEffect, useRef } from 'react'

import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { RecoveryStatus } from '@/lib/bindings'
import { formatErrorForDisplay } from '@/lib/error-display'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useBootStore } from '@/stores/boot'
import { useNavigationStore } from '@/stores/navigation'

/** Event name — must mirror `EVENT_RECOVERY_DEGRADED` in
 *  `src-tauri/agaric-sync/src/recovery/mod.rs`. */
export const RECOVERY_DEGRADED_EVENT = 'recovery:degraded'

/** Fixed sonner id so the live event and the mount backfill collapse into
 *  one persistent banner instead of stacking two. */
export const RECOVERY_DEGRADED_TOAST_ID = 'recovery-degraded'

/** Fixed sonner id for the boot-quarantine warning. */
export const SYNC_QUARANTINED_TOAST_ID = 'sync-quarantined'

/** Fixed sonner id for the restore boot gave up. */
export const RESTORE_GIVEN_UP_TOAST_ID = 'restore-given-up'

/** Defensive shape check for the `RecoveryStatus` payload. */
function isRecoveryStatus(p: unknown): p is RecoveryStatus {
  return (
    typeof p === 'object' &&
    p !== null &&
    'degraded' in p &&
    typeof (p as { degraded: unknown }).degraded === 'boolean'
  )
}

/**
 * Show the persistent degraded-boot banner. Idempotent: sonner dedupes by
 * `id`, so calling this from both the live listener and the backfill only
 * ever shows one toast. Only fires when `status.degraded` is true.
 */
export function showRecoveryDegradedBanner(status: RecoveryStatus): void {
  if (!status.degraded) return
  logger.warn('boot', 'boot op-log replay degraded — materialized view may be stale', {
    replayErrors: status.replay_errors,
  })
  notify.warning(i18n.t('boot.recoveryDegradedBody'), {
    id: RECOVERY_DEGRADED_TOAST_ID,
    // Persist until the user dismisses it — a transient toast would scroll
    // away before a user who stepped away from a crashed session sees it.
    duration: Number.POSITIVE_INFINITY,
  })
}

function openSyncSettings(): void {
  const navigation = useNavigationStore.getState()
  navigation.setPendingSettingsTab('sync')
  navigation.setView('settings')
}

/**
 * Warn on the boot that moved inbound sync deltas to quarantine. Only
 * that boot reports a non-zero count, so a backlog nobody can clear does not
 * nag on every start. Persistent and deduped by `id`, like the degraded banner.
 */
export function showSyncQuarantinedToast(status: RecoveryStatus): void {
  const count = status.sync_quarantined_this_boot
  if (count === 0) return
  notify.warning(i18n.t('boot.syncQuarantinedBody', { count }), {
    id: SYNC_QUARANTINED_TOAST_ID,
    duration: Number.POSITIVE_INFINITY,
    action: { label: i18n.t('action.review'), onClick: openSyncSettings },
  })
}

/**
 * Say that the restore asked for before this start did not happen. The notes
 * are the old ones with nothing else to say why; only the start that gave it
 * up reports it. Persistent and deduped by `id`, like the degraded banner.
 */
export function showRestoreGivenUpToast(status: RecoveryStatus): void {
  const givenUp = status.restore_given_up
  if (givenUp === null) return
  notify.warning(
    i18n.t('boot.restoreGivenUp', {
      reason: formatErrorForDisplay(new Error(givenUp.reason)),
      snapshot: givenUp.snapshot,
    }),
    { id: RESTORE_GIVEN_UP_TOAST_ID, duration: Number.POSITIVE_INFINITY },
  )
}

export function useRecoveryStatus(): void {
  const enabled = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  // On Android the web view mounts while the backend is still starting, and
  // every command is refused until it has: asked then, the status was lost.
  const started = useBootStore((s) => s.state === 'ready')

  // Live event: emitted once by the backend at boot when replay failed.
  useTauriEventListener<unknown>(
    RECOVERY_DEGRADED_EVENT,
    (event) => {
      if (!isRecoveryStatus(event.payload)) {
        logger.warn('boot', 'recovery:degraded payload malformed', {
          payload: JSON.stringify(event.payload),
        })
        return
      }
      showRecoveryDegradedBanner(event.payload)
    },
    {
      enabled,
      onError: (err) => {
        logger.warn('boot', `Failed to listen to ${RECOVERY_DEGRADED_EVENT}`, undefined, err)
      },
    },
  )

  // Backfill: boot emits before this listener registers, so query the
  // stored status once the backend answers and show the banner if the boot
  // was degraded.
  const backfilled = useRef(false)
  useEffect(() => {
    if (!enabled || !started || backfilled.current) return
    backfilled.current = true
    let cancelled = false
    commands
      .getRecoveryStatus()
      .then((res) => {
        const status = unwrap(res)
        if (cancelled) return
        showRecoveryDegradedBanner(status)
        // Backfill only: the `recovery:degraded` event fires on a degraded
        // boot alone, so it cannot carry this signal.
        showSyncQuarantinedToast(status)
        showRestoreGivenUpToast(status)
      })
      .catch((err: unknown) => {
        logger.warn('boot', 'getRecoveryStatus() rejected', undefined, err)
      })
    return () => {
      cancelled = true
    }
  }, [enabled, started])
}
