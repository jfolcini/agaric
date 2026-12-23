/**
 * Tests for RescheduleDropZone component.
 *
 * Validates:
 *  1. Renders children content
 *  2. Shows visual feedback (ring) on drag over with correct MIME type
 *  3. Calls setDueDate on drop with correct blockId and dateStr
 *  4. Shows success toast on successful drop
 *  5. Shows error toast when setDueDate fails
 *  6. Ignores drag events without the reschedule MIME type
 *  7. Has no a11y violations
 */

import { createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

// ── Mock logger ────────────────────────────────────────────────────────
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// ── Mock tauri setDueDate ──────────────────────────────────────────────
const mockSetDueDate = vi.hoisted(() => vi.fn())
const mockGetBlock = vi.hoisted(() => vi.fn())
const mockSetScheduledDate = vi.hoisted(() => vi.fn())
// `useBlockReschedule` calls the generated bindings directly, so the
// seam this suite stubs is `commands.*`, not the retired hand-written
// wrapper. Spreading `actual.commands` keeps every other command real, and
// the stubs resolve the `{ status, data }` envelope so the production
// `unwrap` runs for real instead of being bypassed by a wrapper-level mock.
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setDueDate: (...args: unknown[]) => mockSetDueDate(...args),
      getBlock: (...args: unknown[]) => mockGetBlock(...args),
      setScheduledDate: (...args: unknown[]) => mockSetScheduledDate(...args),
    },
  }
})

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

