/**
 * HistoryItemCore --- shared visual elements for a history row.
 *
 * Renders the op-type badge, timestamp, the writing agent's badge, device
 * name, content preview, and optional diff-toggle button. Reused by both the
 * top-level `HistoryListItem` (the global history grid row) and
 * `BlockHistoryItem` (the per-block history sheet row).
 *
 * Extracted from the once-monolithic `HistoryListItem.tsx` into a sibling
 * file. The orchestrator (`HistoryListItem.tsx`) keeps re-exporting `opIcon`,
 * `HistoryItemCore` and `HistoryItemCoreProps` so external consumers see
 * no surface change.
 */

import type { TFunction } from 'i18next'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowLeftRight,
  ArrowRight,
  Bot,
  Circle,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  Tag,
  Trash2,
} from 'lucide-react'
import type * as React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { RelativeTime } from '@/components/common/RelativeTime'
import { PageLink } from '@/components/pages/PageLink'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { InfoPopover } from '@/components/ui/info-popover'
import { useRichContentCallbacks, useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import type { HistoryEntry, ResolvedBlock } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { truncateId } from '@/lib/format'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { getPayloadDisplayContent, getPropertyPayload, opTypeLabel } from '@/lib/history-utils'
import { formatPropertyName } from '@/lib/property-utils'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useSyncStore } from '@/stores/sync'

/** The content preview: what the block held, sized as block text in a list. */
const PREVIEW_CLASS = 'history-item-preview text-block-sm line-clamp-2'

// ---------------------------------------------------------------------------
// Plain-text ops
// ---------------------------------------------------------------------------

/**
 * True for the three attachment op types, the two alias op
 * types and the definition op. Their `getPayloadRawContent`
 * value is a filename, a filename transition, an alias or a property key, not
 * editor content, so it is rendered as plain text
 * (like a property payload's `formatPropertyName(key)`), not run through
 * `renderRichContent` — a filename such as `#budget.png` or `[[notes]].pdf`
 * would otherwise render as a clickable tag/link chip instead of literal text.
 */
function isPlainTextOpType(opType: string): boolean {
  return (
    opType === 'add_attachment' ||
    opType === 'delete_attachment' ||
    opType === 'rename_attachment' ||
    opType === 'add_page_alias' ||
    opType === 'remove_page_alias' ||
    opType === 'set_property_def' ||
    opType === 'rename_property_key' ||
    opType === 'rename_property_option' ||
    opType === 'rewrite_properties'
  )
}

/** What a property op did: a list marker by its look, any other key with the value it was given. */
function propertyChangeText(key: string, value: string | null | undefined, t: TFunction): string {
  if (key === 'listStyle') {
    if (value == null) return t('history.listStyleNone')
    return t(value === 'ordered' ? 'toolbar.orderedList' : 'toolbar.bulletList')
  }
  const name = formatPropertyName(key, t)
  return value == null ? name : `${name} → ${value}`
}

// ---------------------------------------------------------------------------
// Badge colour mapping
// ---------------------------------------------------------------------------

function opBadgeClasses(opType: string): string {
  if (opType.startsWith('create') || opType.startsWith('restore')) {
    return 'bg-muted text-alert-tip-foreground'
  }
  if (opType.startsWith('edit')) {
    return 'bg-muted text-alert-info-foreground'
  }
  if (opType.startsWith('delete') || opType.startsWith('purge')) {
    return 'bg-alert-error text-alert-error-foreground'
  }
  if (opType.startsWith('move')) {
    return 'bg-muted text-op-move'
  }
  if (
    opType.startsWith('tag') ||
    opType.startsWith('property') ||
    opType === 'set_property' ||
    opType === 'delete_property' ||
    opType === 'set_property_def' ||
    opType === 'rename_property_key' ||
    opType === 'rename_property_option' ||
    opType === 'rewrite_properties'
  ) {
    return 'bg-muted text-alert-warning-foreground'
  }
  // `rename_attachment` reaches the History list for the first
  // time now that `list_page_history` admits it, so it needs a tone of its
  // own; without one it fell through to the generic `bg-secondary`.
  // `delete_attachment` deliberately does NOT land here: the
  // `startsWith('delete')` branch above claims it first and the destructive
  // tone is the right read for a removal.
  if (
    opType.startsWith('attachment') ||
    opType === 'add_attachment' ||
    opType === 'rename_attachment'
  ) {
    return 'bg-muted text-muted-foreground'
  }
  return 'bg-secondary text-secondary-foreground'
}

