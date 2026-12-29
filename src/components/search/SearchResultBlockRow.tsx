/**
 * SearchResultBlockRow — single result row inside a page-grouped result
 * Listbox.
 *
 * Renders the matched block's snippet (with `<mark>` highlights via
 * `SnippetHighlight`); for a short term, which carries match offsets instead,
 * the block's raw content with those marked; and when the row has neither (a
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
import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { NewTabTarget } from '@/components/common/NewTabTarget'
import { TaskCheckbox } from '@/components/editor/TaskMarkerButton'
import { hasTaskMarks, TaskRowMarks } from '@/components/editor/TaskRowMarks'
import { renderRichContent } from '@/components/RichContentRenderer'
import { SnippetHighlight } from '@/components/search/SnippetHighlight'
import { Badge } from '@/components/ui/badge'
import { listRowVariants, ROW_BODY_CLASS, ROW_TEXT_CLASS } from '@/components/ui/list-item'
import { Spinner } from '@/components/ui/spinner'
import { useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { useRichContentCallbacks } from '@/hooks/useRichContentCallbacks'
import type { MatchOffset, SearchBlockRow as SearchBlockRowT } from '@/lib/bindings'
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

/**
 * Split `content` into alternating plain spans and `<mark>`
 * highlight runs from a list of UTF-16 offset pairs. NO
 * `dangerouslySetInnerHTML`; React renders each fragment as its own
 * node so axe + react-dom escape every span.
 *
 * Out-of-range / overlapping / inverted offsets are skipped defensively
 * — the backend caps the offset count and sorts in match order, but a
 * malformed payload (e.g. from an older bundle) must never throw.
 */
function renderOffsetHighlights(content: string, offsets: ReadonlyArray<MatchOffset>) {
  const len = content.length
  const out: React.ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < offsets.length; i++) {
    const o = offsets[i]
    if (!o) continue
    const start = Math.max(0, Math.min(len, o.start))
    const end = Math.max(start, Math.min(len, o.end))
    if (end <= cursor || start === end) continue
    if (start > cursor) {
      out.push(<span key={`p${cursor}`}>{content.slice(cursor, start)}</span>)
    }
    out.push(
      // Route through the shared `.search-result-mark` treatment so
      // the offset-highlighted row reads as the SAME colour as its
      // `SnippetHighlight` sibling inside the one listbox, instead of a
      // hand-coded yellow that diverged.
      <mark key={`m${start}`} className="search-result-mark">
        {content.slice(start, end)}
      </mark>,
    )
    cursor = end
  }
  if (cursor < len) {
    out.push(<span key={`p${cursor}`}>{content.slice(cursor)}</span>)
  }
  return out
}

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
  const hasOffsets =
    row.match_offsets != null && row.match_offsets.length > 0 && row.content != null
  const hasSnippet = !hasOffsets && row.snippet != null && row.snippet.length > 0
  // Derive the offset-driven React nodes once per row.
  // Inputs change only when the row identity / offsets change.
  const offsetNodes = useMemo(() => {
    if (!hasOffsets || row.content == null) return null
    return renderOffsetHighlights(row.content, row.match_offsets ?? [])
  }, [hasOffsets, row.content, row.match_offsets])

  function handleClick(e: React.MouseEvent) {
    if (loading) return
    if ((e.ctrlKey || e.metaKey) && page && openInBackgroundTab) {
      openInBackgroundTab(page.id, page.title, row.id === page.id ? undefined : row.id)
      return
    }
    onClick()
  }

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
        hasTaskMarks(row) && 'two-line:items-start',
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
      <div className={ROW_BODY_CLASS}>
        <span className={cn(ROW_TEXT_CLASS, 'text-block-sm line-clamp-2 bidi-plaintext')}>
          {hasOffsets ? (
            offsetNodes
          ) : hasSnippet ? (
            <SnippetHighlight snippet={row.snippet} />
          ) : row.content ? (
            // A filter-only search, which sends no snippet and no offsets. The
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
 * that would defeat the default shallow check, but the closure's
 * EFFECT is invariant given the same `row` (the captured `block` is
 * the row, and `onResultClick` is the parent's stable handler). The
 * comparator returns `true` (skip re-render) when every other prop
 * is unchanged; the stale `onClick` is still wired up correctly
 * because the user can only fire it after the row commits, and on
 * commit it gets the latest closure.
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
    prev.row.match_offsets === next.row.match_offsets &&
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
