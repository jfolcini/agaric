/**
 * Tests for HistoryView component.
 *
 * Validates:
 *  - Renders empty state when no history entries
 *  - Renders history entries with correct badges, timestamps, previews
 *  - Checkbox toggles selection on click
 *  - Shift+click selects range
 *  - Arrow key navigation moves focus
 *  - Space toggles checkbox on focused item
 *  - Enter with selection shows confirmation dialog
 *  - Confirmation dialog "Revert" calls revertOps with correct ops in reverse chronological order
 *  - Non-reversible ops (purge_block) have disabled checkbox
 *  - "Load more" button appears when hasMore=true
 *  - Op type filter updates query
 *  - a11y compliance
 *  - Selection toolbar shows correct count
 *  - "Clear selection" button clears all
 *  - Escape key clears selection
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeHistoryEntry, makePageHeading } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  stubInvoke,
  type TypedInvokeHandlers,
} from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { HistoryView } from '@/components/history/HistoryView'
import { invalidateDomains } from '@/hooks/derived-caches'
import {
  _resetAttachmentInvalidationForTest,
  getAttachmentInvalidationKey,
} from '@/lib/attachment-invalidation'
import type { ResolvedBlock } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { truncateId } from '@/lib/format'
import {
  _resetGraphStructureEventsForTest,
  getGraphStructureKey,
} from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { propertyKeysQueryKey } from '@/lib/property-keys-cache'
import { queryClient } from '@/lib/query-client'
import { useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import type { Tab } from '@/stores/tabs'
import { useTabsStore } from '@/stores/tabs'

// Mock CompactionCard so it doesn't make extra invoke calls in HistoryView tests
vi.mock('@/components/templates/CompactionCard', () => ({
  CompactionCard: () => null,
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

// Mirror the PageBrowser mock so
// jsdom's zero-height scroll container doesn't collapse the virtual
// list to zero rows. Returning every row keeps every existing
// `getByTestId('history-item-N')` / `getAllByRole('row')` assertion
// working without per-test changes.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

/** Matches a row's op-type badge, not the filter menu's option of the same label. */
const BADGE = { selector: '[data-testid="history-type-badge"]' }

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

const mockedInvoke = vi.mocked(invoke)

/**
 * The three commands `HistoryView` fires. Handlers ACCUMULATE within a test,
 * so a later `stubHistory({ revert_ops: … })` refines the set the load
 * installed rather than replacing it — which is what the positional
 * `mockResolvedValueOnce` chains expressed by call order alone.
 */
let historyHandlers: TypedInvokeHandlers = {}

function stubHistory(extra: TypedInvokeHandlers = {}): void {
  historyHandlers = { ...historyHandlers, ...extra }
  // A successful revert reloads like a sync, which refreshes the space list;
  // with a space active the resolve-store preload also scans pages.
  stubInvoke(mockedInvoke, {
    list_spaces: () => useSpaceStore.getState().availableSpaces,
    list_all_pages_in_space: () => [],
    list_all_tags_in_space: () => [],
    batch_resolve: () => [],
    ...historyHandlers,
  })
}

/**
 * A revert run: the reload after it answers `after`, the load before it
 * answers `before`. The order IS the subject here, so it is explicit state
 * rather than a queue position.
 */
function stubRevertRun(
  before: CommandReturns['list_page_history'],
  revert: () => CommandReturns['revert_ops'] | Promise<CommandReturns['revert_ops']>,
  after: CommandReturns['list_page_history'] = before,
): void {
  let reverted = false
  stubHistory({
    list_page_history: () => (reverted ? after : before),
    revert_ops: () => {
      reverted = true
      return revert()
    },
  })
}

/** The same, for the restore-to-op flow. */
function stubRestoreRun(
  before: CommandReturns['list_page_history'],
  restore: () =>
    | CommandReturns['restore_page_to_op']
    | Promise<CommandReturns['restore_page_to_op']>,
  after: CommandReturns['list_page_history'] = before,
): void {
  let restored = false
  stubHistory({
    list_page_history: () => (restored ? after : before),
    restore_page_to_op: () => {
      restored = true
      return restore()
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  historyHandlers = {}
  stubHistory({ list_page_history: () => emptyPage })
  _resetAttachmentInvalidationForTest()
  // The history IPC carries the active space; the no-space arm
  // below clears it.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_1',
    availableSpaces: [{ id: 'SPACE_1', name: 'Space 1', accent_color: null }],
  })
})

