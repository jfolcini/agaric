import type { invoke } from '@tauri-apps/api/core'
import type { MockedFunction } from 'vitest'

import { allUndoHolds } from '@/stores/undo-holds'

/** For each call of `command` from now on: whether undo is held (`holdUndo`) once it is sent. */
export function heldDuring(
  mockedInvoke: MockedFunction<typeof invoke>,
  command: string,
): boolean[] {
  const answer = mockedInvoke.getMockImplementation()
  if (answer === undefined) throw new Error('mock the commands first')
  const held: boolean[] = []
  mockedInvoke.mockImplementation((sent, args) => {
    if (sent === command) queueMicrotask(() => held.push(allUndoHolds().length > 0))
    return answer(sent, args)
  })
  return held
}
