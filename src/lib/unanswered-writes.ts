/**
 * Writes of what the person typed or changed that the backend has not answered.
 * The app ends only once they have, because a save can wait behind another one
 * and reach the backend, or fail and be kept as a draft, only after that.
 */

import { flushActiveDraft } from '@/lib/active-draft-flush'
import { leaveUnsavedField } from '@/lib/unsaved-field'

const unanswered = new Set<Promise<unknown>>()

/** Have the app's end wait for `write`, and return it. */
export function trackWrite<T>(write: Promise<T>): Promise<T> {
  unanswered.add(write)
  const answered = () => unanswered.delete(write)
  void write.then(answered, answered)
  return write
}

/** Resolves once no write is unanswered; one that is answered may start another. */
export async function writesSettled(): Promise<void> {
  while (unanswered.size > 0) await Promise.allSettled(unanswered)
}

/** Save what is being typed, and wait for every save. */
export async function saveTyped(): Promise<void> {
  await flushActiveDraft()
  await writesSettled()
}

/**
 * Save what is being typed and wait for every save. What only leaving the block
 * can save, such as a tag still written as text, is kept as a draft, last: until
 * the saves are answered the text its change starts from is not known.
 */
export async function saveBeforeExit(): Promise<void> {
  leaveUnsavedField()
  await saveTyped()
  window.dispatchEvent(new Event('pagehide'))
  await writesSettled()
}
