import type { Editor } from '@tiptap/core'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { ShortcutHint } from '@/components/common/ShortcutHint'
import { MOVE_BLOCK_SHORTCUTS } from '@/components/editor/BlockGutterControls'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { gripOf } from '@/editor/page-mode/page-drag'
import { GRIP_HIDDEN } from '@/editor/page-mode/page-gutter'

/** `editor`'s grip once its view is mounted, which is after the first render. */
function useGrip(editor: Editor): HTMLElement | undefined {
  return useSyncExternalStore(
    useCallback(
      (changed) => {
        editor.on('mount', changed)
        return () => {
          editor.off('mount', changed)
        }
      },
      [editor],
    ),
    () => gripOf.get(editor.view),
  )
}

/** Block mode's tooltip on page mode's grip, which is plain DOM (`page-gutter.ts`): on a layer over it, whose presses reach it. */
export function PageGripTip({ editor }: { editor: Editor }): React.ReactElement | null {
  const { t } = useTranslation()
  const grip = useGrip(editor)
  // A key hides the grip under a still pointer, and an open tooltip loses its place: a new one is closed.
  const [hidden, setHidden] = useState(0)
  useEffect(() => {
    const renew = (): void => setHidden((times) => times + 1)
    grip?.addEventListener(GRIP_HIDDEN, renew)
    return () => grip?.removeEventListener(GRIP_HIDDEN, renew)
  }, [grip])
  if (grip === undefined) return null
  return createPortal(
    <Tooltip key={hidden}>
      <TooltipTrigger asChild>
        <span className="absolute inset-0" data-testid="page-grip-tip" />
      </TooltipTrigger>
      <TooltipContent side="left" sideOffset={4}>
        {t('block.reorderTip')}
        <ShortcutHint ids={MOVE_BLOCK_SHORTCUTS} />
      </TooltipContent>
    </Tooltip>,
    grip,
  )
}
