/**
 * CollapsibleGroupList -- shared grouped list component with collapsible headers.
 *
 * Used by the page's three reference sections and by Search to render groups
 * of blocks under one header row: a chevron that folds the group, the page's
 * title (a link to it), and the group's count in the muted count tone. Block
 * rendering is delegated to a render prop so each consumer can provide its own
 * block UI.
 */

import type React from 'react'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'

import { PageIcon } from '@/components/common/PageIcon'
import {
  VirtualizedBlockList,
  type VirtualRowContext,
} from '@/components/common/VirtualizedBlockList'
import { PageLink } from '@/components/pages/PageLink'
import { Badge } from '@/components/ui/badge'
import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { IconButton } from '@/components/ui/icon-button'
import { TruncatedText } from '@/components/ui/truncated-text'
import { displayPageTitle } from '@/lib/date-utils'
import { getPageDisplayName, type PageDisplay } from '@/lib/page-display'

/**
 * Bounded cache for the per-group `getPageDisplayName(title,
 * 'leaf-with-breadcrumb')` split. The result is a pure function of the title
 * string, so memoizing it avoids re-splitting every group header on each
 * parent re-render (LinkedReferences / UnlinkedReferences re-render on every
 * arrow-key / focus change). Oldest-first eviction keeps memory bounded;
 * `Map` preserves insertion order so `keys().next()` yields the oldest entry.
 */
const DISPLAY_NAME_CACHE_MAX = 500
const displayNameCache = new Map<string, PageDisplay>()

function getDisplayNameCached(title: string): PageDisplay {
  const hit = displayNameCache.get(title)
  if (hit !== undefined) return hit
  const display = getPageDisplayName(title, 'leaf-with-breadcrumb')
  if (displayNameCache.size >= DISPLAY_NAME_CACHE_MAX) {
    const oldest = displayNameCache.keys().next().value
    if (oldest !== undefined) displayNameCache.delete(oldest)
  }
  displayNameCache.set(title, display)
  return display
}

export interface GroupItem {
  /** The page the group's header links to; empty for a group that belongs to no page. */
  page_id: string
  page_title: string | null
  blocks: { id: string }[]
}

/**
 * The header row of a group, shared by the reference sections so their groups
 * read alike. Its chevron starts the outline's edge and its title the text edge
 * (`--block-task-shift`): the margin makes up what the chevron's box and the gap
 * leave of that. A touch screen's wider box runs a little under the title, so it
 * keeps the taps there.
 */
export const GROUP_HEADER_CLASS =
  '[&>:first-child]:mr-[calc(var(--block-task-shift)-1.6875rem)] coarse:[&>:first-child]:relative coarse:[&>:first-child]:z-2 coarse:[&>:first-child]:mr-[calc(var(--block-task-shift)-2.5rem)] flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium hover:bg-accent/50 active:bg-accent/70 transition-colors'

/**
 * A group's rows, inset so their text starts under the header's title and ends
 * where its count does: the header's `px-3`, less a row's own `px-2`.
 */
export const GROUP_LIST_CLASS =
  '@container/task-list mt-1 ml-[calc(var(--block-task-shift)+0.25rem)] mr-1 space-y-1'

/**
 * A reference row's text: two lines, so the link it is listed for shows where it stands
 * far into its line. A block reference reaches a little below its line, which the padding
 * keeps from being clipped; more would show the top of one on a third line.
 */
export const REFERENCE_TEXT_CLASS = 'line-clamp-2 bidi-plaintext pb-[0.1em] -mb-[0.1em]'

