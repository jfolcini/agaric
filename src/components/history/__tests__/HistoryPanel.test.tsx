/**
 * Tests for HistoryPanel component.
 *
 * Part B redesign — the in-panel restore is dialog-free
 * (toast-with-Undo is the safety net). Restore now goes through the
 * expanded panel's primary "Restore this version" button, reached by
 * clicking the row to expand.
 *
 * Validates:
 *  - Renders "Select a block" when blockId is null
 *  - Renders empty state when no history entries
 *  - Renders history entries with op_type badge, timestamp, payload preview
 *  - Restore action calls editBlock with to_text from payload (new flow)
 *  - Cursor-based pagination (Load more)
 *  - Rich content rendering (ULID tokens resolved via renderRichContent)
 *  - Property op display (set_property/delete_property formatted)
 *  - Keyboard navigation (↓/↑/Enter)
 *  - Confirmation dialog is NOT shown for in-panel restore
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeHistoryEntry, withOps } from '@/__tests__/fixtures'
import { deferred } from '@/__tests__/helpers/invoke'
import { HistoryPanel } from '@/components/history/HistoryPanel'
import { invalidateDomains } from '@/hooks/derived-caches'
import type { DiffSpan } from '@/lib/bindings'
import { truncateId } from '@/lib/format'
import { t } from '@/lib/i18n'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { registerPropertyChangeTarget } from '@/lib/property-change-dispatch'
import { queryClient } from '@/lib/query-client'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn((id: string) => (id === 'PAGE1' ? 'My Page' : undefined)),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn((id: string) => (id === 'TAG1' ? 'project' : undefined)),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

const mockedInvoke = vi.mocked(invoke)

const emptyPage = { items: [], next_cursor: null, has_more: false, total_count: null }

/** Matches a row's op-type badge, not the filter menu's option of the same label. */
const BADGE = { selector: '[data-testid="history-type-badge"]' }

/**
 * Route IPC calls by command name. Test files used to chain
 * `mockResolvedValueOnce` calls, but the Part B expanded panel
 * eagerly fires `compute_block_vs_current_diff` (and `compute_edit_diff`
 * via `useHistoryDiffToggle`) on row expansion — call ordering is no
 * longer 1:1 with user actions. Routing by command name keeps tests
 * deterministic regardless of how many auxiliary IPCs the panel adds.
 */
