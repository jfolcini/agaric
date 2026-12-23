import { useEffect, useState } from 'react'

import { isEditableTarget } from '@/lib/keyboard-config/match'

function isTypingIn(selector: string): boolean {
  const el = document.activeElement
  return isEditableTarget(el) && el?.closest(selector) != null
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
