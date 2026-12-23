import { useState } from 'react'

/** From this many references up, narrowing or sorting them is worth a row of controls. */
const MIN_REFERENCES = 6

/**
 * Whether a references section shows its filter controls: when its target has
 * enough references, or while a filter, sort or kind is set.
 *
 * Once shown for enough references they stay until the target changes: a filter
 * or a new sort reads the list again, and its count is 0 until that lands.
 */
export function useReferenceControls(targetId: string, count: number, inUse: boolean): boolean {
  const [enoughFor, setEnoughFor] = useState<string | null>(null)
  const enough = count >= MIN_REFERENCES
  if (enough && enoughFor !== targetId) setEnoughFor(targetId)
  return enough || inUse || enoughFor === targetId
}
