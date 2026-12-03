/**
 * The *Page actions* row that switches the page's editing mode (#5691),
 * naming the mode the page is not in; a blocked page's row says why and does
 * nothing (`PageHeaderMenu`, and the journal day's menu in `DayPageEditor`).
 * On a canvas page's canvas (#7214) it names the outline in `mode` instead,
 * where Ctrl+E goes.
 */

import { FileText, Rows3 } from 'lucide-react'
import type React from 'react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import type { EditMode } from '@/lib/preferences'
import { cn } from '@/lib/utils'

interface EditModeItemProps extends React.ComponentProps<'button'> {
  mode: EditMode | undefined
  blocked: string | null | undefined
  onModeChange: (mode: EditMode) => void
  /** A canvas page's canvas is on screen. */
  canvasShown?: boolean | undefined
}

export function EditModeItem({
  mode,
  blocked,
  onModeChange,
  canvasShown = false,
  className,
  ...props
}: EditModeItemProps): React.ReactElement {
  const { t } = useTranslation()
  const labelId = useId()
  const reasonId = useId()
  const to: EditMode = canvasShown ? (mode ?? 'blocks') : mode === 'page' ? 'blocks' : 'page'
  // Only page mode is ever blocked.
  const reason = to === 'page' ? blocked : null
  const Icon = to === 'page' ? FileText : Rows3
  return (
    <button
      type="button"
      className={cn(
        className,
        'aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground',
      )}
      aria-labelledby={labelId}
      aria-disabled={reason ? true : undefined}
      aria-describedby={reason ? reasonId : undefined}
      onClick={() => {
        if (!reason) onModeChange(to)
      }}
      {...props}
    >
      <Icon />
      <span className="flex flex-col">
        <span id={labelId}>
          {t(to === 'page' ? 'pageMode.editAsPage' : 'pageMode.editAsBlocks')}
        </span>
        {reason && (
          <span id={reasonId} className="text-xs">
            {reason}
          </span>
        )}
      </span>
    </button>
  )
}
