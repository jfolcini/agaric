import type { RefObject } from 'react'

/**
 * Keeps in `pressedElsewhere` whether the last press from now on was in the page's title
 * (`PageTitleEditor`) or on a button, whose menu closes if the focus leaves it: a first line that
 * arrives later then leaves the focus alone. Not a button of the welcome, which leaves the caret to it.
 * Nor where the focus is: a dialog that closes may give it back to the title of the page before.
 * Returns what stops it.
 */
export function watchPressElsewhere(pressedElsewhere: RefObject<boolean>): () => void {
  pressedElsewhere.current = false
  const onPointerDown = (e: PointerEvent): void => {
    const pressed = (e.target as Element).closest('h1, button')
    pressedElsewhere.current =
      pressed !== null && pressed.closest('[data-testid="welcome-modal"]') === null
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  return () => document.removeEventListener('pointerdown', onPointerDown, true)
}