function setupInvokeRouter(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  mockedInvoke.mockImplementation((cmd: unknown, args?: unknown) => {
    const handler = handlers[cmd as string]
    if (!handler) {
      // Default: return an empty value so unrelated UI doesn't crash.
      return Promise.resolve(null)
    }
    try {
      const result = handler((args ?? {}) as Record<string, unknown>)
      return Promise.resolve(result)
    } catch (err) {
      return Promise.reject(err)
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  // Isolate the module-level TanStack singleton between tests: clear
  // cached pages so each render refetches through the mocked IPC.
  queryClient.clear()
  useUndoStore.setState({ pages: new Map() })
})

describe('HistoryPanel', () => {
  it('renders null blockId state', () => {
    render(<HistoryPanel blockId={null} />)

    expect(screen.getByText('Select a block to see history')).toBeInTheDocument()
  })

  it('renders empty state when no history entries', async () => {
    setupInvokeRouter({ get_block_history: () => emptyPage })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText('No history for this block')).toBeInTheDocument()
  })

  it('shows loading skeleton while fetching history', async () => {
    // Never-resolving promise to keep loading state
    mockedInvoke.mockImplementation(() => new Promise(() => {}))

    const { container } = render(<HistoryPanel blockId="BLOCK001" />)

    await waitFor(() => {
      expect(container.querySelector('.history-panel-loading')).toBeInTheDocument()
    })
  })

  it('calls get_block_history with correct params on mount', async () => {
    setupInvokeRouter({ get_block_history: () => emptyPage })

    render(<HistoryPanel blockId="BLOCK001" />)

    await waitFor(() => {
      // `opTypeFilter` is now part of the IPC contract.
      expect(mockedInvoke).toHaveBeenCalledWith('get_block_history', {
        blockId: 'BLOCK001',
        opTypeFilter: null,
        cursor: null,
        limit: 50,
      })
    })
  })

  it('renders history entries with op_type badge and timestamp', async () => {
    const page = {
      items: [
        makeHistoryEntry(1, 'edit_block', { to_text: 'Updated content' }, 1736942400000),
        makeHistoryEntry(2, 'create_block', { block_type: 'content' }, 1736848800000),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText(t('history.opTypeEdit'), BADGE)).toBeInTheDocument()
    expect(screen.getByText(t('history.opTypeCreate'), BADGE)).toBeInTheDocument()
    expect(screen.getByText('Updated content')).toBeInTheDocument()
  })

  it('renders long payload previews with line-clamp instead of truncation', async () => {
    const longText = 'A'.repeat(150)
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: longText })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    const previewEl = await screen.findByText(longText)
    expect(previewEl).toBeInTheDocument()
    expect(previewEl.closest('.history-item-preview')).toHaveClass('line-clamp-2')
  })

  // -- New restore flow (no dialog) ----------------------------------------

  it('restores via expanded panel: row click → "Restore this version" → editBlock', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'Old content' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({
      get_block_history: () => page,
      get_block: () => ({ id: 'BLOCK001', block_type: 'content', content: 'Current text' }),
      edit_block: () => withOps({ id: 'BLOCK001', block_type: 'content', content: 'Old content' }),
      compute_block_vs_current_diff: () => [],
      compute_edit_diff: () => [],
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    // Expand the row.
    const row = await screen.findByTestId('block-history-row-0')
    await user.click(row)

    // The in-panel primary button is the only restore affordance.
    const restoreBtn = await screen.findByTestId('block-history-restore-0')
    await user.click(restoreBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
        blockId: 'BLOCK001',
        toText: 'Old content',
        baseText: null,
      })
    })

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        'Reverted successfully',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
      )
    })
  })

  it('does NOT open a ConfirmDialog when "Restore this version" is clicked (in-panel flow)', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'Old content' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({
      get_block_history: () => page,
      get_block: () => ({ id: 'BLOCK001', block_type: 'content', content: 'Current text' }),
      edit_block: () => withOps({ id: 'BLOCK001', block_type: 'content', content: 'Old content' }),
      compute_block_vs_current_diff: () => [],
      compute_edit_diff: () => [],
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    const row = await screen.findByTestId('block-history-row-0')
    await user.click(row)
    const restoreBtn = await screen.findByTestId('block-history-restore-0')
    await user.click(restoreBtn)

    // The legacy ConfirmDialog title is gone for the panel flow. This
    // is the regression guard for the user-approved decision to drop
    // The dialog from in-panel restore (Part B Q2).
    expect(screen.queryByText('Restore to this version?')).not.toBeInTheDocument()
  })

  it('gives back the text a block was created with, and reads the list again', async () => {
    const user = userEvent.setup()
    const created = makeHistoryEntry(1, 'create_block', { content: 'as written first' })
    const answers = { list: 0, compared: 0 }
    setupInvokeRouter({
      get_block_history: () => {
        answers.list += 1
        return { items: [created], next_cursor: null, has_more: false, total_count: null }
      },
      get_block: () => ({ id: 'BLOCK001', block_type: 'content', content: 'now' }),
      edit_block: () => ({ id: 'BLOCK001', content: 'as written first', op_refs: [] }),
      compute_block_vs_current_diff: () => {
        answers.compared += 1
        return [{ tag: 'Equal', value: 'compared' }]
      },
    })
    render(<HistoryPanel blockId="BLOCK001" />)

    await user.click(await screen.findByTestId('block-history-row-0'))
    await waitFor(() => expect(answers).toEqual({ list: 1, compared: 1 }))
    // It changed nothing, so there is no change of its own to show.
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('block-history-restore-0'))
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith(
        'edit_block',
        expect.objectContaining({ toText: 'as written first' }),
      ),
    )
    await waitFor(() => expect(answers).toEqual({ list: 2, compared: 2 }))
  })

  it('shows no restore button for a block created empty', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'create_block', { block_type: 'content' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    await screen.findByText(t('history.opTypeCreate'), BADGE)
    expect(screen.queryByTestId('block-history-restore-0')).not.toBeInTheDocument()
    // Non-restorable rows render but are not interactive (no aria-expanded).
    expect(screen.getByTestId('block-history-row-0')).not.toHaveAttribute('aria-expanded')
  })

  it('shows Load More button when has_more is true', async () => {
    const page1 = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'item 1' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page1 })

    render(<HistoryPanel blockId="BLOCK001" />)

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    expect(loadMoreBtn).toBeInTheDocument()
    expect(loadMoreBtn).toHaveAttribute('aria-busy', 'false')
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
    let callCount = 0
    setupInvokeRouter({
      get_block_history: (args) => {
        callCount++
        const a = args as Record<string, unknown>
        return a['cursor'] === 'cursor_page2' ? page2 : page1
      },
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_block_history', {
        blockId: 'BLOCK001',
        opTypeFilter: null,
        cursor: 'cursor_page2',
        limit: 50,
      })
    })

    expect(callCount).toBe(2)
    expect(await screen.findByText('entry 1')).toBeInTheDocument()
    expect(screen.getByText('entry 2')).toBeInTheDocument()
  })

  it('a change that comes in leaves the open row open, and compares it again without a gap', async () => {
    const user = userEvent.setup()
    let items = [makeHistoryEntry(1, 'edit_block', { to_text: 'entry 1' })]
    const compared = deferred<DiffSpan[]>()
    let comparisons = 0
    setupInvokeRouter({
      get_block_history: () => ({ items, next_cursor: null, has_more: false, total_count: null }),
      compute_edit_diff: () => [],
      compute_block_vs_current_diff: () =>
        comparisons++ === 0 ? [{ tag: 'Equal', value: 'before' }] : compared.promise,
    })
    render(<HistoryPanel blockId="BLOCK001" />)
    await user.click(await screen.findByTestId('block-history-row-0'))
    expect(await screen.findByText('before')).toBeInTheDocument()

    items = [makeHistoryEntry(2, 'edit_block', { to_text: 'entry 2' }), ...items]
    act(() => invalidateDomains(['structure']))
    expect(await screen.findByText('entry 2')).toBeInTheDocument()
    await waitFor(() => expect(comparisons).toBe(2))
    expect(screen.getByText('before')).toBeInTheDocument()
    expect(screen.getByTestId('block-history-row-1')).toHaveAttribute('aria-expanded', 'true')

    await act(async () => compared.resolve([{ tag: 'Equal', value: 'after' }]))
    expect(await screen.findByText('after')).toBeInTheDocument()
  })

  it('a change that comes in pushes no entry off the end of a full page', async () => {
    const log = [2, 1].map((seq) =>
      makeHistoryEntry(seq, 'edit_block', { to_text: `entry ${seq}` }),
    )
    setupInvokeRouter({
      get_block_history: ({ cursor }) => {
        const at = cursor === null ? 0 : log.findIndex((e) => `C${e.seq}` === cursor) + 1
        const items = log.slice(at, at + 1)
        return {
          items,
          next_cursor: `C${items[0]?.seq}`,
          has_more: at + 1 < log.length,
          total_count: null,
        }
      },
    })
    render(<HistoryPanel blockId="BLOCK001" />)
    await screen.findByText('entry 2')
    log.unshift(makeHistoryEntry(3, 'edit_block', { to_text: 'entry 3' }))
    act(() => invalidateDomains(['structure']))
    expect(await screen.findByText('entry 3')).toBeInTheDocument()
    expect(screen.getByText('entry 2')).toBeInTheDocument()
  })

  it('reloads when blockId changes', async () => {
    setupInvokeRouter({ get_block_history: () => emptyPage })

    const { rerender } = render(<HistoryPanel blockId="BLOCK_A" />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_block_history', {
        blockId: 'BLOCK_A',
        opTypeFilter: null,
        cursor: null,
        limit: 50,
      })
    })

    rerender(<HistoryPanel blockId="BLOCK_B" />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_block_history', {
        blockId: 'BLOCK_B',
        opTypeFilter: null,
        cursor: null,
        limit: 50,
      })
    })
  })

  it('has no a11y violations with entries', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'accessible' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    const { container } = render(<HistoryPanel blockId="BLOCK001" />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with null blockId', async () => {
    const { container } = render(<HistoryPanel blockId={null} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('handles error from getBlockHistory without crashing', async () => {
    setupInvokeRouter({
      get_block_history: () => {
        throw new Error('network failure')
      },
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    await waitFor(() => {
      expect(screen.getByText('No history for this block')).toBeInTheDocument()
    })

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('history.loadFailed'))
    })
  })

  // A late response from a superseded blockId must NOT repopulate
  // the list after the panel has already switched to a different block.
  it('drops a stale response after blockId changes (#2256 stale-guard)', async () => {
    // Block A's fetch stays pending until we release it — after the panel has
    // already switched to block B and rendered B's entry.
    let resolveBlockA: (page: unknown) => void = () => {}
    const blockAPage = new Promise((resolve) => {
      resolveBlockA = resolve
    })

    mockedInvoke.mockImplementation((cmd: unknown, args?: unknown) => {
      if (cmd === 'get_block_history') {
        const a = args as { blockId: string }
        if (a.blockId === 'BLOCK_A') return blockAPage
        // Block B resolves immediately with its own entry.
        return Promise.resolve({
          items: [makeHistoryEntry(2, 'edit_block', { to_text: 'block-B content' })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        })
      }
      return Promise.resolve(null)
    })

    const { rerender } = render(<HistoryPanel blockId="BLOCK_A" />)

    // Switch to block B before A resolves → new generation.
    rerender(<HistoryPanel blockId="BLOCK_B" />)
    expect(await screen.findByText('block-B content')).toBeInTheDocument()

    // Now release the stale block-A response and flush it through the hook.
    await act(async () => {
      resolveBlockA({
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'stale block-A content' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    // The stale block-A entry must be dropped; block B's list stays intact.
    expect(screen.queryByText('stale block-A content')).not.toBeInTheDocument()
    expect(screen.getByText('block-B content')).toBeInTheDocument()
  })

  it('handles malformed JSON payload gracefully', async () => {
    const page = {
      items: [
        {
          device_id: 'DEVICE01',
          seq: 1,
          op_type: 'edit_block',
          payload: '{invalid json!!!',
          created_at: '2025-01-15T12:00:00Z',
        },
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText(t('history.opTypeEdit'), BADGE)).toBeInTheDocument()
    // Malformed payload ⇒ rawContent === null ⇒ row not expandable.
    // Non-restorable rows render but are not interactive (no aria-expanded).
    expect(screen.getByTestId('block-history-row-0')).not.toHaveAttribute('aria-expanded')
  })

  it('handles payload without to_text field', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { some_other_field: 'value' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText(t('history.opTypeEdit'), BADGE)).toBeInTheDocument()
    // Non-restorable rows render but are not interactive (no aria-expanded).
    expect(screen.getByTestId('block-history-row-0')).not.toHaveAttribute('aria-expanded')
  })

  it('shows error toast when restore fails', async () => {
    const user = userEvent.setup()
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'some content' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({
      get_block_history: () => page,
      get_block: () => ({ id: 'BLOCK001', block_type: 'content', content: 'snapshot' }),
      edit_block: () => {
        throw new Error('edit failed')
      },
      compute_block_vs_current_diff: () => [],
      compute_edit_diff: () => [],
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    const row = await screen.findByTestId('block-history-row-0')
    await user.click(row)
    const restoreBtn = await screen.findByTestId('block-history-restore-0')
    await user.click(restoreBtn)

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to revert')
    })
  })

  it('names the paired device a change came from', async () => {
    const page = {
      items: [
        makeHistoryEntry(
          1,
          'edit_block',
          { to_text: 'content' },
          1736942400000,
          'XY987654AABBCCDD',
          true,
        ),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    await screen.findByText(t('history.opTypeEdit'), BADGE)
    expect(screen.getByText(truncateId('XY987654AABBCCDD'))).toBeInTheDocument()
  })

  // -- Op-type filter bar -------------------------------------------

  it('renders the op-type filter bar', async () => {
    setupInvokeRouter({ get_block_history: () => emptyPage })

    render(<HistoryPanel blockId="BLOCK001" />)

    const select = await screen.findByRole('combobox', { name: /Filter by kind of change/ })
    expect(select).toBeInTheDocument()
  })

  it('filters entries by op type when filter is changed', async () => {
    const user = userEvent.setup()
    // The backend now applies `opTypeFilter` in SQL,
    // so the mock returns the already-filtered set when the filter is
    // active. This test exercises the post-filter UX (only edit_block
    // rows visible) end-to-end through the new IPC contract.
    const allRows = [
      makeHistoryEntry(1, 'edit_block', { to_text: 'edited' }, 1736942400000),
      makeHistoryEntry(2, 'create_block', { block_type: 'content' }, 1736848800000),
      makeHistoryEntry(3, 'edit_block', { to_text: 'another edit' }, 1736762400000),
    ]
    setupInvokeRouter({
      get_block_history: (args) => {
        const a = args as Record<string, unknown>
        const filter = a['opTypeFilter'] as string | null
        const items = filter ? allRows.filter((e) => e.op_type === filter) : allRows
        return { items, next_cursor: null, has_more: false }
      },
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText('edited')).toBeInTheDocument()
    expect(screen.getByText(t('history.opTypeCreate'), BADGE)).toBeInTheDocument()
    expect(screen.getByText('another edit')).toBeInTheDocument()

    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })
    await user.selectOptions(select, 'edit_block')

    await waitFor(() => {
      expect(screen.queryByText(t('history.opTypeCreate'), BADGE)).not.toBeInTheDocument()
    })
    expect(screen.getByText('edited')).toBeInTheDocument()
    expect(screen.getByText('another edit')).toBeInTheDocument()
  })

  it('shows empty state when filter produces zero results', async () => {
    const user = userEvent.setup()
    // Empty state now comes from the backend
    // returning an empty page (no JS post-filter), so the mock honours
    // the `opTypeFilter` arg.
    const allRows = [makeHistoryEntry(1, 'edit_block', { to_text: 'edited' }, 1736942400000)]
    setupInvokeRouter({
      get_block_history: (args) => {
        const a = args as Record<string, unknown>
        const filter = a['opTypeFilter'] as string | null
        const items = filter ? allRows.filter((e) => e.op_type === filter) : allRows
        return { items, next_cursor: null, has_more: false }
      },
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    await screen.findByText('edited')

    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })
    await user.selectOptions(select, 'create_block')

    await waitFor(() => {
      expect(screen.getByText('No history for this block')).toBeInTheDocument()
    })
    expect(screen.queryByText('edited')).not.toBeInTheDocument()
  })

  // Selecting a filter must trigger a refetch with
  // `opTypeFilter` forwarded into the IPC args, NOT a JS post-filter.
  it('passes opTypeFilter into get_block_history when the filter changes', async () => {
    const user = userEvent.setup()
    setupInvokeRouter({ get_block_history: () => emptyPage })

    render(<HistoryPanel blockId="BLOCK001" />)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_block_history', {
        blockId: 'BLOCK001',
        opTypeFilter: null,
        cursor: null,
        limit: 50,
      })
    })

    const select = screen.getByRole('combobox', { name: /Filter by kind of change/ })
    await user.selectOptions(select, 'edit_block')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_block_history', {
        blockId: 'BLOCK001',
        opTypeFilter: 'edit_block',
        cursor: null,
        limit: 50,
      })
    })
  })

  // Regression guard — when the backend returns 50
  // already-filtered rows, the FE must NOT drop any (no post-filter).
  it('does not drop rows from a backend page (filter is SQL-side)', async () => {
    // Backend simulation: 50 already-filtered rows returned for the
    // active filter. This mirrors the real backend behaviour after the
    // SQL-level filter lands.
    const filteredItems = Array.from({ length: 50 }, (_, i) =>
      makeHistoryEntry(
        50 - i,
        'edit_block',
        { to_text: `edit-${50 - i}` },
        Date.parse(`2025-01-${String(50 - i).padStart(2, '0')}T00:00:00Z`),
      ),
    )
    setupInvokeRouter({
      get_block_history: () => ({
        items: filteredItems,
        next_cursor: 'page2',
        has_more: true,
        total_count: null,
      }),
    })

    render(<HistoryPanel blockId="BLOCK001" />)

    // All 50 rows render — none are silently dropped.
    await waitFor(() => {
      expect(screen.getAllByText(t('history.opTypeEdit'), BADGE)).toHaveLength(50)
    })
    // Load More is shown because backend reports has_more=true.
    expect(screen.getByRole('button', { name: /Load more/i })).toBeInTheDocument()
  })

  // -- Rich content rendering ----------------------------------------

  it('renders content through renderRichContent for rich preview', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'edit_block', { to_text: 'Updated content' }, 1736942400000)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText('Updated content')).toBeInTheDocument()
    const preview = screen.getByText('Updated content').closest('.history-item-preview')
    expect(preview).toHaveClass('line-clamp-2')
  })

  // -- Property op display -----------------------------------------

  it('renders set_property with formatted property name and value', async () => {
    const page = {
      items: [
        makeHistoryEntry(
          1,
          'set_property',
          { key: 'due_date', value_date: '2020-04-15' },
          1736942400000,
        ),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText(t('history.opTypeSetProperty'), BADGE)).toBeInTheDocument()
    expect(screen.getByText(/Due Date/)).toBeInTheDocument()
    expect(screen.getByText('Due Date → Apr 15, 2020')).toBeInTheDocument()
  })

  it('renders delete_property with formatted property name without value', async () => {
    const page = {
      items: [makeHistoryEntry(1, 'delete_property', { key: 'due_date' }, 1736942400000)],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    setupInvokeRouter({ get_block_history: () => page })

    render(<HistoryPanel blockId="BLOCK001" />)

    expect(await screen.findByText(t('history.opTypeDeleteProperty'), BADGE)).toBeInTheDocument()
    expect(screen.getByText('Due Date')).toBeInTheDocument()
  })

  // ===========================================================================
  // Sub-fix 4: restore success toast carries an Undo action that
  // Round-trips the block back to its pre-restore content. Part B
  // preserves this contract — the in-panel flow is the new primary path.
  // ===========================================================================
  describe(' restore Undo round-trip (in-panel flow)', () => {
    it('attaches an Undo action to the success toast that takes back the text and the defaults', async () => {
      const user = userEvent.setup()
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'Old content' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      setupInvokeRouter({
        get_block_history: () => page,
        get_block: () => ({
          id: 'BLOCK001',
          block_type: 'content',
          content: 'CURRENT TEXT',
        }),
        // The text, and the default a tag in it brought.
        edit_block: (args) => ({
          id: 'BLOCK001',
          block_type: 'content',
          content: 'whatever',
          op_refs: (args['baseText'] === null ? [7, 8] : [9, 10]).map((seq) => ({
            device_id: 'D',
            seq,
          })),
        }),
        undo_ops: () => [],
        compute_block_vs_current_diff: () => [],
        compute_edit_diff: () => [],
      })

      render(<HistoryPanel blockId="BLOCK001" />)

      const row = await screen.findByTestId('block-history-row-0')
      await user.click(row)
      const restoreBtn = await screen.findByTestId('block-history-restore-0')
      await user.click(restoreBtn)

      let undoOnClick: (() => void) | undefined
      await waitFor(() => {
        const calls = vi.mocked(toast.success).mock.calls
        const lastCall = calls.find((c) => c[0] === 'Reverted successfully')
        expect(lastCall).toBeDefined()
        const opts = lastCall?.[1] as { action?: { label: string; onClick: () => void } }
        expect(opts?.action?.label).toBe('Undo')
        undoOnClick = opts?.action?.onClick
      })

      // The default the undo takes back leaves the open page's chips too.
      const heard = vi.fn()
      const unregister = registerPropertyChangeTarget(heard)
      undoOnClick?.()

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK001',
          toText: 'CURRENT TEXT',
          baseText: 'Old content',
        })
        // The defaults of both writes, and neither text.
        expect(mockedInvoke).toHaveBeenCalledWith('undo_ops', {
          ops: [
            { device_id: 'D', seq: 10 },
            { device_id: 'D', seq: 8 },
          ],
        })
      })

      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith('Restore undone')
      })
      unregister()
      expect(heard).toHaveBeenCalledExactlyOnceWith({ block_id: 'BLOCK001', changed_keys: [] })
    })

    it('omits the Undo action when the pre-restore snapshot fails to load', async () => {
      const user = userEvent.setup()
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'Old content' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      setupInvokeRouter({
        get_block_history: () => page,
        get_block: () => {
          throw new Error('block not found')
        },
        edit_block: () => ({
          id: 'BLOCK001',
          block_type: 'content',
          content: 'Old content',
          // EditBlock resolves WithOps<BlockRow>; the restore threads
          // these refs into the undo store (ref-addressed undo entry).
          op_refs: [{ device_id: 'DEVICE01', seq: 77 }],
        }),
        undo_ops: () => [],
        compute_block_vs_current_diff: () => [],
        compute_edit_diff: () => [],
      })

      render(<HistoryPanel blockId="BLOCK001" />)

      const row = await screen.findByTestId('block-history-row-0')
      await user.click(row)
      const restoreBtn = await screen.findByTestId('block-history-restore-0')
      await user.click(restoreBtn)

      // Toast still fires, but with no action option (single arg call form).
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith('Reverted successfully')
      })
    })
  })

  // ===========================================================================
  // Findings 39 + 40 — restore goes through the raw `editBlock` IPC, which
  // bypasses the page store. The panel must (39) patch the mounted page
  // store that owns the block so the restored content is visible immediately
  // (and a later roving-editor mount doesn't flush the stale content back
  // over the restore), and (40) clear the page's redo via
  // `useUndoStore.onNewAction` — restore is a new user mutation, so the
  // stale redoStack must not survive it.
  // ===========================================================================
  describe('restore updates the mounted page store and undo anchors', () => {
    /** `joined` is what another write put after the text a save with a base lands on. */
    function setupRestoreFixture(joined = '', seqs = [77]) {
      const page = {
        items: [makeHistoryEntry(1, 'edit_block', { to_text: 'Old content' })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      setupInvokeRouter({
        get_block_history: () => page,
        get_block: () => ({ id: 'BLOCK001', block_type: 'content', content: 'Current text' }),
        edit_block: (args) => ({
          id: 'BLOCK001',
          block_type: 'content',
          content: `${String(args['toText'])}${args['baseText'] === null ? '' : joined}`,
          // EditBlock resolves WithOps<BlockRow>; the restore threads
          // these refs into the undo store (ref-addressed undo entry).
          op_refs: seqs.map((seq) => ({ device_id: 'DEVICE01', seq })),
        }),
        undo_ops: () => [],
        compute_block_vs_current_diff: () => [],
        compute_edit_diff: () => [],
      })
    }

    function renderWithPageStore() {
      render(
        <PageBlockStoreProvider pageId="PAGE_1">
          <HistoryPanel blockId="BLOCK001" />
        </PageBlockStoreProvider>,
      )
      const store = getPageStore('PAGE_1')
      if (!store) throw new Error('page store not registered')
      act(() => {
        store.setState({
          blocks: [makeBlock({ id: 'BLOCK001', content: 'Current text', page_id: 'PAGE_1' })],
          loading: false,
        })
      })
      return store
    }

    async function clickRestore() {
      const user = userEvent.setup()
      const row = await screen.findByTestId('block-history-row-0')
      await user.click(row)
      const restoreBtn = await screen.findByTestId('block-history-restore-0')
      await user.click(restoreBtn)
    }

    it('applies the restored content to the page store owning the block (finding 39)', async () => {
      setupRestoreFixture()
      const store = renderWithPageStore()

      await clickRestore()

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK001',
          toText: 'Old content',
          baseText: null,
        })
      })

      // The visible block (store content) must reflect the restore — not the
      // stale pre-restore content that a later editor mount would flush back.
      await waitFor(() => {
        expect(store.getState().blocksById.get('BLOCK001')?.content).toBe('Old content')
      })
      expect(store.getState().blocks[0]?.content).toBe('Old content')
    })

    it('resets the page undo/redo anchors after a restore (finding 40)', async () => {
      setupRestoreFixture()
      renderWithPageStore()
      // Simulate a prior Ctrl+Z: positional anchor at depth 1 with a stale
      // redo entry that a Ctrl+Y would otherwise replay over the restore.
      useUndoStore.setState({
        pages: new Map([
          [
            'PAGE_1',
            {
              undoStack: [],
              redoStack: [{ device_id: 'DEVICE01', seq: 9 }],
              redoGroupSizes: [1],
            },
          ],
        ]),
      })

      await clickRestore()

      await waitFor(() => {
        expect(useUndoStore.getState().pages.get('PAGE_1')).toEqual({
          // The restore edit becomes the next undo target, addressed
          // by the op ref the edit_block response carried.
          undoStack: [{ refs: [{ device_id: 'DEVICE01', seq: 77 }], at: expect.any(Number) }],
          redoStack: [],
          redoGroupSizes: [],
        })
      })
    })

    it('toast Undo keeps what another write added after the restore', async () => {
      setupRestoreFixture(' from the peer')
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
      onTestFinished(() => {
        useSpaceStore.setState({ currentSpaceId: null })
      })
      const store = renderWithPageStore()
      const names = vi.fn()
      onTestFinished(subscribeToNameChanges(names))

      await clickRestore()
      const undo = await waitFor(() => {
        const call = vi
          .mocked(toast.success)
          .mock.calls.find((c) => c[0] === 'Reverted successfully')
        const opts = call?.[1] as { action?: { onClick: () => void } } | undefined
        if (!opts?.action) throw new Error('no Undo offered')
        return opts.action.onClick
      })
      undo()

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK001',
          toText: 'Current text',
          baseText: 'Old content',
        })
      })
      await waitFor(() => {
        expect(store.getState().blocksById.get('BLOCK001')?.content).toBe(
          'Current text from the peer',
        )
      })
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Restore undone'))
      expect(names, 'the block is no page to rename').not.toHaveBeenCalled()
    })

    it.each([
      // See above: the toast-Undo edit is itself ref-addressed.
      {
        seqs: [77],
        undoStack: [{ refs: [{ device_id: 'DEVICE01', seq: 77 }], at: expect.any(Number) }],
      },
      // Defaults it took back are no step to undo again.
      { seqs: [77, 78], undoStack: [] },
    ])(
      'toast Undo re-applies the snapshot to the store: ops $seqs',
      async ({ seqs, undoStack }) => {
        setupRestoreFixture('', seqs)
        const store = renderWithPageStore()

        await clickRestore()

        let undoOnClick: (() => void) | undefined
        await waitFor(() => {
          const calls = vi.mocked(toast.success).mock.calls
          const lastCall = calls.find((c) => c[0] === 'Reverted successfully')
          expect(lastCall).toBeDefined()
          const opts = lastCall?.[1] as { action?: { label: string; onClick: () => void } }
          undoOnClick = opts?.action?.onClick
          expect(undoOnClick).toBeDefined()
        })

        // Re-seed stale undo state between restore and its toast-Undo so the
        // second raw editBlock is verified to reset it too.
        useUndoStore.setState({
          pages: new Map([
            [
              'PAGE_1',
              {
                undoStack: [],
                redoStack: [{ device_id: 'DEVICE01', seq: 9 }],
                redoGroupSizes: [1],
              },
            ],
          ]),
        })

        undoOnClick?.()

        await waitFor(() => {
          expect(store.getState().blocksById.get('BLOCK001')?.content).toBe('Current text')
        })
        await waitFor(() => {
          expect(useUndoStore.getState().pages.get('PAGE_1')).toEqual({
            undoStack,
            redoStack: [],
            redoGroupSizes: [],
          })
        })
      },
    )
  })

  // ===========================================================================
  // Part B keyboard browse — ↓/↑/Enter on the list.
  // ===========================================================================
  describe('keyboard browse', () => {
    function setupKeyboardFixture() {
      const page = {
        items: [
          makeHistoryEntry(3, 'edit_block', { to_text: 'newest' }, 1737115200000),
          makeHistoryEntry(2, 'edit_block', { to_text: 'middle' }, 1737028800000),
          makeHistoryEntry(1, 'edit_block', { to_text: 'oldest' }, 1736942400000),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }
      setupInvokeRouter({
        get_block_history: () => page,
        get_block: () => ({ id: 'BLOCK001', block_type: 'content', content: 'live' }),
        edit_block: () => withOps({ id: 'BLOCK001', block_type: 'content', content: 'newest' }),
        compute_block_vs_current_diff: () => [],
        compute_edit_diff: () => [],
      })
    }

    it('ArrowDown auto-expands the next row and collapses the previous one', async () => {
      const user = userEvent.setup()
      setupKeyboardFixture()

      render(<HistoryPanel blockId="BLOCK001" />)

      const list = await screen.findByTestId('history-panel-list')
      // Focus the list so the keydown handler fires.
      list.focus()

      await user.keyboard('{ArrowDown}')
      // First press from a "no expansion" state expands index 0 (newest).
      await waitFor(() => {
        expect(screen.getByTestId('block-history-panel-0')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowDown}')
      await waitFor(() => {
        // Previously-expanded panel must collapse.
        expect(screen.queryByTestId('block-history-panel-0')).not.toBeInTheDocument()
        expect(screen.getByTestId('block-history-panel-1')).toBeInTheDocument()
      })
    })

    it('ArrowDown steps through two devices’ edits that share a seq, each with its own diff', async () => {
      const user = userEvent.setup()
      const local = makeHistoryEntry(7, 'edit_block', { to_text: 'from here' }, 1737115200000)
      const peer = {
        ...makeHistoryEntry(7, 'edit_block', { to_text: 'from the peer' }, 1737028800000),
        device_id: 'DEVICE02',
      }
      setupInvokeRouter({
        get_block_history: () => ({
          items: [local, peer],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }),
        compute_block_vs_current_diff: () => [],
        compute_edit_diff: () => [],
      })

      render(<HistoryPanel blockId="BLOCK001" />)
      const list = await screen.findByTestId('history-panel-list')
      list.focus()

      await user.keyboard('{ArrowDown}')
      expect(await screen.findByTestId('block-history-panel-0')).toBeInTheDocument()
      expect(screen.queryByTestId('block-history-panel-1')).not.toBeInTheDocument()

      await user.keyboard('{ArrowDown}')
      expect(await screen.findByTestId('block-history-panel-1')).toBeInTheDocument()
      expect(screen.queryByTestId('block-history-panel-0')).not.toBeInTheDocument()

      // A mouse open loads the row's own diff and scrolls to it, not to its seq twin.
      const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
      await user.click(screen.getByTestId('block-history-row-0'))
      await user.click(screen.getByTestId('block-history-row-1'))
      expect(scrolled.mock.contexts.map((el) => (el as HTMLElement).dataset['entryKey'])).toEqual([
        'DEVICE01:7',
        'DEVICE02:7',
      ])
      expect(scrolled).toHaveBeenLastCalledWith({ block: 'nearest' })
      scrolled.mockRestore()
      await waitFor(() => {
        expect(
          mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'compute_edit_diff').map(([, a]) => a),
        ).toEqual([
          { deviceId: 'DEVICE01', seq: 7 },
          { deviceId: 'DEVICE02', seq: 7 },
        ])
      })
    })

    it('a second click collapses the row, and a third keeps the diff it loaded', async () => {
      const user = userEvent.setup()
      setupKeyboardFixture()
      render(<HistoryPanel blockId="BLOCK001" />)
      const row = await screen.findByTestId('block-history-row-1')
      const diffsLoaded = () =>
        mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'compute_edit_diff').length

      await user.click(row)
      expect(screen.getByTestId('block-history-panel-1')).toBeInTheDocument()
      await waitFor(() => expect(diffsLoaded()).toBe(1))

      await user.click(row)
      expect(screen.queryByTestId('block-history-panel-1')).not.toBeInTheDocument()

      await user.click(row)
      expect(screen.getByTestId('block-history-panel-1')).toBeInTheDocument()
      expect(diffsLoaded()).toBe(1)
    })

    it('a filter change collapses the open row', async () => {
      const user = userEvent.setup()
      setupKeyboardFixture()
      render(<HistoryPanel blockId="BLOCK001" />)
      await user.click(await screen.findByTestId('block-history-row-1'))
      expect(screen.getByTestId('block-history-panel-1')).toBeInTheDocument()

      await user.selectOptions(
        screen.getByRole('combobox', { name: /Filter by kind of change/ }),
        'edit_block',
      )
      expect(await screen.findByTestId('block-history-row-1')).toBeInTheDocument()
      expect(screen.queryByTestId('block-history-panel-1')).not.toBeInTheDocument()
    })

    it('ArrowUp moves focus / expansion to the previous row', async () => {
      const user = userEvent.setup()
      setupKeyboardFixture()

      render(<HistoryPanel blockId="BLOCK001" />)

      const list = await screen.findByTestId('history-panel-list')
      list.focus()

      await user.keyboard('{ArrowDown}')
      await user.keyboard('{ArrowDown}')
      await waitFor(() => {
        expect(screen.getByTestId('block-history-panel-1')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowUp}')
      await waitFor(() => {
        expect(screen.queryByTestId('block-history-panel-1')).not.toBeInTheDocument()
        expect(screen.getByTestId('block-history-panel-0')).toBeInTheDocument()
      })
    })

    it('Enter on the focused row triggers restore (no dialog)', async () => {
      const user = userEvent.setup()
      setupKeyboardFixture()

      render(<HistoryPanel blockId="BLOCK001" />)

      const list = await screen.findByTestId('history-panel-list')
      list.focus()

      await user.keyboard('{ArrowDown}')
      await waitFor(() => {
        expect(screen.getByTestId('block-history-panel-0')).toBeInTheDocument()
      })

      await user.keyboard('{Enter}')

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK001',
          toText: 'newest',
          baseText: null,
        })
      })
      // No dialog gets in the way of the keyboard flow.
      expect(screen.queryByText('Restore to this version?')).not.toBeInTheDocument()
    })

    // Regression guard — arrow-key navigation must move DOM
    // focus to the newly-expanded row's `Restore` button (focus follows
    // state). Before the fix, `↓`/`↑` updated `expandedKey` but left
    // focus on the originally-focused row, so a subsequent `Enter`
    // double-fired: the row's own `handleRowKeyDown` toggled the
    // originally-focused row's expansion AND the panel handler restored
    // the visually-expanded (different!) row. Existing tests masked the
    // bug by focusing the `<ul>` itself rather than a specific row.
    it('moves DOM focus to the expanded row’s Restore button on ArrowDown', async () => {
      const user = userEvent.setup()
      setupKeyboardFixture()

      render(<HistoryPanel blockId="BLOCK001" />)

      const list = await screen.findByTestId('history-panel-list')
      list.focus()

      // First ArrowDown expands index 0 and focuses its Restore button.
      await user.keyboard('{ArrowDown}')
      await waitFor(() => {
        expect(screen.getByTestId('block-history-panel-0')).toBeInTheDocument()
      })
      const firstRestoreBtn = screen.getByTestId('block-history-restore-0')
      await waitFor(() => {
        expect(document.activeElement).toBe(firstRestoreBtn)
      })

      // Second ArrowDown moves expansion AND focus to the next row.
      await user.keyboard('{ArrowDown}')
      await waitFor(() => {
        expect(screen.queryByTestId('block-history-panel-0')).not.toBeInTheDocument()
        expect(screen.getByTestId('block-history-panel-1')).toBeInTheDocument()
      })
      const secondRestoreBtn = screen.getByTestId('block-history-restore-1')
      await waitFor(() => {
        expect(document.activeElement).toBe(secondRestoreBtn)
      })

      // Enter pressed while focus is on the EXPANDED row's button must
      // restore that row's content exactly once — never the row that
      // was originally focused before the arrow keys fired.
      await user.keyboard('{Enter}')
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('edit_block', {
          blockId: 'BLOCK001',
          toText: 'middle', // seq=2, index 1 in the fixture
          baseText: null,
        })
      })
      // Crucially: the ORIGINALLY-focused row (seq=3 / 'newest') is
      // NOT restored — this was the symptom of the pre-fix bug.
      const editBlockCalls = mockedInvoke.mock.calls.filter((c) => c[0] === 'edit_block')
      expect(editBlockCalls.every((c) => (c[1] as { toText: string }).toText !== 'newest')).toBe(
        true,
      )
    })
  })
})
