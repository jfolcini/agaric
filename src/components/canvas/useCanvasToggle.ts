/**
 * useCanvasToggle — the page header menu's *Canvas* row, which turns a page into a canvas
 * and back, each as one `set_canvas_properties` call and so one undo step. Turning it on writes
 * the marker and a `canvas_rect` for every top-level block without a valid one, where the canvas
 * draws it unplaced (`sceneFrom`'s grid), so the cards stay put when the canvas opens. Turning it
 * off removes only the marker: the cards are where they were the next time it is turned on.
 */

import { useCallback } from 'react'

import { sceneFrom } from '@/components/canvas/engine/scene'
import type { PageModeState } from '@/editor/page-mode/use-page-mode'
import { usePageProperties } from '@/hooks/usePageProperties'
import { setStoredFlag } from '@/hooks/usePageTemplateMeta'
import { announce } from '@/lib/announcer'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, type CanvasWrite, commands } from '@/lib/bindings'
import { CANVAS_MARKER_KEY, CANVAS_RECT_KEY, formatRect, isCanvasPage } from '@/lib/canvas-props'
import { isDateFormattedPage } from '@/lib/date-utils'
import { formatErrorForDisplay } from '@/lib/error-display'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS, readProperties } from '@/lib/ipc-helpers'
import { notify } from '@/lib/notify'
import { usePageBlockStoreApi } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

/** The marker, and a rect for each top-level block of `blocks` the canvas would draw unplaced. */
async function turnOnWrites(pageId: string, blocks: readonly BlockRow[]): Promise<CanvasWrite[]> {
  const top = blocks.filter((b) => b.parent_id === pageId)
  const { cards, grid } = sceneFrom(pageId, blocks, await readProperties(top.map((b) => b.id)))
  // One call holds at most `MAX_BATCH_BLOCK_IDS` writes, the marker one of them; the cards past
  // that stay unplaced, and the canvas draws them in its grid until they are moved.
  const unplaced = cards.filter((card) => grid.slots.has(card.id)).slice(0, MAX_BATCH_BLOCK_IDS - 1)
  return [
    { blockId: pageId, key: CANVAS_MARKER_KEY, value: 'true' },
    ...unplaced.map((card) => ({
      blockId: card.id,
      key: CANVAS_RECT_KEY,
      value: formatRect(card),
    })),
  ]
}

async function setCanvas(pageId: string, on: boolean, blocks: readonly BlockRow[]): Promise<void> {
  const recorded = holdUndo(pageId)
  try {
    const writes = on
      ? await turnOnWrites(pageId, blocks)
      : [{ blockId: pageId, key: CANVAS_MARKER_KEY, value: null }]
    const { op_refs } = unwrap(await commands.setCanvasProperties(writes))
    useUndoStore.getState().onNewAction(pageId, op_refs, undefined, { merge: false })
    setStoredFlag(pageId, CANVAS_MARKER_KEY, on)
    announce(t(on ? 'canvas.turnedOn' : 'canvas.turnedOff'))
  } catch (err) {
    notify.error(
      t(on ? 'canvas.turnOnFailed' : 'canvas.turnOffFailed', {
        reason: formatErrorForDisplay(err),
      }),
    )
  } finally {
    recorded()
  }
}

/**
 * Turn page `pageId` into a canvas, or a canvas back into a page; nothing where its outline is not
 * offered (`outlineOffered`: a tag, Edit as Markdown) or on a journal day.
 */
export function useCanvasToggle(
  pageId: string,
  title: string,
  outlineOffered: boolean,
  afterFlush: PageModeState['afterFlush'],
): (() => void) | undefined {
  const pageStore = usePageBlockStoreApi()
  const isCanvas = isCanvasPage(usePageProperties(pageId).data)
  // The open editor's text first, page mode's or a card's: its view is about to be replaced, and
  // page mode's save reads the page store again, whose blocks become the cards.
  const toggle = useCallback(
    () => afterFlush(() => void setCanvas(pageId, !isCanvas, pageStore.getState().blocks)),
    [pageId, isCanvas, afterFlush, pageStore],
  )
  return outlineOffered && !isDateFormattedPage(title) ? toggle : undefined
}
