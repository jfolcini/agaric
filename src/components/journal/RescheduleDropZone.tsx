/** A day, or *No date*, that a dragged task can be dropped on (`useDropDay`). */

import type React from 'react'

import { DROP_DAY_CLASS } from '@/hooks/useDropDay'
import { cn } from '@/lib/utils'

interface RescheduleDropZoneProps {
  /** An ISO date, or `NO_DATE`. */
  dateStr: string
  children: React.ReactNode
  className?: string | undefined
}

export function RescheduleDropZone({
  dateStr,
  children,
  className,
}: RescheduleDropZoneProps): React.ReactElement {
  return (
    <div
      data-drop-date={dateStr}
      data-testid={`reschedule-drop-zone-${dateStr}`}
      className={cn('rounded-lg transition-colors', DROP_DAY_CLASS, className)}
    >
      {children}
    </div>
  )
}