describe('HistoryView', () => {
  it('renders empty state when no history entries', async () => {
    stubHistory({ list_page_history: () => emptyPage })

    render(<HistoryView />)

    expect(await screen.findByText(t('history.emptyCurrentSpace'))).toBeInTheDocument()
  })

  it('renders history entries with correct badges, timestamps, previews', async () => {
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'Updated content' }, 1736942400000),
        makeHistoryEntry(2, 'create_block', { content: 'New block' }, 1736848800000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    // Op type badges
    expect(await screen.findByText(t('history.opTypeEdit'), BADGE)).toBeInTheDocument()
    expect(screen.getByText(t('history.opTypeCreate'), BADGE)).toBeInTheDocument()

    // Payload previews
    expect(screen.getByText('Updated content')).toBeInTheDocument()
    expect(screen.getByText('New block')).toBeInTheDocument()
  })

  it('checkbox toggles selection on click', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    const checkbox = await screen.findByRole('checkbox', {
      name: /Select change Edit #1/,
    })
    expect(checkbox).not.toBeChecked()

    await user.click(checkbox)
    expect(checkbox).toBeChecked()

    // Selection toolbar should appear
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    await user.click(checkbox)
    expect(checkbox).not.toBeChecked()
  })

  it('shift+click selects range', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000),
        makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }, 1736938800000),
        makeHistoryEntry(3, 'edit_block', { to_text: 'item 3' }, 1736935200000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    // Wait for items to render
    await screen.findByText('item 1')

    // Click the first item row
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)

    // Shift+click the third item row
    await user.keyboard('{Shift>}')
    await user.click(items[2] as HTMLElement)
    await user.keyboard('{/Shift}')

    // All three should be selected
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes[0]).toBeChecked()
    expect(checkboxes[1]).toBeChecked()
    expect(checkboxes[2]).toBeChecked()

    expect(screen.getByText(t('batch.selectedCount', { count: 3 }))).toBeInTheDocument()
  })

  it('arrow key navigation moves focus', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }),
        makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // First item should be auto-focused on load
    const items = screen.getAllByTestId(/^history-item-/)
    expect(items[0]).toHaveClass('list-cursor')

    // The first ArrowDown shows the cursor there
    await user.keyboard('{ArrowDown}')
    expect(items[0]).toHaveClass('list-cursor')

    // Press ArrowDown to move to second item
    await user.keyboard('{ArrowDown}')
    expect(items[0]).not.toHaveClass('list-cursor')
    expect(items[1]).toHaveClass('list-cursor')

    // Press ArrowUp to go back
    await user.keyboard('{ArrowUp}')
    expect(items[0]).toHaveClass('list-cursor')
    expect(items[1]).not.toHaveClass('list-cursor')
  })

  // The shortcuts listen on `document`, so focus may be anywhere (e.g.
  // #main-content after a sidebar click); the cursor ring is gated on the grid's
  // :focus-visible, so a navigation key brings DOM focus to the grid.
  it('an arrow key pressed with focus outside the list moves DOM focus onto the grid', async () => {
    const user = userEvent.setup()
    stubHistory({
      list_page_history: () => ({
        items: [
          makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }),
          makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })

    render(<HistoryView />)
    await screen.findByText('item 1')
    const grid = screen.getByRole('grid')
    expect(grid).not.toHaveFocus()

    await user.keyboard('{ArrowDown}')

    expect(grid).toHaveFocus()
    expect(screen.getByTestId('history-item-0')).toHaveClass('list-cursor')
  })

  it('space toggles checkbox on focused item', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Navigate to first item
    await user.keyboard('{ArrowDown}')

    // Press space to toggle
    await user.keyboard(' ')

    const checkbox = screen.getByRole('checkbox', { name: /Select change Edit #1/ })
    expect(checkbox).toBeChecked()

    // Press space again to untoggle
    await user.keyboard(' ')
    expect(checkbox).not.toBeChecked()
  })

  it('enter with selection shows confirmation dialog', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select via clicking the row
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)

    // Press Enter
    await user.keyboard('{Enter}')

    expect(screen.getByText(t('history.revertTitle', { count: 1 }))).toBeInTheDocument()
    expect(screen.getByText(t('history.revertDescription', { count: 1 }))).toBeInTheDocument()
  })

  it('confirmation dialog "Revert" calls revertOps with correct ops in reverse chronological order', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'oldest' }, 1736762400000),
        makeHistoryEntry(2, 'edit_block', { to_text: 'middle' }, 1736848800000),
        makeHistoryEntry(3, 'edit_block', { to_text: 'newest' }, 1736935200000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page, () => [], emptyPage)

    render(<HistoryView />)

    await screen.findByText('oldest')

    // Select all via Ctrl+A
    await user.keyboard('{Control>}a{/Control}')

    expect(screen.getByText(t('batch.selectedCount', { count: 3 }))).toBeInTheDocument()

    // Click "Revert selected" button
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))

    // Confirmation dialog appears
    expect(screen.getByText(t('history.revertTitle', { count: 3 }))).toBeInTheDocument()

    // Click Revert in dialog
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('revert_ops', {
        ops: [
          { device_id: 'DEVICE01', seq: 3 }, // newest first
          { device_id: 'DEVICE01', seq: 2 },
          { device_id: 'DEVICE01', seq: 1 }, // oldest last
        ],
      })
    })
  })

  it('non-reversible ops (purge_block) have disabled checkbox', async () => {
    const page = {
      items: [
        makeHistoryEntry(1, 'purge_block', { block_id: 'B1' }),
        makeHistoryEntry(2, 'delete_attachment', { attachment_id: 'A1' }),
        makeHistoryEntry(3, 'edit_block', { to_text: 'editable' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText(t('history.opTypePurge'), BADGE)

    const checkboxes = screen.getAllByRole('checkbox')
    // purge_block checkbox should be disabled
    expect(checkboxes[0]).toBeDisabled()
    // delete_attachment checkbox should be disabled
    expect(checkboxes[1]).toBeDisabled()
    // edit_block checkbox should be enabled
    expect(checkboxes[2]).not.toBeDisabled()
  })

  it('"Load more" button appears when hasMore=true', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    expect(loadMoreBtn).toBeInTheDocument()
    // Verify shared LoadMoreButton is used (aria-busy attribute)
    expect(loadMoreBtn).toHaveAttribute('aria-busy', 'false')
  })

  it('Select all says that older changes are not loaded, until they are', async () => {
    const user = userEvent.setup()
    const pageOf = (seq: number, cursor: string | null) => ({
      items: [
        makeHistoryEntry(seq, 'edit_block', { to_text: `entry ${seq}` }),
        makeHistoryEntry(seq + 1, 'edit_block', { to_text: `entry ${seq + 1}` }),
        // Cannot be reverted, so *Select all* leaves it out.
        makeHistoryEntry(seq + 2, 'purge_block', { block_id: 'B1' }),
      ],
      next_cursor: cursor,
      has_more: cursor !== null,
      total_count: null,
    })
    stubHistory({
      list_page_history: (args) => (args['cursor'] == null ? pageOf(11, 'older') : pageOf(1, null)),
    })
    render(<HistoryView />)
    await screen.findByText('entry 11')
    const older = () => screen.queryByText(t('history.olderNotSelected'))

    await user.keyboard('{Control>}a{/Control}')
    expect(older()).toBeInTheDocument()
    await user.click(screen.getAllByRole('checkbox')[0] as HTMLElement)
    expect(older()).toBeNull()

    await user.click(screen.getByRole('button', { name: /Load more/i }))
    await screen.findByText('entry 1')
    await user.click(screen.getAllByRole('checkbox')[0] as HTMLElement)
    for (const i of [3, 4]) await user.click(screen.getAllByRole('checkbox')[i] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 4 }))).toBeInTheDocument()
    expect(older()).toBeNull()
  })

  it('loads next page with cursor when Load More is clicked', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'entry 1' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeHistoryEntry(2, 'edit_block', { to_text: 'entry 2' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    // Keyed on the cursor the Load-more sends, not on call order.
    stubHistory({ list_page_history: (args) => (args['cursor'] == null ? page1 : page2) })

    render(<HistoryView />)

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_page_history', {
        pageId: '__all__',
        opTypeFilter: null,
        scope: { kind: 'active', space_id: 'SPACE_1' },
        cursor: 'cursor_page2',
        limit: 50,
      })
    })

    expect(await screen.findByText('entry 1')).toBeInTheDocument()
    expect(screen.getByText('entry 2')).toBeInTheDocument()
  })

  it('Load More keeps the cursor on its row', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'entry 1' }),
        makeHistoryEntry(2, 'edit_block', { to_text: 'entry 2' }),
      ],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeHistoryEntry(3, 'edit_block', { to_text: 'entry 3' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: (args) => (args['cursor'] == null ? page1 : page2) })

    render(<HistoryView />)

    await screen.findByText('entry 1')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByTestId('history-item-1')).toHaveClass('list-cursor')

    await user.click(screen.getByRole('button', { name: /Load more/i }))
    await screen.findByText('entry 3')

    expect(screen.getByTestId('history-item-1')).toHaveClass('list-cursor')
    expect(screen.getByTestId('history-item-0')).not.toHaveClass('list-cursor')
  })

  describe('a change that comes in while the list is open', () => {
    const edit = (seq: number) =>
      makeHistoryEntry(seq, 'edit_block', { block_id: 'B', to_text: `edit ${seq}` })
    const answer = (...seqs: number[]) => ({
      items: seqs.map(edit),
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    /** The list with these edits of one block, and what brings edit 3 in. */
    async function renderEdits(...seqs: number[]): Promise<() => Promise<void>> {
      let page = answer(...seqs)
      stubHistory({
        list_page_history: () => page,
        compute_edit_diff: () => [{ tag: 'Insert', value: 'the open diff' }],
      })
      render(<HistoryView />)
      await screen.findByText('edit 2')
      return async () => {
        page = answer(3, ...seqs)
        act(() => invalidateDomains(['structure']))
        await screen.findByText('edit 3')
      }
    }

    it('joins the row of the edits before it', async () => {
      const addEdit = await renderEdits(2, 1)
      await addEdit()
      expect(screen.getAllByRole('checkbox')).toHaveLength(1)
      expect(screen.queryByText('edit 2')).not.toBeInTheDocument()
    })

    it('starts a row of its own over a ticked one, which stays ticked for the same edits', async () => {
      const user = userEvent.setup()
      const addEdit = await renderEdits(2, 1)
      await user.click(screen.getByRole('checkbox'))
      const ticked = screen.getByText(t('batch.selectedCount', { count: 2 }))
      await addEdit()
      const [added, before] = screen.getAllByRole('checkbox')
      expect(added).not.toBeChecked()
      expect(before).toBeChecked()
      expect(ticked).toBeInTheDocument()
    })

    it('starts a row of its own over one whose diff is open, which stays open', async () => {
      const user = userEvent.setup()
      const addEdit = await renderEdits(2)
      await user.click(screen.getByRole('button', { name: 'Diff' }))
      await screen.findByText('the open diff')
      await addEdit()
      expect(screen.getByText('the open diff')).toBeInTheDocument()
      expect(screen.getByText('edit 2')).toBeInTheDocument()
    })

    it('starts a row of its own over one with the keyboard on a control in it', async () => {
      const addEdit = await renderEdits(2)
      const diff = screen.getByRole('button', { name: 'Diff' })
      act(() => diff.focus())
      await addEdit()
      expect(screen.getByText('edit 2')).toBeInTheDocument()
      expect(diff).toHaveFocus()
    })

    it('keeps the edits that follow a ticked one in one row over it', async () => {
      const user = userEvent.setup()
      let items = [edit(1)]
      stubHistory({
        list_page_history: () => ({ items, next_cursor: null, has_more: false, total_count: null }),
      })
      render(<HistoryView />)
      await user.click(await screen.findByRole('checkbox'))
      for (const seq of [2, 3, 4]) {
        items = [edit(seq), ...items]
        act(() => invalidateDomains(['structure']))
        await screen.findByText(`edit ${seq}`)
      }
      expect(screen.getAllByRole('checkbox')).toHaveLength(2)
      expect(screen.getAllByRole('checkbox')[1]).toBeChecked()
    })

    it('keeps a ticked row whose five minutes a later edit shifts', async () => {
      const user = userEvent.setup()
      const at = (seq: number, minute: number) =>
        makeHistoryEntry(
          seq,
          'edit_block',
          { block_id: 'B', to_text: `edit ${seq}` },
          1736942400000 + minute * 60_000,
        )
      // 3 and 2 are one row and 1 its own; 4 takes 3 alone, and 2 would take 1.
      let items = [at(3, 6), at(2, 2), at(1, 0)]
      stubHistory({
        list_page_history: () => ({ items, next_cursor: null, has_more: false, total_count: null }),
      })
      render(<HistoryView />)
      await screen.findByText('edit 1')
      await user.click(screen.getAllByRole('checkbox')[1] as HTMLElement)
      items = [at(4, 8), ...items]
      act(() => invalidateDomains(['structure']))
      await screen.findByText('edit 4')
      expect(screen.getByText('edit 1')).toBeInTheDocument()
      expect(screen.getAllByRole('checkbox').at(-1)).toBeChecked()
    })

    it('splits no edits of another block than the ticked row’s', async () => {
      const user = userEvent.setup()
      const other = (seq: number) =>
        makeHistoryEntry(seq, 'edit_block', { block_id: 'Z', to_text: `other ${seq}` })
      let items = [edit(1)]
      stubHistory({
        list_page_history: () => ({ items, next_cursor: null, has_more: false, total_count: null }),
      })
      render(<HistoryView />)
      await user.click(await screen.findByRole('checkbox'))
      for (const seq of [2, 3, 4]) {
        items = [other(seq), ...items]
        act(() => invalidateDomains(['structure']))
        await screen.findByText(`other ${seq}`)
      }
      expect(screen.getAllByRole('checkbox')).toHaveLength(2)
      expect(screen.getAllByRole('checkbox')[1]).toBeChecked()
    })

    it('pushes no ticked row off the end of a full page', async () => {
      const user = userEvent.setup()
      const log = [3, 2, 1].map((seq) =>
        makeHistoryEntry(seq, 'edit_block', { block_id: `B${seq}`, to_text: `edit ${seq}` }),
      )
      stubHistory({
        list_page_history: ({ cursor }) => {
          const from = cursor === null ? 0 : log.findIndex((e) => `C${e.seq}` === cursor) + 1
          const items = log.slice(from, from + 2)
          const has_more = from + 2 < log.length
          return {
            items,
            next_cursor: has_more ? `C${items.at(-1)?.seq}` : null,
            has_more,
            total_count: null,
          }
        },
      })
      render(<HistoryView />)
      await screen.findByText('edit 2')
      await user.click(screen.getAllByRole('checkbox')[1] as HTMLElement)
      log.unshift(makeHistoryEntry(4, 'edit_block', { block_id: 'B4', to_text: 'edit 4' }))
      act(() => invalidateDomains(['structure']))
      await screen.findByText('edit 4')
      expect(screen.getAllByRole('checkbox')).toHaveLength(3)
      expect(screen.getAllByRole('checkbox')[2]).toBeChecked()

      await user.click(screen.getByRole('button', { name: /Load more/i }))
      expect(await screen.findByText('edit 1')).toBeInTheDocument()
      expect(screen.getAllByRole('checkbox')).toHaveLength(4)
    })

    it('comes in over the cursor’s row, which keeps the cursor', async () => {
      const user = userEvent.setup()
      const other = makeHistoryEntry(9, 'move_block', { block_id: 'C' })
      let items = [edit(2), makeHistoryEntry(1, 'edit_block', { block_id: 'D', to_text: 'mine' })]
      stubHistory({
        list_page_history: () => ({ items, next_cursor: null, has_more: false, total_count: null }),
      })
      render(<HistoryView />)
      await screen.findByText('mine')
      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(screen.getByTestId('history-item-1')).toHaveClass('list-cursor')
      items = [other, ...items]
      act(() => invalidateDomains(['structure']))
      await waitFor(() => expect(screen.getByTestId('history-item-2')).toHaveClass('list-cursor'))
      expect(screen.getByTestId('history-item-2')).toHaveTextContent('mine')
    })
  })

  it('op type filter updates query', async () => {
    const user = userEvent.setup()
    stubHistory({ list_page_history: () => emptyPage })

    render(<HistoryView />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_page_history', {
        pageId: '__all__',
        opTypeFilter: null,
        scope: { kind: 'active', space_id: 'SPACE_1' },
        cursor: null,
        limit: 50,
      })
    })

    // Change filter to 'edit_block'
    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })
    await user.selectOptions(select, 'edit_block')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_page_history', {
        pageId: '__all__',
        opTypeFilter: 'edit_block',
        scope: { kind: 'active', space_id: 'SPACE_1' },
        cursor: null,
        limit: 50,
      })
    })
  })

  // The op-type filter switches in place (no remount), so `staleTime: 0`
  // is what makes returning to a previously-viewed filter re-hit the backend
  // rather than serving its (possibly stale, pre-mutation) cached page.
  it('refetches history on returning to a previously-viewed op-type filter (staleTime: 0)', async () => {
    const user = userEvent.setup()
    const callsByFilter: Record<string, number> = {}
    stubHistory({
      list_page_history: (args) => {
        const f = (args['opTypeFilter'] as string | null) ?? '__null__'
        callsByFilter[f] = (callsByFilter[f] ?? 0) + 1
        return emptyPage
      },
    })

    render(<HistoryView />)
    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })

    await user.selectOptions(select, 'edit_block')
    await waitFor(() => expect(callsByFilter['edit_block']).toBe(1))

    await user.selectOptions(select, 'create_block')
    await waitFor(() => expect(callsByFilter['create_block']).toBe(1))

    // Return to edit_block: its cached entry is immediately stale, so a background
    // refetch fires (the pre-#2639 cache-hit would have left this at 1).
    await user.selectOptions(select, 'edit_block')
    await waitFor(() => expect(callsByFilter['edit_block']).toBe(2))
  })

  it('has no a11y violations with entries', async () => {
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'accessible item' }),
        makeHistoryEntry(2, 'purge_block', { block_id: 'B1' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    const { container } = render(<HistoryView />)

    // axe's first call per worker loads rules and can exceed the default 1s
    // waitFor timeout under full-suite worker contention. 5000ms matches the
    // Precedent in Sidebar.test.tsx / TemplatePicker.test.tsx (fix).
    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('selection toolbar shows correct count', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000),
        makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }, 1736938800000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select first item
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    // Select second item
    await user.click(items[1] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 2 }))).toBeInTheDocument()
  })

  it('"Clear selection" button clears all', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select item
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)

    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    // Click Clear selection
    await user.click(screen.getByRole('button', { name: /Clear selection/ }))

    // Toolbar is unmounted when selection becomes empty — matches
    // ConflictList pattern so "N selected" text clears from the DOM.
    expect(screen.queryByText(t('batch.selectedCount', { count: 1 }))).not.toBeInTheDocument()
    expect(screen.queryByText(t('batch.selectedCount', { count: 0 }))).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revert selected/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Clear selection/ })).not.toBeInTheDocument()
  })

  it('escape key clears selection', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select item
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    // Press Escape
    await user.keyboard('{Escape}')

    // Selection cleared and toolbar unmounts with it.
    expect(screen.queryByText(t('batch.selectedCount', { count: 1 }))).not.toBeInTheDocument()
    expect(screen.queryByText(t('batch.selectedCount', { count: 0 }))).not.toBeInTheDocument()
  })

  it('toolbar is hidden when nothing is selected', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // No selection → toolbar is not rendered; batch controls absent.
    expect(screen.queryByText(t('batch.selectedCount', { count: 0 }))).not.toBeInTheDocument()
    expect(screen.queryByRole('toolbar', { name: /selected/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revert selected/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Clear selection/ })).not.toBeInTheDocument()
  })

  it('calls list_page_history with correct params on mount', async () => {
    stubHistory({ list_page_history: () => emptyPage })

    render(<HistoryView />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_page_history', {
        pageId: '__all__',
        opTypeFilter: null,
        scope: { kind: 'active', space_id: 'SPACE_1' },
        cursor: null,
        limit: 50,
      })
    })
  })

  it('shows loading skeletons during initial load', () => {
    // Parked promise keeps the skeletons up.
    const pending = deferred<CommandReturns['list_page_history']>()
    stubHistory({ list_page_history: () => pending.promise })

    const { container } = render(<HistoryView />)

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBe(3)
  })

  it('non-reversible ops have opacity-50 class', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'purge_block', { block_id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText(t('history.opTypePurge'), BADGE)

    const item = screen.getByTestId('history-item-0')
    expect(item).toHaveClass('opacity-50')
  })

  it('handles error from listPageHistory without crashing', async () => {
    stubHistory({ list_page_history: () => Promise.reject(new Error('network failure')) })

    render(<HistoryView />)

    // Item #2281 — the error banner renders WITHOUT the empty-state card: the
    // empty state is gated on !error, so a failed initial load shows only the
    // retryable error (not a contradictory "no entries" card beside it).
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(t('history.loadFailed'))
    })
    expect(screen.queryByText(t('history.emptyCurrentSpace'))).not.toBeInTheDocument()
  })

  it('reports a failed load once, in its banner and not as a toast', async () => {
    stubHistory({ list_page_history: () => Promise.reject(new Error('network failure')) })

    render(<HistoryView />)

    expect(await screen.findByRole('alert')).toHaveTextContent(t('history.loadFailed'))
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('Ctrl+A selects all reversible items but not non-reversible', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }),
        makeHistoryEntry(2, 'purge_block', { block_id: 'B1' }),
        makeHistoryEntry(3, 'create_block', { content: 'item 3' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Ctrl+A to select all
    await user.keyboard('{Control>}a{/Control}')

    expect(screen.getByText(t('batch.selectedCount', { count: 2 }))).toBeInTheDocument()

    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes[0]).toBeChecked() // edit_block
    expect(checkboxes[1]).not.toBeChecked() // purge_block (disabled)
    expect(checkboxes[2]).toBeChecked() // create_block
  })

  it('clicking a non-reversible row does not select it', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'purge_block', { block_id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText(t('history.opTypePurge'), BADGE)

    const item = screen.getByTestId('history-item-0')
    await user.click(item)

    // Should not show selection toolbar
    expect(screen.queryByText(t('batch.selectedCount', { count: 1 }))).not.toBeInTheDocument()
  })

  it('has no a11y violations with empty state', async () => {
    stubHistory({ list_page_history: () => emptyPage })

    const { container } = render(<HistoryView />)

    await waitFor(
      async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      },
      { timeout: 5000 },
    )
  })

  it('confirmation dialog Cancel button closes dialog without calling revertOps', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select the entry
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    // Open confirmation dialog via Enter
    await user.keyboard('{Enter}')
    expect(screen.getByText(t('history.revertTitle', { count: 1 }))).toBeInTheDocument()

    // Click Cancel
    await user.click(screen.getByRole('button', { name: /Cancel/ }))

    // Dialog should be closed
    await waitFor(() => {
      expect(screen.queryByText(t('history.revertTitle', { count: 1 }))).not.toBeInTheDocument()
    })

    // revertOps should NOT have been called (only the initial list_page_history invoke)
    expect(mockedInvoke).toHaveBeenCalledTimes(1)

    // Selection should be preserved
    const checkbox = screen.getByRole('checkbox', { name: /Select change Edit #1/ })
    expect(checkbox).toBeChecked()
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()
  })

  it('handles revert error gracefully', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }),
        makeHistoryEntry(2, 'create_block', { content: 'item 2' }, 1736848800000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page, () => Promise.reject(new Error('revert failed')))

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select an entry
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)

    // Open dialog and confirm revert
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    expect(screen.getByText(t('history.revertTitle', { count: 1 }))).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    // Dialog should close
    await waitFor(() => {
      expect(screen.queryByText(t('history.revertTitle', { count: 1 }))).not.toBeInTheDocument()
    })

    // Component should not crash — entries are still visible
    expect(screen.getByText('item 1')).toBeInTheDocument()
    expect(screen.getByText('item 2')).toBeInTheDocument()
  })

  it('reloads history after successful revert', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'original' }, 1736942400000)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    const page2 = {
      items: [
        makeHistoryEntry(2, 'edit_block', { to_text: 'reverse op' }, 1736946000000, 'DEVICE01'),
        makeHistoryEntry(1, 'edit_block', { to_text: 'original' }, 1736942400000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page1, () => [], page2)

    render(<HistoryView />)

    await screen.findByText('original')

    // Select the entry
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    // Open dialog and confirm
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    // listPageHistory should be called again (reload)
    await waitFor(() => {
      const listCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_page_history')
      expect(listCalls).toHaveLength(2) // initial load + reload after revert
    })

    // Selection should be cleared
    expect(screen.queryByText(t('batch.selectedCount', { count: 1 }))).not.toBeInTheDocument()

    // New data should be visible
    expect(await screen.findByText('reverse op')).toBeInTheDocument()
  })

  // A revert can mutate `attachments` directly
  // (`rename_attachment` is now revertible), and `AttachmentList` has no
  // query key this view's reload reaches. `reloadAfterMutation`
  // must also bump the cross-tree attachment-invalidation counter so a
  // concurrently-mounted `AttachmentList` picks up the change.
  it('bumps the attachment-invalidation counter after a successful revert', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeHistoryEntry(1, 'rename_attachment', { new_filename: 'b.txt' }, 1736942400000)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page1, () => [])

    render(<HistoryView />)
    await screen.findByText('b.txt')

    const keyBefore = getAttachmentInvalidationKey()

    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(getAttachmentInvalidationKey()).toBe(keyBefore + 1)
    })
  })

  // Same story one counter over: a revert rewrites block content,
  // `[[links]]` and whole pages behind the page-block store's back, so the
  // graph view and the reference panels have no other signal that the
  // topology moved.
  it('bumps the graph-structure counter after a successful revert', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'a [[Link]]' }, 1736942400000)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page1, () => [])

    render(<HistoryView />)
    await screen.findByText('a [[Link]]')

    _resetGraphStructureEventsForTest()

    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(getGraphStructureKey()).toBe(1)
    })
  })

  // A reverted `set_property` can add or remove a key, and fires no property event.
  it('marks the property key and value lists stale after a successful revert (#5296)', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'status:: active' }, 1736942400000)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page1, () => [])
    const keys = propertyKeysQueryKey('SPACE_TEST')
    queryClient.setQueryData(keys, ['status'])

    render(<HistoryView />)
    await screen.findByText('status:: active')

    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(queryClient.getQueryState(keys)?.isInvalidated).toBe(true)
    })
  })

  it('preserves selection when revert fails', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000),
        makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }, 1736938800000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page, () => Promise.reject(new Error('revert failed')))

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select both entries
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    await user.click(items[1] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 2 }))).toBeInTheDocument()

    // Open dialog and confirm
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    // Wait for dialog to close
    await waitFor(() => {
      expect(screen.queryByText(t('history.revertTitle', { count: 2 }))).not.toBeInTheDocument()
    })

    // Selection should still be preserved
    expect(screen.getByText(t('batch.selectedCount', { count: 2 }))).toBeInTheDocument()

    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes[0]).toBeChecked()
    expect(checkboxes[1]).toBeChecked()
  })

  // Regression: after a successful batch revert, the selection
  // toolbar (badge + Revert / Clear buttons) must unmount so that no
  // "N selected" text remains in the DOM. Previously the toolbar was
  // always rendered and still showed "0 selected" post-revert, which
  // surfaced as Playwright strict-mode violations in e2e/history-revert.
  it('unmounts selection toolbar after batch-revert resolves', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000),
        makeHistoryEntry(2, 'create_block', { content: 'item 2' }, 1736848800000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page, () => [], emptyPage)

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select both entries so batch-revert is the path under test.
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)
    await user.click(items[1] as HTMLElement)
    expect(screen.getByText(t('batch.selectedCount', { count: 2 }))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Revert selected/ })).toBeInTheDocument()

    // Trigger confirmation dialog and confirm the revert.
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    // After resolve: selection set is empty AND the toolbar is unmounted.
    // Both halves of the symptom (badge text + action button) must be gone.
    await waitFor(() => {
      expect(screen.queryByText(t('batch.selectedCount', { count: 2 }))).not.toBeInTheDocument()
      expect(screen.queryByText(t('batch.selectedCount', { count: 1 }))).not.toBeInTheDocument()
      expect(screen.queryByText(t('batch.selectedCount', { count: 0 }))).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Revert selected/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Clear selection/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('toolbar', { name: /selected/ })).not.toBeInTheDocument()
    })
  })

  // -- Focus management edge cases -------------------------------------

  it('cursor resets when op type filter changes', async () => {
    const user = userEvent.setup()
    stubHistory({
      list_page_history: () => ({
        items: [
          makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }),
          makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Navigate to focus the second item
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{ArrowDown}')
    const items = screen.getAllByTestId(/^history-item-/)
    expect(items[1]).toHaveClass('list-cursor')

    // Change op type filter — this triggers a reset
    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })
    await user.selectOptions(select, 'edit_block')

    // After filter change, entries reload and focus resets to first item (auto-focus)
    await waitFor(() => {
      const newItems = screen.getAllByTestId(/^history-item-/)
      expect(newItems[0]).toHaveClass('list-cursor')
      // Second item should no longer carry the cursor
      expect(newItems[1]).not.toHaveClass('list-cursor')
    })
  })

  it('arrow navigation works from reset position after filter change', async () => {
    const user = userEvent.setup()
    stubHistory({
      list_page_history: () => ({
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'filtered item' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })

    render(<HistoryView />)

    await screen.findByText('filtered item')

    // Navigate to focus the item
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('history-item-0')).toHaveClass('list-cursor')

    // Change filter — resets focusedIndex to -1
    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })
    await user.selectOptions(select, 'edit_block')

    // Wait for reload
    await waitFor(() => {
      expect(screen.getByText('filtered item')).toBeInTheDocument()
    })

    // Move focus away from the <select> — the keyboard handler ignores
    // events when target is INPUT/SELECT/TEXTAREA.
    await user.click(document.body)

    // ArrowDown from -1 should focus first item (index 0)
    await user.keyboard('{ArrowDown}')
    await waitFor(() => {
      expect(screen.getByTestId('history-item-0')).toHaveClass('list-cursor')
    })
  })

  it('shows error banner when loadHistory fails and clears on retry', async () => {
    // The FIRST load fails and the retry succeeds: the order is the subject.
    let attempt = 0
    stubHistory({
      list_page_history: () => {
        attempt++
        if (attempt === 1) return Promise.reject(new Error('network failure'))
        return emptyPage
      },
    })

    const user = userEvent.setup()

    render(<HistoryView />)

    // Error banner should appear
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(t('history.loadFailed'))

    // Retry button should be visible
    const retryBtn = screen.getByRole('button', { name: /Retry/ })
    expect(retryBtn).toBeInTheDocument()

    // Click retry — should clear error and reload
    await user.click(retryBtn)

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('shows toast when revert fails', async () => {
    const user = userEvent.setup()
    const mockedToastError = vi.mocked(toast.error)
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page, () => Promise.reject(new Error('revert failed')))

    render(<HistoryView />)

    await screen.findByText('item 1')

    // Select an entry
    const items = screen.getAllByTestId(/^history-item-/)
    await user.click(items[0] as HTMLElement)

    // Open dialog and confirm revert
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(t('history.revertFailed'))
    })
  })

  // -- Device display -----------------------------------------------------------

  it('names the device of a synced change only', async () => {
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000, 'ABCDEF1234567890'),
        makeHistoryEntry(
          2,
          'create_block',
          { content: 'item 2' },
          1736848800000,
          'XY987654AABBCCDD',
          true,
        ),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubHistory({ list_page_history: () => page })

    render(<HistoryView />)

    await screen.findByText('item 1')

    expect(document.querySelectorAll('.history-item-device')).toHaveLength(1)
    expect(screen.getByText(truncateId('XY987654AABBCCDD'))).toBeInTheDocument()
  })

  describe('restore to here', () => {
    it('shows confirmation dialog when restore button is clicked', async () => {
      const user = userEvent.setup()
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000)],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)

      await screen.findByText('item 1')

      // Click restore button
      const restoreBtn = screen.getByRole('button', { name: /go back to here/i })
      await user.click(restoreBtn)

      // Confirmation dialog should appear
      expect(screen.getByText(/Go back to/)).toBeInTheDocument()
    })

    it('calls restorePageToOp on confirm', async () => {
      const user = userEvent.setup()
      const page = {
        items: [
          makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000, 'DEVICE01'),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubRestoreRun(
        page,
        () => ({ ops_reverted: 1, non_reversible_skipped: 0, results: [] }),
        emptyPage,
      )

      render(<HistoryView />)

      await screen.findByText('item 1')

      // Click restore button
      await user.click(screen.getByRole('button', { name: /go back to here/i }))

      // Click Restore in dialog
      await user.click(screen.getByRole('button', { name: 'Go back' }))

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('restore_page_to_op', {
          pageId: '__all__',
          targetDeviceId: 'DEVICE01',
          targetSeq: 1,
        })
      })
    })

    it('shows success toast after restore', async () => {
      const user = userEvent.setup()
      const mockedToastSuccess = vi.mocked(toast.success)
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000)],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubRestoreRun(
        page,
        () => ({ ops_reverted: 3, non_reversible_skipped: 0, results: [] }),
        emptyPage,
      )

      render(<HistoryView />)

      await screen.findByText('item 1')

      await user.click(screen.getByRole('button', { name: /go back to here/i }))
      await user.click(screen.getByRole('button', { name: 'Go back' }))

      await waitFor(() => {
        expect(mockedToastSuccess).toHaveBeenCalledWith(t('history.restoreSuccess', { count: 3 }))
      })
    })

    it('shows warning toast when non-reversible ops are skipped', async () => {
      const user = userEvent.setup()
      const mockedToastWarning = vi.mocked(toast.warning)
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000)],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubRestoreRun(
        page,
        () => ({ ops_reverted: 2, non_reversible_skipped: 1, results: [] }),
        emptyPage,
      )

      render(<HistoryView />)

      await screen.findByText('item 1')

      await user.click(screen.getByRole('button', { name: /go back to here/i }))
      await user.click(screen.getByRole('button', { name: 'Go back' }))

      await waitFor(() => {
        expect(mockedToastWarning).toHaveBeenCalledWith(t('history.restoreSkipped', { count: 1 }))
      })
    })

    it('shows error toast on failure', async () => {
      const user = userEvent.setup()
      const mockedToastError = vi.mocked(toast.error)
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000)],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubRestoreRun(page, () => Promise.reject(new Error('restore failed')))

      render(<HistoryView />)

      await screen.findByText('item 1')

      await user.click(screen.getByRole('button', { name: /go back to here/i }))
      await user.click(screen.getByRole('button', { name: 'Go back' }))

      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('history.restoreFailed'))
      })
    })
  })

  // =========================================================================
  // Home/End and PageUp/PageDown keyboard navigation
  // =========================================================================

  describe('Home/End and PageUp/PageDown navigation', () => {
    it('Home key moves focus to first entry', async () => {
      const user = userEvent.setup()
      const page = {
        items: [
          makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000),
          makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }, 1736938800000),
          makeHistoryEntry(3, 'edit_block', { to_text: 'item 3' }, 1736935200000),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)

      await screen.findByText('item 1')

      // Navigate down to third item
      await user.keyboard('{ArrowDown}')
      await user.keyboard('{ArrowDown}')
      await user.keyboard('{ArrowDown}')
      const items = screen.getAllByTestId(/^history-item-/)
      expect(items[2]).toHaveClass('list-cursor')

      // Home should go back to first item
      await user.keyboard('{Home}')
      expect(items[0]).toHaveClass('list-cursor')
    })

    it('End key moves focus to last entry', async () => {
      const user = userEvent.setup()
      const page = {
        items: [
          makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' }, 1736942400000),
          makeHistoryEntry(2, 'edit_block', { to_text: 'item 2' }, 1736938800000),
          makeHistoryEntry(3, 'edit_block', { to_text: 'item 3' }, 1736935200000),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)

      await screen.findByText('item 1')

      // End should go to last item
      await user.keyboard('{End}')
      const items = screen.getAllByTestId(/^history-item-/)
      expect(items[2]).toHaveClass('list-cursor')
    })

    it('PageDown jumps by 10 entries', async () => {
      const user = userEvent.setup()
      const entries = Array.from({ length: 15 }, (_, i) =>
        makeHistoryEntry(
          i + 1,
          'edit_block',
          { to_text: `item ${i + 1}` },
          Date.parse(`2025-01-${String(15 - i).padStart(2, '0')}T12:00:00Z`),
        ),
      )
      const page = {
        items: entries,
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)

      await screen.findByText('item 1')

      // PageDown should jump by 10
      await user.keyboard('{PageDown}')
      const items = screen.getAllByTestId(/^history-item-/)
      expect(items[10]).toHaveClass('list-cursor')
    })

    it('PageUp jumps back by 10 entries', async () => {
      const user = userEvent.setup()
      const entries = Array.from({ length: 15 }, (_, i) =>
        makeHistoryEntry(
          i + 1,
          'edit_block',
          { to_text: `item ${i + 1}` },
          Date.parse(`2025-01-${String(15 - i).padStart(2, '0')}T12:00:00Z`),
        ),
      )
      const page = {
        items: entries,
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)

      await screen.findByText('item 1')

      // Navigate to item 12 via End then ArrowUp a few times
      await user.keyboard('{End}')
      const items = screen.getAllByTestId(/^history-item-/)
      expect(items[14]).toHaveClass('list-cursor')

      // PageUp should jump back by 10
      await user.keyboard('{PageUp}')
      expect(items[4]).toHaveClass('list-cursor')
    })
  })

  // The filter-bar + selection-toolbar header used to render inside
  // a `sticky top-0` wrapper. It's now hoisted to the App-level outlet via
  // <ViewHeader>. The filter bar must still render (via ViewHeader's inline
  // fallback) but the stale sticky classes must be gone from the subtree.
  describe(' header outlet migration', () => {
    it('has no sticky top-0 wrapper, but filter bar still renders', async () => {
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'ux198 regression' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      const { container } = render(<HistoryView />)
      await screen.findByText(/ux198 regression/)

      // Filter bar / selection toolbar content still renders inline.
      expect(container.querySelector('.history-view-header')).toBeInTheDocument()
      // Old sticky wrapper is gone.
      const sticky = container.querySelector('.sticky.top-0')
      expect(sticky).toBeNull()
    })
  })

  // Destructive dialogs must not confirm on a reflex Enter.
  // Note: HistoryView has a document-level Enter shortcut that opens the
  // revert dialog when selection is non-empty. To avoid contaminating the
  // assertion with that pre-existing handler, we verify focus state and
  // Confirm the destructive callback is NOT fired (the core contract).
  describe('confirm dialogs are not red (History brings the changes back)', () => {
    it('the revert confirm', async () => {
      const user = userEvent.setup()
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)
      await screen.findByText('item 1')

      // Select first row.
      const checkboxes = screen.getAllByRole('checkbox')
      await user.click(checkboxes[0] as HTMLElement)

      // Open the revert confirmation dialog.
      await user.click(screen.getByRole('button', { name: /Revert selected/ }))
      expect(screen.getByText(t('history.revertTitle', { count: 1 }))).toBeInTheDocument()

      expect(screen.getByRole('button', { name: /^Revert$/ })).not.toHaveClass('bg-destructive')
    })

    it('the restore-to-here confirm', async () => {
      const user = userEvent.setup()
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      stubHistory({ list_page_history: () => page })

      render(<HistoryView />)
      await screen.findByText('item 1')

      // Open the restore confirmation dialog.
      await user.click(screen.getByRole('button', { name: /go back to here/i }))
      expect(screen.getByText(/Go back to/)).toBeInTheDocument()

      expect(screen.getByRole('button', { name: 'Go back' })).not.toHaveClass('bg-destructive')
    })
  })
})

