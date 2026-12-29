/**
 * Moves the journal to the new today when the day changes under it
 * (`followToday`), so the morning's first words do not land on yesterday. The
 * caret still stands in yesterday's line then, so it does not hold the move;
 * writing within the last minute does, until the next pause. Leaving the page
 * saves the line, as any view change does. A machine that wakes with no focus
 * event and no press, straight into typing, still writes on yesterday until
 * that pause: moving at the key would drop the words being typed.
 */

import { useEffect, useRef } from 'react'

import { useToday } from '@/hooks/useToday'
import { useJournalStore } from '@/stores/journal'

const WRITING_PAUSE_MS = 60_000

export function useJournalFollowsToday(): void {
  const today = useToday()
  const lastWritten = useRef(0)

  useEffect(() => {
    const written = () => {
      lastWritten.current = Date.now()
    }
    // A phone's keyboard can send only `input`.
    window.addEventListener('keydown', written, true)
    window.addEventListener('input', written, true)
    return () => {
      window.removeEventListener('keydown', written, true)
      window.removeEventListener('input', written, true)
    }
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const moveOncePaused = () => {
      const wait = lastWritten.current + WRITING_PAUSE_MS - Date.now()
      if (wait > 0) timer = setTimeout(moveOncePaused, wait)
      else useJournalStore.getState().followToday()
    }
    moveOncePaused()
    return () => clearTimeout(timer)
  }, [today])
}
