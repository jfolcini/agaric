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
  /** The pages whose histories each hold its writes, on any of them. */
  pageIds: readonly (string | null)[]
  /** How many `holdUndoWhile` calls on the page are running. */
  running: number
  /**
   * The undo entry its next write joins: the newest pushed on the first page since it opened, but for a
   * `merge: false` one. Nothing tells whose write that was, so another edit made on the page
   * meanwhile joins it too.
   */
  entry?: object | undefined
  /** An `opens` write started that entry, so it holds none of the typing saved just before. */
  opened?: boolean | undefined
  /** A paste is part of it; any other keeps an entry of its own. */
  takesPaste?: boolean
}

const openActions = new Map<string | null, OpenAction>()

/**
 * `holdUndo` over all the writes of one action: an undo between two of them would take back half.
 * They join one undo entry, those on `otherPages` too, however long a write takes to answer. An undo
 * on any of the pages takes it back.
 */
export async function holdUndoWhile(
  pageId: string | null,
  writes: () => Promise<void>,
  otherPages: readonly string[] = [],
): Promise<void> {
  const pageIds = [pageId, ...otherPages]
  const recorded = pageIds.map(holdUndo)
  const action = openActions.get(pageId) ?? { pageIds, running: 0 }
  for (const id of pageIds) openActions.set(id, action)
  action.running += 1
  try {
    await writes()
  } finally {
    action.running -= 1
    // A page that this call alone brought in leaves with it; the action's own stay to its end.
    const over = pageIds.filter((id) => !action.pageIds.includes(id))
    if (action.running === 0) over.push(...action.pageIds)
    // Not one that a newer action has taken since.
    for (const id of over) if (openActions.get(id) === action) openActions.delete(id)
    for (const release of recorded) release()
  }
}

/** The pastes on `pageId` from now on are part of the action under way. */
export function takePaste(pageId: string | null): void {
  const action = openActions.get(pageId)
  if (action) action.takesPaste = true
}

/** The action that the writes on `pageId` belong to. */
export function openAction(pageId: string): OpenAction | undefined {
  return openActions.get(pageId)
}

/** The holds an undo or redo of `pageId` pressed now waits for: its own, and those of a write on a page not known. */
export function undoHolds(pageId: string | null): readonly Promise<void>[] {
  return [...new Set([...(held.get(pageId) ?? []), ...(held.get(null) ?? [])])]
}

/** The holds on every page: which of them changed last is known only once these are let go. */
export function allUndoHolds(): readonly Promise<void>[] {
  const all: Promise<void>[] = []
  for (const page of held.values()) all.push(...page)
  return all
}
