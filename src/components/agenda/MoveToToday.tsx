import type React from 'react'
import { useEffect, useRef } from 'react'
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
  // From a press until the list is read again, a second one would move the same tasks.
  const pressed = useRef(false)
  const listed = tasks.map((task) => [task.id, task.due_date, task.scheduled_date]).join()
  useEffect(() => {
    pressed.current = false
  }, [listed])
  return (
    <Button
      variant="ghost"
      size="xs"
      // The ring is drawn inside: the lists' scroll areas would cut it off.
      className={cn('text-muted-foreground focus-visible:-outline-offset-3', className)}
      onClick={() => {
        if (pressed.current) return
        pressed.current = true
        void moveToToday(tasks).then((moved) => {
          if (!moved) pressed.current = false
        })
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
