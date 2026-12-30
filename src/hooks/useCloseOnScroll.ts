import { type RefObject, useEffect, useEffectEvent } from 'react'

/** How far a menu's anchor may move under it: a wheel's small slip leaves the menu open. */
const SLIP_PX = 32

/**
 * Closes an open menu once a scroll has taken its anchor away from where it was
 * as the menu opened, so the menu never hangs beside something else.
 */
export function useCloseOnScroll(
  anchor: RefObject<Element | null> | undefined,
  open: boolean,
  close: () => void,
): void {
  const onClose = useEffectEvent(close)
  useEffect(() => {
    const el = open ? anchor?.current : null
    if (!el) return undefined
    const { top } = el.getBoundingClientRect()
    const check = () => {
      if (Math.abs(el.getBoundingClientRect().top - top) > SLIP_PX) onClose()
    }
    const options = { capture: true, passive: true }
    document.addEventListener('scroll', check, options)
    return () => document.removeEventListener('scroll', check, options)
  }, [anchor, open])
}
