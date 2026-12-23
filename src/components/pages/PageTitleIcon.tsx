import type React from 'react'
import { useTranslation } from 'react-i18next'

import { EmojiPickerDialog } from '@/components/EmojiPicker'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useEmojiRecents } from '@/hooks/useEmojiRecents'
import { setPageIcon, usePageIcon } from '@/hooks/usePageIcons'

interface PageTitleIconProps {
  pageId: string
  pickerOpen: boolean
  onPickerOpenChange: (open: boolean) => void
}

/** The page's icon before its title, a button that changes it, and the picker that sets it. */
export function PageTitleIcon({
  pageId,
  pickerOpen,
  onPickerOpenChange,
}: PageTitleIconProps): React.ReactElement {
  const { t } = useTranslation()
  const icon = usePageIcon(pageId)
  const { push: pushEmojiRecent } = useEmojiRecents()
  return (
    <>
      {icon !== undefined && (
        <Tooltip openOnLongPress>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('pageHeader.changeIcon')}
              aria-haspopup="dialog"
              // On the first line of a longer title, whose line height it has.
              className="shrink-0 cursor-pointer self-start rounded-md text-title leading-tight focus-ring-visible touch-hit-area"
              onClick={() => onPickerOpenChange(true)}
            >
              {icon}
            </button>
          </TooltipTrigger>
          <TooltipContent>{t('pageHeader.changeIcon')}</TooltipContent>
        </Tooltip>
      )}
      <EmojiPickerDialog
        open={pickerOpen}
        onOpenChange={onPickerOpenChange}
        onSelect={(picked) => {
          pushEmojiRecent(picked)
          void setPageIcon(pageId, picked)
        }}
        heading={t('pageHeader.pageIcon')}
      />
    </>
  )
}
