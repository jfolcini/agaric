import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Kbd } from '@/components/ui/kbd'

/** A shortcut's keys where it has to name them, or *No key* in their place. */
export function ShortcutKeys({
  keys,
  size,
}: {
  keys: string
  size?: 'sm' | 'md'
}): React.ReactElement {
  const { t } = useTranslation()
  if (keys !== '') return <Kbd keys={keys} size={size} />
  return <span className="text-muted-foreground">{t('keyboard.settings.noKey')}</span>
}
