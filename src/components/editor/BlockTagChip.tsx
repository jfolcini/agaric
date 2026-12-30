import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { FilterPill } from '@/components/ui/filter-pill'
import { TruncatedText } from '@/components/ui/truncated-text'
import { untagBlock } from '@/hooks/block-value-write'
import { useRichContentCallbacks, useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { useTagColorStyle } from '@/hooks/useTagColorStyle'
import { cn } from '@/lib/utils'
import { useBlockStore } from '@/stores/blocks'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'

/** As tall as the dates and properties beside it, at every text size. */
const CHIP = 'h-(--block-chip-height) py-0 text-block-chip'

/**
 * A tag attached to a block, in the block's metadata row: the tag chip of the
 * page header, which opens the tag and has a × that takes it off the block.
 */
export function BlockTagChip({
  blockId,
  tagId,
  readOnly,
}: {
  blockId: string
  tagId: string
  /** Leaves out the ×, as an embedded row does. */
  readOnly: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)
  const openTag = useTagClickHandler()
  const style = useTagColorStyle(tagId)
  const name = useRichContentCallbacks().resolveTagName(tagId) ?? `${tagId.slice(0, 8)}...`
  // As the inline chip's: `pageLinkIdAt` finds it, for a middle click or a Ctrl+click.
  const linkProps = { 'data-type': 'tag-ref', 'data-id': tagId }
  if (readOnly) {
    return (
      <Badge
        asChild
        tone="tag"
        style={style}
        className={cn(CHIP, 'min-w-0 max-w-full cursor-pointer touch-hit-area')}
      >
        <button
          type="button"
          {...linkProps}
          onClick={(e) => {
            // A click anywhere on a row of an unlocked embed edits that row.
            e.stopPropagation()
            openTag(tagId)
          }}
        >
          <TruncatedText>{name}</TruncatedText>
        </button>
      </Badge>
    )
  }
  return (
    <FilterPill
      tone="tag"
      style={style}
      className={CHIP}
      label={name}
      // Keep editor focus on click (see the collapse toggle's note in `BlockInlineControls`).
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => openTag(tagId)}
      {...linkProps}
      onRemove={() => untagBlock({ id: blockId, page_id: pageId || null }, tagId, name)}
      onFocusLost={(pill) => {
        // Only the cursor's row can take the focus; another takes it as the cursor lands on it.
        pill.closest<HTMLElement>('li[tabindex]')?.focus()
        useBlockStore.setState({ selectionFocusId: blockId })
      }}
      removeAriaLabel={t('pageHeader.removeTag', { name })}
    />
  )
}
