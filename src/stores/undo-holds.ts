/**
 * Holds on a page's undo and redo, for a write that shows before its undo entry
 * is pushed. An undo or redo pressed on what it shows waits for the entry: run
 * at once, it would take back the action before it, and the entry then clears
 * the redo.
 */

import { trackWrite } from '@/lib/unanswered-writes'

const held = new Map<string, Set<Promise<void>>>()

/** Make undos and redos of `pageId` pressed from now on wait until the returned function is called. */
export function holdUndo(pageId: string | null): () => void {
  if (pageId === null) return () => undefined
  const page = held.get(pageId) ?? new Set()
  held.set(pageId, page)
  let release: () => void = () => undefined
  const recorded = new Promise<void>((resolve) => {
    release = resolve
  })
  page.add(trackWrite(recorded))
  return () => {
    page.delete(recorded)
    if (page.size === 0 && held.get(pageId) === page) held.delete(pageId)
    release()
  }
}

/** `holdUndo` over all the writes of one action: an undo between two of them would take back half. */
export async function holdUndoWhile(
  pageId: string | null,
  writes: () => Promise<void>,
): Promise<void> {
  const recorded = holdUndo(pageId)
  try {
    await writes()
  } finally {
    recorded()
  }
}

/** The holds an undo or redo of `pageId` pressed now waits for. */
export function undoHolds(pageId: string): readonly Promise<void>[] {
  return [...(held.get(pageId) ?? [])]
}
