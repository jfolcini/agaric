/**
 * useCanvasChoice — whether `PageEditor` shows a page as a canvas. A page whose `canvas`
 * marker is set opens as one; the switch's Blocks or Page shows its outline until the page is
 * left, and changes nothing stored. Nothing of the canvas itself is imported here: `PageEditor`
 * loads that through `CanvasSlot`.
 */

import { useCallback, useMemo, useState } from 'react'

import type { EditModeSwitchProps } from '@/components/pages/EditModeSwitch'
import type { PageModeState } from '@/editor/page-mode/use-page-mode'
import { usePageProperties } from '@/hooks/usePageProperties'
import { isCanvasPage } from '@/lib/canvas-props'
import type { EditMode } from '@/lib/preferences'

export interface CanvasChoice {
  /** The canvas is this visit's view of the page. */
  wanted: boolean
  /** The switch's Canvas option; none on a page that is not a canvas page. */
  option: EditModeSwitchProps['canvas']
  /** The switch's Blocks or Page: the outline, in that mode; `then` runs as it is switched to. */
  leave: (mode: EditMode, then?: () => void) => void
  /** The marker is read. Until then the outline may write nothing: the page may be a canvas. */
  markerRead: boolean
}

export function useCanvasChoice(
  pageId: string,
  { changeMode, afterFlush }: Pick<PageModeState, 'changeMode' | 'afterFlush'>,
): CanvasChoice {
  const properties = usePageProperties(pageId)
  // The page whose outline this visit chose; another page ends the visit.
  const [outlineOf, setOutlineOf] = useState<string | null>(null)
  const canvasPage = isCanvasPage(properties.data)
  // A page turned back into a canvas opens as one, whatever the visit chose before.
  if (outlineOf !== null && (outlineOf !== pageId || !canvasPage)) setOutlineOf(null)
  const wanted = canvasPage && outlineOf !== pageId

  const leave = useCallback(
    (mode: EditMode, then?: () => void) => {
      // Only a shown canvas has an outline to choose over it: a page made a canvas later opens
      // as one.
      if (!wanted) {
        changeMode(mode)
        then?.()
        return
      }
      // A card's unsaved text first, or the outline would show the page without it: `changeMode`
      // saves it on the way to Blocks, but refuses Page on a page too long for it before anything
      // has taken the focus from the editor.
      afterFlush(() => {
        setOutlineOf(pageId)
        changeMode(mode)
        then?.()
      })
    },
    [pageId, wanted, changeMode, afterFlush],
  )
  const option = useMemo(
    () =>
      canvasPage
        ? {
            shown: wanted,
            // Page mode's unsaved text first, or the cards would show the page without it.
            onShow: () => afterFlush(() => setOutlineOf(null)),
          }
        : undefined,
    [canvasPage, wanted, afterFlush],
  )
  return { wanted, option, leave, markerRead: !properties.isPending }
}
