/** The mark the arrows move over the matches of a search field, and Enter takes. */

import { type KeyboardEvent, useEffect, useId, useState } from 'react'

import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { isComposingKey } from '@/lib/composing-key'

interface MatchMarkOptions {
  search: string
  itemCount: number
  /** The match marked once `search` changes, -1 for none. */
  start: number
  onTake: (index: number) => void
}

export function useMatchMark({ search, itemCount, start, onTake }: MatchMarkOptions) {
  const matches = `${search}\n${itemCount}\n${start}`
  // The matches an arrow last moved the mark in.
  const [movedIn, setMovedIn] = useState<string | null>(null)
  const { focusedIndex, setFocusedIndex, handleKeyDown } = useListKeyboardNavigation({
    itemCount,
    onSelect: () => onTake(marked),
  })
  // Not the list's cursor until an arrow moves it: that follows new matches an
  // effect later, and an Enter right after the last letter would take the match
  // before it.
  const marked = movedIn === matches ? focusedIndex : start
  useEffect(() => setFocusedIndex(start), [matches, start, setFocusedIndex])

  const listId = useId()
  useEffect(() => {
    document.getElementById(`${listId}-${marked}`)?.scrollIntoView({ block: 'nearest' })
  }, [listId, marked])

  const rowProps = (index: number) => ({
    id: `${listId}-${index}`,
    'data-highlighted': index === marked ? '' : undefined,
  })
  const fieldProps = {
    onKeyDown: (e: KeyboardEvent): void => {
      // A space is typed.
      if (e.key === ' ' || isComposingKey(e)) return
      // Or Enter goes on to press the button a closing picker hands the focus to.
      if (!handleKeyDown(e)) return
      e.preventDefault()
      if (e.key !== 'Enter') setMovedIn(matches)
    },
    'aria-activedescendant': marked >= 0 && marked < itemCount ? `${listId}-${marked}` : undefined,
  }
  return { rowProps, fieldProps }
}
