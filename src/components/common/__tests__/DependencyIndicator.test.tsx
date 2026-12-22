/**
 * Tests for DependencyIndicator component.
 *
 * Validates:
 *  1. Shows Link2 icon when block has `blocked_by` property
 *  2. Shows nothing when block has no `blocked_by` property
 *  3. "Blocked by" names the indicator and opens on a click (an InfoPopover,
 *     so a tap reaches it too)
 *  4. axe a11y audit
 * 5. when wrapped in `BatchPropertiesProvider`,
 *     the indicator does NOT fire its own `getProperties` IPC; it reads
 *     from the provider instead.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

const mockGetProperties = vi.fn()
const mockGetBatchProperties = vi.fn()
const mockBatchResolve = vi.fn()

// `useBatchPropertyRows` (via `BatchPropertiesProvider`) calls
// `commands.getBatchProperties` from `@/lib/bindings` directly.
// `DependencyIndicator` itself is now off the hand-written
// wrapper too: its legacy fallback fetch is `commands.getProperties` and its
// title lookup is `commands.batchResolve`. All three spies therefore live on
// the bindings surface, wrapped in the `{status:'ok', data}` envelope that
// `unwrap` expects. Keeping `getProperties` on the (now unused) wrapper
// surface would have made the `not.toHaveBeenCalled()` provider-path guards
// below pass vacuously.
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      getProperties: (...args: unknown[]) =>
        mockGetProperties(...args).then((data: unknown) => ({ status: 'ok', data })),
      getBatchProperties: (...args: unknown[]) =>
        mockGetBatchProperties(...args).then((data: unknown) => ({ status: 'ok', data })),
      batchResolve: (...args: unknown[]) =>
        mockBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('lucide-react', () => ({
  Link2: (props: Record<string, unknown>) => <svg data-testid="icon-link2" {...props} />,
}))

import {
  DependencyIndicator,
  type DependencyIndicatorProps,
} from '@/components/common/DependencyIndicator'
import { BatchPropertiesProvider } from '@/hooks/useBatchPropertyRows'
import type { PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { useSpaceStore } from '@/stores/space'

function makeCache(): React.RefObject<Map<string, unknown[]>> {
  return { current: new Map() }
}

function defaultProps(overrides: Partial<DependencyIndicatorProps> = {}): DependencyIndicatorProps {
  return {
    blockId: 'B1',
    propertiesCache: makeCache() as DependencyIndicatorProps['propertiesCache'],
    ...overrides,
  }
}

describe('DependencyIndicator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetProperties.mockResolvedValue([])
    mockGetBatchProperties.mockResolvedValue({})
    mockBatchResolve.mockResolvedValue([])
    // The blocker's title is resolved in the active space.
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  })

  it('resolves the blocker in the active space, and not at all while no space is known', async () => {
    const blockedBy = {
      key: 'blocked_by',
      value_text: null,
      value_num: null,
      value_date: null,
      value_ref: 'BLOCKING_BLOCK',
    }
    mockGetProperties.mockResolvedValue([blockedBy])
    mockBatchResolve.mockResolvedValue([
      { id: 'BLOCKING_BLOCK', title: 'Fix login bug', block_type: 'block', deleted: false },
    ])

    useSpaceStore.setState({ currentSpaceId: null })
    render(<DependencyIndicator {...defaultProps()} />)
    await screen.findByTestId('dependency-indicator')
    expect(mockBatchResolve).not.toHaveBeenCalled()

    // Hydration is the trigger: the mounted indicator resolves without a remount.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    })
    await waitFor(() => {
      expect(mockBatchResolve).toHaveBeenCalledWith(['BLOCKING_BLOCK'], {
        kind: 'active',
        space_id: 'SPACE_1',
      })
    })
  })

  it('shows nothing when block has no blocked_by property', async () => {
    mockGetProperties.mockResolvedValue([
      { key: 'effort', value_text: '2h', value_num: null, value_date: null, value_ref: null },
    ])

    const { container } = render(<DependencyIndicator {...defaultProps()} />)

    // Wait for the async effect to settle
    await waitFor(() => {
      expect(mockGetProperties).toHaveBeenCalledWith('B1')
    })

    expect(screen.queryByTestId('dependency-indicator')).not.toBeInTheDocument()
    expect(container.innerHTML).toBe('')
  })

  it('shows nothing when blocked_by has no value_ref', async () => {
    mockGetProperties.mockResolvedValue([
      {
        key: 'blocked_by',
        value_text: 'some text',
        value_num: null,
        value_date: null,
        value_ref: null,
      },
    ])

    const { container } = render(<DependencyIndicator {...defaultProps()} />)

    await waitFor(() => {
      expect(mockGetProperties).toHaveBeenCalledWith('B1')
    })

    expect(screen.queryByTestId('dependency-indicator')).not.toBeInTheDocument()
    expect(container.innerHTML).toBe('')
  })

  it('shows Link2 icon when block has blocked_by property with value_ref', async () => {
    mockGetProperties.mockResolvedValue([
      {
        key: 'blocked_by',
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: 'BLOCKING_BLOCK',
      },
    ])
    mockBatchResolve.mockResolvedValue([
      { id: 'BLOCKING_BLOCK', title: 'Fix login bug', block_type: 'block', deleted: false },
    ])

    render(<DependencyIndicator {...defaultProps()} />)

    await waitFor(() => {
      expect(screen.getByTestId('dependency-indicator')).toBeInTheDocument()
    })

    expect(screen.getByTestId('icon-link2')).toBeInTheDocument()
  })

  it('shows "Blocked by: {title}" in aria-label when title is resolved', async () => {
    mockGetProperties.mockResolvedValue([
      {
        key: 'blocked_by',
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: 'BLOCKING_BLOCK',
      },
    ])
    mockBatchResolve.mockResolvedValue([
      { id: 'BLOCKING_BLOCK', title: 'Fix login bug', block_type: 'block', deleted: false },
    ])

    render(<DependencyIndicator {...defaultProps()} />)

    await waitFor(() => {
      expect(screen.getByTestId('dependency-indicator')).toHaveAttribute(
        'aria-label',
        expect.stringContaining('Blocked by'),
      )
    })

    expect(screen.getByTestId('dependency-indicator')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('Fix login bug'),
    )
  })

  it('opens "Blocked by: {title}" on a click, with no a11y violations open', async () => {
    const user = userEvent.setup()
    mockGetProperties.mockResolvedValue([
      {
        key: 'blocked_by',
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: 'BLOCKING_BLOCK',
      },
    ])
    mockBatchResolve.mockResolvedValue([
      { id: 'BLOCKING_BLOCK', title: 'Fix login bug', block_type: 'block', deleted: false },
    ])

    render(<DependencyIndicator {...defaultProps()} />)

    await user.click(await screen.findByRole('button', { name: 'Blocked by: Fix login bug' }))
    const popover = await screen.findByRole('dialog', { name: 'Blocked by: Fix login bug' })
    expect(popover).toHaveTextContent('Blocked by: Fix login bug')
    expect(await axe(popover)).toHaveNoViolations()
  })

  it('shows fallback aria-label when title resolution fails', async () => {
    mockGetProperties.mockResolvedValue([
      {
        key: 'blocked_by',
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: 'UNKNOWN_BLOCK',
      },
    ])
    mockBatchResolve.mockRejectedValue(new Error('not found'))

    render(<DependencyIndicator {...defaultProps()} />)

    await waitFor(() => {
      expect(screen.getByTestId('dependency-indicator')).toBeInTheDocument()
    })

    expect(screen.getByTestId('dependency-indicator')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('Blocked by'),
    )
  })

  describe('when the block’s properties are read again', () => {
    const cacheOf = (ref: string | null) => ({
      current: new Map([
        ['B1', ref === null ? [] : [{ key: 'blocked_by', value_ref: ref } as PropertyRow]],
      ]),
    })
    const titled = (id: string, title: string) => [{ id, title }]
    const unresolved = t('dependency.blockedByUnresolved')
    const readAgain = async (rerender: (ui: React.ReactElement) => void, ref: string | null) => {
      const calls = mockBatchResolve.mock.calls.length
      rerender(<DependencyIndicator blockId="B1" propertiesCache={cacheOf(ref)} />)
      if (ref !== null) {
        await waitFor(() => expect(mockBatchResolve).toHaveBeenCalledTimes(calls + 1))
      }
    }

    it.each([
      ['is not in the space', () => Promise.resolve([])],
      ['fails to resolve', () => Promise.reject(new Error('resolve failed'))],
      ['is still resolving', () => new Promise(() => {})],
    ])('drops the old blocker’s title when the new blocker %s', async (_case, resolveNew) => {
      mockBatchResolve.mockResolvedValueOnce(titled('OLD', 'Fix login bug'))
      const { rerender } = render(
        <DependencyIndicator blockId="B1" propertiesCache={cacheOf('OLD')} />,
      )
      await screen.findByRole('button', { name: 'Blocked by: Fix login bug' })

      mockBatchResolve.mockImplementationOnce(resolveNew)
      await readAgain(rerender, 'NEW')
      expect(await screen.findByRole('button', { name: unresolved })).toBeInTheDocument()
    })

    it('keeps the title while the same blocker resolves again, and drops it once it is gone', async () => {
      mockBatchResolve.mockResolvedValueOnce(titled('OLD', 'Fix login bug'))
      const { rerender } = render(
        <DependencyIndicator blockId="B1" propertiesCache={cacheOf('OLD')} />,
      )
      await screen.findByRole('button', { name: 'Blocked by: Fix login bug' })

      let answer: (rows: unknown[]) => void = () => {}
      mockBatchResolve.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      await readAgain(rerender, 'OLD')
      expect(screen.getByRole('button', { name: 'Blocked by: Fix login bug' })).toBeInTheDocument()

      await act(async () => answer([]))
      expect(screen.getByRole('button', { name: unresolved })).toBeInTheDocument()
    })

    it('ignores the old blocker’s title when it answers after the new one’s', async () => {
      let answerOld: (rows: unknown[]) => void = () => {}
      mockBatchResolve.mockReturnValueOnce(
        new Promise((resolve) => {
          answerOld = resolve
        }),
      )
      const { rerender } = render(
        <DependencyIndicator blockId="B1" propertiesCache={cacheOf('OLD')} />,
      )
      await screen.findByRole('button', { name: unresolved })
      mockBatchResolve.mockResolvedValueOnce(titled('NEW', 'Ship release'))
      await readAgain(rerender, 'NEW')
      await screen.findByRole('button', { name: 'Blocked by: Ship release' })

      await act(async () => answerOld(titled('OLD', 'Fix login bug')))
      expect(screen.getByRole('button', { name: 'Blocked by: Ship release' })).toBeInTheDocument()
    })

    it('goes once nothing blocks the task', async () => {
      const { rerender } = render(
        <DependencyIndicator blockId="B1" propertiesCache={cacheOf('OLD')} />,
      )
      await screen.findByTestId('dependency-indicator')

      await readAgain(rerender, null)
      await waitFor(() => {
        expect(screen.queryByTestId('dependency-indicator')).not.toBeInTheDocument()
      })
    })
  })

  it('uses cache to avoid redundant property fetches', async () => {
    const cache = makeCache() as DependencyIndicatorProps['propertiesCache']
    if (!cache) throw new Error('cache must be defined for this test')
    cache.current.set('B1', [
      {
        key: 'blocked_by',
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: 'REF1',
        value_bool: null,
      },
    ])
    mockBatchResolve.mockResolvedValue([
      { id: 'REF1', content: 'Cached task', block_type: 'block', deleted: false },
    ])

    render(<DependencyIndicator {...defaultProps({ propertiesCache: cache })} />)

    await waitFor(() => {
      expect(screen.getByTestId('dependency-indicator')).toBeInTheDocument()
    })

    // Should NOT have called getProperties since it was cached
    expect(mockGetProperties).not.toHaveBeenCalled()
  })

  it('a11y: no violations when indicator is shown', async () => {
    mockGetProperties.mockResolvedValue([
      {
        key: 'blocked_by',
        value_text: null,
        value_num: null,
        value_date: null,
        value_ref: 'BLOCK_REF',
      },
    ])
    mockBatchResolve.mockResolvedValue([
      { id: 'BLOCK_REF', content: 'Dependency task', block_type: 'block', deleted: false },
    ])

    const { container } = render(<DependencyIndicator {...defaultProps()} />)

    await waitFor(() => {
      expect(screen.getByTestId('dependency-indicator')).toBeInTheDocument()
    })

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('a11y: no violations when indicator is hidden', async () => {
    mockGetProperties.mockResolvedValue([])

    const { container } = render(<DependencyIndicator {...defaultProps()} />)

    await waitFor(() => {
      expect(mockGetProperties).toHaveBeenCalled()
    })

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // ─── provider-backed batch path ──────────────────
  describe('with BatchPropertiesProvider', () => {
    it('reads properties from the provider instead of firing per-block getProperties', async () => {
      mockGetBatchProperties.mockResolvedValue({
        B1: [
          {
            key: 'blocked_by',
            value_text: null,
            value_num: null,
            value_date: null,
            value_ref: 'BLOCKER',
          },
        ],
      })
      mockBatchResolve.mockResolvedValue([
        { id: 'BLOCKER', title: 'Blocking task', block_type: 'block', deleted: false },
      ])

      render(
        <BatchPropertiesProvider blockIds={['B1']}>
          <DependencyIndicator blockId="B1" />
        </BatchPropertiesProvider>,
      )

      await waitFor(() => {
        expect(screen.getByTestId('dependency-indicator')).toBeInTheDocument()
      })

      // Provider fired exactly one batch call.
      expect(mockGetBatchProperties).toHaveBeenCalledTimes(1)
      expect(mockGetBatchProperties).toHaveBeenCalledWith(['B1'])
      // Per-block fallback IPC is silent under the provider — regression
      // guard against future backslide to the per-row fan-out.
      expect(mockGetProperties).not.toHaveBeenCalled()
    })

    it('renders nothing when the provider has no entry for the block (no blocked_by)', async () => {
      // Provider resolves with no entry for B1 → indicator hides.
      mockGetBatchProperties.mockResolvedValue({})

      render(
        <BatchPropertiesProvider blockIds={['B1']}>
          <DependencyIndicator blockId="B1" />
        </BatchPropertiesProvider>,
      )

      // Wait for the batch to resolve (one tick is enough), then
      // confirm no indicator and no fallback IPC.
      await waitFor(() => {
        expect(mockGetBatchProperties).toHaveBeenCalled()
      })
      // Allow the loading→loaded transition to flush.
      await new Promise((r) => setTimeout(r, 0))
      expect(screen.queryByTestId('dependency-indicator')).not.toBeInTheDocument()
      expect(mockGetProperties).not.toHaveBeenCalled()
    })
  })
})
