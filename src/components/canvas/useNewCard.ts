/**
 * useNewCard — a canvas's new cards, each opened in the editor. A double-click on empty
 * canvas centres one of the default size on the pointer; *Add card* and `N` put one at the first
 * free spot from the middle of the view (`freeSpot`). A card made from another takes that card's
 * shape, colour and size: by a click on its side dot or Alt and an arrow key it goes at the first
 * free spot on that side of it, and by a drag from a dot onto empty canvas it is centred on the
 * drop; either way it is connected from that card.
 *
 * The create opens an undo entry that the card's edits join, so one Ctrl+Z takes the card and its
 * text away. A connected card is two writes, the card and then the connector on the card it came
 * from, and both are in that one entry. A card still blank when its edit ends is taken back out of
 * history: its entries are reverted with no toast and no redo (`useUndoStore.discard`), so no
 * Ctrl+Z or Ctrl+Y brings it, or its connector, back. The first Ctrl+Z of a later visit can still
 * pick the reverted create, as positional undo picks any reverted op.
 */

import type React from 'react'
import { useEffect, useRef } from 'react'
import type { StoreApi } from 'zustand'

import { beginGesture, sendGesture } from '@/components/canvas/commit'
import type { Point, Side } from '@/components/canvas/engine/geometry'
import type { SceneCard } from '@/components/canvas/engine/scene'
import { besideSpot, centredOn, connected, freeSpot } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { worldAt } from '@/components/canvas/engine/useConnectSession'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { unwrap } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { newBlockId } from '@/lib/block-id'
import {
  CANVAS_COLOR_KEY,
  CANVAS_RECT_KEY,
  CANVAS_SHAPE_KEY,
  type CanvasRect,
  formatRect,
} from '@/lib/canvas-props'
import { formatErrorForDisplay } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { useBlockStore } from '@/stores/blocks'
import { type PageBlockState, usePageBlockStoreApi } from '@/stores/page-blocks'
import { cloneBlocksByIdWithout } from '@/stores/page-blocks-map'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

const isBlank = (text: string | null | undefined): boolean => (text ?? '').trim() === ''

/** The world point at the middle of what `viewport` shows. */
function viewCentre(viewport: HTMLElement): Point {
  const box = viewport.getBoundingClientRect()
  return worldAt(
    viewport,
    box.left + viewport.clientLeft + viewport.clientWidth / 2,
    box.top + viewport.clientTop + viewport.clientHeight / 2,
  )
}

/**
 * Create `card` on page `pageId` and draw it; resolves the create's op refs, or null when the
 * backend refused it, which is toasted.
 */
async function createCard(
  store: CanvasStore,
  pageStore: StoreApi<PageBlockState>,
  pageId: string,
  card: SceneCard,
): Promise<OpRef[] | null> {
  // A read of the page, or of the cards' properties, sent before the create answers would not
  // hold the card.
  const releaseLoads = pageStore.getState().holdLoads()
  const releaseReads = store.hold()
  store.writeSeq++
  try {
    const created = unwrap(
      await commands.createBlocksBatch([
        {
          blockType: 'content',
          content: '',
          parentId: pageId,
          blockId: card.id,
          position: null,
          properties: {
            [CANVAS_RECT_KEY]: formatRect(card),
            ...(card.shape && { [CANVAS_SHAPE_KEY]: card.shape }),
            ...(card.color && { [CANVAS_COLOR_KEY]: card.color }),
          },
        },
      ]),
    )
    // Drawn where it was made: until its properties are read, the scene would put it with the
    // unplaced cards.
    store.reconcile([...store.order.flatMap((id) => store.cards.get(id) ?? []), card])
    for (const row of created.blocks) pageStore.getState().appendBlock(row)
    return created.op_refs
  } catch (err) {
    notify.error(t('canvas.createFailed', { reason: formatErrorForDisplay(err) }))
    return null
  } finally {
    releaseReads()
    releaseLoads()
  }
}

/**
 * Store a default connector from card `source` to card `target`; resolves the write's op refs,
 * none when `source` is no card any more, or null when the write was refused, which puts the
 * source's connectors back and is toasted.
 */
async function connectTo(
  store: CanvasStore,
  source: string,
  target: string,
): Promise<OpRef[] | null> {
  const from = store.cards.get(source)
  const next = from ? connected(from, target) : null
  const gesture = next ? beginGesture(store, [source]) : null
  if (next === null || gesture === null) return []
  store.place([next])
  return sendGesture(store, gesture, 'canvas.connectFailed')
}

/** Add a card centred on world point `at`, or at a free spot near the middle of the view. */
export type NewCard = (at?: Point) => void

/** Add a card connected from card `source`: at a free spot on its `side`, or centred on a point. */
export type NewConnectedCard = (source: string, where: Side | Point) => void

export interface NewCards {
  create: NewCard
  createConnected: NewConnectedCard
}

