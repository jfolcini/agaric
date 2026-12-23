import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { moveToToday } from '@/hooks/block-value-write'
import type { BlockRow } from '@/lib/bindings'
import { cn } from '@/lib/utils'

/** The button at the end of an *Overdue* heading: `tasks`, the ones listed under it, move to today. */
export function MoveToToday({
  tasks,
  className,
}: {
  tasks: readonly BlockRow[]
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Button
      variant="ghost"
      size="xs"
      className={cn('text-muted-foreground', className)}
      onClick={(e) => {
        // The second click of a double-click comes before the list is read again.
        if (e.detail <= 1) void moveToToday(tasks)
      }}
      // The list opens its cursor's row on Enter or Space; this key is the button's.
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
      }}
    >
      {t('taskRow.moveToToday')}
    </Button>
  )
}
