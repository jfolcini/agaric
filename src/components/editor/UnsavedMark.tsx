/**
 * The "Not saved" mark of a block whose last save failed: its text is on
 * screen and in a draft, not in the notes yet (`@/lib/unsaved-edits`).
 */

import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { useIsUnsaved } from '@/lib/unsaved-edits'

export function UnsavedMark({
  blockId,
  className,
}: {
  blockId: string
  className: string
}): React.ReactElement | null {
  const { t } = useTranslation()
  if (!useIsUnsaved(blockId)) return null
  return (
    <Badge tone="destructive" size="compact" className={className} data-testid="block-not-saved">
      {t('block.notSaved')}
    </Badge>
  )
}
