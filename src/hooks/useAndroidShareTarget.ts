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
 * A shortcut that started the app waits for the welcome to close: the welcome
 * would open over, or under, what the shortcut opened.
 *
 * Call it after `useAppDialogs`, whose listener opens the dialog.
 */

import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { capturePayloadForText, handleCapturePayload } from '@/hooks/useDeepLinkRouter'
import { isOnboardingDone, WELCOME_CLOSED_EVENT } from '@/lib/onboarding'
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
  const waiting = useRef<string | null>(null)

  useEffect(() => {
    setShortcutLabels(t('launcherShortcut.newNote'), t('journal.today'), t('sidebar.search'))
  }, [t])

  useEffect(() => {
    if (!started) return
    const openShortcut = (action: string | null): void => {
      if (action == null) return
      waiting.current = null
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
    const openSharedText = (): void => {
      const text = takePendingSharedText()
      if (text != null) handleCapturePayload(capturePayloadForText(text))
    }
    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return
      openSharedText()
      openShortcut(takePendingShortcut())
    }
    const openWaiting = (): void => openShortcut(waiting.current)
    openSharedText()
    if (isOnboardingDone()) openShortcut(takePendingShortcut())
    else waiting.current ??= takePendingShortcut()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener(WELCOME_CLOSED_EVENT, openWaiting)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener(WELCOME_CLOSED_EVENT, openWaiting)
    }
  }, [started, setQuickCaptureOpen])
}
