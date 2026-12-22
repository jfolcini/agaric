/**
 * The question a cancelled repeating task asks: end the series, or skip this
 * occurrence. `setTodoState` (`repeat-utils.ts`) asks it from outside React, so
 * the open question lives here and `RepeatCancelDialog`, mounted once by `App`,
 * shows it.
 */

import { useSyncExternalStore } from 'react'

export type RepeatCancel = 'end_series' | 'skip_occurrence'

export interface RepeatCancelQuestion {
  /** The first answer counts; `null` dismisses the question. */
  answer: (answer: RepeatCancel | null) => void
}

let open: RepeatCancelQuestion | null = null
const listeners = new Set<() => void>()

function show(question: RepeatCancelQuestion | null): void {
  open = question
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Ask, dismissing a question still open. Resolves the answer, `null` for a dismissal. */
export function askRepeatCancel(): Promise<RepeatCancel | null> {
  open?.answer(null)
  return new Promise((resolve) => {
    show({
      answer: (answer) => {
        show(null)
        resolve(answer)
      },
    })
  })
}

/** The question to show, if one is open. */
export function useRepeatCancelQuestion(): RepeatCancelQuestion | null {
  return useSyncExternalStore(subscribe, () => open)
}
