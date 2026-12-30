import { useEffect, useLayoutEffect, useRef } from 'react'

import { showListCursor } from '@/hooks/useListKeyboardNavigation'
import { whileLoading } from '@/lib/while-loading'
import { arrivedByStep } from '@/stores/navigation-history'

type List = 'agenda' | 'pages' | 'search'

/** The row last opened with the keyboard in each list, for the Back that returns to it. */
const openedRows = new Map<List, string>()

export function rememberOpenedRow(list: List, key: string | undefined): void {
  if (key !== undefined) openedRows.set(list, key)
}

/**
 * Back to a list a row was opened from with the keyboard: the cursor and the focus go to that row,
 * once it has loaded. `focusRow` puts them on the row at an index of `keys`, and answers false
 * while that row is not drawn.
 */
export function useReturnToRow(
  list: List,
  keys: readonly string[],
  focusRow: (index: number) => boolean,
): void {
  const latest = useRef({ keys, focusRow })
  useLayoutEffect(() => {
    latest.current = { keys, focusRow }
  })
  useEffect(() => {
    const key = openedRows.get(list)
    if (key === undefined) return
    if (!arrivedByStep()) {
      openedRows.delete(list)
      return
    }
    let first = true
    let unmounting = false
    const stop = whileLoading(
      () => {
        // The view restores its scroll position first.
        if (first) {
          first = false
          return true
        }
        const index = latest.current.keys.indexOf(key)
        if (index < 0 || !latest.current.focusRow(index)) return true
        showListCursor()
        return false
      },
      () => {
        if (!unmounting) openedRows.delete(list)
      },
    )
    return () => {
      unmounting = true
      stop()
    }
  }, [list])
}