// ---------------------------------------------------------------------------
// Badge icon mapping
// ---------------------------------------------------------------------------

export function opIcon(opType: string): LucideIcon {
  if (opType.startsWith('restore')) return RotateCcw
  if (opType.startsWith('create')) return Plus
  if (opType.startsWith('edit')) return Pencil
  if (opType.startsWith('move')) return ArrowRight
  if (opType === 'add_tag' || opType === 'remove_tag') return Tag
  if (
    opType === 'set_property' ||
    opType === 'delete_property' ||
    opType === 'set_property_def' ||
    opType === 'rename_property_key' ||
    opType === 'rename_property_option' ||
    opType === 'rewrite_properties'
  )
    return Settings
  // All three attachment ops share the paperclip so the family is
  // recognisable in a mixed list; the badge text carries the verb. Listed
  // before the `startsWith('delete')` branch so `delete_attachment` keeps
  // the paperclip rather than the generic trash can.
  if (
    opType === 'add_attachment' ||
    opType === 'delete_attachment' ||
    opType === 'rename_attachment'
  )
    return Paperclip
  if (opType.startsWith('delete') || opType.startsWith('purge')) return Trash2
  return Circle
}

// ---------------------------------------------------------------------------
// HistoryItemCore — shared visual elements
// ---------------------------------------------------------------------------

export type HistoryPage = Pick<ResolvedBlock, 'id' | 'title' | 'deleted'>

export interface EditGroup {
  parts: HistoryEntry[]
  open: boolean
}

export interface HistoryItemCoreProps {
  entry: HistoryEntry
  /** What the op deleted: its title or text, or `null` once it is gone for good. */
  deletedName?: string | null | undefined
  /** The page the change was made on. A list of one page's changes leaves it out. */
  page?: HistoryPage | null | undefined
  /** The edits this row stands for, itself among them, and whether they are listed below it. */
  group?: EditGroup | undefined
  onToggleGroup?: ((entry: HistoryEntry) => void) | undefined
  /** When omitted, the diff-toggle button is hidden (`BlockHistoryItem`
   *  drives expansion from the row click instead). */
  isExpanded?: boolean | undefined
  isLoadingDiff?: boolean | undefined
  onToggleDiff?: (entry: HistoryEntry) => void
  /** The row around it is itself a button (Block History's restorable row), so
   *  the time and the synced mark render as text: a control cannot nest in a
   *  button. */
  inRowButton?: boolean
}

function previewText(
  entry: HistoryEntry,
  deletedName: HistoryItemCoreProps['deletedName'],
  t: TFunction,
): string | null {
  if (deletedName === undefined) return getPayloadDisplayContent(entry)
  if (deletedName === null) return t('history.deletedForGood')
  return deletedName || t('trash.emptyContent')
}

/** Where the change was made: its page, and the paired device that wrote it. */
function MadeAt({
  page,
  deviceName,
}: Pick<HistoryItemCoreProps, 'page'> & { deviceName: string | null }): React.ReactElement | null {
  const { t } = useTranslation()
  if (!page && !deviceName) return null
  return (
    <span className="history-item-device-group min-w-0 truncate text-xs text-muted-foreground">
      {page && (
        <>
          <span aria-hidden="true">· </span>
          {page.deleted ? (
            t('trash.deletedPageNamed', { page: displayPageTitle(page.title ?? '') })
          ) : (
            <PageLink pageId={page.id} title={page.title ?? ''} />
          )}
        </>
      )}
      {deviceName && (
        <>
          <span aria-hidden="true">{page ? ' · ' : '· '}</span>
          <span className="history-item-device">{deviceName}</span>
        </>
      )}
    </span>
  )
}

