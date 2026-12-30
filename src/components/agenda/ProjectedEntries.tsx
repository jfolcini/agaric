/**
 * ProjectedEntries -- the projected future occurrences of repeating tasks
 * (`list_projected_agenda`), shared by the Due panel, Agenda mode and Week so a
 * projection looks the same wherever it shows: a dashed row, its text, then a
 * "Projected" label, its priority and the date chip of the date it falls on,
 * listed after the host's committed tasks. A projected row is not a block of
 * its own; its only action is opening its source task.
 */

import { Repeat } from 'lucide-react'
import type React from 'react'
import { memo, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { DateChip } from '@/components/common/DateChip'
import { PriorityBadge } from '@/components/editor/PriorityBadge'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Badge } from '@/components/ui/badge'
import { ListItem } from '@/components/ui/list-item'
import { useRovingRowFocus } from '@/hooks/useListKeyboardNavigation'
import {
  type RichContentCallbacks,
  useRichContentCallbacks,
  useTagClickHandler,
} from '@/hooks/useRichContentCallbacks'
import type { ActiveProjectedAgendaEntry } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'

interface ProjectedEntryContentProps {
  content: string
  onTagClick: (id: string) => void
  callbacks: RichContentCallbacks
}

/**
 * Rich-content body of a projected agenda entry. Memoized so the
 * `renderRichContent` → `parse(content)` cost isn't paid for every projected
 * row each time the host list re-renders (arrow-key roving focus flips
 * `focusedIndex` on the host on every keypress).
 *
 * The parse is wrapped in a `useMemo` keyed on `content` plus the resolve
 * `version`; the `onTagClick` / resolve callbacks are threaded via refs read
 * at call-time so a fresh parent closure doesn't bust the memo. Any change to
 * what the resolve callbacks return bumps `version`, which forces a recompute.
 */
function ProjectedEntryContentInner({
  content,
  onTagClick,
  callbacks,
}: ProjectedEntryContentProps): React.ReactElement {
  const onTagClickRef = useRef(onTagClick)
  // oxlint-disable-next-line react/refs -- render-phase mirrors the memo below calls while rendering (and on tag click), so each must hold this render's value; the refs keep a fresh parent closure from busting the memo (see the docblock), and a rewrite in this `.tsx` file can switch the React Compiler on; see #4406
  onTagClickRef.current = onTagClick
  const callbacksRef = useRef(callbacks)
  // oxlint-disable-next-line react/refs -- render-phase mirror; see the one above
  callbacksRef.current = callbacks

  const resolveVersion = useResolveStore((s) => s.version)
  const rendered = useMemo(
    () =>
      // oxlint-disable-next-line react/refs -- the closures read the render-phase mirrors above, written earlier in this same render; see #4406
      renderRichContent(content, {
        // The row's tag chips ARE meant to be clickable: `ProjectedEntriesList`
        // wires `useTagClickHandler()` down to this component explicitly, and the
        // chips `stopPropagation` so a tag click navigates to the tag rather
        // than to the entry's page. (Block-link chips stay inert regardless —
        // `renderBlockLink` needs `onNavigate` too, and none is passed.)
        interactive: true,
        // The output lands in the row's text span below, a single
        // clamped line. Without `inline` a projected entry whose content
        // starts `# ` or `- ` puts an <h1> / <ul> block box inside that span
        // and breaks the row layout.
        inline: true,
        onTagClick: (id) => onTagClickRef.current(id),
        resolveBlockTitle: (id) => callbacksRef.current.resolveBlockTitle(id),
        resolveBlockStatus: (id) => callbacksRef.current.resolveBlockStatus(id),
        resolveTagName: (id) => callbacksRef.current.resolveTagName(id),
        resolveTagStatus: (id) => callbacksRef.current.resolveTagStatus(id),
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- onTagClick/resolve callbacks captured via refs (intentional perf optimization — see comment above); resolveVersion drives recomputation on cache updates
    [content, resolveVersion],
  )

  return <>{rendered}</>
}

const ProjectedEntryContent = memo(ProjectedEntryContentInner)
ProjectedEntryContent.displayName = 'ProjectedEntryContent'

interface ProjectedEntryRowProps {
  entry: ActiveProjectedAgendaEntry
  /**
   * Parent page title resolved by the caller from `pageTitles`. Passing the
   * resolved string (not the whole map) keeps the memo shallow-compare precise:
   * the row only re-renders when *its own* title changes, and reads it at click
   * time from a stable prop instead of a per-render map lookup.
   */
  pageTitle: string
  isFocused: boolean
  rowIndex: number
  onNavigateToPage: NavigateToPageFn | undefined
  onTagClick: (id: string) => void
  projectedBadgeLabel: string
  emptyContentLabel: string
  /** The page's heading says this occurrence's day: no chip for it. */
  dayInHeading: boolean
  /** In a day of the week: its whole text, and of the badge only the icon. */
  compact: boolean
}

/**
 * One projected-agenda `<li>`. Memoized so host re-renders driven
 * by arrow-key roving focus (which flips `focusedIndex` on the host every
 * keypress) only re-render the two rows whose `isFocused` actually changed,
 * instead of rebuilding every projected row's `cn()` / `Badge` / `ListItem`
 * subtree each keystroke. This mirrors how the grouped-blocks list keeps focus
 * cheap: the memoized `BlockListItem` takes `isFocused` as a prop so the
 * structural markup is skipped on unrelated re-renders. The expensive
 * rich-content parse already lives behind its own memo
 * (`ProjectedEntryContent`); this memo covers the surrounding structural markup.
 */
function ProjectedEntryRowInner({
  entry,
  pageTitle,
  isFocused,
  rowIndex,
  onNavigateToPage,
  onTagClick,
  projectedBadgeLabel,
  emptyContentLabel,
  dayInHeading,
  compact,
}: ProjectedEntryRowProps): React.ReactElement {
  // Source the rich-content callbacks INSIDE the memoized row (the
  // `BlockListItem` pattern) rather than taking them as a prop.
  // `useRichContentCallbacks()` returns a fresh object literal each render, so
  // threading it through a prop would fail this row's `memo` shallow-compare on
  // every roving-focus re-render and re-render all projected rows per keystroke;
  // consuming it internally keeps the row's prop surface reference-stable so
  // only the two rows whose `isFocused` flips actually re-render.
  const callbacks = useRichContentCallbacks()
  const rowRef = useRovingRowFocus<HTMLLIElement>(isFocused)
  const navigate = (): void => {
    if (!entry.block.page_id || !onNavigateToPage) return
    onNavigateToPage(entry.block.page_id, pageTitle, entry.block.id)
  }
  return (
    <ListItem
      ref={rowRef}
      data-block-list-item
      data-row-index={rowIndex}
      data-testid="projected-entry"
      // Roving tabindex, mirroring the host's `BlockListItem` rows: only
      // the keyboard-focused projected entry is a tab stop so the list keeps a
      // single roving tab stop instead of one per row.
      tabIndex={isFocused ? 0 : -1}
      className={cn(
        // Override ListItem's `gap-3 rounded-lg px-3 py-2 hover:bg-accent/50` chrome
        // with the muted dashed-border "projected" shape via tailwind-merge.
        'gap-2 rounded-md border border-dashed border-muted-foreground/20 bg-muted/30 pr-2 pl-[calc(var(--block-task-shift)-1px)] py-1.5 text-muted-foreground cursor-pointer hover:bg-muted/50 active:bg-muted/70',
        isFocused && 'list-cursor',
      )}
      onClick={navigate}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        navigate()
      }}
    >
      {/* `truncate` would clip the chips' touch area (`tag-chip-row`) to the
          line; clipped sideways only, the text still ends in an ellipsis. */}
      <span
        className={cn(
          'tag-chip-row text-block-sm min-w-0 flex-1 bidi-plaintext',
          compact ? 'wrap-anywhere' : 'overflow-x-clip text-ellipsis whitespace-nowrap',
        )}
      >
        {entry.block.content ? (
          <ProjectedEntryContent
            content={entry.block.content}
            onTagClick={onTagClick}
            callbacks={callbacks}
          />
        ) : (
          emptyContentLabel
        )}
      </span>
      <Badge tone="metadata">
        <Repeat />
        {compact ? <span className="sr-only">{projectedBadgeLabel}</span> : projectedBadgeLabel}
      </Badge>
      {entry.block.priority && <PriorityBadge priority={entry.block.priority} />}
      {!dayInHeading && (
        <DateChip
          kind={entry.source === 'due_date' ? 'due' : 'scheduled'}
          date={entry.projected_date}
        />
      )}
    </ListItem>
  )
}

