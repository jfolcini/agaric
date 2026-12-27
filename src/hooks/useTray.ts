/**
 * useTray — the app shell's half of the tray icon: puts it up at start and
 * renames its menu when the language changes, while *Keep running when I close
 * the window* is on, and answers what the backend reports: about the icon, and
 * that the app or the session is about to end.
 */

import { emit } from '@tauri-apps/api/event'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { readKeepRunning, setKeepRunning } from '@/hooks/useKeepRunning'
import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { openQuickCapture } from '@/lib/overlay-events'
import { isMobilePlatform } from '@/lib/platform'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { saveBeforeExit } from '@/lib/unanswered-writes'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'

/** `TRAY_EVENT`'s payloads in `src-tauri/src/tray.rs`. */
type TrayEvent = 'hide' | 'capture' | 'today' | 'quit' | 'save'

/**
 * Write what is being typed, through the handlers that do it when the page goes
 * away: a hidden window is not reported to the page on every system.
 */
function saveTyping(): void {
  window.dispatchEvent(new Event('pagehide'))
}

function reportListening(listening: boolean): void {
  emit('tray-listening', listening).catch((err: unknown) => {
    logger.warn('useTray', 'reporting to the backend failed', { listening }, err)
  })
}

export function useTray(): void {
  const { t, i18n } = useTranslation()
  const language = i18n.language

  useEffect(() => {
    if (isMobilePlatform()) return
    readKeepRunning()
      .then((enabled) => (enabled ? setKeepRunning(true, t) : undefined))
      .catch((err: unknown) => {
        logger.warn('useTray', 'reading the keep-running setting failed', { language }, err)
      })
  }, [language, t])

  /** Once per device: say that the app is still there, and how to end it. */
  async function explainHiding(): Promise<void> {
    if (readPreference(PREFERENCES.keepRunningExplained)) return
    try {
      unwrap(
        await commands.notifyTask({ title: t('tray.hiddenTitle'), body: t('tray.hiddenBody') }),
      )
      writePreference(PREFERENCES.keepRunningExplained, true)
    } catch (err) {
      logger.warn('useTray', 'the notification about hiding failed', undefined, err)
    }
  }

  // The crash screen takes this hook down, and then nobody answers *Quit*.
  useEffect(() => () => reportListening(false), [])

  useTauriEventListener<TrayEvent>(
    'tray',
    ({ payload }) => {
      switch (payload) {
        case 'hide': {
          saveTyping()
          void explainHiding()
          break
        }
        // The app is about to end, or (`save`) a session that may still go on asks
        // whether it may end. The backend does not wait for this without end.
        case 'quit':
        case 'save': {
          saveBeforeExit()
            .then(() => emit('tray-saved', payload))
            .catch((err: unknown) => {
              logger.warn('useTray', 'saving before the end failed', undefined, err)
            })
          break
        }
        case 'capture': {
          openQuickCapture('')
          break
        }
        case 'today': {
          useNavigationStore.getState().setView('journal')
          useJournalStore.getState().navigateToDate(new Date(), 'daily')
          break
        }
      }
    },
    { onSubscribed: () => reportListening(true) },
  )
}
