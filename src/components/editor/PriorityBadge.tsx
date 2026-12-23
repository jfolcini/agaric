/**
 * The priority badge — the one drawing of a priority a click steps to the next
 * one, in a block and in the task rows.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { metaChipVariants } from '@/components/ui/meta-chip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { priorityColor } from '@/lib/priority-color'
import { cn } from '@/lib/utils'

/**
 * Display label for a priority level: `P{level}`, so a level from before the
 * levels were fixed, which can be any string, renders too.
 */
export function priorityLabel(priority: string): string {
  return `P${priority}`
}

/** The step to no priority removes the badge; in a list, the row it stood in takes its focus. */
function focusRowOnRemoval(badge: HTMLButtonElement): () => void {
  return () => {
    if (document.activeElement === badge) badge.closest<HTMLElement>('li[tabindex]')?.focus()
  }
}

export function PriorityBadge({
  priority,
  onCycle,
  className,
  tabIndex,
}: {
  priority: string
  /** Steps to the next priority; without it the badge is no control. */
  onCycle?: (() => void) | undefined
  className?: string
  tabIndex?: number | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const badge = (
    <span className={cn(metaChipVariants(), 'font-semibold', priorityColor(priority))}>
      {priorityLabel(priority)}
    </span>
  )
  if (!onCycle) {
    return (
      <span className="priority-badge flex-shrink-0 flex items-center" data-testid="priority-badge">
        {badge}
      </span>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={focusRowOnRemoval}
          type="button"
          tabIndex={tabIndex}
          className={cn(
            'priority-badge flex-shrink-0 transition-colors focus-ring-visible active:scale-95 touch-hit-area flex items-center justify-center',
            className,
          )}
          data-testid="priority-badge"
          aria-label={t('block.priorityCycle', { level: priorityLabel(priority) })}
          // The badge is a toggle button cycling the block's
          // priority; expose its set/unset state per WAI-ARIA toggle-button
          // semantics. The badge only renders when a priority is set, so the
          // pressed state is always `true` here.
          aria-pressed
          // Keep editor focus on click (see collapse-toggle note).
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            onCycle()
          }}
          // A list row opens its block on Enter or Space; this key is the badge's.
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          }}
        >
          {badge}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {t('block.priorityTip', { level: priorityLabel(priority) })}
      </TooltipContent>
    </Tooltip>
  )
}
