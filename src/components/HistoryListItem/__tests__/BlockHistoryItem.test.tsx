/**
 * Tests for BlockHistoryItem — per-block history row with restore-with-preview
 * panel. The parent test file (`src/components/__tests__/HistoryListItem.test.tsx`)
 * already covers the major behaviour matrix; this file adds the
 * Phase-3b extraction's render + axe smoke coverage so the sibling
 * file is independently audited.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import type { BlockHistoryItemProps } from '@/components/HistoryListItem/BlockHistoryItem'
import { BlockHistoryItem } from '@/components/HistoryListItem/BlockHistoryItem'
import { commands } from '@/lib/bindings'
import { t } from '@/lib/i18n'

vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn(() => undefined),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn(() => undefined),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

// The compared-to-current diff fetch is invoked lazily on expand; stub
// the IPC so the effect doesn't fire a real Tauri call during the axe
// audit. The render-only tests don't expand, so this is defensive.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      computeBlockVsCurrentDiff: vi.fn(async () => ({ status: 'ok', data: [] })),
    },
  }
})

function makeEntry(
  seq: number,
  opType: string,
  payload: Record<string, unknown>,
  createdAt = 1736942400000,
  deviceId = 'DEVICE01XXXXXXXX',
  isReplicated = false,
) {
  return {
    device_id: deviceId,
    seq,
    op_type: opType,
    payload: JSON.stringify(payload),
    created_at: createdAt,
    is_replicated: isReplicated,
    is_undo: false,
    agent: null,
  }
}

function defaultProps(overrides: Partial<BlockHistoryItemProps> = {}): BlockHistoryItemProps {
  return {
    blockId: 'BLOCK01',
    entry: makeEntry(1, 'edit_block', { to_text: 'Hello world' }),
    index: 0,
    isExpanded: false,
    writes: 0,
    isLoadingDiff: false,
    diffSpans: undefined,
    onExpandToggle: vi.fn(),
    onRestore: vi.fn(),
    ...overrides,
  }
}

function renderInList(props: BlockHistoryItemProps) {
  return render(
    <ul aria-label="Block history">
      <BlockHistoryItem {...props} />
    </ul>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  // `mock*ValueOnce` queues persist across tests (clearAllMocks only resets
  // call history), so reset the diff mock to its default resolving impl to
  // keep the failure-path tests isolated.
  vi.mocked(commands.computeBlockVsCurrentDiff).mockReset().mockResolvedValue({
    status: 'ok',
    data: [],
  })
})

describe('BlockHistoryItem (extracted sibling)', () => {
  it('renders as an <li> with the test id derived from index', () => {
    renderInList(defaultProps({ index: 7 }))
    const li = screen.getByTestId('block-history-item-7')
    expect(li.tagName).toBe('LI')
  })

  it('renders the op-type badge for the entry', () => {
    renderInList(defaultProps())
    expect(screen.getByTestId('history-type-badge')).toHaveTextContent(t('history.opTypeEdit'))
  })

  it('exposes the restorable row as a button (collapsed)', () => {
    renderInList(defaultProps())
    expect(screen.getByRole('button', { expanded: false })).toBeInTheDocument()
  })

  it('renders a non-restorable row (delete_block) without a button affordance', () => {
    renderInList(defaultProps({ entry: makeEntry(1, 'delete_block', { block_id: 'BLOCK01' }) }))
    expect(screen.getByTestId('block-history-row-0')).not.toHaveAttribute('role')
  })

  // The restorable row uses the canonical focus-ring-visible utility,
  // not the legacy 2px ring.
  it('#1092: restorable row uses focus-ring-visible (no legacy 2px ring)', () => {
    renderInList(defaultProps())
    const row = screen.getByRole('button', { expanded: false })
    expect(row.className).toContain('focus-ring-visible')
    expect(row.className).not.toContain('focus-visible:ring-2')
    expect(row.className).not.toContain('focus-visible:ring-ring')
  })

  it('compares again when a restore lands while the comparison is still loading', async () => {
    let answerFirst: (() => void) | undefined
    vi.mocked(commands.computeBlockVsCurrentDiff)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerFirst = () => resolve({ status: 'ok', data: [{ tag: 'Equal', value: 'older' }] })
          }),
      )
      .mockResolvedValueOnce({ status: 'ok', data: [{ tag: 'Equal', value: 'restored' }] })
    const props = defaultProps({ isExpanded: true })
    const { rerender } = renderInList(props)

    rerender(
      <ul aria-label="Block history">
        <BlockHistoryItem {...props} writes={1} />
      </ul>,
    )
    await act(async () => answerFirst?.())
    expect(await screen.findByText('restored')).toBeInTheDocument()
    expect(screen.queryByText('older')).not.toBeInTheDocument()
  })

  it('has no a11y violations when collapsed (restorable)', async () => {
    const { container } = renderInList(defaultProps())
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations when collapsed (non-restorable)', async () => {
    const { container } = renderInList(
      defaultProps({ entry: makeEntry(1, 'delete_block', { block_id: 'BLOCK01' }) }),
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // When the compared-to-current diff fetch rejects, the row must
  // surface an inline error + retry instead of an empty diff container.
  describe('compared-to-current diff fetch failure (#1736)', () => {
    const mockedDiff = vi.mocked(commands.computeBlockVsCurrentDiff)

    it('renders an inline error + retry affordance when the fetch rejects', async () => {
      mockedDiff.mockRejectedValueOnce(new Error('ipc boom'))
      renderInList(defaultProps({ isExpanded: true }))

      await waitFor(() => {
        expect(screen.getByTestId('block-history-diff-error-0')).toBeInTheDocument()
      })
      expect(screen.getByText('Failed to load diff')).toBeInTheDocument()
      expect(screen.getByTestId('block-history-diff-retry-0')).toHaveTextContent('Retry')
    })

    it('re-fetches the diff when Retry is clicked, replacing the error with the diff', async () => {
      const user = userEvent.setup()
      // First call (initial expand) rejects → error state; every subsequent
      // call resolves with the recovered diff so the retry succeeds
      // regardless of how many times the effect fires.
      mockedDiff
        .mockReset()
        .mockResolvedValue({ status: 'ok', data: [{ tag: 'Insert', value: 'recovered' }] })
        .mockRejectedValueOnce(new Error('ipc boom'))

      renderInList(defaultProps({ isExpanded: true }))

      const retry = await screen.findByTestId('block-history-diff-retry-0')
      const callsBeforeRetry = mockedDiff.mock.calls.length
      await user.click(retry)

      await waitFor(() => {
        expect(screen.queryByTestId('block-history-diff-error-0')).not.toBeInTheDocument()
      })
      // Insert is flipped to Delete in comparedToCurrent mode,
      // so the recovered span renders inside a <del>.
      await waitFor(() => {
        expect(document.querySelector('del')?.textContent).toBe('recovered')
      })
      // Retry must trigger at least one additional fetch.
      expect(mockedDiff.mock.calls.length).toBeGreaterThan(callsBeforeRetry)
    })

    it('has no a11y violations in the error state', async () => {
      mockedDiff.mockRejectedValueOnce(new Error('ipc boom'))
      const { container } = renderInList(defaultProps({ isExpanded: true }))
      await waitFor(() => {
        expect(screen.getByTestId('block-history-diff-error-0')).toBeInTheDocument()
      })
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})
