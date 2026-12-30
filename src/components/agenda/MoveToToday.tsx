import { ChevronDown } from 'lucide-react'
import type React from 'react'
import { Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { MenuRowNote } from '@/components/ui/menu-row'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { moveLateTasks } from '@/hooks/block-value-write'
import type { BlockRow } from '@/lib/bindings'
import { dayFromToday, formatShortDay, nextWeekDay } from '@/lib/date-utils'
import { lazyPart } from '@/lib/lazy-with-preload'
import { cn } from '@/lib/utils'

// Lazy: react-day-picker loads when a date is picked, not with every list.
const DateEditor = lazyPart(() =>
  import('@/components/common/DateEditor').then((m) => ({ default: m.DateEditor })),
)

/** The other days of the menu beside the button. */
const DAYS = [
  { labelKey: 'dateChip.tomorrow', day: () => dayFromToday(1) },
  { labelKey: 'dateChip.nextWeek', day: nextWeekDay },
]

/**
 * The buttons at the end of an *Overdue* heading: `tasks`, the ones listed under it, move to
 * today, or from the arrow's menu to another day.
 */
export function MoveToToday({
  tasks,
  className,
}: {
  tasks: readonly BlockRow[]
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  // From a press until the list is read again, a second one would move the same tasks.
  const pressed = useRef(false)
  const listed = tasks.map((task) => [task.id, task.due_date, task.scheduled_date]).join()
  useEffect(() => {
    pressed.current = false
  }, [listed])
  const move = (to: string): void => {
    setOpen(false)
    if (pressed.current) return
    pressed.current = true
    void moveLateTasks(tasks, to).then((moved) => {
      if (!moved) pressed.current = false
    })
  }
  // The rings are drawn inside: the lists' scroll areas would cut them off.
  const buttonClass = 'text-muted-foreground focus-visible:-outline-offset-3'
  return (
    <span className={cn('flex shrink-0 items-center', className)}>
      <Button
        variant="ghost"
        size="xs"
        className={cn(buttonClass, 'pe-1')}
        onClick={() => move(dayFromToday(0))}
      >
        {t('taskRow.moveToToday')}
      </Button>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) setPicking(false)
        }}
        sheetTitle={t('taskRow.moveToOtherDay')}
      >
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className={buttonClass}
            aria-label={t('taskRow.moveToOtherDay')}
          >
            <ChevronDown aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className={picking ? 'w-auto' : 'w-56 p-1'}
          aria-label={t('taskRow.moveToOtherDay')}
        >
          {picking ? (
            <Suspense fallback={null}>
              <DateEditor value={null} onPick={move} />
            </Suspense>
          ) : (
            <>
              {DAYS.map(({ labelKey, day }) => (
                <PopoverMenuItem key={labelKey} onClick={() => move(day())}>
                  {t(labelKey)}
                  <MenuRowNote>{formatShortDay(day())}</MenuRowNote>
                </PopoverMenuItem>
              ))}
              <PopoverMenuItem onClick={() => setPicking(true)}>
                {t('taskRow.menuPickDate')}
              </PopoverMenuItem>
            </>
          )}
        </PopoverContent>
      </Popover>
    </span>
  )
}