export interface CollapsibleGroupListProps<G extends GroupItem> {
  /** The groups to render */
  groups: G[]
  /** Which groups are expanded (keyed by page_id) */
  expandedGroups: Record<string, boolean>
  /** Toggle callback */
  onToggleGroup: (pageId: string) => void
  /** Label for untitled groups (null page_title) */
  untitledLabel: string
  /**
   * Render each block in a group — must return a `<li>` with a key.
   *
   * When `virtualizeRows` is set, the third argument carries the
   * per-row virtualization context (`style` / `measureRef` / `index`) and the
   * returned `<li>` MUST apply it, or every row stacks at offset 0.
   */
  renderBlock: (
    block: G['blocks'][number],
    group: G,
    virtualRow?: VirtualRowContext,
  ) => React.ReactNode
  /** Fallback expand state when a group is not in expandedGroups (default: false) */
  defaultExpanded?: boolean
  /** CSS class for the group container div */
  groupClassName?: string
  /** CSS class for the header button */
  headerClassName?: string
  /** CSS class for the block list <ul> */
  listClassName?: string
  /** Accessible label for the block list (receives the resolved group title) */
  listAriaLabel?: (title: string) => string
  /**
   * Optional `role` for the inner `<ul>`. Defaults to
   * the implicit `list` (no attribute) so existing consumers
   * (the reference sections) are unaffected. Search-result
   * grouping passes `"listbox"` so each group becomes its own
   * `aria-activedescendant`-driven listbox per the a11y model.
   */
  listRole?: 'listbox' | undefined
  /**
   * `aria-activedescendant` for the inner `<ul>`,
   * resolved per-group by the caller. Threaded only when `listRole` is
   * `"listbox"`.
   */
  listAriaActiveDescendant?: (group: G) => string | undefined
  /**
   * `tabIndex` for the inner `<ul>` (default `undefined`).
   * Search uses `0` on the focused group's listbox so keyboard nav lands
   * on the right element when the user Tabs into the results.
   */
  listTabIndex?: (group: G) => number | undefined
  /**
   * `onKeyDown` for the inner `<ul>`. Search wires the
   * roving-focus hook here so ArrowUp/Down traverse the flattened result
   * set across groups.
   */
  listOnKeyDown?: (e: React.KeyboardEvent<HTMLUListElement>, group: G) => void
  /** `data-testid` for the inner `<ul>`, for test selectors. */
  listDataTestId?: (group: G) => string | undefined
  /**
   * Override the per-group count label rendered at the
   * end of the header. Defaults to the group's row count. Search uses this
   * to surface page-name-only hits as "1 match (in name)" so the user
   * understands why a content-less group is in the result set.
   */
  formatCount?: (group: G) => string
  /**
   * Full override for an expanded group's list body.
   * When provided, it REPLACES the default `<ul>…renderBlock…</ul>`
   * entirely (the `list*` props above are then ignored — the override
   * owns the `<ul role="listbox">`, its `aria-*`, and its children).
   *
   * Search supplies this to render a *virtualized* listbox per group:
   * the virtualizer hook must live in a child component (one per group),
   * which a render-prop allows but the in-`map` default `<ul>` does not.
   * Default consumers (LinkedReferences / UnlinkedReferences) leave this
   * unset and keep the eager `<ul>` path unchanged.
   */
  renderGroupList?: (group: G, title: string) => React.ReactNode
  /** Whether the group is its rows alone: no header, so nothing to fold. */
  withoutHeader?: ((group: G) => boolean) | undefined
  /** A control for the group's header row, before its count. */
  renderHeaderExtra?: (group: G, title: string) => React.ReactNode
  /**
   * Window each expanded group's rows instead of mounting all
   * of them. Both reference panels use this list, and without a virtualizer
   * or cap a hub page with 20 source groups x `MAX_BLOCKS_PER_GROUP` (200)
   * commits ~4,000 `<li>`s in one synchronous render (UnlinkedReferences
   * default-expands every group), with each Load-more appending up to 4,000
   * more. Off by default so the search surface — which supplies its own
   * `renderGroupList` — and any small consumer are untouched.
   *
   * Requires `renderBlock` to apply the `VirtualRowContext` it is handed.
   */
  virtualizeRows?: boolean
  /**
   * The block currently holding roving keyboard focus. Only meaningful with
   * `virtualizeRows`: the owning group scrolls it into view so it is MOUNTED,
   * keeping the panel's `aria-activedescendant` target and the
   * `useFocusedRowEffect` DOM lookup resolvable.
   */
  activeBlockId?: string | null | undefined
}

