/**
 * useCanvasData — feeds a canvas view's `CanvasStore` (#7214). The page block store owns which
 * blocks exist, their order and text; `block_properties` owns where each card sits. This reads
 * both, builds the scene and reconciles the store with it.
 *
 * The cards' properties are read on mount, after each load of the page store, when the set of
 * cards changes, and on a property change to one of the page's blocks. Reading them never writes.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useBlockLinkResolve } from '@/components/block-tree/use-block-link-resolve'
import { sceneFrom, type UnplacedGrid } from '@/components/canvas/engine/scene'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { useScopedBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { unwrap } from '@/lib/app-error'
import { commands, type PropertyRow } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { usePageBlockStore, usePageBlockStoreApi } from '@/stores/page-blocks'

/** `get_batch_properties` takes at most this many ids a call. */
const PROPERTY_CHUNK = 1000

type PropsById = Record<string, PropertyRow[]>

async function readProperties(ids: readonly string[]): Promise<PropsById> {
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += PROPERTY_CHUNK) chunks.push(ids.slice(i, i + PROPERTY_CHUNK))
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

  const rebuild = useCallback(() => {
    if (props.current === null) return
    const scene = sceneFrom(pageId, pageStore.getState().blocks, props.current, grid.current)
    grid.current = scene.grid
    store.reconcile(scene.cards)
  }, [pageId, pageStore, store])

  // Nothing else loads the store where the page opens as a canvas.
  useEffect(() => {
    const state = pageStore.getState()
    if (state.loading && state.blocks.length === 0) void state.load()
  }, [pageStore])

  useEffect(() => {
    if (firstLoad) return
    let superseded = false
    // The store holds its cards before `ready` shows the surface that fits the camera to them.
    const settle = (rows: PropsById): void => {
      if (superseded) return
      props.current = rows
      rebuild()
      setReady(true)
    }
    readProperties(cardIds === '' ? [] : cardIds.split(',')).then(settle, (err: unknown) => {
      logger.warn('CanvasView', 'Failed to load the cards’ properties', { pageId }, err)
      // The cards stay where the last read put them, or wait unplaced: never a blank canvas.
      settle(props.current ?? {})
    })
    return () => {
      superseded = true
    }
  }, [pageId, firstLoad, cardIds, completedLoads, invalidationKey, rebuild])

  // A block added, removed or moved in the outline, before its properties are read again.
  useLayoutEffect(rebuild, [blocks, rebuild])

  return ready
}
