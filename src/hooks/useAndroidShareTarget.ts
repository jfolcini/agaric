/**
 * useAndroidShareTarget — what another Android app or a shortcut behind
 * Agaric's icon asks for. Text shared or selected in another app opens Quick
 * Capture holding it, as an `agaric://capture?text=` link does: the user still
 * presses Capture. A shortcut opens Quick Capture, today or the search.
 *
 * Both are read when the app has started (they started it) and each time the
 * page becomes visible (they came to the running app: Android pauses the
 * activity before it delivers the intent and resumes it after). A no-op where
 * there is no `AgaricShareBridge`.
 *
 * Call it after `useAppDialogs`, whose listener opens the dialog.
 */

import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { capturePayloadForText, handleCapturePayload } from '@/hooks/useDeepLinkRouter'
import { CLOSE_ALL_OVERLAYS_EVENT, openQuickCapture } from '@/lib/overlay-events'
import {
  setShortcutLabels,
  takePendingSharedText,
  takePendingShortcut,
} from '@/lib/platform/android-share-bridge'
import { useBootStore } from '@/stores/boot'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

export function useAndroidShareTarget(setQuickCaptureOpen: (open: boolean) => void): void {
  const { t } = useTranslation()
  // The start can still change the space, and with it the view *Today* sets.
  const started = useBootStore((s) => s.state === 'ready')

  useEffect(() => {
    setShortcutLabels(t('launcherShortcut.newNote'), t('journal.today'), t('sidebar.search'))
  }, [t])

  useEffect(() => {
    if (!started) return
    const openShortcut = (): void => {
      const action = takePendingShortcut()
      if (action == null) return
      // The menu, or a sheet an earlier shortcut opened, would cover this one.
      // Closed, Quick Capture keeps its text.
      window.dispatchEvent(new CustomEvent(CLOSE_ALL_OVERLAYS_EVENT))
      useSearchSheetStore.getState().close()
      if (action !== 'capture') setQuickCaptureOpen(false)
      switch (action) {
        case 'capture': {
          openQuickCapture('')
          break
        }
        case 'today': {
          useNavigationStore.getState().setView('journal')
          useJournalStore.getState().navigateToDate(new Date(), 'daily')
          break
        }
        case 'search': {
          useSearchSheetStore.getState().open$('all-pages')
          break
        }
      }
    }
    const openPending = (): void => {
      const text = takePendingSharedText()
      if (text != null) handleCapturePayload(capturePayloadForText(text))
      openShortcut()
    }
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') openPending()
    }
    openPending()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [started, setQuickCaptureOpen])
}
