/**
 * QueryResultTarget — what a pointer can do with a query result beside opening
 * it, on a table's title, a list's row and a board's card alike: a middle or a
 * Ctrl/Cmd+click opens its page in a background tab and a Shift+click in the
 * side pane, as on a link, and a right click (on touch, a hold) opens the menu
 * the Agenda's rows have, which on a task also sets its date and priority.
 */

import { Slot } from 'radix-ui'
import type React from 'react'
import { Suspense, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { TargetMenuItem } from '@/components/common/NewTabTarget'
import { RescheduleEditor, RowMenu } from '@/components/editor/BlockListItem'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { setRowTaskDates } from '@/hooks/block-value-write'
import { clearsDates, movedFields, type TaskDates } from '@/hooks/task-dates'
import { stopRowKeys } from '@/hooks/useListKeyboardNavigation'
import { modifiedClickProps, useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import type { BlockRow } from '@/lib/bindings'

export interface QueryResultTargetProps {
  block: BlockRow
  /** The title of the block's page. */
  pageTitle: string
  /** What the list offers for this result in its menu. */
  items?: readonly TargetMenuItem[] | undefined
  /** The element that opens the result; it takes a ref and event props. */
  children: React.ReactElement
}

export function QueryResultTarget({
  block,
  pageTitle,
  items,
  children,
}: QueryResultTargetProps): React.ReactElement {
  const { t } = useTranslation()
  const ref = useRef<HTMLElement>(null)
  const [picking, setPicking] = useState(false)
  const openInTab = useOpenInBackgroundTab()
  const openInPane = useOpenInSidePane()
  const pageId = block.page_id
  if (pageId === null) return children

  const moved = movedFields(block)
  const [first] = moved
  const writeDates = async (dates: TaskDates): Promise<void> => {
    await setRowTaskDates(block, dates)
  }
  const moveTo = (date: string | null): Promise<void> =>
    writeDates(Object.fromEntries(moved.map((field) => [field, date])))
  return (
    <>
      <RowMenu
        pageId={pageId}
        pageTitle={pageTitle}
        task={block.todo_state === null ? null : block}
        priority={block.priority}
        clearDates={clearsDates(block, writeDates)}
        movesDue={first === 'due_date'}
        moveTo={moveTo}
        onPickDate={() => setPicking(true)}
        more={items}
      >
        <Slot.Root
          ref={ref}
          {...modifiedClickProps(
            openInTab && (() => openInTab(pageId, pageTitle)),
            openInPane && (() => openInPane(pageId, pageTitle)),
          )}
        >
          {children}
        </Slot.Root>
      </RowMenu>
      <Popover open={picking} onOpenChange={setPicking} sheetTitle={t('block.reschedule')}>
        <PopoverAnchor virtualRef={ref as React.RefObject<HTMLElement>} />
        {/* Outside the content so the popover's shell and the editor appear together. */}
        <Suspense fallback={null}>
          {picking && (
            <PopoverContent
              align="start"
              className="w-auto"
              aria-label={t('block.reschedule')}
              // They reach the list the result is in through React's tree.
              onClick={(e) => e.stopPropagation()}
              onKeyDown={stopRowKeys}
              onCloseAutoFocus={(e) => {
                e.preventDefault()
                ref.current?.focus()
              }}
            >
              <RescheduleEditor
                date={first && block[first]}
                onReschedule={(date) => {
                  setPicking(false)
                  void moveTo(date)
                }}
              />
            </PopoverContent>
          )}
        </Suspense>
      </Popover>
    </>
  )
}