describe('HistoryView screen reader announcements', () => {
  it('says how many changes a revert took back, and offers Undo', async () => {
    const user = userEvent.setup()
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'a' }),
        makeHistoryEntry(2, 'edit_block', { to_text: 'b' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(
      page,
      () =>
        [1, 2].map((seq) => ({
          reversed_op: { device_id: 'DEVICE01', seq },
          reversed_op_type: 'edit_block',
          block_id: 'B1',
          property_key: null,
          new_op_ref: { device_id: 'DEVICE01', seq: seq + 2 },
          new_op_type: 'edit_block',
          is_redo: false,
        })),
      emptyPage,
    )

    render(<HistoryView />)
    await screen.findByText('a')

    await user.keyboard('{Control>}a{/Control}')
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        '2 changes reverted',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
      )
    })
  })

  // The error toast is a live region already; a second announcement doubles it.
  it('toasts "Revert failed" when revert backend rejects, without a second announcement', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'a' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubRevertRun(page, () => Promise.reject(new Error('revert failed')))

    render(<HistoryView />)
    await screen.findByText('a')

    await user.keyboard('{Control>}a{/Control}')
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('history.revertFailed'))
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  describe('a history that does not load', () => {
    it('says so in the words of the app', async () => {
      stubHistory({
        list_page_history: () =>
          Promise.reject({ kind: 'pool_busy', message: 'Database connection pool timed out' }),
      })

      render(<HistoryView />)

      expect((await screen.findByRole('alert')).textContent).toBe(
        `${t('history.loadFailed')}${t('history.retryButton')}`,
      )
    })

    it('suppresses a typed cancelled AppError without logging, toast, or retry UI', async () => {
      const loggerWarn = vi.spyOn(logger, 'warn')
      const mockedToastError = vi.mocked(toast.error)
      try {
        stubHistory({
          list_page_history: () =>
            Promise.reject({
              kind: 'cancelled',
              message: 'Failed to fetch while offline',
            }),
        })

        render(<HistoryView />)

        expect(await screen.findByText(t('history.emptyCurrentSpace'))).toBeInTheDocument()
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /Retry/i })).not.toBeInTheDocument()
        expect(loggerWarn).not.toHaveBeenCalled()
        expect(mockedToastError).not.toHaveBeenCalled()
      } finally {
        loggerWarn.mockRestore()
      }
    })

    it('clears the banner after a successful retry', async () => {
      const user = userEvent.setup()
      // The FIRST load fails with a serialized IPC error; the retry succeeds.
      let attempt = 0
      stubHistory({
        list_page_history: () => {
          attempt++
          if (attempt === 1) {
            return Promise.reject({
              kind: 'pool_busy',
              message: 'Database connection pool timed out',
            })
          }
          return emptyPage
        },
      })

      render(<HistoryView />)

      await screen.findByRole('alert')

      await user.click(screen.getByRole('button', { name: /Retry/i }))

      await waitFor(() => {
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      })
    })
  })

  // ===========================================================================
  // Space scoping. The IPC carries the active space; with none known
  // nothing is dispatched, and hydration is what triggers the first fetch.
  // ===========================================================================
  describe('space scoping (#5415)', () => {
    it('passes the current space id to the IPC', async () => {
      stubHistory({ list_page_history: () => emptyPage })

      render(<HistoryView />)

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('list_page_history', {
          pageId: '__all__',
          opTypeFilter: null,
          scope: { kind: 'active', space_id: 'SPACE_1' },
          cursor: null,
          limit: 50,
        })
      })
    })

    it('dispatches nothing while there is no active space, then fetches once one hydrates', async () => {
      useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [] })
      stubHistory({ list_page_history: () => emptyPage })

      render(<HistoryView />)

      expect(await screen.findByText(t('history.emptyCurrentSpace'))).toBeInTheDocument()
      expect(mockedInvoke).not.toHaveBeenCalledWith('list_page_history', expect.anything())

      act(() => {
        useSpaceStore.setState({
          currentSpaceId: 'SPACE_1',
          availableSpaces: [{ id: 'SPACE_1', name: 'Space 1', accent_color: null }],
        })
      })

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('list_page_history', {
          pageId: '__all__',
          opTypeFilter: null,
          scope: { kind: 'active', space_id: 'SPACE_1' },
          cursor: null,
          limit: 50,
        })
      })
    })
  })
})

