/**
 * Tests for DaySection component.
 *
 * Validates:
 *  1. Renders day heading with displayDate
 *  2. Hides heading when hideHeading=true
 *  3. Shows "(Today)" badge for today's date
 *  4. Daily mode renders heading as plain text (not clickable)
 *  5. Non-daily mode renders heading as clickable link
 *  6. Clicking heading navigates to daily view for that date
 *  7. Renders BlockTree inside PageBlockStoreProvider when pageId exists
 *  8. Shows full EmptyState when no pageId and not compact
 *  9. Shows compact EmptyState with add-block CTA when no pageId and compact=true
 * 10. Calls onAddBlock when empty-state CTA clicked
 * 11. Calls onAddBlock when compact add button clicked
 * 12. Shows AddBlockButton when pageId exists
 * 13. Renders DuePanel, LinkedReferences, DonePanel in daily mode
 * 14. Does NOT render DuePanel/DonePanel in weekly mode
 * 15. The week counts the agenda dates it does not list as tasks
 * 16. Backlink count badge shown in weekly/monthly mode
 * 17. Count badge click calls goToDateAndPanel
 * 18. Count badge caps at 99+
 * 19. A11y audit passes (axe)
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { use } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { seedBookmarks } from '@/__tests__/helpers/bookmarks'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'

// ── Mock BlockTree ──────────────────────────────────────────────────
function RestingDay() {
  return <span data-testid="resting-day">{use(RestingDayContext) ?? 'none'}</span>
}

vi.mock('@/components/editor/BlockTree', () => ({
  BlockTree: (props: {
    parentId?: string
    autoCreateFirstBlock?: boolean
    onNavigateToPage?: unknown
    onZoomChange?: (id: string | null) => void
  }) => (
    <div
      data-testid="block-tree"
      data-parent-id={props.parentId ?? ''}
      data-auto-create={String(!!props.autoCreateFirstBlock)}
      data-on-navigate={String(!!props.onNavigateToPage)}
    >
      BlockTree
      <RestingDay />
      {props.onZoomChange && (
        <button type="button" onClick={() => props.onZoomChange?.('BLOCK_Z')}>
          zoom into BLOCK_Z
        </button>
      )}
    </div>
  ),
}))

// ── Mock DuePanel ───────────────────────────────────────────────────
vi.mock('@/components/agenda/DuePanel', () => ({
  DuePanel: (props: { date: string; onRead: (read: true) => void }) => (
    <div data-testid="due-panel" data-date={props.date}>
      DuePanel
      <button type="button" onClick={() => props.onRead(true)}>
        tasks are read
      </button>
    </div>
  ),
}))

// ── Mock DonePanel ──────────────────────────────────────────────────
vi.mock('@/components/agenda/DonePanel', () => ({
  DonePanel: (props: { date: string }) => (
    <div data-testid="done-panel" data-date={props.date}>
      DonePanel
    </div>
  ),
}))

// ── Mock LinkedReferences ───────────────────────────────────────────
vi.mock('@/components/backlinks/LinkedReferences', () => ({
  LinkedReferences: (props: { targetId: string }) => (
    <div data-testid="linked-references" data-page-id={props.targetId}>
      LinkedReferences
    </div>
  ),
}))

vi.mock('@/components/backlinks/OutgoingLinks', () => ({
  OutgoingLinks: (props: { pageId: string }) => (
    <div data-testid="outgoing-links" data-page-id={props.pageId}>
      OutgoingLinks
    </div>
  ),
}))

vi.mock('@/components/pages/ReferencingSections', () => ({
  ReferencingSections: (props: { pageId: string }) => (
    <div data-testid="referencing-sections" data-page-id={props.pageId} />
  ),
}))

// ── Mock EmptyState ─────────────────────────────────────────────────
vi.mock('@/components/common/EmptyState', () => ({
  EmptyState: ({ message, action }: { message: string; action?: React.ReactNode }) => (
    <div data-testid="empty-state">
      <span>{message}</span>
      {action}
    </div>
  ),
}))

// ── Mock AddBlockButton ─────────────────────────────────────────────
vi.mock('@/components/editor/AddBlockButton', () => ({
  AddBlockButton: ({ onClick }: { onClick: () => void }) => (
    <button data-testid="add-block-button" onClick={onClick} type="button">
      Add block
    </button>
  ),
}))

// ── Wrap PageBlockStoreProvider: marked here, the real store inside ──
// Daily mode's `DayPageEditor` reads the page's store for page mode.
vi.mock('@/stores/page-blocks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/page-blocks')>()
  return {
    ...actual,
    PageBlockStoreProvider: ({
      pageId,
      children,
    }: {
      pageId: string
      children: React.ReactNode
    }) => (
      <div data-testid="page-block-store-provider" data-page-id={pageId}>
        <actual.PageBlockStoreProvider pageId={pageId}>{children}</actual.PageBlockStoreProvider>
      </div>
    ),
  }
})

// ── Mock page mode's slot: the editor itself is tested on its own ──
vi.mock('@/editor/page-mode/PageModeSlot', () => ({
  PageModeSlot: ({ pageId }: { pageId: string }) => (
    <div data-testid="page-mode" data-page-id={pageId} />
  ),
}))

// ── Mock UI button ──────────────────────────────────────────────────
// Part A — DaySection now hosts a `ConfirmDialog` via
// `usePageDeleteAction`. The shared `ConfirmDialog` imports
// `buttonVariants` for the destructive-style action button, so the
// mock must export it too (otherwise the dialog throws on first
// render). Returning a no-op string keeps the surface minimal.
vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  buttonVariants: () => '',
}))

import { RestingDayContext } from '@/components/editor/resting-day'
import { DaySection } from '@/components/journal/DaySection'
import { getTodayString } from '@/lib/date-utils'
import type { DayEntry } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { loadLocale } from '@/lib/i18n/set-locale'
import { collectTextNodes } from '@/lib/in-page-find/matcher'
import { PREFERENCES, removePreference, writePreference } from '@/lib/preferences'
import { useJournalStore } from '@/stores/journal'
import { getPageStore } from '@/stores/page-blocks'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const mockedToastSuccess = vi.mocked(toast.success)

/** Format a Date as YYYY-MM-DD (mirrors the component's formatDate). */
function formatDate(d: Date): string {
  return format(d, 'yyyy-MM-dd')
}

/** Create a DayEntry with sensible defaults. */
function makeDayEntry(overrides: Partial<DayEntry> = {}): DayEntry {
  const date = overrides.date ?? new Date(2025, 5, 15) // June 15, 2025
  return {
    date,
    dateStr: overrides.dateStr ?? formatDate(date),
    displayDate: overrides.displayDate ?? 'Sun, Jun 15, 2025',
    pageId: overrides.pageId ?? null,
  }
}

const noop = async () => false

