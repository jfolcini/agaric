/**
 * BlockAttachments — a text block's attachments, under its text at rest and while it is edited:
 * `EditableBlock` renders it beside both, so opening a line neither hides its picture nor moves
 * what is below. An embed's or a query block's attachments are in its list only.
 */

import type React from 'react'
import { useCallback, useMemo, useSyncExternalStore } from 'react'

import { StaticBlockAttachments } from '@/components/editor/StaticBlockAttachments'
import { parse } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBatchAttachments } from '@/hooks/useBatchAttachments'
import { inlineImageIds } from '@/lib/attachment-ref'
import { hasFindText } from '@/lib/in-page-find/block-text'

export function BlockAttachments({
  blockId,
  content,
  rovingEditor,
}: {
  blockId: string
  content: string
  /** The editor the block is being edited in, whose text `content` follows only once it is saved. */
  rovingEditor: Pick<RovingEditorHandle, 'editor' | 'activeBlockId'> | null
}): React.ReactElement | null {
  // Read from the BatchAttachmentsProvider mounted at the BlockTree level, not one
  // `listAttachments` IPC per block. Outside a provider there are none to show.
  // Rows already held stay up while the batch refetches: any attachment write
  // anywhere refetches it, and unmounting would flash every image.
  const attachments = useBatchAttachments()?.get(blockId) ?? []
  const hasAttachments = attachments.length > 0
  const saved = useMemo(
    () => (hasAttachments ? inlineImageIds(parse(content)) : []),
    [hasAttachments, content],
  )
  const editor = hasAttachments ? (rovingEditor?.editor ?? null) : null
  // Not `useEditorState`: BlockTree loads before TipTap does.
  const written = useSyncExternalStore(
    useCallback(
      (changed) => {
        editor?.on('transaction', changed)
        return () => editor?.off('transaction', changed)
      },
      [editor],
    ),
    () =>
      editor !== null && rovingEditor?.activeBlockId === blockId
        ? inlineImageIds(editor.getJSON() as DocNode).join()
        : null,
  )
  const showsResults = content !== '' && !hasFindText(content)
  if (!hasAttachments || showsResults) return null
  return (
    <StaticBlockAttachments
      blockId={blockId}
      attachments={attachments}
      inlineImages={written === '' ? [] : (written?.split(',') ?? saved)}
    />
  )
}