// A revert or restore-to-here rewrites pages behind every store's
// back, so it must carry the change into the titles and deleted marks the
// chips, tabs and recents hold, as a sync does.
describe('HistoryView revert fan-out (#5276)', () => {
  const page = {
    items: [makeHistoryEntry(1, 'edit_block', { to_text: 'renamed back' }, 1736942400000)],
    next_cursor: null,
    has_more: false,
    total_count: null,
  }

  beforeEach(() => {
    useSpaceStore.setState({
      currentSpaceId: 'SPACE_A',
      availableSpaces: [{ id: 'SPACE_A', name: 'A', accent_color: null }],
      isReady: true,
    })
    // Page "Alpha" renamed to "Beta", which the revert renames back, and a
    // deleted block the revert brings back.
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
    useResolveStore.getState().set('PAGE_P', 'Beta', false)
    useResolveStore.getState().set('BLOCK_B', 'Referenced block', true)
    const held = [{ pageId: 'PAGE_P', title: 'Beta' }]
    const tabs: Tab[] = [{ id: '0', pageStack: held, label: 'Beta' }]
    useTabsStore.setState({
      tabs,
      activeTabIndex: 0,
      tabsBySpace: { SPACE_A: tabs },
      activeTabIndexBySpace: { SPACE_A: 0 },
    })
    useRecentPagesStore.setState({ recentPages: held, recentPagesBySpace: { SPACE_A: held } })
    stubHistory({
      list_all_pages_in_space: () => [makePageHeading({ id: 'PAGE_P', content: 'Alpha' })],
      list_all_tags_in_space: () => [],
      batch_resolve: () => [
        { id: 'BLOCK_B', title: 'Referenced block', block_type: 'content', deleted: false },
      ],
    })
    _resetGraphStructureEventsForTest()
  })

  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [], isReady: false })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
      tabsBySpace: {},
      activeTabIndexBySpace: {},
    })
    useRecentPagesStore.setState({ recentPages: [], recentPagesBySpace: {} })
    useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  })

  function heldState() {
    const resolve = useResolveStore.getState()
    const tab = useTabsStore.getState().tabs[0]
    return {
      chipTitle: resolve.resolveTitle('PAGE_P'),
      blockStatus: resolve.resolveStatus('BLOCK_B'),
      tabTitle: tab?.pageStack[0]?.title,
      tabLabel: tab?.label,
      recentTitle: useRecentPagesStore.getState().recentPagesBySpace['SPACE_A']?.[0]?.title,
    }
  }

  const BEFORE = {
    chipTitle: 'Beta',
    blockStatus: 'deleted',
    tabTitle: 'Beta',
    tabLabel: 'Beta',
    recentTitle: 'Beta',
  }

  async function confirmRevert(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await user.click(screen.getAllByTestId(/^history-item-/)[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))
  }

  async function confirmRestore(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await user.click(screen.getByRole('button', { name: /go back to here/i }))
    await user.click(screen.getByRole('button', { name: 'Go back' }))
  }

  it.each([
    ['revert', () => stubRevertRun(page, () => []), confirmRevert],
    [
      'restore to here',
      () =>
        stubRestoreRun(page, () => ({ ops_reverted: 1, non_reversible_skipped: 0, results: [] })),
      confirmRestore,
    ],
  ])('a successful %s re-resolves held titles and deleted marks', async (_, stub, confirm) => {
    const user = userEvent.setup()
    stub()
    render(<HistoryView />)
    await screen.findByText('renamed back')
    expect(heldState()).toEqual(BEFORE)

    await confirm(user)

    await waitFor(() => {
      expect(heldState()).toEqual({
        chipTitle: 'Alpha',
        blockStatus: 'active',
        tabTitle: 'Alpha',
        tabLabel: 'Alpha',
        recentTitle: 'Alpha',
      })
      expect(getGraphStructureKey()).toBe(1)
    })
  })

  it('a failed revert leaves them alone', async () => {
    const user = userEvent.setup()
    stubRevertRun(page, () => Promise.reject(new Error('revert failed')))
    render(<HistoryView />)
    await screen.findByText('renamed back')

    await confirmRevert(user)

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('history.revertFailed'))
    })
    // The re-reads that would rewrite them start in the same tick as the fan-out.
    const commandsCalled = mockedInvoke.mock.calls.map(([command]) => command)
    expect(commandsCalled).not.toContain('list_all_pages_in_space')
    expect(commandsCalled).not.toContain('batch_resolve')
    expect(heldState()).toEqual(BEFORE)
  })
})

