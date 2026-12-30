import { Calendar, FileText, Pilcrow, Tag } from 'lucide-react'
import type React from 'react'
import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { PageIcon } from '@/components/common/PageIcon'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { hasTaskMarks, TaskRowMarks, useTaskMarkNames } from '@/components/editor/TaskRowMarks'
import {
  QueryResultRowContent,
  useRefTitleResolver,
} from '@/components/query/QueryResultRowContent'
import { QueryResultTarget } from '@/components/query/QueryResultTarget'
import {
  isRowClick,
  listRowVariants,
  ROW_BODY_CLASS,
  ROW_TEXT_CLASS,
} from '@/components/ui/list-item'
import { setRowTaskState } from '@/hooks/block-value-write'
import { usePressedRows } from '@/hooks/pressed-rows'
import { useKeepListFocus, useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import type { BlockRow } from '@/lib/bindings'
import { displayPageTitle, isDateFormattedPage } from '@/lib/date-utils'
import { handleBlockNavigation, resolveBlockDisplay } from '@/lib/query-result-utils'
import { cn } from '@/lib/utils'

export interface QueryResultListProps {
  /** The block results to render as a list. */
  results: BlockRow[]
  /** Map of parent page IDs to their resolved titles. */
  pageTitles: Map<string, string>
  /** Navigate to a block's parent page. */
  onNavigate?: ((pageId: string) => void) | undefined
  /** Resolve block title by ID. */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /** The list's card (`listCardVariants`), where the list is not already inside one. */
  className?: string | undefined
  /** Row density: `compact` for a query block, whose rows sit among a page's blocks. */
  density?: 'default' | 'compact' | undefined
}

/** The sidebar's icons for a journal page, a page and a tag; the editor's Turn into icon for a block. */
const RESULT_TYPE_ICONS = { journal: Calendar, page: FileText, tag: Tag, block: Pilcrow } as const

/** What a result is, as its row's icon shows it. A task shows its checkbox instead. */
function ResultTypeIcon({ block }: { block: BlockRow }): React.ReactElement {
  const type =
    block.block_type === 'tag'
      ? 'tag'
      : block.block_type === 'page'
        ? isDateFormattedPage(block.content ?? '')
          ? 'journal'
          : 'page'
        : 'block'
  const Icon = RESULT_TYPE_ICONS[type]
  // The task checkbox's size and margin, so the text starts at one edge on every row.
  const box = 'm-0.5 size-[1em] shrink-0 coarse:size-[1.125em]'
  return (
    <PageIcon
      pageId={block.id}
      className={box}
      fallback={
        <Icon
          className={cn(box, 'text-muted-foreground')}
          aria-hidden="true"
          data-testid="query-result-type"
          data-type={type}
        />
      }
    />
  )
}

export function QueryResultList({
  results,
  pageTitles,
  onNavigate,
  resolveBlockTitle,
  className,
  density = 'default',
}: QueryResultListProps): React.ReactElement {
  const { t } = useTranslation()
  // The CHIP's resolver, not the optional `resolveBlockTitle` prop:
  // `AdvancedQueryView` / `GroupedResults` render this list without that prop
  // while their rows still resolve chips. See `resolveBlockDisplay`.
  const resolveRefTitle = useRefTitleResolver()
  const markNames = useTaskMarkNames()
  const pressed = usePressedRows()
  const listId = useId()
  const listRef = useRef<HTMLUListElement>(null)
  useKeepListFocus(listRef)
  const { focusedIndex, setFocusedIndex, handleKeyDown } = useListKeyboardNavigation({
    itemCount: results.length,
    // One list: a task that leaves it, or a page more, clamps the cursor, not resets it.
    resetKey: listId,
    rowKeys: results.map((block) => block.id),
    homeEnd: true,
    pageUpDown: true,
  })

  // Focus follows the cursor while it is in the list, also from a row's checkbox.
  useEffect(() => {
    const list = listRef.current
    const active = document.activeElement
    const cursor = list?.querySelectorAll<HTMLElement>('[data-query-result]')[focusedIndex]
    // Rows above it that left move the cursor's place too, not the focus in its row.
    if (list?.contains(active) && active?.closest('li') !== cursor?.closest('li')) cursor?.focus()
  }, [focusedIndex])

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys bubble here from the roving row, the list's single tab stop
    <ul
      ref={listRef}
      className={cn('@container/task-list m-0 list-none p-0', className)}
      aria-label={t('query.resultsListLabel')}
      onKeyDown={(e) => {
        if (handleKeyDown(e)) e.preventDefault()
      }}
    >
      {results.map((result, index) => {
        const block = { ...result, ...pressed.get(result.id) }
        const {
          title,
          displayMarkdown,
          pageTitle: storedPageTitle,
        } = resolveBlockDisplay(block, pageTitles, resolveBlockTitle, resolveRefTitle)
        const pageTitle = storedPageTitle && displayPageTitle(storedPageTitle)
        const shownPage = block.parent_id ? pageTitle : null
        // An `aria-label` replaces the row's contents as its name, so it says
        // everything the row shows: the state, the text, the marks and the page.
        const rowLabel = [block.todo_state, title, ...markNames(block), shownPage]
          .filter(Boolean)
          .join(' ')
        return (
          <QueryResultTarget key={block.id} block={block} pageTitle={storedPageTitle ?? title}>
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the li is the focusable list row itself, as in `BlockListItem`; it can't be a <button> because it holds the checkbox */}
            <li
              className={cn(
                listRowVariants({
                  density,
                  className: cn(
                    'query-result-item cursor-pointer text-sm',
                    (shownPage || hasTaskMarks(block)) && 'two-line:items-start',
                  ),
                }),
                index === focusedIndex && 'list-cursor',
              )}
              data-testid="query-result-item"
              data-query-result
              data-row-index={index}
              // Composed rather than left to the contents: content the inline
              // renderer drops entirely (a lone `---`) would leave the row
              // unnamed. Why the string is safe to use as a name: see
              // `resolveBlockDisplay`.
              aria-label={rowLabel}
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the focusable row itself, see above
              tabIndex={index === focusedIndex ? 0 : -1}
              // A row focused from outside, as after *Show all*, is where the arrows go on from.
              onFocus={(e) => {
                if (e.target === e.currentTarget) setFocusedIndex(index)
              }}
              onClick={(e) => {
                if (!isRowClick(e)) return
                e.stopPropagation()
                handleBlockNavigation(block, onNavigate)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  e.stopPropagation()
                  handleBlockNavigation(block, onNavigate)
                }
              }}
            >
              {block.todo_state ? (
                <TaskMarkerButton
                  blockId={block.id}
                  textId={`${listId}${block.id}`}
                  todoState={block.todo_state}
                  tabIndex={index === focusedIndex ? 0 : -1}
                  onSetTodo={(_, state) => setRowTaskState(block, state)}
                />
              ) : (
                <ResultTypeIcon block={block} />
              )}
              <div className={ROW_BODY_CLASS}>
                <span
                  id={`${listId}${block.id}`}
                  className={cn(ROW_TEXT_CLASS, 'truncate text-block-sm')}
                >
                  {displayMarkdown !== null ? (
                    <QueryResultRowContent content={displayMarkdown} />
                  ) : (
                    title
                  )}
                </span>
                <TaskRowMarks
                  task={block}
                  taskState={block.todo_state}
                  priority={block.priority}
                  dueDate={block.due_date}
                  scheduledDate={block.scheduled_date}
                  tabIndex={index === focusedIndex ? 0 : -1}
                />
                {shownPage && (
                  // Plain text, not `PageLink`: the row's own click and Enter open this page.
                  <span className="ml-auto max-w-[120px] shrink-0 truncate text-xs text-muted-foreground two-line:ml-0">
                    <PageIcon pageId={block.page_id ?? ''} className="me-1 align-[-1px]" />
                    {shownPage}
                  </span>
                )}
              </div>
            </li>
          </QueryResultTarget>
        )
      })}
    </ul>
  )
}
