/**
 * Around a journal panel's list: the page scrolls it, except in the task column
 * beside the notes, which is as tall as the pane, so there each list scrolls in
 * its panel.
 */

import { createContext, type ReactNode, useContext } from 'react'

import { ScrollArea } from '@/components/ui/scroll-area'

/** Whether the day's tasks stand in that column. */
export const TasksBesideContext = createContext(false)

export function ColumnScrollArea({
  viewportClassName,
  children,
}: {
  viewportClassName: string
  children: ReactNode
}): React.ReactElement {
  // The rows' `px-3` hangs outside the column (`OUTLINE_ROW_CLASS`).
  return useContext(TasksBesideContext) ? (
    <ScrollArea className="-mx-3 min-h-0" viewportClassName={viewportClassName}>
      {children}
    </ScrollArea>
  ) : (
    <div className="-mx-3">{children}</div>
  )
}
