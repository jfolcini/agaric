/**
 * useCanvasData — feeds a canvas view's `CanvasStore` (#7214). The page block store owns which
 * blocks exist, their order and text; `block_properties` owns where each card sits. This reads
 * both, builds the scene and reconciles the store with it.
 *
 * The cards' properties are read on mount, after each load of the page store, when the set of
 * cards changes, and on a property change to one of the page's blocks. Reading them never writes.
 *
 * A read can answer with the cards as they were before a move. So none is sent while a gesture or
 * its write is under way (`store.busy`), and an answer one of them overtook is dropped for a new
 * read; between reads a card stays where the store has it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useBlockLinkResolve } from '@/components/block-tree/use-block-link-resolve'
import { sceneFrom, type UnplacedGrid } from '@/components/canvas/engine/scene'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { useScopedBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { unwrap } from '@/lib/app-error'
import { commands, type PropertyRow } from '@/lib/bindings'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { usePageBlockStore, usePageBlockStoreApi } from '@/stores/page-blocks'

type PropsById = Record<string, PropertyRow[]>

/** The properties of blocks `ids`, read in calls of at most `MAX_BATCH_BLOCK_IDS`. */
export async function readProperties(ids: readonly string[]): Promise<PropsById> {
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += MAX_BATCH_BLOCK_IDS) {
    chunks.push(ids.slice(i, i + MAX_BATCH_BLOCK_IDS))
  }
  const parts = await Promise.all(
    chunks.map(async (chunk) => unwrap(await commands.getBatchProperties(chunk))),
  )
  return Object.assign({}, ...parts) as PropsById
}

/** Whether the page's blocks and its cards' properties are in, so the canvas can be drawn. */
export function useCanvasData(pageId: string, store: CanvasStore): boolean {
  const pageStore = usePageBlockStoreApi()
  const blocks = usePageBlockStore((s) => s.blocks)
  const firstLoad = usePageBlockStore((s) => s.loading && s.blocks.length === 0)
  const completedLoads = usePageBlockStore((s) => s.completedLoads)
  const { invalidationKey } = useScopedBlockPropertyEvents({
    ownsBlock: (id) => pageStore.getState().blocksById.has(id),
  })
  const cards = useMemo(() => blocks.filter((b) => b.parent_id === pageId), [blocks, pageId])
  const cardIds = cards.map((b) => b.id).join(',')
  useBlockLinkResolve(cards)

  const props = useRef<PropsById | null>(null)
  const grid = useRef<UnplacedGrid | null>(null)
  const [ready, setReady] = useState(false)
  const [rereads, setRereads] = useState(0)

  const rebuild = useCallback(
    (fresh: boolean) => {
      if (props.current === null) return
      const scene = sceneFrom(pageId, pageStore.getState().blocks, props.current, grid.current)
      // Not fixed before a read has answered: without the placed cards it would sit under them.
      if (fresh || grid.current !== null) grid.current = scene.grid
      // Between reads the store is ahead of the last one by every card moved since.
      store.reconcile(
        fresh ? scene.cards : scene.cards.map((card) => store.cards.get(card.id) ?? card),
      )
    },
    [pageId, pageStore, store],
  )

  // Nothing else loads the store where the page opens as a canvas.
  useEffect(() => {
    const state = pageStore.getState()
    if (state.loading && state.blocks.length === 0) void state.load()
  }, [pageStore])

  useEffect(() => {
    if (firstLoad) return
    const reread = (): void => setRereads((n) => n + 1)
    // A read sent mid-gesture or mid-write could answer with the cards as they were before it.
    if (store.busy) return store.subscribe('idle', reread)
    let superseded = false
    const sentAt = store.writeSeq
    // The store holds its cards before `ready` shows the surface that fits the camera to them.
    // `rows` is null for a read that failed: the cards stay where they are, or wait unplaced,
    // never a blank canvas.
    const settle = (rows: PropsById | null): void => {
      if (superseded) return
      // An answer a gesture or a write overtook would put the cards back where they were.
      if (rows !== null && (store.busy || store.writeSeq !== sentAt)) return reread()
      props.current = rows ?? props.current ?? {}
      rebuild(rows !== null)
      setReady(true)
    }
    readProperties(cardIds === '' ? [] : cardIds.split(',')).then(settle, (err: unknown) => {
      logger.warn('CanvasView', 'Failed to load the cards’ properties', { pageId }, err)
      settle(null)
    })
    return () => {
      superseded = true
    }
  }, [pageId, firstLoad, cardIds, completedLoads, invalidationKey, rereads, rebuild, store])

  // A block added, removed or moved in the outline, before its properties are read again.
  useLayoutEffect(() => rebuild(false), [blocks, rebuild])

  return ready
}
