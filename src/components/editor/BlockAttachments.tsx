/**
 * BlockAttachments — a text block's attachments, under its text at rest and while it is edited:
 * `EditableBlock` renders it beside both, so opening a line neither hides its picture nor moves
 * what is below. An embed's or a query block's attachments are in its list only.
 */

import type React from 'react'
import { useMemo } from 'react'

import { StaticBlockAttachments } from '@/components/editor/StaticBlockAttachments'
import { parse } from '@/editor/markdown-serializer'
import { useBatchAttachments } from '@/hooks/useBatchAttachments'
import { inlineImageIds } from '@/lib/attachment-ref'
import { hasFindText } from '@/lib/in-page-find/block-text'

export function BlockAttachments({
  blockId,
  content,
}: {
  blockId: string
  content: string
}): React.ReactElement | null {
  // Read from the BatchAttachmentsProvider mounted at the BlockTree level, not one
  // `listAttachments` IPC per block. Outside a provider there are none to show.
  // Rows already held stay up while the batch refetches: any attachment write
  // anywhere refetches it, and unmounting would flash every image.
  const attachments = useBatchAttachments()?.get(blockId) ?? []
  const hasAttachments = attachments.length > 0
  const inlineImages = useMemo(
    () => (hasAttachments ? inlineImageIds(parse(content)) : []),
    [hasAttachments, content],
  )
  const showsResults = content !== '' && !hasFindText(content)
  if (!hasAttachments || showsResults) return null
  return (
    <StaticBlockAttachments
      blockId={blockId}
      attachments={attachments}
      inlineImages={inlineImages}
    />
  )
}
