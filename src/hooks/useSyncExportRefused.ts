/**
 * useSyncExportRefused — keeps the sync store's `exportRefused` current.
 *
 * The backend refuses to send this device's changes while its engine and SQL
 * disagree about a deleted block, says so on every round that refuses, and
 * once more when they are sent again. Each report replaces the last.
 *
 * No-op outside Tauri. Call once at app root (App.tsx).
 */

import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { logger } from '@/lib/logger'
import { useSyncStore } from '@/stores/sync'

/** Mirrors `EVENT_SYNC_EXPORT_REFUSED` in `agaric-sync/src/sync_events.rs`. */
export const SYNC_EXPORT_REFUSED_EVENT = 'sync:export_refused'

/** `SyncEvent::ExportRefused`, which rides a Tauri event, not specta. */
interface ExportRefusedPayload {
  refused: boolean
}

export function useSyncExportRefused(): void {
  const enabled = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  useTauriEventListener<ExportRefusedPayload>(
    SYNC_EXPORT_REFUSED_EVENT,
    (event) => {
      useSyncStore.getState().setExportRefused(event.payload.refused)
    },
    {
      enabled,
      onError: (err) => {
        logger.warn(
          'useSyncExportRefused',
          'Failed to listen to sync:export_refused',
          undefined,
          err,
        )
      },
    },
  )
}
