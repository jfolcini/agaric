/**
 * The selected blocks by the tree that holds them: the journal week and stream mount one tree per
 * day, and one selection can span them. Each tree publishes what it does to its own share, so the
 * one bar (`BlockBatchActionMenu`) acts on them all.
 */

import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

import type { PagePick } from '@/components/block-tree/MoveToPageDialog'
import type { TagCacheRow } from '@/lib/bindings'
import { holdUndoWhile } from '@/stores/undo-holds'

export interface SelectionShare {
  /** The tree's page, whose undo history takes what is done to its blocks. */
  pageId: string | null
  /** The selected blocks that the tree holds. */
  selectedBlockIds: string[]
  /** How many words those hold. */
  words: number
  /** A batch has yet to answer: *Move to page…* and *Delete* wait for it. */
  batchInProgress: boolean
  batchDeleteConfirm: boolean
  onBatchSetTodo: (state: string | null) => void | Promise<void>
  onBatchSetPriority: (priority: string | null) => void | Promise<void>
  /** `day` is `YYYY-MM-DD`; `null` clears the date. */
  onBatchSetDate: (day: string | null) => void | Promise<void>
  onBatchAddTag: (tag: TagCacheRow) => void | Promise<void>
  /** Ask which page the selection goes to; the other shares go there too. */
  onMoveToPage: () => void
  /** Move this share alone; whether it moved. */
  onMoveTo: (pick: PagePick, leaveLink: boolean) => Promise<boolean>
  /** Copy the whole selection, or `cut` it. Whether there was anything to copy. */
  onCopy: (cut: boolean) => Promise<boolean>
  onBatchDelete: () => void | Promise<void>
  /** How many blocks go with the selected ones, being inside them. */
  countInside: () => number
  onSetBatchDeleteConfirm: (open: boolean) => void
  onClearSelection: () => void
}

/** At least one. */
export type SelectionShares = readonly [SelectionShare, ...SelectionShare[]]

const mounted = new Map<object, SelectionShare>()
let published: readonly (readonly [object, SelectionShare])[] = []
const listeners = new Set<() => void>()

function publish(): void {
  published = [...mounted]
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Publish `share` while `active`. Every share, to the first tree that published one: it draws the
 * bar. `null` to the others.
 */
export function useSelectionShares(share: SelectionShare, active: boolean): SelectionShares | null {
  const [token] = useState(() => ({}))
  useLayoutEffect(() => {
    if (!active) return
    mounted.set(token, share)
    publish()
  }, [active, token, share])
  useLayoutEffect(() => {
    if (!active) return
    return () => {
      mounted.delete(token)
      publish()
    }
  }, [active, token])
  const all = useSyncExternalStore(subscribe, () => published)
  const [first, ...others] = all
  if (first === undefined || first[0] !== token) return null
  return [first[1], ...others.map(([, other]) => other)]
}

/** The shares of the other pages, when `ids`, blocks of `pageId`, are selected ones. */
export function sharesBeside(
  pageId: string | null,
  ids: readonly string[],
): readonly SelectionShare[] {
  const shares = published.map(([, share]) => share)
  const own = shares.find((share) => share.pageId === pageId)
  if (own === undefined || !ids.every((id) => own.selectedBlockIds.includes(id))) return []
  return shares.filter((share) => share !== own)
}

/** Run `act` on every share, as one undo step. */
export async function actOnShares(
  [first, ...others]: SelectionShares,
  act: (share: SelectionShare) => void | Promise<void>,
): Promise<void> {
  if (others.length === 0) return await act(first)
  await holdUndoWhile(
    first.pageId,
    async () => {
      await Promise.all([first, ...others].map(async (share) => await act(share)))
    },
    others.flatMap(({ pageId }) => pageId ?? []),
  )
}