describe('HistoryView — what was changed', () => {
  const page = {
    items: [
      makeHistoryEntry(5, 'delete_block', { block_id: 'PAGE_1' }),
      makeHistoryEntry(4, 'delete_block', { block_id: 'DAY' }),
      makeHistoryEntry(3, 'delete_block', { block_id: 'BLANK' }),
      makeHistoryEntry(6, 'delete_block', { block_id: 'DATED_TEXT' }),
      makeHistoryEntry(2, 'delete_block', { block_id: 'PURGED' }),
      makeHistoryEntry(1, 'edit_block', { block_id: 'EDITED', to_text: 'an edit' }),
    ],
    next_cursor: null,
    has_more: false,
    total_count: null,
  }
  const preview = (index: number) =>
    screen.getByTestId(`history-item-${index}`).querySelector('.history-item-preview')?.textContent

  beforeEach(() => {
    localStorage.clear()
    useSpaceStore.setState({
      currentSpaceId: 'SPACE_A',
      availableSpaces: [{ id: 'SPACE_A', name: 'A', accent_color: null }],
      isReady: true,
    })
  })
  afterEach(() => {
    useSpaceStore.setState({ currentSpaceId: null, availableSpaces: [], isReady: false })
  })

  it('names what a deletion deleted, or marks it once it is gone for good', async () => {
    const asked: unknown[] = []
    stubHistory({
      list_page_history: () => page,
      batch_resolve: (args) => {
        asked.push(args)
        return [
          { id: 'PAGE_1', title: 'Trip ideas', block_type: 'page', deleted: true },
          { id: 'DAY', title: '2026-03-04', block_type: 'page', deleted: true },
          { id: 'BLANK', title: null, block_type: 'content', deleted: true },
          { id: 'DATED_TEXT', title: '2026-03-04', block_type: 'content', deleted: true },
        ]
      },
    })
    render(<HistoryView />)
    await screen.findByText('Trip ideas')

    expect([0, 1, 2, 3, 4, 5].map(preview)).toEqual([
      'Trip ideas',
      displayPageTitle('2026-03-04'),
      t('trash.emptyContent'),
      '2026-03-04',
      t('history.deletedForGood'),
      'an edit',
    ])
    expect(displayPageTitle('2026-03-04')).not.toBe('2026-03-04')
    expect(asked).toEqual([
      {
        ids: ['PAGE_1', 'DAY', 'BLANK', 'DATED_TEXT', 'PURGED', 'EDITED'],
        scope: { kind: 'active', space_id: 'SPACE_A' },
      },
    ])
  })

  it('lists the changes, unnamed, when the names do not load', async () => {
    const warn = vi.spyOn(logger, 'warn')
    onTestFinished(() => warn.mockRestore())
    stubHistory({
      list_page_history: () => page,
      batch_resolve: () => Promise.reject(new Error('resolve failed')),
    })
    render(<HistoryView />)
    await screen.findByText('an edit')

    expect([0, 4].map(preview)).toEqual([undefined, undefined])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(warn).toHaveBeenCalledWith(
      'HistoryView',
      'Failed to name what was changed',
      { count: 6 },
      expect.any(Error),
    )
  })

  it('names the page of each change, but where the row shows that page’s title', async () => {
    const asked: string[][] = []
    const known: Record<string, ResolvedBlock> = {
      LINE: {
        id: 'LINE',
        title: 'sow peas',
        block_type: 'content',
        deleted: false,
        page_id: 'GARDEN',
      },
      GARDEN: {
        id: 'GARDEN',
        title: 'Garden plan',
        block_type: 'page',
        deleted: false,
        page_id: 'GARDEN',
      },
    }
    stubHistory({
      list_page_history: () => ({
        items: [
          makeHistoryEntry(3, 'edit_block', { block_id: 'LINE', to_text: 'sow peas' }),
          makeHistoryEntry(2, 'move_block', { block_id: 'GARDEN' }),
          makeHistoryEntry(1, 'edit_block', { block_id: 'GARDEN', to_text: 'Garden plan' }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: ({ ids }) => {
        asked.push(ids as string[])
        return (ids as string[]).flatMap((id) => known[id] ?? [])
      },
    })
    render(<HistoryView />)
    await screen.findByText('sow peas')

    const pages = [0, 1, 2].map(
      (index) =>
        within(screen.getByTestId(`history-item-${index}`)).queryByRole('link')?.textContent,
    )
    expect(pages).toEqual(['Garden plan', 'Garden plan', undefined])
    // The page is among the changed blocks, so it is not read twice.
    expect(asked).toEqual([['LINE', 'GARDEN']])
  })
})

describe('HistoryView — edits in a row', () => {
  const NOW = 1736942400000
  const edit = (seq: number, block: string) =>
    makeHistoryEntry(
      seq,
      'edit_block',
      { block_id: block, to_text: `text ${seq}` },
      NOW + seq * 1000,
    )
  const page = {
    items: [edit(4, 'A'), edit(3, 'A'), edit(2, 'A'), edit(1, 'B')],
    next_cursor: null,
    has_more: false,
    total_count: null,
  }
  const rows = () =>
    screen
      .getAllByTestId(/^history-item-\d+$/)
      .map((row) => row.querySelector('.history-item-preview')?.textContent)
  const edits = () => screen.getByRole('button', { name: t('history.editGroup', { count: 3 }) })

  it('are one row until it is opened, and the diff is on the edits', async () => {
    const user = userEvent.setup()
    stubHistory({ list_page_history: () => page })
    const { container } = render(<HistoryView />)
    await screen.findByText('text 4')
    const diffs = () => screen.getAllByRole('button', { name: t('history.diffButton') })

    expect(rows()).toEqual(['text 4', 'text 1'])
    expect(edits()).toHaveAttribute('aria-expanded', 'false')
    expect(diffs()).toHaveLength(1)

    await user.click(edits())
    expect(rows()).toEqual(['text 4', 'text 3', 'text 2', 'text 1'])
    expect(edits()).toHaveAttribute('aria-expanded', 'true')
    expect(diffs()).toHaveLength(4)
    expect(await axe(container)).toHaveNoViolations()

    await user.click(edits())
    expect(rows()).toEqual(['text 4', 'text 1'])
  })

  it('show no diff once closed', async () => {
    const user = userEvent.setup()
    stubHistory({
      list_page_history: () => page,
      compute_edit_diff: () => [{ tag: 'Insert', value: 'added' }],
    })
    render(<HistoryView />)
    await screen.findByText('text 4')

    await user.click(edits())
    const [newest] = screen.getAllByRole('button', { name: t('history.diffButton') })
    await user.click(newest as HTMLElement)
    expect(await screen.findByText('added')).toBeInTheDocument()

    await user.click(edits())
    expect(rows()).toEqual(['text 4', 'text 1'])
    expect(screen.queryByText('added')).toBeNull()
  })

  it('stay open, and ticked, when a Load more brings older ones', async () => {
    const user = userEvent.setup()
    stubHistory({
      list_page_history: ({ cursor }) =>
        cursor == null
          ? { ...page, items: page.items.slice(0, 2), next_cursor: 'more', has_more: true }
          : { ...page, items: page.items.slice(2) },
    })
    render(<HistoryView />)
    await screen.findByText('text 4')

    await user.click(screen.getByRole('button', { name: t('history.editGroup', { count: 2 }) }))
    await user.click(within(screen.getByTestId('history-item-1')).getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Load more/ }))
    await waitFor(() => expect(rows()).toEqual(['text 4', 'text 3', 'text 2', 'text 1']))
    expect(screen.getByText(t('batch.selectedCount', { count: 1 }))).toBeInTheDocument()

    await user.click(edits())
    expect(rows()).toEqual(['text 4', 'text 1'])
  })

  it('stay open when a new edit of the block leaves the oldest out of the group', async () => {
    const user = userEvent.setup()
    const minute = (seq: number, at: number) =>
      makeHistoryEntry(
        seq,
        'edit_block',
        { block_id: 'A', to_text: `text ${seq}` },
        NOW + at * 60_000,
      )
    let items = [minute(3, 4), minute(2, 2), minute(1, 0)]
    stubHistory({
      list_page_history: () => ({ ...page, items }),
      revert_ops: () => {
        items = [minute(4, 6), ...items]
        return []
      },
    })
    render(<HistoryView />)
    await screen.findByText('text 3')
    await user.click(edits())
    expect(rows()).toEqual(['text 3', 'text 2', 'text 1'])

    await user.click(within(screen.getByTestId('history-item-1')).getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))
    await waitFor(() => expect(rows()).toEqual(['text 4', 'text 3', 'text 2', 'text 1']))
  })

  it('go back together when their row is ticked', async () => {
    const user = userEvent.setup()
    const asked: unknown[] = []
    stubHistory({
      list_page_history: () => page,
      revert_ops: ({ ops }) => {
        asked.push(ops)
        return []
      },
    })
    render(<HistoryView />)
    await screen.findByText('text 4')

    await user.click(within(screen.getByTestId('history-item-0')).getByRole('checkbox'))
    expect(screen.getByText(t('batch.selectedCount', { count: 3 }))).toBeInTheDocument()

    // Opening the row unticks it: which of the edits to take is a new choice.
    await user.click(edits())
    expect(screen.queryByText(t('batch.selectedCount', { count: 3 }))).toBeNull()
    await user.click(edits())
    await user.click(within(screen.getByTestId('history-item-0')).getByRole('checkbox'))

    await user.click(screen.getByRole('button', { name: /Revert selected/ }))
    await user.click(screen.getByRole('button', { name: /^Revert$/ }))
    await waitFor(() => expect(asked).toHaveLength(1))
    expect((asked[0] as { seq: number }[]).map((op) => op.seq)).toEqual([4, 3, 2])
  })
})

describe('HistoryView — a filter that finds nothing', () => {
  it('says so and offers to clear the filter', async () => {
    const user = userEvent.setup()
    stubHistory({
      list_page_history: ({ opTypeFilter }) => ({
        items:
          opTypeFilter == null ? [makeHistoryEntry(1, 'edit_block', { to_text: 'an edit' })] : [],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
    })
    render(<HistoryView />)
    await screen.findByText('an edit')
    await user.selectOptions(
      screen.getByRole('combobox', { name: t('history.filterByTypeLabel') }),
      'purge_block',
    )
    expect(await screen.findByText(t('history.emptyFiltered'))).toBeInTheDocument()

    const [, clear] = screen.getAllByRole('button', { name: t('history.clearFilter') })
    await user.click(clear as HTMLElement)
    expect(await screen.findByText('an edit')).toBeInTheDocument()
  })
})
