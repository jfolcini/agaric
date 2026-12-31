import { useCallback, useState } from 'react'

import type { OpRef } from '@/lib/bindings'
import { isUndone, useUndoStore } from '@/stores/undo'

export interface SavedDraft {
  /** What was typed or sent, else the saved value. */
  value: string
  /** Shows `text`, and keeps it when a saved value arrives: the answer to an earlier write is older. */
  type: (text: string) => void
  /** Shows `text`, which is no longer being typed, until the next saved value arrives. */
  send: (text: string) => void
  /**
   * `refs` wrote what was sent: undone, it gives way to the saved value, which an undo before the
   * write is read back leaves as it was.
   */
  wrote: (refs: readonly OpRef[]) => void
  /** Shows the saved value. */
  drop: () => void
  /** Another text than the saved one was sent and not dropped: the saved text is a change too. */
  isSending: boolean
}

/** The text of a field that saves on its own, over `saved`, which can change while it is typed in. */
export function useSavedDraft(saved: string): SavedDraft {
  const [draft, setDraft] = useState<{ text: string; typed: boolean } | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [refs, setRefs] = useState<readonly OpRef[]>([])
  const [seen, setSeen] = useState(saved)
  if (saved !== seen) {
    setSeen(saved)
    setSent(null)
    if (!draft?.typed || draft.text === saved) setDraft(null)
  }
  if (useUndoStore(() => isUndone(refs))) {
    setRefs([])
    setSent(null)
    if (!draft?.typed) setDraft(null)
  }
  return {
    value: draft?.text ?? saved,
    type: useCallback((text) => setDraft({ text, typed: true }), []),
    send: useCallback((text) => {
      setDraft({ text, typed: false })
      setSent(text)
      setRefs([])
    }, []),
    wrote: setRefs,
    drop: useCallback(() => {
      setDraft(null)
      setSent(null)
    }, []),
    isSending: sent !== null && sent !== saved,
  }
}
