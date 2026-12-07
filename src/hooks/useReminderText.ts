/**
 * useReminderText — hands the backend the words of a reminder notification in
 * the UI language. The reminder job runs in Rust with no webview to ask, and
 * the translations live in the frontend catalogs, so the shell sends them to
 * `app_settings` (`commands.setReminderText`) whenever the shown language
 * changes.
 *
 * Keyed on `i18n.language`, the locale actually shown, not on `useLanguage`'s
 * preference: `src/main.tsx` loads the locale before the first render, so that
 * hook's effect does nothing at boot.
 */

import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'

export function useReminderText(): void {
  const { t, i18n } = useTranslation()
  const language = i18n.language

  useEffect(() => {
    void commands
      .setReminderText({
        channelName: t('notifications.reminderChannelName'),
        dueToday: t('notifications.reminderDueToday'),
      })
      .then(unwrap)
      .catch((err: unknown) => {
        logger.warn('useReminderText', 'saving the reminder text failed', { language }, err)
      })
  }, [language, t])
}