/** Opens an edit group, and the diff of one edit. */
function EditToggles({
  entry,
  group,
  onToggleGroup,
  isExpanded,
  isLoadingDiff,
  onToggleDiff,
}: Omit<HistoryItemCoreProps, 'onToggleDiff'> & {
  onToggleDiff: (entry: HistoryEntry) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="history-item-toggles flex shrink-0 items-center">
      {group && (
        <Button
          variant="ghost"
          size="sm"
          className="px-2"
          aria-expanded={group.open}
          onClick={(e) => {
            e.stopPropagation()
            onToggleGroup?.(entry)
          }}
        >
          <ChevronToggle isExpanded={group.open} size="md" />
          {t('history.editGroup', { count: group.parts.length })}
        </Button>
      )}
      {(!group || group.open) && (
        <Button
          variant="ghost"
          size="sm"
          className="diff-toggle-btn shrink-0 px-2"
          onClick={(e) => {
            e.stopPropagation()
            onToggleDiff(entry)
          }}
        >
          <ChevronToggle
            isExpanded={isExpanded ?? false}
            loading={isLoadingDiff ?? false}
            size="md"
          />
          {t('history.diffButton')}
        </Button>
      )}
    </div>
  )
}

export function HistoryItemCore({
  entry,
  deletedName,
  page,
  group,
  onToggleGroup,
  isExpanded,
  isLoadingDiff,
  onToggleDiff,
  inRowButton = false,
}: HistoryItemCoreProps): React.ReactElement {
  const { t } = useTranslation()
  const rawContent = previewText(entry, deletedName, t)
  const propPayload = getPropertyPayload(entry)
  const isPlainTextOp = isPlainTextOpType(entry.op_type)
  const richCallbacks = useRichContentCallbacks()
  const onTagClick = useTagClickHandler()
  // A replicated op was written by a paired device, named as the device list
  // names it, its truncated id until it has a name. A local one names none.
  const peerName = useSyncStore((s) =>
    entry.is_replicated ? s.peers.find((p) => p.peerId === entry.device_id)?.name : null,
  )
  const deviceName = entry.is_replicated ? (peerName ?? truncateId(entry.device_id)) : null
  // A ref value is named: a space by the space list, any other block by its
  // resolved title, its short id until that resolves.
  const refId = propPayload?.ref
  const spaceName = useSpaceStore((s) =>
    propPayload?.key === 'space' ? s.availableSpaces.find((sp) => sp.id === refId)?.name : null,
  )

  // Memoize the recursive-descent parse of the content preview so a
  // parent re-render (selection/focus churn in the history list) doesn't
  // re-run `renderRichContent` → `parse` on every render. The parse depends
  // only on `rawContent` + the resolve callbacks (stable identities from
  // `useRichContentCallbacks`/`useTagClickHandler`); `resolveVersion` drives
  // re-resolution when the cache updates. Mirrors the at-rest
  // `StaticBlock`/`BlockListItem` memo. Skipped entirely for property-payload
  // rows (they render plain formatted text, not rich content) and for
  // attachment and alias rows (plain text for the same reason — see
  // `isPlainTextOpType`).
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName, resolveTagStatus } = richCallbacks
  const resolveVersion = useResolveStore((s) => s.version)
  const propValue =
    refId === undefined
      ? propPayload?.value
      : (spaceName ?? resolveBlockTitle(refId) ?? truncateId(refId))
  const previewContent = useMemo(
    () =>
      !propPayload && !isPlainTextOp && rawContent
        ? renderRichContent(rawContent, {
            interactive: true,
            // Preview lives inside an inline, clamping <span>; inline mode
            // keeps block nodes (headings, lists, tables…) from producing
            // invalid block-in-span nesting that also defeats line-clamp.
            inline: true,
            onTagClick,
            resolveBlockTitle,
            resolveBlockStatus,
            resolveTagName,
            resolveTagStatus,
          })
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolveVersion is intentionally load-bearing — the resolve callbacks read a mutable cache via refs that oxlint cannot see through, so the version is the only trigger for re-resolution when the resolve store updates.
    [
      rawContent,
      propPayload,
      isPlainTextOp,
      onTagClick,
      resolveBlockTitle,
      resolveBlockStatus,
      resolveTagName,
      resolveTagStatus,
      resolveVersion,
    ],
  )

  return (
    <>
      <div className="history-item-main grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5 min-w-0 flex-1 [&>:not(:first-child,.history-item-device-group)]:col-span-full">
        {/* Op type badge */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <Badge
            tone="outline"
            className={cn(
              'history-item-type shrink-0 border-transparent',
              opBadgeClasses(entry.op_type),
            )}
            data-testid="history-type-badge"
            data-op-type={entry.op_type}
          >
            {(() => {
              const IconComponent = opIcon(entry.op_type)
              // oxlint-disable-next-line react/static-components -- `opIcon` returns one of the module-level lucide icons, so the component identity is stable per op type and nothing is created during render
              return <IconComponent className="h-3 w-3" />
            })()}
            {opTypeLabel(entry.op_type, t)}
          </Badge>
          {inRowButton ? (
            <span className="history-item-time text-xs text-muted-foreground tabular-nums w-fit">
              {formatRelativeTime(entry.created_at, t)}
            </span>
          ) : (
            <RelativeTime value={entry.created_at} className="history-item-time" />
          )}
          {entry.agent != null && (
            <Badge
              tone="outline"
              className="history-item-agent max-w-full"
              data-testid="history-agent-badge"
            >
              <Bot aria-hidden="true" />
              <span aria-hidden="true" className="min-w-0 truncate">
                {entry.agent}
              </span>
              <span className="sr-only">{t('history.agentOp', { name: entry.agent })}</span>
            </Badge>
          )}
          {/* #2481: a foreign op replicated from another device (audit-only,
              not revertible here). */}
          {entry.is_replicated && (
            <span
              className="history-item-foreign inline-flex items-center gap-0.5 text-muted-foreground"
              data-testid="history-foreign-badge"
            >
              <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
              {inRowButton ? (
                <span className="sr-only">{t('history.foreignOp')}</span>
              ) : (
                <InfoPopover
                  variant="icon"
                  ariaLabel={t('history.foreignOpInfoLabel')}
                  content={t('history.foreignOp')}
                />
              )}
            </span>
          )}
        </div>
        {/* Its own grid cell, not part of the meta line: beside it on a wide
            row, and on a phone row under the actions, or beside the meta line
            in a row without content (`history-row-cell`), so a page or a
            device name never takes a line of its own. The separator stays
            with the name. It truncates rather than overflow: in the block
            history sheet it shares the row with the op type and the time. */}
        <MadeAt page={page} deviceName={deviceName} />
        {/* Content preview */}
        {propPayload && (
          <span className={PREVIEW_CLASS}>{propertyChangeText(propPayload.key, propValue, t)}</span>
        )}
        {/* Attachment and alias rows (#4335 review item 5, #5387): the raw
            content is a filename, a filename transition or an alias, not
            editor content — plain text, same treatment as the
            property-payload branch above, so a filename like `#budget.png`
            renders as literal text instead of a clickable tag chip. */}
        {!propPayload && isPlainTextOp && rawContent && (
          <span className={PREVIEW_CLASS}>{rawContent}</span>
        )}
        {!propPayload && !isPlainTextOp && rawContent && (
          <span className={PREVIEW_CLASS}>{previewContent}</span>
        )}
      </div>
      {/* Diff toggle — only when the parent supplies an `onToggleDiff`
          handler, and in an edit group only once it is open: a diff is one edit's. `BlockHistoryItem` omits it and drives
          expansion from the whole-row click target instead. */}
      {entry.op_type === 'edit_block' && onToggleDiff && (
        <EditToggles
          entry={entry}
          group={group}
          onToggleGroup={onToggleGroup}
          isExpanded={isExpanded}
          isLoadingDiff={isLoadingDiff}
          onToggleDiff={onToggleDiff}
        />
      )}
    </>
  )
}
