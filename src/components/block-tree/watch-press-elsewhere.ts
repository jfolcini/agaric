import type { RefObject } from 'react'

/**
 * Keeps in `pressedElsewhere` whether the last press from now on was in the page's title
 * (`PageTitleEditor`) or on a button, whose menu closes if the focus leaves it: a first line that
 * arrives later then leaves the focus alone. Not where the focus is: a dialog that closes may give
 * it back to the title of the page before. Returns what stops it.
 */
export function watchPressElsewhere(pressedElsewhere: RefObject<boolean>): () => void {
  pressedElsewhere.current = false
  const onPointerDown = (e: PointerEvent): void => {
    pressedElsewhere.current = (e.target as Element).closest('h1, button') !== null
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  return () => document.removeEventListener('pointerdown', onPointerDown, true)
}
