import { useCallback, useState } from 'react'

export interface SavedDraft {
  /** What was typed or sent, else the saved value. */
  value: string
  /** Shows `text`, and keeps it when a saved value arrives: the answer to an earlier write is older. */
  type: (text: string) => void
  /** Shows `text`, which is no longer being typed, until the next saved value arrives. */
  send: (text: string) => void
  /** Shows the saved value. */
  drop: () => void
  /** Another text than the saved one was sent and not dropped: the saved text is a change too. */
  isSending: boolean
}

/** The text of a field that saves on its own, over `saved`, which can change while it is typed in. */
export function useSavedDraft(saved: string): SavedDraft {
  const [draft, setDraft] = useState<{ text: string; typed: boolean } | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [seen, setSeen] = useState(saved)
  if (saved !== seen) {
    setSeen(saved)
    setSent(null)
    if (!draft?.typed || draft.text === saved) setDraft(null)
  }
  return {
    value: draft?.text ?? saved,
    type: useCallback((text) => setDraft({ text, typed: true }), []),
    send: useCallback((text) => {
      setDraft({ text, typed: false })
      setSent(text)
    }, []),
    drop: useCallback(() => {
      setDraft(null)
      setSent(null)
    }, []),
    isSending: sent !== null && sent !== saved,
  }
}
