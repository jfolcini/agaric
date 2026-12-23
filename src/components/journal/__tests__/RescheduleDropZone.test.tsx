/**
 * RescheduleDropZone: which drags it takes, and which date of the task a drop moves.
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

// The commands a drop calls, answering with the envelope `unwrap` reads.
const mockSet = vi.hoisted(() => vi.fn())
const mockGetBlock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      setPropertyBatch: (...args: unknown[]) => mockSet(...args),
      getBlock: (...args: unknown[]) => mockGetBlock(...args),
    },
  }
})

import { RESCHEDULE_DRAG_TYPE, RescheduleDropZone } from '@/components/journal/RescheduleDropZone'

/** Every block read has `dates`. */
function holds(dates: { due_date: string | null; scheduled_date: string | null }): void {
  mockGetBlock.mockImplementation(async (id: string) => ({
    status: 'ok',
    data: { id, page_id: 'P1', content: 'Ship it', ...dates },
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSet.mockResolvedValue({ status: 'ok', data: { updated: 1, op_refs: [] } })
  holds({ due_date: '2025-01-10', scheduled_date: null })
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
  // Renders children content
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

  // Shows visual feedback on drag over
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

  it('writes the day on the dropped block', async () => {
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
      expect(mockSet).toHaveBeenCalledWith(['block-abc'], 'due_date', '2025-01-15')
    })
  })

  it('names the task and its new day in a toast', async () => {
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-1') })

    await waitFor(() => {
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        '“Ship it” is due Wed, Jan 15, 2025',
        expect.anything(),
      )
    })
  })

  it('shows an error toast when the write is refused', async () => {
    mockSet.mockRejectedValueOnce(new Error('Network error'))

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
  })

  // Ignores drag events without the reschedule MIME type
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

  it('writes nothing when the drop has no blockId data', async () => {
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
      expect(mockSet).not.toHaveBeenCalled()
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
      expect(mockSet).not.toHaveBeenCalled()
    })

    it('is taken by another day', async () => {
      const dataTransfer = dragFrom('2025-01-16')
      const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
      expect(fireEvent.dragOver(zone, { dataTransfer })).toBe(false)
      expect(zone.className).toContain('ring-2')
      fireEvent.drop(zone, { dataTransfer })
      await waitFor(() =>
        expect(mockSet).toHaveBeenCalledWith(['block-1'], 'due_date', '2025-01-15'),
      )
    })
  })

  // Has no a11y violations
  it('a11y: no violations', async () => {
    const { container } = render(
      <RescheduleDropZone dateStr="2025-01-15">
        <div>Accessible content</div>
      </RescheduleDropZone>,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it.each([
    ['its scheduled date when it is the only one', null, '2025-01-10', 'scheduled_date'],
    ['its due date when it has both', '2025-01-10', '2025-01-08', 'due_date'],
  ])('moves %s', async (_name, due_date, scheduled_date, field) => {
    holds({ due_date, scheduled_date })
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-1') })

    await waitFor(() => expect(mockSet).toHaveBeenCalled())
    expect(mockSet.mock.calls).toEqual([[['block-1'], field, '2025-01-15']])
  })

  it('moves nothing, and says so, when the block cannot be read', async () => {
    mockGetBlock.mockRejectedValueOnce(new Error('Block not found'))
    render(
      <RescheduleDropZone dateStr="2025-01-15">
        <span>Content</span>
      </RescheduleDropZone>,
    )

    const zone = screen.getByTestId('reschedule-drop-zone-2025-01-15')
    fireEvent.drop(zone, { dataTransfer: makeDataTransfer('block-err') })

    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to reschedule task'),
    )
    expect(mockSet).not.toHaveBeenCalled()
  })
})
