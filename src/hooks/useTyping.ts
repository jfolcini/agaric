import { useEffect, useState } from 'react'

import { isEditableTarget } from '@/lib/keyboard-config/match'

function isTypingIn(selector: string): boolean {
  const el = document.activeElement
  return isEditableTarget(el) && el?.closest(selector) != null
}

/** Taller than any change of the keyboard's own height, lower than any keyboard. */
const KEYBOARD_PX = 120

/**
 * Takes the focus off the text field when the on-screen keyboard is put away with Back, which
 * leaves it there: the app takes a focused field for the keyboard being up. The webview ends at
 * the keyboard's top (`MainActivity.kt`), so it grows by it, in one step or in several. Leaving the
 * app puts the keyboard away too, and the field keeps the focus for the way back.
 */
export function useLeaveFieldWithKeyboard(): void {
  useEffect(() => {
    let width: number, lowest: number
    // As the app comes back the page has its new height already; its `resize` comes after.
    const measure = () => {
      ;({ innerWidth: width, innerHeight: lowest } = window)
    }
    measure()
    const onResize = () => {
      const { innerWidth, innerHeight } = window
      const grown = innerWidth === width && innerHeight - lowest > KEYBOARD_PX
      if (grown && isTypingIn('*')) (document.activeElement as HTMLElement).blur()
      lowest = innerWidth === width && !grown ? Math.min(lowest, innerHeight) : innerHeight
      width = innerWidth
    }
    window.addEventListener('resize', onResize)
    document.addEventListener('visibilitychange', measure)
    return () => {
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', measure)
    }
  }, [])
}

/**
 * For the `onTouchMove` of a list under its field: the finger scrolls the list now, and the
 * on-screen keyboard, which covers half of it, goes.
 */
export function leaveFieldOnDrag(): void {
  if (isTypingIn('*')) (document.activeElement as HTMLElement).blur()
}

/**
 * Whether focus is in a text field (one inside `selector`). On a touch phone that means the
 * on-screen keyboard is up.
 */
export function useTyping(selector = '*'): boolean {
  const [typing, setTyping] = useState(() => isTypingIn(selector))
  useEffect(() => {
    let leaving: ReturnType<typeof setTimeout> | undefined
    const update = () => {
      clearTimeout(leaving)
      if (isTypingIn(selector)) setTyping(true)
      // A tap blurs the field on its press: what comes back before the release would sit
      // under the finger, and the thing tapped would miss its click.
      else leaving = setTimeout(() => setTyping(false), 0)
    }
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    // A view that opens on its field takes the focus between this mount's render and its listeners.
    update()
    return () => {
      clearTimeout(leaving)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [selector])
  return typing
}