function CollapsibleGroupListInner<G extends GroupItem>({
  groups,
  expandedGroups,
  onToggleGroup,
  untitledLabel,
  renderBlock,
  defaultExpanded = false,
  groupClassName,
  headerClassName,
  listClassName,
  listAriaLabel,
  listRole,
  listAriaActiveDescendant,
  listTabIndex,
  listOnKeyDown,
  listDataTestId,
  formatCount,
  renderGroupList,
  withoutHeader,
  renderHeaderExtra,
  virtualizeRows = false,
  activeBlockId,
}: CollapsibleGroupListProps<G>): React.ReactElement {
  const { t } = useTranslation()
  return (
    <>
      {groups.map((group) => {
        const headless = withoutHeader?.(group) === true
        const isExpanded = headless || (expandedGroups[group.page_id] ?? defaultExpanded)
        const title = group.page_title ?? untitledLabel
        const countLabel = formatCount ? formatCount(group) : String(group.blocks.length)
        // Bug 1: references group headers render LEAF + breadcrumb,
        // mirroring the picker visual treatment (leaf as the primary label,
        // ancestor segments below in a smaller muted line), so the full path
        // stays visible.
        const display = getDisplayNameCached(title)
        // A journal title holds no `/`, so only an unsplit title can be one.
        const label =
          display.breadcrumb === undefined ? displayPageTitle(display.label) : display.label
        const toggleLabel = isExpanded ? t('group.collapseGroup') : t('group.expandGroup')
        const titleText = (
          <span className="flex min-w-0 items-center gap-2">
            <PageIcon pageId={group.page_id} />
            <span className="flex min-w-0 flex-col">
              <TruncatedText>{label}</TruncatedText>
              {display.breadcrumb !== undefined && (
                <TruncatedText
                  className="text-xs font-normal text-muted-foreground"
                  data-testid="group-header-breadcrumb"
                >
                  {display.breadcrumb}
                </TruncatedText>
              )}
            </span>
          </span>
        )
        return (
          <div key={group.page_id} className={groupClassName}>
            {!headless && (
              <div className={headerClassName ?? GROUP_HEADER_CLASS}>
                {/* The negative margins pull the button's box onto the header's padding and
                    the gap, so the chevron starts at the padding and the title follows it by
                    the gap. On a coarse pointer the 44 px box fills the padding, so its
                    chevron starts there instead of the middle, and keeps its right side,
                    which the title would otherwise cover. */}
                <IconButton
                  variant="ghost"
                  size="icon-xs"
                  className="-mx-1.25 coarse:-ml-3 coarse:mr-0 coarse:justify-start coarse:pl-3"
                  onClick={() => onToggleGroup(group.page_id)}
                  aria-expanded={isExpanded}
                  ariaLabel={toggleLabel}
                  tooltip={toggleLabel}
                >
                  <ChevronToggle isExpanded={isExpanded} size="md" />
                </IconButton>
                {group.page_id === '' ? (
                  <span className="flex-1 min-w-0 text-left">{titleText}</span>
                ) : (
                  <PageLink
                    pageId={group.page_id}
                    title={title}
                    className="flex-1 min-w-0 text-left touch-hit-area"
                  >
                    {titleText}
                  </PageLink>
                )}
                {renderHeaderExtra?.(group, title)}
                <Badge tone="metadata" className="text-[length:inherit]">
                  {countLabel}
                </Badge>
              </div>
            )}
            {isExpanded &&
              (renderGroupList ? (
                // The override owns the entire `<ul>`
                // (role/aria/children); used for the virtualized
                // search-result listbox where the virtualizer hook must
                // live in a per-group child component.
                renderGroupList(group, title)
              ) : virtualizeRows ? (
                // Windowed default path. The `list*` props are
                // deliberately NOT forwarded here: they exist for the search
                // surface's per-group listbox, and search supplies its own
                // `renderGroupList` above, so no consumer combines the two.
                <VirtualizedBlockList
                  blocks={group.blocks}
                  className={listClassName ?? GROUP_LIST_CLASS}
                  ariaLabel={listAriaLabel?.(title)}
                  activeBlockId={activeBlockId}
                  renderBlock={(block, ctx) => renderBlock(block, group, ctx)}
                />
              ) : (
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the role is the runtime `listRole` prop the rule cannot see: `listOnKeyDown` is passed only with `listRole="listbox"`, where the <ul> is the interactive listbox
                <ul
                  className={listClassName ?? GROUP_LIST_CLASS}
                  aria-label={listAriaLabel?.(title)}
                  role={listRole}
                  aria-activedescendant={
                    listRole === 'listbox' ? listAriaActiveDescendant?.(group) : undefined
                  }
                  tabIndex={listTabIndex?.(group)}
                  data-testid={listDataTestId?.(group)}
                  onKeyDown={listOnKeyDown ? (e) => listOnKeyDown(e, group) : undefined}
                >
                  {group.blocks.map((block) => renderBlock(block, group))}
                </ul>
              ))}
          </div>
        )
      })}
    </>
  )
}

/**
 * Memoized so consumers (the reference sections) re-rendering
 * on unrelated arrow-key / focus state changes don't re-run the group map when
 * their props are referentially stable. `memo` erases the generic `<G>`
 * signature (it types the wrapped component as `ComponentType<Props>` with the
 * default type parameter), so we re-assert the original generic function type
 * via `as typeof CollapsibleGroupListInner` to keep call-site inference.
 */
export const CollapsibleGroupList = memo(
  CollapsibleGroupListInner,
) as typeof CollapsibleGroupListInner
