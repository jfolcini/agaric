/**
 * Holds on a page's undo and redo, for a write that shows before its undo entry
 * is pushed. An undo or redo pressed on what it shows waits for the entry: run
 * at once, it would take back the action before it, and the entry then clears
 * the redo.
 */

import { trackWrite } from '@/lib/unanswered-writes'

const held = new Map<string | null, Set<Promise<void>>>()

/** Make undos and redos of `pageId` pressed from now on wait until the returned function is called. */
export function holdUndo(pageId: string | null): () => void {
  const page = held.get(pageId) ?? new Set()
  held.set(pageId, page)
  let release: () => void = () => undefined
  const recorded = new Promise<void>((resolve) => {
    release = resolve
  })
  page.add(trackWrite(recorded))
  return () => {
    page.delete(recorded)
    release()
  }
}

interface OpenAction {
  /** The page whose history its writes are recorded on. */
  pageId: string | null
  /** How many `holdUndoWhile` calls on the page are running. */
  running: number
  /**
   * The undo entry its next write joins: the newest pushed on that page since it opened, but for a
   * `merge: false` one. Nothing tells whose write that was, so another edit made on the page
   * meanwhile joins it too.
   */
  entry?: object | undefined
}

const openActions = new Map<string | null, OpenAction>()

/**
 * `holdUndo` over all the writes of one action: an undo between two of them would take back half.
 * They join one undo entry of `pageId`, those on `otherPages` too, however long a write takes to
 * answer.
 */
export async function holdUndoWhile(
  pageId: string | null,
  writes: () => Promise<void>,
  otherPages: readonly string[] = [],
): Promise<void> {
  const recorded = [pageId, ...otherPages].map(holdUndo)
  const action = openActions.get(pageId) ?? { pageId, running: 0 }
  for (const id of [pageId, ...otherPages]) openActions.set(id, action)
  action.running += 1
  try {
    await writes()
  } finally {
    action.running -= 1
    for (const id of otherPages) openActions.delete(id)
    if (action.running === 0) openActions.delete(pageId)
    for (const release of recorded) release()
  }
}

/** The action that the writes on `pageId` belong to. */
export function openAction(pageId: string): OpenAction | undefined {
  return openActions.get(pageId)
}

/** The holds an undo or redo of `pageId` pressed now waits for. */
export function undoHolds(pageId: string | null): readonly Promise<void>[] {
  return [...(held.get(pageId) ?? [])]
}
