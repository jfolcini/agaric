/**
 * BacklinkGroupRenderer -- renders grouped backlink blocks with collapsible headers.
 *
 * Each group shows a page title header with expand/collapse toggle and a list of
 * block items: rich content, a task's checkbox, a type badge for non-content blocks.
 *
 * ## Sort asymmetry (deliberate)
 *
 * The `groups` prop arrives pre-ordered by the backend
 * (`eval_backlink_query_grouped`): groups are **always** sorted
 * alphabetically by `page_title`, regardless of the user-supplied
 * `BacklinkSort`. The user's sort applies only to block ordering
 * **within** each group. This mirrors the backend contract — see
 * `src-tauri/agaric-store/src/backlink/grouped.rs` (I-Search-12: option (a),
 * reshuffling groups by the user's sort key, was rejected for UX reasons —
 * stable alphabetical group order preserves muscle memory). This component
 * therefore renders groups in the order it receives them and must not
 * re-sort them client-side.
 */

import { ChevronDown, ChevronRight } from 'lucide-react'
import type React from 'react'
import { memo, useId, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { renderReferenceText } from '@/components/backlinks/reference-text'
import {
  CollapsibleGroupList,
  GROUP_HEADER_CLASS,
  GROUP_LIST_CLASS,
  REFERENCE_TEXT_CLASS,
} from '@/components/common/CollapsibleGroupList'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { hasTaskMarks, TaskRowMarks } from '@/components/editor/TaskRowMarks'
import { Badge } from '@/components/ui/badge'
import { IconButton } from '@/components/ui/icon-button'
import { isRowClick, ROW_BODY_CLASS, ROW_TEXT_CLASS } from '@/components/ui/list-item'
import { setRowTaskState } from '@/hooks/block-value-write'
import { usePressedRow } from '@/hooks/pressed-rows'
import { modifiedClickProps, useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { usePagePrefetchIntent } from '@/hooks/usePagePrefetchIntent'
import { useTagClickHandler } from '@/hooks/useRichContentCallbacks'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import type { BacklinkGroup, BlockRow } from '@/lib/bindings'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'

export interface BacklinkGroupRendererProps {
  groups: BacklinkGroup[]
  expandedGroups: Record<string, boolean>
  onToggleGroup: (pageId: string) => void
  handleBlockClick: (block: BlockRow) => void
  handleBlockKeyDown: (e: React.KeyboardEvent, block: BlockRow) => void
  resolveBlockTitle: (id: string) => string
  resolveBlockStatus: (id: string) => 'active' | 'deleted'
  resolveTagName: (id: string) => string
  /**
   * Block id of the row that currently holds the roving keyboard focus, or
   * `null`. Drives `aria-current` on the matching row so the roving position
   * is exposed to assistive tech (the container hosts `aria-activedescendant`
   * pointing at that row's `domId`).
   */
  focusedBlockId?: string | null
  /**
   * Maps a block id to the stable, unique DOM id used for
   * `aria-activedescendant` / row `id`. Required whenever `focusedBlockId`
   * is used so the container's active-descendant reference resolves.
   */
  rowDomId?: (blockId: string) => string
  /**
   * The block these references point AT. Chips naming it are given
   * the `.ref-chip-anchor` highlight so a row carrying several links shows
   * which one earned it a place in this list.
   */
  anchorRefId?: string | undefined
  /** Names a group's row list; defaults to "Backlinks from {title}". */
  listAriaLabel?: ((title: string) => string) | undefined
  /**
   * Gives each row a disclosure that draws `render(block)` below it.
   * The caller owns which rows are open; keep `onToggle` and `render` stable,
   * since the rows are memoized.
   */
  blockChildren?: BlockChildren | undefined
}

export interface BlockChildren {
  expanded: ReadonlySet<string>
  onToggle: (blockId: string) => void
  render: (block: BlockRow) => React.ReactNode
}

interface BacklinkRowProps {
  block: BlockRow
  /** Title of `block.page_id`, the page a middle or Ctrl+click opens in a background tab. */
  pageTitle: string
  onBlockClick: (block: BlockRow) => void
  onBlockKeyDown: (e: React.KeyboardEvent, block: BlockRow) => void
  onTagClick: (id: string) => void
  resolveBlockTitle: (id: string) => string
  resolveBlockStatus: (id: string) => 'active' | 'deleted'
  resolveTagName: (id: string) => string
  emptyLabel: string
  /** Stable, unique DOM id for the row (aria-activedescendant target). */
  domId?: string | undefined
  /** The row's place among the rows of the open groups, as the list's cursor counts them. */
  rowIndex?: number | undefined
  /** Whether this row holds the roving keyboard focus (drives aria-current). */
  isFocused?: boolean
  /** See {@link BacklinkGroupRendererProps.anchorRefId}. */
  anchorRefId?: string | undefined
  /**
   * Virtualization context for this row. `style` positions it at
   * its virtual offset, `measureRef` reports its real height back to the
   * virtualizer, and `dataIndex` is the `data-index` attribute `measureElement`
   * reads. All three are absent on the (unvirtualized) legacy path.
   */
  style?: React.CSSProperties | undefined
  measureRef?: ((el: HTMLElement | null) => void) | undefined
  dataIndex?: number | undefined
  /**
   * Note 4 — whether this row is the last of the WHOLE group.
   * Only supplied on the windowed path, where the `last:` CSS variant would
   * match the last MOUNTED row instead and drop the divider mid-list.
   * `undefined` means "unvirtualized", where `:last-child` is correct.
   */
  isLast?: boolean | undefined
  /** See {@link BacklinkGroupRendererProps.blockChildren}. */
  childrenExpanded?: boolean | undefined
  onToggleChildren?: BlockChildren['onToggle'] | undefined
  renderChildren?: BlockChildren['render'] | undefined
}

/**
 * A single backlink list row. Memoized so that the parent
 * `LinkedReferences` re-rendering on every arrow-key / focus change does not
 * re-run `renderReferenceText` → `parse(block.content)` for every visible
 * backlink.
 *
 * The rich-content parse is wrapped in a `useMemo` keyed on `block.content`
 * and the resolve-store `version`. All click / resolve callbacks are threaded
 * via refs read at call-time so a fresh parent closure (new callback identity
 * each render) does NOT bust the memo — staleness is benign because any
 * change to what the resolve callbacks return bumps the resolve `version`,
 * which is a memo dependency and forces a recompute.
 */
function BacklinkRowInner({
  block: reference,
  pageTitle,
  onBlockClick,
  onBlockKeyDown,
  onTagClick,
  resolveBlockTitle,
  resolveBlockStatus,
  resolveTagName,
  emptyLabel,
  domId,
  rowIndex,
  isFocused,
  anchorRefId,
  style,
  measureRef,
  dataIndex,
  isLast,
  childrenExpanded = false,
  onToggleChildren,
  renderChildren,
}: BacklinkRowProps): React.ReactElement {
  const { t } = useTranslation()
  const block = { ...reference, ...usePressedRow(reference.id) }
  const textId = useId()
  const childrenRef = useRef<HTMLDivElement>(null)
  const onBlockClickRef = useRef(onBlockClick)
  // oxlint-disable-next-line react/refs -- render-phase mirrors: the row handlers read theirs on user action, and the rich-content memo below calls the tag/resolve ones while rendering, so each must hold this render's value; the refs keep a parent's fresh closures from re-parsing the row, and a rewrite in this `.tsx` file can switch the React Compiler on; see #4406
  onBlockClickRef.current = onBlockClick
  const onBlockKeyDownRef = useRef(onBlockKeyDown)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  onBlockKeyDownRef.current = onBlockKeyDown
  const onTagClickRef = useRef(onTagClick)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  onTagClickRef.current = onTagClick
  const resolveBlockTitleRef = useRef(resolveBlockTitle)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveBlockTitleRef.current = resolveBlockTitle
  const resolveBlockStatusRef = useRef(resolveBlockStatus)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveBlockStatusRef.current = resolveBlockStatus
  const resolveTagNameRef = useRef(resolveTagName)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the first one above
  resolveTagNameRef.current = resolveTagName

  // Hover/focus intent for the page this reference row navigates
  // to. Mirrors `handleBlockClick`'s own target (`block.page_id`, NOT the
  // group's) so a prefetch always warms exactly the page a click lands on.
  // `block.page_id` is nullable in the wire type (root/page blocks carry
  // `null`); a reference row's block always belongs to some page in
  // practice, but the guard keeps `schedule` from ever seeing a bad id.
  const prefetchIntent = usePagePrefetchIntent()
  const targetPageId = block.page_id
  const openInTab = useOpenInBackgroundTab()
  const openInPane = useOpenInSidePane()
  const handleRowEnter = () => {
    if (targetPageId) prefetchIntent.schedule(targetPageId)
  }

  const resolveVersion = useResolveStore((s) => s.version)
  const richContent = useMemo(
    () =>
      block.content
        ? // oxlint-disable-next-line react/refs -- the closures read the render-phase mirrors above, written earlier in this same render; see #4406
          renderReferenceText(block.content, {
            interactive: true,
            // The row is one run of text, clamped to two lines.
            inline: true,
            onTagClick: (id) => onTagClickRef.current(id),
            resolveBlockTitle: (id) => resolveBlockTitleRef.current(id),
            resolveTagName: (id) => resolveTagNameRef.current(id),
            resolveBlockStatus: (id) => resolveBlockStatusRef.current(id),
            anchorRefId,
          })
        : emptyLabel,
    // `anchorRefId` is a VALUE, not a ref-held callback, so it belongs in the
    // deps: changing it changes which chip carries the highlight.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resolve/onTagClick callbacks captured via refs (intentional perf optimization — see comment above); resolveVersion drives recomputation on cache updates
    [block.content, resolveVersion, emptyLabel, anchorRefId],
  )

  // Clicking, or drag-selecting, text in the expanded children must not open the
  // parent block. A drag that ends outside the children container lands its click
  // on the row, so the selection is checked as well as the target.
  const handleRowClick = (e: React.MouseEvent) => {
    if (!isRowClick(e)) return
    const children = childrenRef.current
    if (children) {
      if (e.target instanceof Node && children.contains(e.target)) return
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && children.contains(selection.anchorNode)) return
    }
    onBlockClickRef.current(block)
  }

  const row = (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- keyboard-navigable reference row; click/keydown drive roving focus and block activation, the row is the interactive unit
    <li
      id={domId}
      ref={measureRef}
      style={style}
      data-index={dataIndex}
      data-backlink-item={block.id}
      data-row-index={rowIndex}
      // Roving focus is exposed to AT via the container's aria-activedescendant
      // (pointing at this row's `id`) plus aria-current here.
      aria-current={isFocused ? true : undefined}
      className={cn(
        'linked-reference-item flex flex-wrap items-center gap-3 border-b py-1.5 px-2 cursor-pointer hover:bg-accent/50 active:bg-accent focus-ring-visible focus-visible:-outline-offset-3 coarse:min-h-(--touch-target)',
        hasTaskMarks(block) && 'two-line:items-start',
        isLast === undefined ? 'last:border-b-0' : isLast && 'border-b-0',
      )}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- li needs tabIndex for keyboard navigation
      tabIndex={0}
      onClick={handleRowClick}
      onKeyDown={(e) => onBlockKeyDownRef.current(e, block)}
      onMouseEnter={handleRowEnter}
      onMouseLeave={prefetchIntent.cancel}
      onFocus={handleRowEnter}
      onBlur={prefetchIntent.cancel}
    >
      {onToggleChildren && (
        <IconButton
          variant="ghost"
          size="icon-xs"
          className="linked-reference-item-toggle"
          aria-expanded={childrenExpanded}
          ariaLabel={t(childrenExpanded ? 'references.hideChildren' : 'references.showChildren')}
          tooltip={t(childrenExpanded ? 'references.hideChildren' : 'references.showChildren')}
          onClick={() => onToggleChildren(block.id)}
          // The row opens the block on Enter; the toggle must not.
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
          }}
        >
          {childrenExpanded ? <ChevronDown /> : <ChevronRight />}
        </IconButton>
      )}
      {block.block_type !== 'content' && (
        <Badge tone="metadata" className="linked-reference-item-type">
          {block.block_type}
        </Badge>
      )}
      {block.todo_state && (
        <TaskMarkerButton
          blockId={block.id}
          textId={textId}
          todoState={block.todo_state}
          onSetTodo={(_, state) => setRowTaskState(block, state)}
        />
      )}
      <div
        className={ROW_BODY_CLASS}
        {...(targetPageId &&
          modifiedClickProps(
            openInTab && (() => openInTab(targetPageId, pageTitle)),
            openInPane && (() => openInPane(targetPageId, pageTitle)),
          ))}
      >
        <span
          id={textId}
          className={cn(
            ROW_TEXT_CLASS,
            REFERENCE_TEXT_CLASS,
            'linked-reference-item-text text-block-sm',
          )}
        >
          {richContent}
        </span>
        <TaskRowMarks
          task={block}
          taskState={block.todo_state}
          priority={block.priority}
          dueDate={block.due_date}
          scheduledDate={block.scheduled_date}
        />
      </div>
      {childrenExpanded && renderChildren && (
        <div ref={childrenRef} className="linked-reference-item-children basis-full">
          {renderChildren(block)}
        </div>
      )}
    </li>
  )
  return targetPageId ? (
    <NewTabTarget pageId={targetPageId} title={pageTitle}>
      {row}
    </NewTabTarget>
  ) : (
    row
  )
}

