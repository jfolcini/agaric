/**
 * DailyView — single day rendering with due/scheduled/done panels.
 */

import type React from 'react'
import { useState } from 'react'

import { DayPicture } from '@/components/journal/DayPicture'
import { DaySection } from '@/components/journal/DaySection'
import type { DayEntry } from '@/lib/date-utils'
import type { JournalTemplatePreviewBlock } from '@/lib/template-utils'
import { cn } from '@/lib/utils'

interface DailyViewProps {
  entry: DayEntry
  /** The tasks stand in a column beside the notes. */
  tasksBeside?: boolean | undefined
  onNavigateToPage?: ((pageId: string, title?: string) => void) | undefined
  onAddBlock: (dateStr: string) => Promise<boolean>
  onPageDeleted?: ((dateStr: string) => void) | undefined
  /** See `DaySection`'s `templatePreview`. */
  templatePreview?: readonly JournalTemplatePreviewBlock[] | null | undefined
}

export function DailyView({
  entry,
  tasksBeside = false,
  onNavigateToPage,
  onAddBlock,
  onPageDeleted,
  templatePreview,
}: DailyViewProps): React.ReactElement {
  // The day the view mounts with replaces the loading skeleton and paints at
  // once, so boot does not ramp the journal up from transparent.
  // Every day navigated to after that fades in.
  const [mountDay, setMountDay] = useState<string | null>(entry.dateStr)
  if (mountDay !== null && entry.dateStr !== mountDay) setMountDay(null)

  return (
    <div
      key={entry.dateStr}
      className={cn('relative', mountDay === null && 'animate-in fade-in-0 duration-normal')}
    >
      <DaySection
        entry={entry}
        headingLevel="h2"
        hideHeading
        mode="daily"
        onNavigateToPage={onNavigateToPage}
        onAddBlock={onAddBlock}
        onPageDeleted={onPageDeleted}
        templatePreview={templatePreview}
      />
      <DayPicture
        date={entry.dateStr}
        previewsTemplate={entry.pageId == null && templatePreview != null}
        tasksBeside={tasksBeside}
      />
    </div>
  )
}
