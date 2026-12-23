/** The bookmark toggle on a page's or a day's title row. */

import { Bookmark } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '@/components/ui/icon-button'
import { useStarredPages } from '@/hooks/useStarredPages'

export function PageBookmarkButton({ pageId }: { pageId: string }): React.ReactElement {
  const { t } = useTranslation()
  const { isStarred, toggle } = useStarredPages()
  const starred = isStarred(pageId)
  const label = starred ? t('pageHeader.removeBookmark') : t('pageHeader.addBookmark')
  return (
    <IconButton
      variant="ghost"
      size="icon-sm"
      tooltip={label}
      ariaLabel={label}
      aria-pressed={starred}
      data-starred={starred}
      onClick={() => toggle(pageId)}
      // Its filled icon says it is set, so it takes no pressed box, only the hover's fill.
      className="shrink-0 coarse:h-(--touch-target) coarse:w-(--touch-target) text-muted-foreground hover:text-star data-[starred=true]:text-star aria-pressed:inset-ring-0 aria-pressed:not-hover:bg-transparent aria-pressed:hover:bg-accent dark:aria-pressed:not-hover:bg-transparent dark:aria-pressed:hover:bg-accent/50"
    >
      <Bookmark fill={starred ? 'currentColor' : 'none'} />
    </IconButton>
  )
}
