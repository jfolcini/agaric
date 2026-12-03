/**
 * useNewCard — a canvas's new cards (#7214): a double-click on empty canvas, *Add card* or `N`
 * adds a card of the default size, centred where it was asked for, and opens the editor in it.
 *
 * The create opens an undo entry that the card's edits join, so one Ctrl+Z takes the card and its
 * text away. A card still blank when its edit ends is taken back out of history: that entry is
 * reverted with no toast and no redo (`useUndoStore.discard`), so no Ctrl+Z or Ctrl+Y brings it
 * back. The first Ctrl+Z of a later visit can still pick the reverted create, as positional undo
 * picks any reverted op.
 */

import type React from 'react'
import { useEffect, useRef } from 'react'
import type { StoreApi } from 'zustand'

import type { Point } from '@/components/canvas/engine/geometry'
import { CARD_SIZE, type SceneCard } from '@/components/canvas/engine/scene'
import { snap } from '@/components/canvas/engine/sessions'
import type { CanvasStore } from '@/components/canvas/engine/store'
import { worldAt } from '@/components/canvas/engine/useConnectSession'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { unwrap } from '@/lib/app-error'
import { commands, type OpRef } from '@/lib/bindings'
import { newBlockId } from '@/lib/block-id'
import { CANVAS_RECT_KEY, formatRect } from '@/lib/canvas-props'
import { formatErrorForDisplay } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { notify } from '@/lib/notify'
import { useBlockStore } from '@/stores/blocks'
import { type PageBlockState, usePageBlockStoreApi } from '@/stores/page-blocks'
import { cloneBlocksByIdWithout } from '@/stores/page-blocks-map'
import { useUndoStore } from '@/stores/undo'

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
          properties: { [CANVAS_RECT_KEY]: formatRect(card) },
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

/** Add a card centred on world point `at`, or on the middle of the view, and edit it. */
export type NewCard = (at?: Point) => void

export function useNewCard(
  store: CanvasStore,
  viewportRef: React.RefObject<HTMLDivElement | null>,
  editorRef: React.RefObject<RovingEditorHandle>,
  begin: (id: string) => void,
): NewCard {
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
    // racing load restored (#2543).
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
      // save has answered, its undo entry holds them all.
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

  const create = async (at?: Point): Promise<void> => {
    const viewport = viewportRef.current
    const pageId = pageStore.getState().rootParentId
    if (!viewport || pageId === null) return
    const centre = at ?? viewCentre(viewport)
    const card = {
      id: newBlockId(),
      x: snap(centre.x - CARD_SIZE.w / 2),
      y: snap(centre.y - CARD_SIZE.h / 2),
      ...CARD_SIZE,
    }
    const refs = await createCard(store, pageStore, pageId, card)
    if (refs === null) return
    // The view went while the create was on its way: nobody is there to edit the card.
    if (gone.current) {
      void discard(card.id, pageId, refs)
      return
    }
    // The key `edit` gives the card's typing, so that joins this entry however late it is saved.
    useUndoStore.getState().onNewAction(pageId, refs, `edit:${card.id}`, { merge: false })
    begin(card.id)
    watch(card.id, pageId, refs)
  }

  return (at) => void create(at)
}
