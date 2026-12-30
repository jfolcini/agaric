/**
 * UnfitValueMark — the mark beside a property value that doesn't fit its
 * key's definition. It opens Settings › Properties on the dialog
 * listing the key's values that don't fit (`UnfitPropertyValues`), through
 * the navigation store's `pendingPropertyReview`.
 */

import { TriangleAlert } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '@/components/ui/icon-button'
import { formatPropertyName } from '@/lib/property-utils'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation'

interface UnfitValueMarkProps {
  propKey: string
  value: string
  className?: string | undefined
}

export function UnfitValueMark({
  propKey,
  value,
  className,
}: UnfitValueMarkProps): React.ReactElement {
  const { t } = useTranslation()
  const label = t('property.unfitReview', { key: formatPropertyName(propKey, t), value })
  return (
    <IconButton
      size="icon-xs"
      variant="ghost"
      className={cn('text-alert-warning-foreground', className)}
      tooltip={label}
      ariaLabel={label}
      // A press must not blur the block's editor.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        // `StaticBlock.handleOuterClick` focuses the block on any bubbled click.
        e.stopPropagation()
        const navigation = useNavigationStore.getState()
        navigation.setPendingPropertyReview(propKey)
        navigation.setPendingSettingsTab('properties')
        navigation.setView('settings')
      }}
    >
      <TriangleAlert aria-hidden="true" />
    </IconButton>
  )
}
