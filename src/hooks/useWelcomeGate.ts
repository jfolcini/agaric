/**
 * `useWelcomeGate` — the App shell's first-run gate for the lazy
 * `WelcomeModal` and for the gestures that follow it on a phone
 * (`GestureCoachMark`), plus the re-entry path.
 *
 * The flag is read ONCE per session (the `useState` lazy initializer) so a
 * user who has finished onboarding never mounts the modal — and therefore
 * never fetches its chunk — on boot. What changed: the gate is now
 * *state*, and `resetOnboarding()` (Settings → About → "Show the welcome
 * again") flips it back on via the `SHOW_WELCOME_EVENT` window event.
 *
 * `remountKey` exists because `WelcomeModal` derives its `open` state from
 * its own `useState(() => !isOnboardingDone())` initializer. Once the modal
 * has been dismissed in-session it stays mounted with `open === false`, so
 * merely setting `show` back to `true` would change nothing. Feeding
 * `remountKey` to the modal's `key` prop forces a fresh mount whose
 * initializer re-reads the (now cleared) flag and opens.
 *
 * The gestures wait for a line written since the welcome was last asked for.
 */

import { useEffect, useState } from 'react'

import { useShouldShowMobileChrome } from '@/hooks/useShouldShowMobileChrome'
import { LINE_WRITTEN_EVENT } from '@/lib/gesture-coachmark'
import { isOnboardingDone, SHOW_WELCOME_EVENT } from '@/lib/onboarding'

export interface WelcomeGate {
  /** Whether the App shell should mount `WelcomeModal` at all. */
  show: boolean
  /** Pass as the modal's `key` — bumping it remounts (and so re-opens) it. */
  remountKey: number
  /** Whether the App shell should mount `GestureCoachMark`. */
  showGestures: boolean
}

export function useWelcomeGate(): WelcomeGate {
  const [show, setShow] = useState(() => !isOnboardingDone())
  const [remountKey, setRemountKey] = useState(0)
  const [lineWritten, setLineWritten] = useState(false)
  const mobileChrome = useShouldShowMobileChrome()

  useEffect(() => {
    function handleShowWelcome(): void {
      setShow(true)
      setRemountKey((key) => key + 1)
      setLineWritten(false)
    }
    function handleLineWritten(): void {
      setLineWritten(true)
    }
    window.addEventListener(SHOW_WELCOME_EVENT, handleShowWelcome)
    window.addEventListener(LINE_WRITTEN_EVENT, handleLineWritten)
    return () => {
      window.removeEventListener(SHOW_WELCOME_EVENT, handleShowWelcome)
      window.removeEventListener(LINE_WRITTEN_EVENT, handleLineWritten)
    }
  }, [])

  return { show, remountKey, showGestures: lineWritten && mobileChrome }
}