export function useNewCard(
  store: CanvasStore,
  viewportRef: React.RefObject<HTMLDivElement | null>,
  editorRef: React.RefObject<RovingEditorHandle>,
  begin: (id: string) => void,
): NewCards {
  const pageStore = usePageBlockStoreApi()
  /** Ends the edit of the card made last while it is open; the view going ends it too. */
  const ending = useRef<(() => void) | null>(null)
  /** Stop the waits for an erased card's blank save; the view going stops them. */
  const waits = useRef(new Set<() => void>())
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    const pending = waits.current
    return () => {
      gone.current = true
      ending.current?.()
      for (const stop of pending) stop()
    }
  }, [])

  /** Card `id`'s text: the open editor's while it is on the card, which saves it only on leaving. */
  const textOf = (id: string): string | null =>
    editorRef.current.activeBlockId === id
      ? editorRef.current.getMarkdown()
      : (pageStore.getState().blocksById.get(id)?.content ?? null)

  /** Take card `id`, made by `refs`, back out of history, and off the page. */
  const discard = async (id: string, pageId: string, refs: OpRef[]): Promise<void> => {
    if (!(await useUndoStore.getState().discard(pageId, `edit:${id}`, refs))) return
    // No reducer drops a row without an op. After the revert answered, as `remove` drops a row a
    // racing load restored.
    pageStore.setState((state) =>
      state.blocksById.has(id)
        ? {
            blocks: state.blocks.filter((block) => block.id !== id),
            blocksById: cloneBlocksByIdWithout(state.blocksById, [id]),
          }
        : {},
    )
  }

  /** Discard card `id` if it is still blank when its edit ends. */
  const watch = (id: string, pageId: string, refs: OpRef[]): void => {
    const end = (): void => {
      stopEnding()
      ending.current = null
      if (!isBlank(textOf(id))) return
      // The editor may still owe the card its blank text, saved as it writes the store; once every
      // save has answered, its undo entries hold them all.
      const blank = (): boolean => isBlank(pageStore.getState().blocksById.get(id)?.content)
      let reopened = false
      const stopReopening = useBlockStore.subscribe((state) => {
        if (state.focusedBlockId === id) reopened = true
      })
      const settleThenDiscard = async (): Promise<void> => {
        await pageStore.getState().whenEditsSettle(id)
        stopReopening()
        // Opened again, or given text, meanwhile: a new edit of the card, which keeps it.
        if (!blank() || reopened) return
        await discard(id, pageId, refs)
      }
      if (blank()) {
        void settleThenDiscard()
        return
      }
      const stopWaiting = pageStore.subscribe(() => {
        if (!blank()) return
        stopWaiting()
        waits.current.delete(stop)
        void settleThenDiscard()
      })
      const stop = (): void => {
        stopWaiting()
        stopReopening()
      }
      waits.current.add(stop)
    }
    const stopEnding = useBlockStore.subscribe((state) => {
      if (state.focusedBlockId !== id) end()
    })
    ending.current = end
    if (useBlockStore.getState().focusedBlockId !== id) end()
  }

  /** Whether a card drawn as `spot` would overlap a card. */
  const taken = (spot: CanvasRect): boolean => store.cardsIn(spot).length > 0

  /** Make a card as `look`, connected from card `source` if one is given, and edit it. */
  const make = async (look: Omit<SceneCard, 'id'>, source: string | null): Promise<void> => {
    const pageId = pageStore.getState().rootParentId
    if (pageId === null) return
    const card = { id: newBlockId(), ...look }
    // Each write holds the cards' reads and moves `writeSeq`, so a read answered between the two
    // is dropped for a new one, as after any write (`useCanvasData`).
    const recorded = holdUndo(pageId)
    try {
      const created = await createCard(store, pageStore, pageId, card)
      if (created === null) return
      const refs =
        source === null || gone.current
          ? created
          : [...created, ...((await connectTo(store, source, card.id)) ?? [])]
      // The view went while a write was on its way: nobody is there to edit the card.
      if (gone.current) {
        void discard(card.id, pageId, refs)
        return
      }
      // The key `edit` gives the card's typing, so that joins this entry however late it is saved.
      useUndoStore.getState().onNewAction(pageId, refs, `edit:${card.id}`, {
        merge: false,
        name: 'newCard',
      })
      begin(card.id)
      watch(card.id, pageId, refs)
    } finally {
      recorded()
    }
  }

  return {
    create: (at) => {
      const viewport = viewportRef.current
      if (!viewport) return
      // Searched as if beside a card to its left: the spots above and below come first, nearer
      // than those beside, as a card is wider than it is tall.
      void make(
        at ? centredOn(at) : freeSpot(centredOn(viewCentre(viewport)), 'right', taken),
        null,
      )
    },
    createConnected: (source, where) => {
      const origin = store.cards.get(source)
      // Spaced from the source as drawn, but sized as stored: text that grew it is not the copy's.
      const from = store.drawnRect(source)
      if (!origin || from === null) return
      const { w, h, shape, color } = origin
      const rect =
        typeof where === 'string'
          ? freeSpot(besideSpot(from, where, { w, h }), where, taken)
          : centredOn(where, { w, h })
      void make({ ...rect, ...(shape && { shape }), ...(color && { color }) }, source)
    },
  }
}