const BacklinkRow = memo(BacklinkRowInner)
BacklinkRow.displayName = 'BacklinkRow'

export function BacklinkGroupRenderer({
  groups,
  expandedGroups,
  onToggleGroup,
  handleBlockClick,
  handleBlockKeyDown,
  resolveBlockTitle,
  resolveBlockStatus,
  resolveTagName,
  focusedBlockId,
  rowDomId,
  anchorRefId,
  listAriaLabel,
  blockChildren,
}: BacklinkGroupRendererProps): React.ReactElement {
  const { t } = useTranslation()
  const onTagClick = useTagClickHandler()
  const rowIndexes = useMemo(() => {
    const rows = groups.flatMap((g) => (expandedGroups[g.page_id] ? g.blocks : []))
    return new Map(rows.map((block, index) => [block.id, index]))
  }, [groups, expandedGroups])

  return (
    <CollapsibleGroupList
      groups={groups}
      expandedGroups={expandedGroups}
      onToggleGroup={onToggleGroup}
      untitledLabel={t('references.untitled')}
      groupClassName="linked-references-group"
      headerClassName={cn('linked-references-group-header', GROUP_HEADER_CLASS)}
      listClassName={cn('linked-references-blocks', GROUP_LIST_CLASS)}
      listAriaLabel={listAriaLabel ?? ((title) => t('references.backlinksFrom', { title }))}
      // Window each expanded group's rows.
      virtualizeRows
      activeBlockId={focusedBlockId ?? null}
      renderBlock={(block, group, virtualRow) => (
        <BacklinkRow
          key={block.id}
          pageTitle={group.page_title ?? t('references.untitled')}
          {...(virtualRow
            ? {
                style: virtualRow.style,
                measureRef: virtualRow.measureRef,
                dataIndex: virtualRow.index,
                isLast: virtualRow.isLast,
              }
            : {})}
          block={block}
          onBlockClick={handleBlockClick}
          onBlockKeyDown={handleBlockKeyDown}
          onTagClick={onTagClick}
          resolveBlockTitle={resolveBlockTitle}
          resolveBlockStatus={resolveBlockStatus}
          resolveTagName={resolveTagName}
          emptyLabel={t('references.empty')}
          domId={rowDomId ? rowDomId(block.id) : undefined}
          rowIndex={rowIndexes.get(block.id)}
          isFocused={focusedBlockId != null && block.id === focusedBlockId}
          anchorRefId={anchorRefId}
          childrenExpanded={blockChildren?.expanded.has(block.id)}
          onToggleChildren={blockChildren?.onToggle}
          renderChildren={blockChildren?.render}
        />
      )}
    />
  )
}
