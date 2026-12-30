/**
 * StaticBlock — renders a non-focused block as a plain div.
 *
 * Clicking focuses the block, which mounts the TipTap editor.
 * This is the "static div for all non-focused blocks" from the roving editor pattern.
 *
 * Inline tokens (block_link, tag_ref) are rendered as styled spans
 * with optional click-to-navigate (block links) and deleted decoration.
 *
 * StaticBlock is a thin dispatcher over its render concerns:
 *   - {@link useRichContent}         — the rich-text tree (inline chips + block nodes)
 *   - {@link StaticQueryBlock}       — `{{query …}}` blocks
 * - {@link EmbedContainer} — `{{embed ((ULID))}}` blocks
 */

import type React from 'react'
import { memo, useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { EmbedContainer } from '@/components/editor/embed/EmbedContainer'
import { useHostRowAriaLevel } from '@/components/editor/embed/host-row-aria'
import { ListMarker } from '@/components/editor/ListMarker'
import { useListMarker } from '@/components/editor/ListMarkerContext'
import { pressForRange } from '@/components/editor/range-press'
import { StaticQueryBlock } from '@/components/editor/StaticQueryBlock'
import { useRichContent } from '@/components/editor/useRichContent'
import { highlightIn, type TextPoint, textPointAtClick, type TextSpan } from '@/editor/click-caret'
import { parseEmbedToken } from '@/lib/embed-token'
import { FILE_DROP_RING } from '@/lib/file-drag'
import { cn } from '@/lib/utils'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'

export interface StaticBlockProps {
  blockId: string
  /** The id its text takes: not its attachments, nor an embed's or a query's results. */
  textId?: string | undefined
  content: string
  /** Called on a click that starts editing, with where in the text it landed. */
  onFocus: (blockId: string, caret?: TextPoint | TextSpan) => void
  /** Called when the user clicks a block-link chip. */
  onNavigate?: ((id: string) => void) | undefined
  /** Resolve a block/page ULID → display title. */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /** Resolve a tag ULID → display name. */
  resolveTagName?: ((id: string) => string) | undefined
  /** Check whether a linked block is active or deleted. */
  resolveBlockStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Check whether a referenced tag is active or deleted. */
  resolveTagStatus?: ((id: string) => 'active' | 'deleted') | undefined
  /** Ctrl+Click / Shift+Click selection callback. */
  onSelect?: ((blockId: string, mode: 'toggle' | 'range') => void) | undefined
  onMouseDown?: React.MouseEventHandler<HTMLDivElement> | undefined
  /** A file is held over the block, which takes it. */
  isDragOver?: boolean | undefined
  onDragOver?: React.DragEventHandler<HTMLDivElement> | undefined
  onDragLeave?: React.DragEventHandler<HTMLDivElement> | undefined
  onDrop?: ((e: React.DragEvent<HTMLDivElement>) => void | Promise<void>) | undefined
  /** Write a query block's expression from the query builder; the page store's `edit` when absent. */
  onSaveQuery?: ((blockId: string, expression: string) => Promise<boolean>) | undefined
  /** Called with the content without a broken-link chip the user clicked. */
  onRemoveBrokenLink?: ((contentWithoutLink: string) => void | Promise<void>) | undefined
}

/** An empty block at rest is a blank line, but for the hint in a page that holds nothing else. */
function EmptyText(): React.ReactElement {
  const { t } = useTranslation()
  const isOnly = usePageBlockStoreOptional((s) => s.blocks.length < 2)
  return (
    <span className="block-placeholder text-muted-foreground before:content-['\200b'] print:invisible">
      {isOnly && t('block.emptyPlaceholder')}
    </span>
  )
}

function StaticBlockInner({
  blockId,
  textId,
  content,
  onFocus,
  onNavigate,
  resolveBlockTitle,
  resolveTagName,
  resolveBlockStatus,
  resolveTagStatus,
  onSelect,
  onMouseDown,
  isDragOver,
  onDragOver,
  onDragLeave,
  onDrop,
  onSaveQuery,
  onRemoveBrokenLink,
}: StaticBlockProps): React.ReactElement {
  // The block's same-line list marker (bullet / computed ordinal),
  // resolved from ListMarkerContext by id. `'none'` renders nothing.
  const { style: listStyle, ordinal: listOrdinal } = useListMarker(blockId)

  // The enclosing row's `aria-level`, published by
  // `SortableBlockWrapper`. An embed's rows are announced relative to the
  // HOST tree, not to the source page's depths; this is the base they count
  // from. `0` outside a BlockTree (standalone renders / unit tests).
  const hostAriaLevel = useHostRowAriaLevel()

  const richContent = useRichContent(content, {
    onNavigate,
    resolveBlockTitle,
    resolveTagName,
    resolveBlockStatus,
    resolveTagStatus,
    onRemoveBrokenLink,
  })

  // The outer wrapper is a passive container — no role, no
  // tabIndex, no keyboard handler. Inner controls (rich-content link/tag
  // chips, attachment buttons, QueryResult chevron) keep their own focus
  // and keyboard handling. Click on a non-interactive area still focuses
  // the block via handleOuterClick / handleQueryBlockClickCapture so the
  // roving editor can mount.
  const handleOuterClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.ctrlKey || e.metaKey) && onSelect) {
        e.preventDefault()
        onSelect(blockId, 'toggle')
      } else if (e.shiftKey && onSelect) {
        e.preventDefault()
        onSelect(blockId, 'range')
      } else {
        // The release of a drag, or of a double or triple click, keeps what it highlighted.
        const caret =
          highlightIn(e.currentTarget, content) ??
          textPointAtClick(e.currentTarget, content, e.clientX, e.clientY)
        if (caret === null) onFocus(blockId)
        else onFocus(blockId, caret)
      }
    },
    [blockId, content, onFocus, onSelect],
  )

  // Detect `{{embed ((ULID))}}` / `{{embed [[ULID]]}}` and render the
  // target's subtree inline instead of the literal token. Same content-sniff
  // dispatch as the `{{query …}}` branch below: an embed is stored as
  // block-content markup, which is what buys it backlinks, sync, undo,
  // history and markdown round-trip with no backend work at all.
  const embed = parseEmbedToken(content)
  if (embed) {
    return (
      <EmbedContainer
        hostBlockId={blockId}
        targetId={embed.targetId}
        baseAriaLevel={hostAriaLevel}
        onNavigate={onNavigate}
      />
    )
  }

  // Detect {{query ...}} blocks and render QueryResult instead of the text
  if (content?.startsWith('{{query ') && content.endsWith('}}')) {
    const expression = content.slice(8, -2).trim()
    return (
      <StaticQueryBlock
        blockId={blockId}
        expression={expression}
        onFocus={onFocus}
        onNavigate={onNavigate}
        resolveBlockTitle={resolveBlockTitle}
        onSelect={onSelect}
        onSave={onSaveQuery}
      />
    )
  }

  // passive container — no role/tabIndex/aria-label/onKeyDown.
  // The wrapper accepts mouse clicks (which mount the roving TipTap
  // editor via onFocus) but is not in the tab order. Inner rich-content
  // chips (block-link, tag-ref, external-link) retain their own
  // role/tabIndex/keyboard handling.
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- a passive surface whose click mounts the editor; keyboard users reach the same content through the inner chips and buttons
    <div
      id={textId}
      className={cn(
        'block-static w-full min-h-[1.75rem] cursor-text rounded-md px-(--block-inset) py-(--block-pad) leading-normal',
        isDragOver && FILE_DROP_RING,
      )}
      data-testid="block-static"
      data-block-id={blockId}
      // The content runs and mirrors in the direction of its first strong letter.
      dir="auto"
      onMouseDown={(e) => {
        onMouseDown?.(e)
        if (onSelect) pressForRange(e)
      }}
      onClick={handleOuterClick}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop === undefined ? undefined : (e) => void onDrop(e)}
    >
      <ListMarker style={listStyle} ordinal={listOrdinal} content={content} />
      {richContent ?? <EmptyText />}
    </div>
  )
}

export const StaticBlock = memo(StaticBlockInner)
StaticBlock.displayName = 'StaticBlock'
