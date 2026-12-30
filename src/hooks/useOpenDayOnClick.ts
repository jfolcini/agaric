import type React from 'react'

import {
  delegatedMiddleClickProps,
  type MiddleClickProps,
  useOpenInBackgroundTab,
  useOpenPageOnClick,
} from '@/hooks/useOpenInBackgroundTab'
import type { DayEntry } from '@/lib/date-utils'

/**
 * Mouse props for what opens a day on a click: with the middle button or Ctrl/Cmd its page opens
 * in a tab behind, with Shift in the side pane. A day without a page has none to open there, and
 * a click is `open`'s.
 */
export function useOpenDayOnClick(
  { pageId, dateStr }: Pick<DayEntry, 'pageId' | 'dateStr'>,
  open: () => void,
): MiddleClickProps & { onClick: (e: React.MouseEvent) => void } {
  const openPage = useOpenPageOnClick()
  const openBehind = useOpenInBackgroundTab()
  return {
    onClick: (e) => {
      if (pageId && (e.ctrlKey || e.metaKey || e.shiftKey)) openPage(e, pageId, dateStr)
      else open()
    },
    ...delegatedMiddleClickProps(() =>
      pageId && openBehind ? () => openBehind(pageId, dateStr) : undefined,
    ),
  }
}
