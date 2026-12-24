import { useState } from 'react'

import { focusIsFree, giveFocusTo } from '@/hooks/useFocusOnClose'

/**
 * The `onCloseAutoFocus` of a dialog no trigger opens. Radix gives the focus back to the trigger,
 * so without one it is left on `<body>`; this gives it back to what had it when `open` turned true,
 * unless the close already moved it somewhere. Read while rendering: an `autoFocus` field in the
 * dialog takes the focus before any effect runs.
 */
export function useReturnFocus(open: boolean): () => void {
  const [wasOpen, setWasOpen] = useState(false)
  const [openedFrom, setOpenedFrom] = useState<Element | null>(null)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setOpenedFrom(document.activeElement)
  }
  return () => {
    if (focusIsFree() && openedFrom instanceof HTMLElement) {
      giveFocusTo(openedFrom)
    }
  }
}