const ProjectedEntryRow = memo(ProjectedEntryRowInner)
ProjectedEntryRow.displayName = 'ProjectedEntryRow'

interface ProjectedEntriesListProps {
  entries: ActiveProjectedAgendaEntry[]
  pageTitles: Map<string, string>
  /** Where the first entry sits in the host list's keyboard-navigation order. */
  firstFlatIndex: number
  focusedIndex: number
  onNavigateToPage: NavigateToPageFn | undefined
  /** The day the page's heading says, whose chip the rows leave out. */
  headingDate?: string | undefined
  compact?: boolean
}

export function ProjectedEntriesList({
  entries,
  pageTitles,
  firstFlatIndex,
  focusedIndex,
  onNavigateToPage,
  headingDate,
  compact = false,
}: ProjectedEntriesListProps): React.ReactElement | null {
  const { t } = useTranslation()
  const onTagClick = useTagClickHandler()
  if (entries.length === 0) return null
  return (
    <ul className="space-y-1" aria-label={t('duePanel.projectedListLabel')}>
      {entries.map((entry, i) => (
        <ProjectedEntryRow
          key={`projected-${entry.block.id}-${entry.source}-${entry.projected_date}`}
          entry={entry}
          pageTitle={
            entry.block.page_id
              ? (pageTitles.get(entry.block.page_id) ?? t('duePanel.untitled'))
              : ''
          }
          isFocused={focusedIndex === firstFlatIndex + i}
          rowIndex={firstFlatIndex + i}
          onNavigateToPage={onNavigateToPage}
          dayInHeading={entry.projected_date === headingDate}
          compact={compact}
          onTagClick={onTagClick}
          projectedBadgeLabel={t('duePanel.projectedBadge')}
          emptyContentLabel={t('duePanel.emptyContent')}
        />
      ))}
    </ul>
  )
}

/** The list under its own heading, after the tasks it belongs to; `nested` when those have a heading. */
export function ProjectedEntriesSection({
  nested = false,
  ...props
}: Omit<ProjectedEntriesListProps, 'compact'> & { nested?: boolean }): React.ReactElement | null {
  const { t } = useTranslation()
  const Heading = nested ? 'h3' : 'h2'
  if (props.entries.length === 0) return null
  return (
    <div className="mt-3 border-t border-dashed border-muted-foreground/30 pt-3">
      <Heading className="text-xs coarse:text-sm font-medium text-muted-foreground mb-2">
        {t('due.projected')}
      </Heading>
      <ProjectedEntriesList {...props} />
    </div>
  )
}
