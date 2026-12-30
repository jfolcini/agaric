/**
 * TrashRowItem — single trashed-block row for TrashView's listbox.
 *
 * Renders the checkbox, type/descendant badges, content + relative
 * deletion timestamp + breadcrumb, and the inline restore/purge
 * action buttons. Stays pure-presentational: all state and handlers
 * are passed in from the orchestrator. Sibling extracted from
 * TrashView.tsx to keep the orchestrator thin.
 */

import { RotateCcw } from 'lucide-react'
import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { renderRichContent } from '@/components/RichContentRenderer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { listRowVariants } from '@/components/ui/list-item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { RichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import { shownText } from '@/hooks/useUndoShortcuts'
import type { BlockRow } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'

const TYPE_KEYS: Record<string, string> = {
  content: 'trash.typeBlock',
  page: 'trash.typePage',
  tag: 'trash.typeTag',
}

interface TrashRowItemProps {
  block: BlockRow
  isSelected: boolean
  isFocused: boolean
  pageLabel: string | null
  descendantCount: number
  callbacks: RichContentCallbacks
  onTagClick: (tagId: string) => void
  onRowClick: (id: string, e: React.MouseEvent) => void
  onToggleSelection: (id: string) => void
  onRestore: (block: BlockRow) => void
  onRequestPurge: (id: string) => void
  /**
   * Virtualization hooks. The list is windowed via
   * `@tanstack/react-virtual`, so the row's own `role="row"` element must
   * BE the positioned + measured node (a wrapper div between the
   * `role="grid"` viewport and this row would break `aria-required-parent`).
   * `rowRef` is the virtualizer's `measureElement`, `dataIndex` is the
   * virtual index it reads, and `style` carries the absolute-position
   * transform. All optional so non-virtualized callers stay unchanged.
   */
  rowRef?: (el: HTMLDivElement | null) => void
  dataIndex?: number
  style?: React.CSSProperties
}

export function TrashRowItem({
  block,
  isSelected,
  isFocused,
  pageLabel,
  descendantCount,
  callbacks,
  onTagClick,
  onRowClick,
  onToggleSelection,
  onRestore,
  onRequestPurge,
  rowRef,
  dataIndex,
  style,
}: TrashRowItemProps): React.ReactElement {
  const { t } = useTranslation()
  const content =
    block.block_type === 'page' && block.content ? displayPageTitle(block.content) : block.content

  // Memoize the recursive-descent parse of the row's windowed content
  // so a selection/focus re-render (the virtualizer re-renders rows as the
  // user clicks/keyboards through the list) doesn't re-run `renderRichContent`
  // → `parse` for every row. The parse depends only on `content` + the
  // resolve callbacks (stable identities threaded from `useRichContentCallbacks`
  // /`useTagClickHandler` in the orchestrator); `resolveVersion` drives
  // re-resolution when the cache updates. Mirrors the at-rest
  // `StaticBlock`/`BlockListItem` memo: the cached parse survives the
  // virtualizer's selection/focus re-renders of this same row instance.
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName, resolveTagStatus } = callbacks
  const resolveVersion = useResolveStore((s) => s.version)
  const renderedContent = useMemo(
    () =>
      content
        ? renderRichContent(content, {
            interactive: true,
            // The row is one clamped `truncate` line.
            inline: true,
            onTagClick,
            resolveBlockTitle,
            resolveBlockStatus,
            resolveTagName,
            resolveTagStatus,
          })
        : t('trash.emptyContent'),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is intentionally load-bearing — the resolve callbacks read a mutable cache via refs that oxlint cannot see through, so the version is the only trigger for re-resolution when the resolve store updates.
    [
      content,
      onTagClick,
      resolveBlockTitle,
      resolveBlockStatus,
      resolveTagName,
      resolveTagStatus,
      resolveVersion,
      t,
    ],
  )

  const name = shownText(content ?? '') || t('trash.emptyContent')

  return (
    <div
      key={block.id}
      id={`trash-item-${block.id}`}
      ref={rowRef}
      data-index={dataIndex}
      style={style}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- row in a CSS-grid aria grid (flex layout); a <tr> requires table ancestry and would break the flexbox layout
      role="row"
      aria-selected={isSelected}
      data-trash-item
      className={cn(
        listRowVariants({
          selected: isSelected,
          className:
            'trash-item flex-col sm:flex-row items-start sm:items-center justify-between gap-2 cursor-pointer',
        }),
        isFocused && 'list-cursor',
      )}
      data-testid="trash-item"
      onClick={(e) => onRowClick(block.id, e)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          // The list's document-level Space toggles the cursor row too.
          e.stopPropagation()
          onToggleSelection(block.id)
        }
      }}
      tabIndex={isFocused ? 0 : -1}
    >
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell in a CSS-grid aria grid; <td> requires table ancestry and breaks the flex layout */}
      <div role="gridcell" className="trash-item-content flex min-w-0 items-center gap-3 flex-wrap">
        <Checkbox
          checked={isSelected}
          onCheckedChange={() => onToggleSelection(block.id)}
          onClick={(e) => e.stopPropagation()}
          // Keys stay on the checkbox: the row toggles itself on Enter and Space.
          onKeyDown={(e) => e.stopPropagation()}
          aria-label={t('trash.selectItemLabel', {
            content: content ?? t('trash.emptyContent'),
          })}
          data-testid="trash-item-checkbox"
          tabIndex={-1}
        />
        <Badge tone="metadata" className="trash-item-type">
          {t(TYPE_KEYS[block.block_type] ?? 'trash.typeBlock')}
        </Badge>
        {descendantCount > 0 && (
          <Badge
            tone="metadata"
            className="trash-item-batch-count"
            data-testid="trash-descendant-badge"
          >
            {t('trash.itemsInBatch', { count: descendantCount })}
          </Badge>
        )}
        <div className="flex flex-col min-w-0">
          <span className="trash-item-text text-block-sm truncate">{renderedContent}</span>
          <span className="trash-item-date text-xs text-muted-foreground">
            {t('trash.deletedPrefix')}{' '}
            {block.deleted_at ? formatRelativeTime(block.deleted_at, t) : ''}
          </span>
          {/* Its page's name comes after the row: the line's room is there before it. */}
          {block.page_id !== null && block.page_id !== block.id && (
            <span
              className="trash-item-breadcrumb text-xs text-muted-foreground"
              data-testid="trash-item-breadcrumb"
            >
              {pageLabel === null ? '\u00A0' : t('trash.fromPage', { page: pageLabel })}
            </span>
          )}
        </div>
      </div>
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- gridcell focus is delegated to inner action buttons */}
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell in a CSS-grid aria grid; <td> requires table ancestry and breaks the flex layout
        role="gridcell"
        className="trash-item-actions flex items-center gap-2"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="trash-restore-btn"
              data-testid="trash-restore-btn"
              aria-label={`${t('trash.restoreButton')} ${name}`}
              onClick={() => onRestore(block)}
              tabIndex={-1}
            >
              <RotateCcw />
              {t('trash.restoreButton')}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{t('trash.restoreTooltip')}</p>
          </TooltipContent>
        </Tooltip>
        {/* Tooltip on the destructive Purge button so users
            understand "Purge" means permanent deletion. Mirrors the
            Restore button's Tooltip structure above. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="trash-purge-btn text-destructive hover:text-destructive"
              data-testid="trash-purge-btn"
              aria-label={`${t('trash.purgeButton')} ${name}`}
              onClick={() => onRequestPurge(block.id)}
              tabIndex={-1}
            >
              {t('trash.purgeButton')}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{t('trash.purgeTooltip')}</p>
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
