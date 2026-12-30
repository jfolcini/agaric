import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'

/** Tells the backend the shown language, for the spell checker of WebKitGTK. */
export function useSpellCheckLanguage(): void {
  const { language } = useTranslation().i18n

  useEffect(() => {
    void commands
      .setSpellCheckLanguage(language)
      .then(unwrap)
      .catch((err: unknown) => {
        logger.warn('useSpellCheckLanguage', 'turning on the spell check failed', { language }, err)
      })
  }, [language])
}
