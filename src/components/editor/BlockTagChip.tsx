import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { FilterPill } from '@/components/ui/filter-pill'
import { untagBlock } from '@/hooks/block-value-write'
import { useRichContentCallbacks, useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { useTagColorStyle } from '@/hooks/useTagColorStyle'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'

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
  /** Draws the chip with no control, as an embedded row does. */
  readOnly: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)
  const openTag = useTagClickHandler()
  const style = useTagColorStyle(tagId)
  const name = useRichContentCallbacks().resolveTagName(tagId) ?? `${tagId.slice(0, 8)}...`
  if (readOnly) {
    return (
      <Badge tone="tag" style={style}>
        {name}
      </Badge>
    )
  }
  return (
    <FilterPill
      tone="tag"
      style={style}
      label={name}
      onClick={() => openTag(tagId)}
      onRemove={() => void untagBlock({ id: blockId, page_id: pageId || null }, tagId, name)}
      removeAriaLabel={t('pageHeader.removeTag', { name })}
    />
  )
}