beforeEach(() => {
  vi.clearAllMocks()
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(),
    scrollToDate: null,
    scrollToPanel: null,
  })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_A',
    availableSpaces: [{ id: 'SPACE_A', name: 'A', accent_color: null }],
    isReady: true,
  })
  // The page actions read the space's bookmarks: none.
  seedBookmarks('SPACE_A', new Map())
})

describe('DaySection', () => {
  it('shows nothing under the notes before they are read, nor Completed before the tasks', async () => {
    mockedInvoke.mockImplementation(
      mockInvokeCommands({
        load_page_subtree: () => ({ blocks: [], truncated: false, total: 0 }),
      }),
    )
    const shown = (testId: string) => screen.getByTestId(testId).closest('.invisible') === null
    render(<DaySection entry={makeDayEntry({ pageId: 'P1' })} mode="daily" onAddBlock={noop} />)
    expect([shown('due-panel'), shown('done-panel'), shown('linked-references')]).toEqual([
      false,
      false,
      false,
    ])

    await act(async () => {
      await getPageStore('P1')?.getState().load()
    })
    expect([shown('due-panel'), shown('done-panel'), shown('linked-references')]).toEqual([
      true,
      false,
      true,
    ])

    await userEvent.click(screen.getByRole('button', { name: 'tasks are read' }))
    expect(shown('done-panel')).toBe(true)
  })

  // 1. Renders day heading with displayDate
  it('renders day heading with displayDate', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    expect(screen.getByText('Sun, Jun 15, 2025')).toBeInTheDocument()
  })

  it('shows a template’s lines as plain text, each set in by its depth, over the hint', () => {
    render(
      <DaySection
        entry={makeDayEntry()}
        mode="daily"
        hideHeading
        onAddBlock={noop}
        templatePreview={[
          { id: 'T1', content: '## Attendees', depth: 0, caret: false },
          { id: 'T2', content: 'Ada', depth: 2, caret: false },
        ]}
      />,
    )

    const preview = screen.getByTestId('journal-template-preview')
    expect(within(preview).queryByRole('heading')).not.toBeInTheDocument()
    const lines = [...preview.children].slice(0, 2) as HTMLElement[]
    expect(lines.map((line) => [line.textContent, line.style.paddingInlineStart])).toEqual([
      ['Attendees', '0rem'],
      ['Ada', '3rem'],
    ])
    expect(within(preview).getByText(t('journal.templatePreviewHint'))).toBeInTheDocument()
  })

  it('with dayHeader, sets the date as a title over a separator', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    const { rerender } = render(<DaySection entry={entry} mode="stream" onAddBlock={noop} />)
    expect(screen.getByRole('heading', { level: 3 })).not.toHaveClass('text-xl')
    expect(screen.queryByTestId('day-header-separator')).not.toBeInTheDocument()

    rerender(<DaySection entry={entry} mode="stream" dayHeader onAddBlock={noop} />)
    expect(screen.getByRole('heading', { level: 3 })).toHaveClass('text-xl')
    expect(screen.getByTestId('day-header-separator')).toBeInTheDocument()
  })

  it.each(['daily', 'weekly', 'stream'] as const)(
    "the blocks leave out their day's own date on today's page alone (%s, #7590)",
    async (mode) => {
      const today = getTodayString()
      const { rerender } = render(
        <DaySection
          entry={makeDayEntry({ dateStr: today, pageId: 'P1' })}
          mode={mode}
          onAddBlock={noop}
        />,
      )
      expect(await screen.findByTestId('resting-day')).toHaveTextContent(today)

      rerender(
        <DaySection
          entry={makeDayEntry({ dateStr: '2025-06-15', pageId: 'P1' })}
          mode={mode}
          onAddBlock={noop}
        />,
      )
      expect(await screen.findByTestId('resting-day')).toHaveTextContent('none')
    },
  )

  // 2. Hides heading when hideHeading=true
  it('with hideHeading, names the day as the view’s title, not as a list day', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="daily" hideHeading onAddBlock={noop} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sunday')
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument()
  })

  // 3. Shows "(Today)" badge for today's date
  it('shows "(Today)" badge for today\'s date', () => {
    const today = new Date()
    const entry = makeDayEntry({
      date: today,
      dateStr: formatDate(today),
      displayDate: 'Today Display',
    })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    expect(screen.getByText('(Today)')).toBeInTheDocument()
  })

  it('among many days, a rule marks today and no other day', () => {
    const today = new Date()
    const { rerender } = render(
      <DaySection
        entry={makeDayEntry({ date: today, dateStr: formatDate(today) })}
        mode="stream"
        onAddBlock={noop}
      />,
    )
    expect(screen.getByTestId('today-rule')).toBeInTheDocument()

    rerender(<DaySection entry={makeDayEntry()} mode="stream" onAddBlock={noop} />)
    expect(screen.queryByTestId('today-rule')).not.toBeInTheDocument()

    rerender(
      <DaySection
        entry={makeDayEntry({ date: today, dateStr: formatDate(today) })}
        mode="daily"
        hideHeading
        onAddBlock={noop}
      />,
    )
    expect(screen.queryByTestId('today-rule')).not.toBeInTheDocument()
  })

  // 4. Daily mode renders heading as plain text (not clickable)
  it('daily mode renders heading as plain text', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    // In daily mode, isClickable is false, so heading is not a button
    expect(screen.queryByRole('button', { name: /Go to daily view/ })).not.toBeInTheDocument()
    expect(screen.getByText('Sun, Jun 15, 2025')).toBeInTheDocument()
  })

  // 5. Non-daily mode renders heading as clickable link
  it.each([
    ['2024-06-14', 'locale', 'Fri, Jun 14'],
    ['2023-06-14', 'locale', 'Wed, Jun 14, 2023'],
    ['2024-06-14', 'dd/MM/yyyy', '14/06/2024'],
  ])('heads %s, in the format %s, as %s', (dateStr, titles, heading) => {
    vi.useFakeTimers({ now: new Date(2024, 5, 20) })
    localStorage.setItem('journal-date-format', titles)
    onTestFinished(() => {
      vi.useRealTimers()
      localStorage.clear()
    })
    const displayDate = titles === 'locale' ? 'Wed, Jun 14, 2023' : '14/06/2024'
    const entry = makeDayEntry({ dateStr, displayDate, date: new Date(`${dateStr}T00:00`) })
    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)
    expect(screen.getByRole('heading')).toHaveTextContent(heading)
    // The year is still said.
    expect(screen.getByRole('button', { name: /^Go to daily view/ })).toHaveAccessibleName(
      `Go to daily view for ${displayDate}`,
    )
  })

  it.each(['weekly', 'stream'] as const)(
    'in %s, a written day stands out from an empty one',
    (mode) => {
      const { rerender } = render(
        <DaySection
          entry={makeDayEntry({ pageId: 'PAGE' })}
          mode={mode}
          compact
          onAddBlock={noop}
        />,
      )
      expect(screen.getByRole('heading')).toHaveClass('text-base', 'font-semibold')
      rerender(
        <DaySection entry={makeDayEntry({ pageId: null })} mode={mode} compact onAddBlock={noop} />,
      )
      expect(screen.getByRole('heading')).toHaveClass('text-sm', 'text-muted-foreground')
    },
  )

  it('non-daily mode renders heading as clickable button', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    expect(
      screen.getByRole('button', { name: /Go to daily view for Sun, Jun 15, 2025/ }),
    ).toBeInTheDocument()
  })

  // 6. Clicking heading navigates to daily view for that date
  it('clicking heading navigates to daily view', async () => {
    const user = userEvent.setup()
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })
    const navigateSpy = vi.fn()
    useJournalStore.setState({ navigateToDate: navigateSpy })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    const headingBtn = screen.getByRole('button', {
      name: /Go to daily view for Sun, Jun 15, 2025/,
    })
    await user.click(headingBtn)

    expect(navigateSpy).toHaveBeenCalledWith(entry.date, 'daily')
  })

  // 7. Renders BlockTree inside PageBlockStoreProvider when pageId exists
  it('renders BlockTree when pageId exists', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    const provider = screen.getByTestId('page-block-store-provider')
    expect(provider).toHaveAttribute('data-page-id', 'PAGE_1')

    const tree = within(provider).getByTestId('block-tree')
    expect(tree).toHaveAttribute('data-parent-id', 'PAGE_1')
  })

  // A tree kept across the move holds an editor whose text its rows' unmount
  // already saved, and writes that text a second time.
  it.each(['daily', 'weekly'] as const)(
    'gives the page a sync moves the day to a new tree in the %s view',
    (mode) => {
      const section = (pageId: string) => (
        <DaySection entry={makeDayEntry({ pageId })} mode={mode} onAddBlock={noop} />
      )
      const { rerender } = render(section('PAGE_1'))
      const left = screen.getByTestId('block-tree')

      rerender(section('PAGE_2'))

      expect(screen.getByTestId('block-tree')).toHaveAttribute('data-parent-id', 'PAGE_2')
      expect(left).not.toBeInTheDocument()
    },
  )

  // 7b. BlockTree gets autoCreateFirstBlock=true in daily mode
  it('BlockTree gets autoCreateFirstBlock=true in daily mode', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    const tree = screen.getByTestId('block-tree')
    expect(tree).toHaveAttribute('data-auto-create', 'true')
  })

  // 7c. BlockTree gets autoCreateFirstBlock=false in non-daily mode
  it('BlockTree gets autoCreateFirstBlock=false in non-daily mode', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1' })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    const tree = screen.getByTestId('block-tree')
    expect(tree).toHaveAttribute('data-auto-create', 'false')
  })

  // With the setting on Page, only the daily view's day opens in page mode.
  describe('page mode', () => {
    beforeEach(() => writePreference(PREFERENCES.editMode, 'page'))
    afterEach(() => removePreference(PREFERENCES.editMode))

    it('opens the daily view’s day in page mode, with no Add block button', () => {
      render(
        <DaySection entry={makeDayEntry({ pageId: 'PAGE_1' })} mode="daily" onAddBlock={noop} />,
      )

      expect(screen.getByTestId('page-mode')).toHaveAttribute('data-page-id', 'PAGE_1')
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
      expect(screen.queryByTestId('add-block-button')).not.toBeInTheDocument()
    })

    it.each(['weekly', 'stream'] as const)('keeps a %s day in block mode', (mode) => {
      render(
        <DaySection entry={makeDayEntry({ pageId: 'PAGE_1' })} mode={mode} onAddBlock={noop} />,
      )

      expect(screen.getByTestId('block-tree')).toHaveAttribute('data-parent-id', 'PAGE_1')
      expect(screen.queryByTestId('page-mode')).not.toBeInTheDocument()
      expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    })
  })

  // 8. Shows full EmptyState when no pageId and not compact
  it('shows full EmptyState when no pageId and not compact', () => {
    const entry = makeDayEntry({ pageId: null, displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    expect(screen.getByTestId('empty-state')).toBeInTheDocument()
    expect(screen.getByText(/Nothing written on Sun, Jun 15, 2025/)).toBeInTheDocument()
    expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
  })

  // 8b. Full EmptyState renders muted hint about slash commands
  it('renders muted hint about slash commands in full empty state', () => {
    const entry = makeDayEntry({ pageId: null, displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    const hint = screen.getByText('Type / for commands')
    expect(hint).toBeInTheDocument()
    expect(hint.className).toContain('text-xs')
    expect(hint.className).toContain('text-muted-foreground')
  })

  // 9. An empty day in a multi-day view is one row: the heading plus "+"
  it('renders an empty compact day as its heading row with an add-block button', () => {
    const entry = makeDayEntry({ pageId: null, displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="weekly" compact onAddBlock={noop} />)

    expect(screen.queryByTestId('empty-state')).not.toBeInTheDocument()
    // The empty-day sentence stays for screen readers only.
    expect(screen.getByText(/Nothing written on Sun, Jun 15, 2025/)).toHaveClass('sr-only')
    const addBtn = screen.getByRole('button', { name: 'Add block' })
    expect(addBtn.parentElement).toBe(screen.getByRole('heading').parentElement?.parentElement)
  })

  // 10. Calls onAddBlock when empty-state CTA clicked
  it('calls onAddBlock when empty-state CTA clicked', async () => {
    const user = userEvent.setup()
    const onAddBlock = vi.fn()
    const entry = makeDayEntry({ pageId: null, dateStr: '2025-06-15' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={onAddBlock} />)

    const addBtn = screen.getByRole('button', { name: /Add your first block/ })
    await user.click(addBtn)

    expect(onAddBlock).toHaveBeenCalledWith('2025-06-15')
    // What is typed next is the day's, so the button leaves the focus where it was.
    expect(addBtn).not.toHaveFocus()
  })

  // 11. Calls onAddBlock when compact add button clicked
  it('calls onAddBlock when compact add button clicked', async () => {
    const user = userEvent.setup()
    const onAddBlock = vi.fn()
    const entry = makeDayEntry({ pageId: null, dateStr: '2025-06-15' })

    render(<DaySection entry={entry} mode="weekly" compact onAddBlock={onAddBlock} />)

    await user.click(screen.getByRole('button', { name: 'Add block' }))

    expect(onAddBlock).toHaveBeenCalledWith('2025-06-15')
  })

  // 12. Shows AddBlockButton when pageId exists
  it('shows AddBlockButton when pageId exists', async () => {
    const user = userEvent.setup()
    const onAddBlock = vi.fn()
    const entry = makeDayEntry({ pageId: 'PAGE_1', dateStr: '2025-06-15' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={onAddBlock} />)

    const addBtn = screen.getByTestId('add-block-button')
    await user.click(addBtn)

    expect(onAddBlock).toHaveBeenCalledWith('2025-06-15')
  })

  // 13. Renders DuePanel, ReferencingSections, LinkedReferences, OutgoingLinks, DonePanel in daily mode
  it('renders DuePanel, ReferencingSections, LinkedReferences, OutgoingLinks, DonePanel in daily mode', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1', dateStr: '2025-06-15' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    expect(screen.getByTestId('due-panel')).toHaveAttribute('data-date', '2025-06-15')
    expect(screen.getByTestId('referencing-sections')).toHaveAttribute('data-page-id', 'PAGE_1')
    expect(screen.getByTestId('linked-references')).toHaveAttribute('data-page-id', 'PAGE_1')
    expect(screen.getByTestId('outgoing-links')).toHaveAttribute('data-page-id', 'PAGE_1')
    expect(screen.getByTestId('done-panel')).toHaveAttribute('data-date', '2025-06-15')
  })

  it('shows find the notes, not what the app lists under them', () => {
    const { container } = render(
      <DaySection
        entry={makeDayEntry({ pageId: 'PAGE_1' })}
        mode="daily"
        onAddBlock={noop}
        otherTasks={<p>from elsewhere</p>}
      />,
    )
    const found = collectTextNodes(container)
      .map((node) => node.nodeValue)
      .join(' ')
    expect(found).toContain('zoom into BLOCK_Z')
    expect(found).not.toMatch(/DuePanel|LinkedReferences|from elsewhere/)
  })

  // A block's reference count zooms it, where its references list.
  it("retargets the daily view's linked references onto the zoomed block", async () => {
    const user = userEvent.setup()
    render(<DaySection entry={makeDayEntry({ pageId: 'PAGE_1' })} mode="daily" onAddBlock={noop} />)

    await user.click(screen.getByRole('button', { name: 'zoom into BLOCK_Z' }))

    expect(screen.getByTestId('linked-references')).toHaveAttribute('data-page-id', 'BLOCK_Z')
  })

  // The add control belongs to the block tree it adds to, not to the agenda
  // panels stacked under the day.
  it('places "Add block" between the block tree and the Due, References and Done panels in daily mode', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1', dateStr: '2025-06-15' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    const addBlock = screen.getByTestId('add-block-button')
    const follows = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByTestId('block-tree'), addBlock)).toBe(true)
    expect(follows(addBlock, screen.getByTestId('due-panel'))).toBe(true)
    expect(follows(addBlock, screen.getByTestId('linked-references'))).toBe(true)
    expect(follows(addBlock, screen.getByTestId('done-panel'))).toBe(true)
  })

  it('places the empty state before the Due and Done panels when the day has no page', () => {
    const entry = makeDayEntry({ pageId: null })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    const emptyState = screen.getByTestId('empty-state')
    expect(
      emptyState.compareDocumentPosition(screen.getByTestId('due-panel')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      emptyState.compareDocumentPosition(screen.getByTestId('done-panel')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('puts Completed right under Tasks, before the references (#7590)', () => {
    render(<DaySection entry={makeDayEntry({ pageId: 'PAGE_1' })} mode="daily" onAddBlock={noop} />)
    const panels = ['due-panel', 'done-panel', 'linked-references', 'outgoing-links'].map((id) =>
      screen.getByTestId(id),
    )
    const inOrder = panels.toSorted((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )
    expect(inOrder.map((p) => p.dataset['testid'])).toEqual(panels.map((p) => p.dataset['testid']))
  })

  it('stacks the daily panels with a consistent gap that skips panels that render nothing', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1', dateStr: '2025-06-15' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    const panels = ['due-panel', 'done-panel', 'linked-references'].map((id) =>
      screen.getByTestId(id),
    )
    // Under the notes the wrappers between the stack and a panel are `contents`.
    const stack = panels[0]?.closest('.flex-col.gap-4') as HTMLElement
    expect(stack).toHaveClass('mt-6', 'flex')
    for (const panel of panels) {
      expect(stack).toContainElement(panel)
      expect(panel.parentElement).toHaveClass('not-has-[>section]:hidden')
    }
  })

  // 14. Does NOT render DuePanel/DonePanel in weekly mode
  it('does NOT render DuePanel/DonePanel in weekly mode', () => {
    const entry = makeDayEntry({ pageId: 'PAGE_1' })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    expect(screen.queryByTestId('due-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('done-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('linked-references')).not.toBeInTheDocument()
  })

  // 15. A day counts the agenda's other dates
  it('counts no due or scheduled tasks in the week, which lists them (#7591)', () => {
    const entry = makeDayEntry({ dateStr: '2025-06-15' })
    render(
      <DaySection
        entry={entry}
        mode="weekly"
        agendaCountsBySource={{
          '2025-06-15': {
            'column:due_date': 3,
            'column:scheduled_date': 2,
            'property:deadline': 4,
          },
        }}
        onAddBlock={noop}
      />,
    )
    expect(screen.queryByLabelText('3 Due items, click to view')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('2 Scheduled items, click to view')).not.toBeInTheDocument()
    const property = screen.getByLabelText('4 Deadline items, click to view')
    expect(property).toHaveClass('bg-date-property', 'text-date-property-foreground')
    expect(property).toHaveTextContent('4 Deadline')
  })

  it('names what it counts in the app’s language, a user’s property by its key', async () => {
    await loadLocale('de')
    await i18n.changeLanguage('de')
    try {
      render(
        <DaySection
          entry={makeDayEntry({ dateStr: '2025-06-15' })}
          mode="weekly"
          agendaCountsBySource={{
            '2025-06-15': {
              'property:meeting_date': 2,
              'property:deadline': 1,
              'tag:01KKEC9AJHMOCK000000000001': 3,
            },
          }}
          onAddBlock={noop}
        />,
      )
      expect(
        screen
          .getAllByRole('button', { name: /zum Anzeigen klicken/ })
          .map((badge) => badge.textContent),
      ).toEqual(['2 Besprechungsdatum', '1 Deadline', '3 Datumstag'])
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('puts the tasks from other pages under the notes, with a caption between them only where it has both (#7591)', () => {
    const tasks = <div data-testid="other-tasks" />
    const { rerender } = render(
      <DaySection
        entry={makeDayEntry({ pageId: 'PAGE_1' })}
        mode="weekly"
        compact
        otherTasks={tasks}
        onAddBlock={noop}
      />,
    )
    const caption = screen.getByText(t('journal.fromOtherPages'))
    const follows = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByTestId('add-block-button'), caption)).toBe(true)
    expect(follows(caption, screen.getByTestId('other-tasks'))).toBe(true)

    rerender(
      <DaySection
        entry={makeDayEntry({ pageId: null })}
        mode="weekly"
        compact
        otherTasks={tasks}
        onAddBlock={noop}
      />,
    )
    expect(screen.getByTestId('other-tasks')).toBeInTheDocument()
    expect(screen.queryByText(t('journal.fromOtherPages'))).not.toBeInTheDocument()
  })

  // `journal.agendaCountBadge` interpolated {{count}} with no
  // _one/_other plural forms, so a count of 1 showed "1 Deadline items, click to
  // view".
  it('uses singular wording in the agenda count badge accessible name for 1 item', () => {
    const entry = makeDayEntry({ dateStr: '2025-06-15', displayDate: 'Sun, Jun 15, 2025' })
    const agendaCountsBySource = { '2025-06-15': { 'property:deadline': 1 } }

    render(
      <DaySection
        entry={entry}
        mode="weekly"
        agendaCountsBySource={agendaCountsBySource}
        onAddBlock={noop}
      />,
    )

    expect(screen.getByLabelText('1 Deadline item, click to view')).toBeInTheDocument()
  })

  // 16. Backlink count badge shown in weekly/monthly mode
  it('renders backlink count badge in weekly mode', () => {
    const entry = makeDayEntry({
      pageId: 'PAGE_1',
      dateStr: '2025-06-15',
      displayDate: 'Sun, Jun 15, 2025',
    })
    const backlinkCounts = { PAGE_1: 5 }

    render(
      <DaySection entry={entry} mode="weekly" backlinkCounts={backlinkCounts} onAddBlock={noop} />,
    )

    const refBadge = screen.getByLabelText('5 references, click to view')
    expect(refBadge).toBeInTheDocument()
    expect(refBadge).toHaveTextContent(/5/)
    expect(refBadge).toHaveTextContent(/refs/)
  })

  // `journal.backlinkCountBadge` interpolated {{count}} with no
  // _one/_other plural forms, so a count of 1 showed "1 references, click to
  // view".
  it('uses singular wording in the backlink count badge accessible name for 1 reference', () => {
    const entry = makeDayEntry({
      pageId: 'PAGE_1',
      dateStr: '2025-06-15',
      displayDate: 'Sun, Jun 15, 2025',
    })
    const backlinkCounts = { PAGE_1: 1 }

    render(
      <DaySection entry={entry} mode="weekly" backlinkCounts={backlinkCounts} onAddBlock={noop} />,
    )

    expect(screen.getByLabelText('1 reference, click to view')).toBeInTheDocument()
  })

  // 17. Count badge click calls goToDateAndPanel
  it('count badge click calls goToDateAndPanel', async () => {
    const user = userEvent.setup()
    const goToDateAndPanelSpy = vi.fn()
    useJournalStore.setState({ goToDateAndPanel: goToDateAndPanelSpy })

    const entry = makeDayEntry({
      dateStr: '2025-06-15',
      displayDate: 'Sun, Jun 15, 2025',
    })
    const agendaCountsBySource = {
      '2025-06-15': { 'property:deadline': 3 },
    }

    render(
      <DaySection
        entry={entry}
        mode="weekly"
        agendaCountsBySource={agendaCountsBySource}
        onAddBlock={noop}
      />,
    )

    const badge = screen.getByLabelText('3 Deadline items, click to view')
    await user.click(badge)

    expect(goToDateAndPanelSpy).toHaveBeenCalledWith(entry.date, 'due')
  })

  // 19b. Backlink badge click calls goToDateAndPanel('references')
  it('backlink badge click calls goToDateAndPanel', async () => {
    const user = userEvent.setup()
    const goToDateAndPanelSpy = vi.fn()
    useJournalStore.setState({ goToDateAndPanel: goToDateAndPanelSpy })

    const entry = makeDayEntry({
      pageId: 'PAGE_1',
      dateStr: '2025-06-15',
      displayDate: 'Sun, Jun 15, 2025',
    })
    const backlinkCounts = { PAGE_1: 5 }

    render(
      <DaySection entry={entry} mode="weekly" backlinkCounts={backlinkCounts} onAddBlock={noop} />,
    )

    const badge = screen.getByLabelText('5 references, click to view')
    await user.click(badge)

    expect(goToDateAndPanelSpy).toHaveBeenCalledWith(entry.date, 'references')
  })

  // 18. Count badge caps at 99+
  it('count badge caps at 99+', () => {
    const entry = makeDayEntry({ dateStr: '2025-06-15', displayDate: 'Sun, Jun 15, 2025' })
    const agendaCountsBySource = {
      '2025-06-15': { 'property:deadline': 150 },
    }

    render(
      <DaySection
        entry={entry}
        mode="weekly"
        agendaCountsBySource={agendaCountsBySource}
        onAddBlock={noop}
      />,
    )

    expect(screen.getByText(/99\+/)).toBeInTheDocument()
  })

  // 20b. Backlink count badge caps at 99+
  it('backlink count badge caps at 99+', () => {
    const entry = makeDayEntry({
      pageId: 'PAGE_1',
      dateStr: '2025-06-15',
      displayDate: 'Sun, Jun 15, 2025',
    })
    const backlinkCounts = { PAGE_1: 200 }

    render(
      <DaySection entry={entry} mode="weekly" backlinkCounts={backlinkCounts} onAddBlock={noop} />,
    )

    expect(screen.getByText(/99\+/)).toBeInTheDocument()
  })

  // 19. section has correct aria-label
  it('section has correct aria-label', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    expect(
      screen.getByRole('region', { name: 'Journal for Sun, Jun 15, 2025' }),
    ).toBeInTheDocument()
  })

  // 20. Does not render count badges in daily mode
  it('does not render count badges in daily mode', () => {
    const entry = makeDayEntry({ dateStr: '2025-06-15' })
    const agendaCountsBySource = {
      '2025-06-15': { 'column:due_date': 3 },
    }

    render(
      <DaySection
        entry={entry}
        mode="daily"
        agendaCountsBySource={agendaCountsBySource}
        onAddBlock={noop}
      />,
    )

    expect(screen.queryByLabelText(/items, click to view/)).not.toBeInTheDocument()
  })

  // 21. Does not render count badges in agenda mode
  it('does not render count badges in agenda mode', () => {
    const entry = makeDayEntry({ dateStr: '2025-06-15' })
    const agendaCountsBySource = {
      '2025-06-15': { 'column:due_date': 3 },
    }

    render(
      <DaySection
        entry={entry}
        mode="agenda"
        agendaCountsBySource={agendaCountsBySource}
        onAddBlock={noop}
      />,
    )

    expect(screen.queryByLabelText(/items, click to view/)).not.toBeInTheDocument()
  })

  // 24. heading row uses flex-wrap so badges + page actions
  // don't run off the right edge on narrow phones.
  it('heading row uses flex-wrap to prevent overflow on phones', () => {
    const entry = makeDayEntry({ displayDate: 'Sun, Jun 15, 2025' })

    render(<DaySection entry={entry} mode="weekly" onAddBlock={noop} />)

    const heading = screen.getByText('Sun, Jun 15, 2025')
    const row = heading.closest('div.flex')
    expect(row).not.toBeNull()
    expect(row?.className).toContain('flex-wrap')
  })

  // A11y: no violations (with content)
  it('a11y: no violations with content', async () => {
    const entry = makeDayEntry({
      pageId: 'PAGE_1',
      dateStr: '2025-06-15',
      displayDate: 'Sun, Jun 15, 2025',
    })

    const { container } = render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // A11y: no violations (empty state)
  it('a11y: no violations in empty state', async () => {
    const entry = makeDayEntry({
      pageId: null,
      displayDate: 'Sun, Jun 15, 2025',
    })

    const { container } = render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('a11y: no violations in an empty compact day', async () => {
    const entry = makeDayEntry({ pageId: null, displayDate: 'Sun, Jun 15, 2025' })

    const { container } = render(
      <DaySection entry={entry} mode="weekly" compact onAddBlock={noop} />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ── The day's bookmark and delete ───────────
  describe('the bookmark and the delete', () => {
    // The shared `Button` mock at the top of this file flattens
    // `IconButton` to a bare `<button>` (it passes through children +
    // props). The Tooltip wrapper inside IconButton renders unchanged
    // — we query by aria-label, not tooltip text.

    /** Opens the ⋮ of a day in the week or the stream. */
    async function openDayMenu(user: ReturnType<typeof userEvent.setup>, displayDate: string) {
      await user.click(
        screen.getByRole('button', { name: t('journal.dayActions', { date: displayDate }) }),
      )
    }

    it.each(['weekly', 'stream'] as const)(
      'a saved day in the %s view has one ⋮ with both, and nothing else on its heading',
      async (mode) => {
        const user = userEvent.setup()
        const entry = makeDayEntry({ pageId: 'PAGE_1', displayDate: 'Sun, Jun 15, 2025' })
        render(<DaySection entry={entry} mode={mode} onAddBlock={noop} />)

        const row = screen.getByRole('heading').parentElement?.parentElement
        if (!row) throw new Error('no heading row')
        expect(
          within(row)
            .getAllByRole('button')
            .map((b) => b.getAttribute('aria-label')),
        ).toEqual([
          t('journal.goToDailyView', { date: entry.displayDate }),
          t('journal.dayActions', { date: entry.displayDate }),
        ])

        await openDayMenu(user, entry.displayDate)
        expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
          t('journal.dayBookmark'),
          t('journal.dayMoveToTrash'),
        ])
      },
    )

    // The daily title row carries the bookmark; the delete is in its menu.
    it('puts the daily-mode bookmark on the title row and the delete in its Page actions menu', async () => {
      const user = userEvent.setup()
      const entry = makeDayEntry({
        pageId: 'PAGE_1',
        dateStr: '2025-06-15',
        displayDate: 'Sun, Jun 15, 2025',
      })

      render(
        <DaySection
          entry={entry}
          mode="daily"
          hideHeading
          onAddBlock={noop}
          onNavigateToPage={() => {}}
        />,
      )

      expect(screen.getByRole('button', { name: /bookmark this page/i })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /delete page/i })).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: t('pageHeader.pageActions') }))
      await user.click(await screen.findByRole('menuitem', { name: t('pageHeader.deletePage') }))

      expect(await screen.findByText('Move “Sun, Jun 15, 2025” to the Trash?')).toBeInTheDocument()
    })

    it('has no ⋮ on a day with no page', () => {
      const entry = makeDayEntry({ pageId: null, displayDate: 'Sun, Jun 15, 2025' })

      render(
        <DaySection entry={entry} mode="weekly" onAddBlock={noop} onNavigateToPage={() => {}} />,
      )

      expect(
        screen.queryByRole('button', {
          name: t('journal.dayActions', { date: entry.displayDate }),
        }),
      ).not.toBeInTheDocument()
    })

    it('Move to Trash opens the confirm dialog naming the day', async () => {
      const user = userEvent.setup()
      const entry = makeDayEntry({ pageId: 'PAGE_1', displayDate: 'Sun, Jun 15, 2025' })

      render(
        <DaySection entry={entry} mode="weekly" onAddBlock={noop} onNavigateToPage={() => {}} />,
      )

      await openDayMenu(user, entry.displayDate)
      await user.click(await screen.findByRole('menuitem', { name: t('journal.dayMoveToTrash') }))

      expect(await screen.findByText('Move “Sun, Jun 15, 2025” to the Trash?')).toBeInTheDocument()
    })

    it('keeps the ISO journal title in a cold cache while showing friendly delete copy', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(
        mockInvokeCommands({
          delete_block: () => ({
            op_refs: [],
            block_id: 'PAGE_1',
            deleted_at: 1767225600000,
            descendants_affected: 0,
            affected_page_ids: [],
          }),
        }),
      )
      const entry = makeDayEntry({
        pageId: 'PAGE_1',
        dateStr: '2025-06-15',
        displayDate: 'Sun, Jun 15, 2025',
      })
      render(
        <DaySection entry={entry} mode="weekly" onAddBlock={noop} onNavigateToPage={() => {}} />,
      )

      await openDayMenu(user, entry.displayDate)
      await user.click(await screen.findByRole('menuitem', { name: t('journal.dayMoveToTrash') }))
      expect(await screen.findByText('Move “Sun, Jun 15, 2025” to the Trash?')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Move to Trash' }))

      await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalled())
      expect(useResolveStore.getState().cache.get(keyFor('SPACE_A', 'PAGE_1'))).toEqual({
        title: '2025-06-15',
        deleted: true,
        resolved: true,
      })

      expect(mockedToastSuccess).toHaveBeenCalledWith(
        'Deleted “Sun, Jun 15, 2025”',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
      )
    })
  })

  // ── Lazy-mount (perf-review Tier 2 item 7) ─────────────────────────
  describe('lazyMount', () => {
    /**
     * Per-test IntersectionObserver mock. The shared test-setup.ts ships a
     * no-op stub that never reports intersection — fine for components that
     * tolerate "never intersects" but not for asserting the swap-in. We
     * install a controllable mock and uninstall in `afterEach`.
     */
    type IOCallback = (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void

    class MockIntersectionObserver {
      callback: IOCallback
      rootMargin: string
      observed = new Set<Element>()
      static instances: MockIntersectionObserver[] = []

      constructor(callback: IOCallback, options?: IntersectionObserverInit) {
        this.callback = callback
        this.rootMargin = options?.rootMargin ?? '0px'
        MockIntersectionObserver.instances.push(this)
      }

      observe(el: Element): void {
        this.observed.add(el)
      }
      unobserve(el: Element): void {
        this.observed.delete(el)
      }
      disconnect(): void {
        this.observed.clear()
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }

      /** Trigger an `isIntersecting: true` callback for all observed elements. */
      enterAll(): void {
        const entries = Array.from(this.observed).map(
          (target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry,
        )
        this.callback(entries, this as unknown as IntersectionObserver)
      }
    }

    beforeEach(() => {
      MockIntersectionObserver.instances = []
      vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    // Default behaviour (lazyMount=false, today's default) — BlockTree mounts
    // immediately, no placeholder. This is the path used by DailyView.
    it('mounts BlockTree eagerly when lazyMount is not set (default)', () => {
      const entry = makeDayEntry({ pageId: 'PAGE_1' })

      render(<DaySection entry={entry} mode="daily" onAddBlock={noop} />)

      expect(screen.getByTestId('block-tree')).toBeInTheDocument()
      expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
    })

    // Lazy path before viewport entry: a placeholder renders in place of
    // BlockTree until IntersectionObserver fires.
    it('renders placeholder until IntersectionObserver reports entry', () => {
      const entry = makeDayEntry({
        pageId: 'PAGE_1',
        dateStr: '2025-06-15',
        displayDate: 'Sun, Jun 15, 2025',
      })

      render(<DaySection entry={entry} mode="weekly" lazyMount onAddBlock={noop} />)

      // Placeholder is there, BlockTree is NOT.
      const placeholder = screen.getByTestId('day-section-lazy-placeholder')
      expect(placeholder).toBeInTheDocument()
      expect(placeholder).toHaveAttribute('data-date', '2025-06-15')
      expect(placeholder).toHaveAttribute('aria-hidden', 'true')
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()

      // The observer was wired up and is observing the placeholder element.
      expect(MockIntersectionObserver.instances).toHaveLength(1)
      const obs = MockIntersectionObserver.instances[0]
      expect(obs).toBeDefined()
      expect(obs?.observed.size).toBe(1)
    })

    // After the observer fires `isIntersecting: true`, the placeholder is
    // swapped for the full BlockTree. Once mounted, it stays mounted (the
    // observer disconnects in the same callback).
    it('swaps placeholder for BlockTree after observer fires', async () => {
      const entry = makeDayEntry({
        pageId: 'PAGE_1',
        dateStr: '2025-06-15',
        displayDate: 'Sun, Jun 15, 2025',
      })

      render(<DaySection entry={entry} mode="weekly" lazyMount onAddBlock={noop} />)

      // Sanity: placeholder rendered first.
      expect(screen.getByTestId('day-section-lazy-placeholder')).toBeInTheDocument()

      const obs = MockIntersectionObserver.instances[0]
      expect(obs).toBeDefined()

      act(() => {
        obs?.enterAll()
      })

      // Placeholder swapped for the real tree.
      await waitFor(() => {
        expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
        expect(screen.getByTestId('block-tree')).toBeInTheDocument()
      })
    })

    // Reduced-motion path: lazyMount=true but the user prefers reduced
    // motion → eagerly mount (avoid the visible placeholder→tree swap on
    // scroll).
    it('eagerly mounts under prefers-reduced-motion even when lazyMount=true', () => {
      const originalMatchMedia = window.matchMedia
      try {
        ;(window as any).matchMedia = (query: string) => ({
          matches: query === '(prefers-reduced-motion: reduce)',
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        })

        const entry = makeDayEntry({ pageId: 'PAGE_1' })

        render(<DaySection entry={entry} mode="weekly" lazyMount onAddBlock={noop} />)

        expect(screen.getByTestId('block-tree')).toBeInTheDocument()
        expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
      } finally {
        ;(window as any).matchMedia = originalMatchMedia
      }
    })

    // Edge case: lazyMount with no pageId → no BlockTree to mount at all,
    // and we should not render a phantom placeholder. The empty-state path
    // handles the "no content" UX.
    it('does not render placeholder when pageId is null', () => {
      const entry = makeDayEntry({ pageId: null, displayDate: 'Sun, Jun 15, 2025' })

      render(<DaySection entry={entry} mode="weekly" compact lazyMount onAddBlock={noop} />)

      expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
      expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
      // The empty-day row still offers its add-block button.
      expect(screen.getByRole('button', { name: 'Add block' })).toBeInTheDocument()
    })

    // An empty day's "Add block" creates only the page; the day must then
    // mount its tree without waiting on an observer that armed before the
    // placeholder existed, and let that tree seed the first block.
    it('mounts a seeding BlockTree once the page an empty-day "Add block" created arrives', async () => {
      const user = userEvent.setup()
      const onAddBlock = vi.fn()
      const entry = makeDayEntry({ pageId: null, dateStr: '2025-06-15' })

      const { rerender } = render(
        <DaySection entry={entry} mode="weekly" compact lazyMount onAddBlock={onAddBlock} />,
      )
      await user.click(screen.getByRole('button', { name: 'Add block' }))
      expect(onAddBlock).toHaveBeenCalledWith('2025-06-15')

      rerender(
        <DaySection
          entry={{ ...entry, pageId: 'PAGE_1' }}
          mode="weekly"
          compact
          lazyMount
          onAddBlock={onAddBlock}
        />,
      )

      expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
      expect(screen.getByTestId('block-tree')).toHaveAttribute('data-auto-create', 'true')
    })

    // The no-`IntersectionObserver` fallback is a `useState`
    // initializer, not an effect write. Reddens if the initializer stops
    // opening the gate: with no observer nothing else can ever flip it, so
    // the day stays on the placeholder and BlockTree never mounts.
    it('mounts eagerly in a runtime without IntersectionObserver', () => {
      vi.stubGlobal('IntersectionObserver', undefined)
      const entry = makeDayEntry({ pageId: 'PAGE_1' })

      render(<DaySection entry={entry} mode="weekly" lazyMount onAddBlock={noop} />)

      expect(screen.getByTestId('block-tree')).toBeInTheDocument()
      expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
    })

    // ── mounted/onVisible: externally-controlled path (StreamView) ─
    describe('mounted/onVisible (externally-controlled path, #2670)', () => {
      /** A controllable stand-in for the caller's mount-window plumbing. */
      function makeMountWindow(initialMounted: boolean): {
        mounted: boolean
        markVisible: (key: string) => void
      } {
        return { mounted: initialMounted, markVisible: vi.fn() }
      }

      it('renders the placeholder and reports markVisible on intersection when not yet in the window', () => {
        const entry = makeDayEntry({
          pageId: 'PAGE_1',
          dateStr: '2025-06-15',
          displayDate: 'Sun, Jun 15, 2025',
        })
        const mw = makeMountWindow(false)

        render(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted={mw.mounted}
            onVisible={mw.markVisible}
            onAddBlock={noop}
          />,
        )

        expect(screen.getByTestId('day-section-lazy-placeholder')).toBeInTheDocument()
        expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
        expect(mw.markVisible).not.toHaveBeenCalled()

        const obs = MockIntersectionObserver.instances[0]
        expect(obs).toBeDefined()
        act(() => {
          obs?.enterAll()
        })

        expect(mw.markVisible).toHaveBeenCalledWith('2025-06-15')
      })

      it('renders BlockTree (no placeholder, no observer) when the window already reports the day as mounted', () => {
        const entry = makeDayEntry({ pageId: 'PAGE_1' })
        const mw = makeMountWindow(true)

        render(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted={mw.mounted}
            onVisible={mw.markVisible}
            onAddBlock={noop}
          />,
        )

        expect(screen.getByTestId('block-tree')).toBeInTheDocument()
        expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
        // Already mounted — nothing to observe for entry.
        expect(MockIntersectionObserver.instances).toHaveLength(0)
      })

      it('unmounts back to the placeholder and re-arms the observer when the window evicts the day', () => {
        const entry = makeDayEntry({
          pageId: 'PAGE_1',
          dateStr: '2025-06-15',
          displayDate: 'Sun, Jun 15, 2025',
        })
        // `DaySection` is `React.memo`'d, so a prop VALUE change is what
        // drives the re-render in production too — the caller re-evaluates
        // `mounted` per day while `markVisible` stays identity-stable.
        const markVisible = vi.fn()

        const { rerender } = render(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted
            onVisible={markVisible}
            onAddBlock={noop}
          />,
        )
        expect(screen.getByTestId('block-tree')).toBeInTheDocument()

        // The caller's LRU evicts this day (e.g. STREAM_MOUNT_WINDOW other
        // days were visited since) — `mounted` flips to false.
        rerender(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted={false}
            onVisible={markVisible}
            onAddBlock={noop}
          />,
        )

        expect(screen.queryByTestId('block-tree')).not.toBeInTheDocument()
        const placeholder = screen.getByTestId('day-section-lazy-placeholder')
        expect(placeholder).toHaveAttribute('data-date', '2025-06-15')

        // A fresh observer is watching for re-entry (no longer disconnected).
        const obs = MockIntersectionObserver.instances.at(-1)
        expect(obs).toBeDefined()
        expect(obs?.observed.size).toBe(1)

        // Scrolling back up re-enters → reports markVisible again (unlike the
        // self-managed path, this is NOT one-shot-forever).
        act(() => {
          obs?.enterAll()
        })
        expect(markVisible).toHaveBeenLastCalledWith('2025-06-15')
      })

      it('observes a day whose page arrives after it rendered (restored from the Trash)', () => {
        const markVisible = vi.fn()
        const day = { dateStr: '2025-06-15', displayDate: 'Sun, Jun 15, 2025' }
        const props = { mode: 'stream', lazyMount: true, mounted: false } as const
        const { rerender } = render(
          <DaySection
            {...props}
            entry={makeDayEntry({ ...day, pageId: null })}
            onVisible={markVisible}
            onAddBlock={noop}
          />,
        )

        rerender(
          <DaySection
            {...props}
            entry={makeDayEntry({ ...day, pageId: 'PAGE_1' })}
            onVisible={markVisible}
            onAddBlock={noop}
          />,
        )
        expect(screen.getByTestId('day-section-lazy-placeholder')).toBeInTheDocument()
        act(() => {
          for (const obs of MockIntersectionObserver.instances) obs.enterAll()
        })

        expect(markVisible).toHaveBeenCalledWith('2025-06-15')
      })

      it('does not call markVisible before the day intersects', () => {
        const entry = makeDayEntry({ pageId: 'PAGE_1', dateStr: '2025-06-15' })
        const mw = makeMountWindow(false)

        render(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted={mw.mounted}
            onVisible={mw.markVisible}
            onAddBlock={noop}
          />,
        )

        expect(mw.markVisible).not.toHaveBeenCalled()
      })

      // The observer is registered once per `hasEntered` phase, so the
      // callback it closes over must dispatch to the LATEST committed
      // `onVisible`, not the one that happened to be current at mount. A
      // mount-frozen callback would report entry to the caller's previous
      // `markVisible` (in production: a stale `useDayMountWindow` closure),
      // marking recency on a dead LRU and never mounting the day.
      it('reports intersection to the LATEST onVisible after a re-render, without re-observing', () => {
        const entry = makeDayEntry({
          pageId: 'PAGE_1',
          dateStr: '2025-06-15',
          displayDate: 'Sun, Jun 15, 2025',
        })
        const markVisibleAtMount = vi.fn()
        const markVisibleAfterRerender = vi.fn()

        const { rerender } = render(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted={false}
            onVisible={markVisibleAtMount}
            onAddBlock={noop}
          />,
        )
        expect(MockIntersectionObserver.instances).toHaveLength(1)

        // Same day, same (unmounted) window state — only the callback identity
        // changes, exactly as it does when the caller re-mints its closure.
        rerender(
          <DaySection
            entry={entry}
            mode="stream"
            lazyMount
            mounted={false}
            onVisible={markVisibleAfterRerender}
            onAddBlock={noop}
          />,
        )
        // The whole point of the non-reactive view: no teardown/re-subscribe.
        expect(MockIntersectionObserver.instances).toHaveLength(1)

        const obs = MockIntersectionObserver.instances[0]
        expect(obs).toBeDefined()
        act(() => {
          obs?.enterAll()
        })

        expect(markVisibleAtMount).not.toHaveBeenCalled()
        expect(markVisibleAfterRerender).toHaveBeenCalledWith('2025-06-15')
      })

      it('eagerly mounts under prefers-reduced-motion even with a mount window set', () => {
        const originalMatchMedia = window.matchMedia
        try {
          ;(window as any).matchMedia = (query: string) => ({
            matches: query === '(prefers-reduced-motion: reduce)',
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
          })

          const entry = makeDayEntry({ pageId: 'PAGE_1' })
          const mw = makeMountWindow(false)

          render(
            <DaySection
              entry={entry}
              mode="stream"
              lazyMount
              mounted={mw.mounted}
              onVisible={mw.markVisible}
              onAddBlock={noop}
            />,
          )

          expect(screen.getByTestId('block-tree')).toBeInTheDocument()
          expect(screen.queryByTestId('day-section-lazy-placeholder')).not.toBeInTheDocument()
          // Reduced-motion skips lazy mounting entirely — the window is
          // never even consulted.
          expect(mw.markVisible).not.toHaveBeenCalled()
        } finally {
          ;(window as any).matchMedia = originalMatchMedia
        }
      })
    })
  })
})