import { RESCHEDULE_DRAG_TYPE, RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { announce } from '@/lib/announcer'

const mockedAnnounce = vi.mocked(announce)

beforeEach(() => {
  vi.clearAllMocks()
  mockSetDueDate.mockResolvedValue({ status: 'ok', data: {} })
  mockSetScheduledDate.mockResolvedValue({ status: 'ok', data: {} })
  mockGetBlock.mockResolvedValue({
    status: 'ok',
    data: { due_date: '2025-01-10', scheduled_date: null },
  })
})

/** Helper to create a mock DataTransfer with the reschedule MIME type. */
function makeDataTransfer(blockId: string) {
  const data: Record<string, string> = {
    [RESCHEDULE_DRAG_TYPE]: blockId,
  }
  return {
    types: [RESCHEDULE_DRAG_TYPE],
    getData: (type: string) => data[type] ?? '',
    setData: vi.fn(),
    dropEffect: 'none',
    effectAllowed: 'uninitialized',
  }
}

/** Helper to create a DataTransfer without the reschedule MIME type. */
function makeIrrelevantDataTransfer() {
  return {
    types: ['text/plain'],
    getData: () => '',
    setData: vi.fn(),
    dropEffect: 'none',
    effectAllowed: 'uninitialized',
  }
}

describe('RescheduleDropZone', () => {
  // 1. Renders children content
  it('renders children', () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <div data-testid="child-content">Day content here</div>
      </RescheduleDropZone>,
    )

    expect(screen.getByTestId('child-content')).toBeInTheDocument()
    expect(screen.getByText('Day content here')).toBeInTheDocument()
  })

  it('renders with the correct data-testid', () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    expect(screen.getByTestId('reschedule-drop-zone-2025-01-15')).toBeInTheDocument()
  })

  // 2. Shows visual feedback on drag over
  it('shows visual feedback (ring) on dragOver with correct MIME type', () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')

    fireEvent.dragOver(zone, { dataTransfer: makeDataTransfer('block-1') })

    expect(zone.className).toContain('ring-2')
    expect(zone.className).toContain('ring-ring')
  })

  it('clears visual feedback on dragLeave', () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')

    // Drag over to show the highlight
    fireEvent.dragOver(zone, { dataTransfer: makeDataTransfer('block-1') })
    expect(zone.className).toContain('ring-2')

    // happy-dom's drag event drops a `relatedTarget` given in its init.
    const leaveFor = (relatedTarget: Element) => {
      const leave = createEvent.dragLeave(zone, { dataTransfer: makeDataTransfer('block-1') })
      Object.defineProperty(leave, 'relatedTarget', { value: relatedTarget })
      fireEvent(zone, leave)
    }
    // Moving onto a child is not leaving.
    leaveFor(screen.getByText('Content'))
    expect(zone.className).toContain('ring-2')

    leaveFor(document.body)
    expect(zone.className).not.toContain('ring-2')
  })

  // 3. Calls setDueDate on drop with correct blockId and dateStr
  it('calls setDueDate on drop with correct blockId and dateStr', async () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')

    fireEvent.dragOver(zone, { dataTransfer: makeDataTransfer('block-abc') })
    // `fireEvent` returns false for an event whose default was prevented.
    expect(fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-abc') })).toBe(false)
    expect(zone.className).not.toContain('ring-2')

    await waitFor(() => {
      expect(mockSetDueDate).toHaveBeenCalledWith('block-abc', '2025-01-15')
    })
  })

  // 4. Shows success toast on successful drop
  it('shows success toast after successful reschedule', async () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-1') })

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(expect.stringContaining('2025-01-15'))
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  // 5. Shows error toast when setDueDate fails
  it('shows error toast when setDueDate rejects', async () => {
    mockSetDueDate.mockRejectedValueOnce(new Error('Network error'))

    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-fail') })

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to reschedule task')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  // 6. Ignores drag events without the reschedule MIME type
  it('does not show highlight for unrelated drag types', () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.dragOver(zone, { dataTransfer: makeIrrelevantDataTransfer() })

    expect(zone.className).not.toContain('ring-2')
  })

  it('does not call setDueDate when drop has no blockId data', async () => {
    // fake timers: deterministic negative-path assertion. The handler early-returns
    // synchronously when blockId is empty, but fake timers + advance keep the
    // assertion robust against future refactors that introduce awaitable work.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(
        <RescheduleDropZone dateStr="2025-01-15">
          <span>Content</span>
        </RescheduleDropZone>,
      )

      const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')

      // Drop with the right MIME type but empty blockId
      const emptyDataTransfer = {
        types: [RESCHEDULE_DRAG_TYPE],
        getData: () => '',
        setData: vi.fn(),
        dropEffect: 'none',
        effectAllowed: 'uninitialized',
      }
      fireEvent.drop(zone, { dataTransfer: emptyDataTransfer })

      // Drain pending timers + microtasks deterministically
      await vi.advanceTimersByTimeAsync(100)
      expect(mockSetDueDate).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  // A drag that starts in a day's own rows
  describe('a row dragged from this day', () => {
    const twoDays = (first: string, second: string) => (
      <>
        <RescheduleDropZone dateStr={first}>
          <span>Task of {first}</span>
        </RescheduleDropZone>
        <RescheduleDropZone dateStr={second}>
          <span>Task of {second}</span>
        </RescheduleDropZone>
      </>
    )

    /** A drag that starts on `startDay`'s row, in zones that showed other days before. */
    function dragFrom(startDay: string) {
      const { rerender } = render(twoDays('2025-01-08', '2025-01-09'))
      rerender(twoDays('2025-01-15', '2025-01-16'))
      const data = new Map([[RESCHEDULE_DRAG_TYPE, 'block-1']])
      const dataTransfer = {
        get types() {
          return [...data.keys()]
        },
        getData: (type: string) => data.get(type) ?? '',
        setData: (type: string, value: string) => data.set(type, value),
        dropEffect: 'none',
        effectAllowed: 'uninitialized',
      }
      fireEvent.dragStart(screen.getByText(`Task of ${startDay}`), { dataTransfer })
      return dataTransfer
    }

    it('is not taken: no highlight and no date', () => {
      const dataTransfer = dragFrom('2025-01-15')
      const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
      expect(fireEvent.dragOver(zone, { dataTransfer }), 'the browser refuses the drop').toBe(true)
      expect(zone.className).not.toContain('ring-2')
      fireEvent.drop(zone, { dataTransfer })
      expect(mockGetBlock).not.toHaveBeenCalled()
      expect(mockSetDueDate).not.toHaveBeenCalled()
    })

    it('is taken by another day', async () => {
      const dataTransfer = dragFrom('2025-01-16')
      const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
      expect(fireEvent.dragOver(zone, { dataTransfer })).toBe(false)
      expect(zone.className).toContain('ring-2')
      fireEvent.drop(zone, { dataTransfer })
      await waitFor(() => expect(mockSetDueDate).toHaveBeenCalledWith('block-1', '2025-01-15'))
    })
  })

  // 7. Has no a11y violations
  it('a11y: no violations', async () => {
    const { container } = render(
      <RescheduleDropZone dateStr="2025-01-15">
        <div>Accessible content</div>
      </RescheduleDropZone>,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // 8. Calls setScheduledDate when block has only scheduled_date
  it('calls setScheduledDate when block has only scheduled_date', async () => {
    mockGetBlock.mockResolvedValueOnce({
      status: 'ok',
      data: { scheduled_date: '2025-01-10', due_date: null },
    })

    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-sched') })

    await waitFor(() => {
      expect(mockSetScheduledDate).toHaveBeenCalledWith('block-sched', '2025-01-15')
    })
    expect(mockSetDueDate).not.toHaveBeenCalled()
  })

  // 9. Calls setDueDate when block has only due_date
  it('calls setDueDate when block has only due_date', async () => {
    mockGetBlock.mockResolvedValueOnce({
      status: 'ok',
      data: { due_date: '2025-01-10', scheduled_date: null },
    })

    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-due') })

    await waitFor(() => {
      expect(mockSetDueDate).toHaveBeenCalledWith('block-due', '2025-01-15')
    })
    expect(mockSetScheduledDate).not.toHaveBeenCalled()
  })

  // 10. Calls setDueDate when block has both dates
  it('calls setDueDate when block has both dates', async () => {
    mockGetBlock.mockResolvedValueOnce({
      status: 'ok',
      data: { due_date: '2025-01-10', scheduled_date: '2025-01-08' },
    })

    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-both') })

    await waitFor(() => {
      expect(mockSetDueDate).toHaveBeenCalledWith('block-both', '2025-01-15')
    })
    expect(mockSetScheduledDate).not.toHaveBeenCalled()
  })

  // 11. Falls back to setDueDate when getBlock fails
  it('falls back to setDueDate when getBlock fails', async () => {
    mockGetBlock.mockRejectedValueOnce(new Error('Block not found'))

    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-err') })

    await waitFor(() => {
      expect(mockSetDueDate).toHaveBeenCalledWith('block-err', '2025-01-15')
    })
    expect(mockSetScheduledDate).not.toHaveBeenCalled()
  })
})
