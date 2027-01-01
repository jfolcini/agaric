/**
 * SearchResultBlockRow — single result row inside a page-grouped result
 * Listbox.
 *
 * Renders the matched block's snippet (with `<mark>` highlights via
 * `SnippetHighlight`); when the row has none (a
 * filter-only search), the block's text as a static block shows it, inline:
 * not its Markdown. Each row is the `role="option"`
 * `<li>` itself — the click handler sits on the `<li>` so axe's
 * "nested-interactive" rule stays satisfied (an `<option>` cannot wrap
 * a focusable `<button>`). Keyboard activation flows through the
 * parent listbox's `aria-activedescendant` model: ArrowUp/Down move
 * the roving focus, Enter/Space calls `onSelect` (wired in
 * `SearchPanel.tsx`).
 *
 * No `dangerouslySetInnerHTML` — the snippet is parsed into React nodes by
 * `SnippetHighlight`.
 */

import type React from 'react'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'

import { NewTabTarget } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { hasTaskMarks, TaskRowMarks } from '@/components/editor/TaskRowMarks'
import { renderRichContent } from '@/components/RichContentRenderer'
import { SnippetHighlight } from '@/components/search/SnippetHighlight'
import { Badge } from '@/components/ui/badge'
import { listRowVariants, ROW_BODY_CLASS, ROW_TEXT_CLASS } from '@/components/ui/list-item'
import { Spinner } from '@/components/ui/spinner'
import { useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import type { SearchBlockRow as SearchBlockRowT } from '@/lib/bindings'
import { stripBlockMarker } from '@/lib/block-type-convert'
import { displayPageTitle, isDateFormattedPage } from '@/lib/date-utils'
import { isQueryBlockText } from '@/lib/query-utils'
import { cn } from '@/lib/utils'

export interface SearchResultBlockRowProps {
  row: SearchBlockRowT
  isFocused: boolean
  onClick: () => void
  /** The page the row opens, which a middle click or Ctrl/Cmd+click opens in a background tab. */
  page?: { id: string; title: string } | undefined
  /** Whether the row is currently waiting on a navigation IPC. */
  loading?: boolean
  /** DOM id used by the parent listbox `aria-activedescendant`. */
  id?: string
  /**
   * Absolute-positioning style supplied by the per-group
   * virtualizer (`position:absolute; transform:translateY(start)`). Unset
   * for the non-virtualized callers (tests) where the row flows normally.
   */
  style?: React.CSSProperties
  /**
   * The virtualizer's `measureElement` ref. Attached to
   * the `<li>` so its real height corrects the size estimate after first
   * paint. Unset outside the virtualized listbox.
   */
  measureRef?: (el: HTMLElement | null) => void
  /**
   * The virtual-row index, rendered as `data-index` so
   * `@tanstack/react-virtual`'s `measureElement` can map the measured DOM
   * node back to its row. Unset outside the virtualized listbox.
   */
  dataIndex?: number
}

/** The letters before the match that leave it in sight on the two lines of a narrow row. */
const PHONE_LEAD = 60
const DESKTOP_LEAD = 110
/** Where a priority and dates stand beside the text. */
const MARKED_LEAD = 40

function SearchResultBlockRowImpl({
  row,
  isFocused,
  onClick,
  page,
  loading,
  id,
  style,
  measureRef,
  dataIndex,
}: SearchResultBlockRowProps): React.ReactElement {
  const { t } = useTranslation()
  const richCallbacks = useRichContentCallbacks()
  const openInBackgroundTab = useOpenInBackgroundTab()
  const phoneLayout = usePhoneLayout()

  function handleClick(e: React.MouseEvent) {
    if (loading) return
    if ((e.ctrlKey || e.metaKey) && page && openInBackgroundTab) {
      openInBackgroundTab(page.id, page.title, row.id === page.id ? undefined : row.id)
      return
    }
    onClick()
  }

  const marked = hasTaskMarks(row)
  const desktopLead = marked ? MARKED_LEAD : DESKTOP_LEAD
  const li = (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- tabIndex={-1} keeps the row out of the focus path; keyboard activation flows through the parent combobox's input via aria-activedescendant per the WAI-ARIA 1.2 combobox pattern
    <li
      id={id}
      ref={measureRef}
      data-index={dataIndex}
      style={style}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role, jsx-a11y/prefer-tag-over-role -- `<li role="option">` is the canonical WAI-ARIA pattern for listbox options inside a `<ul role="listbox">`; native <option> can't host the rich row content (icons/title/excerpt) this virtualized listbox renders.
      role="option"
      aria-selected={isFocused}
      aria-disabled={loading ? true : undefined}
      tabIndex={-1}
      onClick={handleClick}
      className={cn(
        listRowVariants({
          density: 'compact',
          className: 'list-none gap-2 text-sm cursor-pointer',
        }),
        marked && 'two-line:items-start',
        'active:bg-accent/70',
        isFocused && 'list-cursor',
        loading && 'opacity-60 cursor-progress',
      )}
      data-testid={`search-result-row-${row.id}`}
    >
      {row.todo_state && (
        <span className="shrink-0 p-0.5 text-sm">
          <TaskCheckbox state={row.todo_state} />
          <span className="sr-only">{row.todo_state}</span>
        </span>
      )}
      <PageIcon pageId={row.id} />
      <div className={ROW_BODY_CLASS}>
        <span className={cn(ROW_TEXT_CLASS, 'text-block-sm line-clamp-2 bidi-plaintext')}>
          {isQueryBlockText(row.content ?? '') ? (
            <span className="text-muted-foreground">{t('search.queryBlock')}</span>
          ) : row.block_type === 'page' && isDateFormattedPage(row.content ?? '') ? (
            displayPageTitle(row.content ?? '')
          ) : row.snippet ? (
            <SnippetHighlight
              snippet={row.block_type === 'content' ? stripBlockMarker(row.snippet) : row.snippet}
              maxLead={phoneLayout ? PHONE_LEAD : desktopLead}
              wholeWhenWide={!marked}
            />
          ) : row.content ? (
            // A filter-only search, which sends no snippet. The
            // whole row is the click target, so its chips stay inert.
            renderRichContent(row.content, { inline: true, interactive: false, ...richCallbacks })
          ) : (
            t('common.empty')
          )}
        </span>
        {/* Pictures: a button may not stand inside an option. */}
        <TaskRowMarks
          task={null}
          taskState={row.todo_state}
          priority={row.priority}
          dueDate={row.due_date}
          scheduledDate={row.scheduled_date}
        />
      </div>
      {loading && <Spinner className="shrink-0 text-muted-foreground" />}
      {(row.block_type === 'tag' || row.block_type === 'page') && (
        <Badge tone="metadata">{row.block_type}</Badge>
      )}
    </li>
  )
  return page ? (
    <NewTabTarget pageId={page.id} title={page.title}>
      {li}
    </NewTabTarget>
  ) : (
    li
  )
}

/**
 * Memoised. The parent `SearchResultGroups`
 * re-renders on every focus move (it owns `focusedRowId`); without
 * memoisation, every visible row re-runs `useMemo` + reflows its
 * `<mark>` highlights even though only the two rows whose `isFocused`
 * flipped actually need to re-render.
 *
 * Custom comparator intentionally ignores `onClick` — the parent
 * passes `() => onResultClick(block)`, a fresh closure each render
 * that would defeat the default shallow check. A row that is not drawn
 * again keeps the one it had, so `onResultClick` reads what may have
 * changed since (`searchedRef` in `useSearchResults`).
 */
export const SearchResultBlockRow = memo(
  SearchResultBlockRowImpl,
  (prev, next) =>
    // `style` is the virtualizer's positioning transform; it
    // changes whenever the row's offset shifts (scroll / re-measure), so it
    // must defeat the memo. `measureRef` is stable per virtualizer instance,
    // so it is intentionally NOT compared.
    prev.row.id === next.row.id &&
    prev.row.content === next.row.content &&
    prev.row.snippet === next.row.snippet &&
    prev.row.todo_state === next.row.todo_state &&
    prev.row.priority === next.row.priority &&
    prev.row.due_date === next.row.due_date &&
    prev.row.scheduled_date === next.row.scheduled_date &&
    prev.page?.id === next.page?.id &&
    prev.page?.title === next.page?.title &&
    prev.isFocused === next.isFocused &&
    prev.loading === next.loading &&
    prev.id === next.id &&
    prev.dataIndex === next.dataIndex &&
    prev.style?.transform === next.style?.transform,
)
