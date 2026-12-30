import type { Editor } from '@tiptap/core'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { ShortcutHint } from '@/components/common/ShortcutHint'
import { MOVE_BLOCK_SHORTCUTS } from '@/components/editor/BlockGutterControls'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { gripOf } from '@/editor/page-mode/page-drag'

/** Block mode's tooltip on page mode's grip, which is plain DOM (`page-gutter.ts`): on a layer over it, whose presses reach it. */
export function PageGripTip({ editor }: { editor: Editor }): React.ReactElement | null {
  const { t } = useTranslation()
  const grip = gripOf.get(editor.view)
  if (grip === undefined) return null
  return createPortal(
    <Tooltip>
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
