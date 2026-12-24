/** Tests for RescheduleDragSourceProvider: a list row dragged over days, here a week's task lists. */

import { DndContext } from '@dnd-kit/core'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import {
  dragToTarget,
  moveOver,
  putUnderPointer,
  releasePointer,
} from '@/__tests__/helpers/pointer-drag'
import { BlockListItem } from '@/components/editor/BlockListItem'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDragSourceProvider } from '@/components/journal/RescheduleDragSourceProvider'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { moveTasks } from '@/hooks/block-value-write'
import type { PlacedTask } from '@/hooks/task-dates'
import { NO_DATE } from '@/hooks/useDropDay'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useTaskDragSource } from '@/hooks/useRescheduleDragSource'
import { t } from '@/lib/i18n'
import { collectTextNodes } from '@/lib/in-page-find/matcher'
import { LONG_PRESS_DELAY } from '@/lib/touch-press'

vi.mock('@/hooks/block-value-write', () => ({ moveTasks: vi.fn(async () => undefined) }))
vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

const DAY = '2099-01-02'
const NEXT = '2099-01-03'
const TASK: PlacedTask = {
  task: makeBlock({
    id: 'T',
    content: 'Oil the **hinges**',
    todo_state: 'TODO',
    page_id: 'P',
    due_date: '2099-01-05',
    scheduled_date: DAY,
  }),
  fields: ['scheduled_date'],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useIsTouch).mockReturnValue(false)
  putUnderPointer(null)
})

const onNavigateToPage = vi.fn()
function renderDays() {
  return render(
    <RescheduleDragSourceProvider>
      <RescheduleDropZone dateStr={DAY}>
        <DayTaskList
          label="Friday"
          titles={new Map()}
          tasks={[TASK]}
          onNavigateToPage={onNavigateToPage}
        />
      </RescheduleDropZone>
      <RescheduleDropZone dateStr={NEXT}>
        <p>Saturday</p>
      </RescheduleDropZone>
      <RescheduleDropZone dateStr={NO_DATE}>
        <p>No date</p>
      </RescheduleDropZone>
      <p>Overdue</p>
    </RescheduleDragSourceProvider>,
  )
}
const zone = (date: string) => screen.getByTestId(`reschedule-drop-zone-${date}`)
const row = () => screen.getByTestId('day-task')

/** Presses the row and carries it over `target`, still held. */
async function carry(target: Element, from: HTMLElement = row()): Promise<void> {
  putUnderPointer(from)
  await act(async () => dragToTarget(from, target))
  putUnderPointer(target)
  // The drag's own listeners are there once it has begun.
  await act(async () => moveOver(target))
}
const letGo = () => act(async () => releasePointer())

/** Escape, then letting go, once dnd-kit no longer swallows every click (50 ms). */
async function escapeAndLetGo(on: Element | Document = document): Promise<void> {
  await act(async () => fireEvent.keyDown(on, { key: 'Escape', code: 'Escape' }))
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  await letGo()
}

describe('a task dragged to a day', () => {
  it('leaves its row at half strength, follows the pointer as a card, and outlines the day', async () => {
    const { container } = renderDays()
    putUnderPointer(screen.getByText('Saturday'))
    await act(async () => moveOver(screen.getByText('Saturday')))
    expect(container.querySelector('[data-drop-over]')).toBeNull()

    await carry(screen.getByText('Saturday'))
    expect(row()).toHaveClass('opacity-50')
    expect(screen.getByTestId('task-drag-card')).toHaveTextContent('Oil the hinges')
    expect(container.querySelectorAll('[data-drop-over]')).toHaveLength(1)
    expect(zone(NEXT)).toHaveAttribute('data-drop-over')
    expect(await axe(container)).toHaveNoViolations()

    await letGo()
    expect(row()).not.toHaveClass('opacity-50')
    expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
    expect(container.querySelector('[data-drop-over]')).toBeNull()
    expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NEXT)
  })

  /** The box of the card, which dnd-kit places. */
  const cardBox = () => screen.getByTestId('task-drag-card').parentElement as HTMLElement

  it('is a card beside the pointer, which stops at the window’s right edge', async () => {
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this === row()) return new DOMRect(0, 0, 200, 80)
      if (this.matches('[data-testid="task-drag-card"]')) return new DOMRect(0, 0, 240, 30)
      return new DOMRect()
    })
    onTestFinished(() => rects.mockRestore())
    window.innerWidth = 1024
    renderDays()
    await carry(screen.getByText('Saturday'))
    // The row was pressed at 100, 40.
    expect(cardBox()).toHaveStyle({ left: '112px', top: '48px' })
    const carriedTo = async (clientX: number) => {
      await act(async () =>
        fireEvent.pointerMove(document, { isPrimary: true, clientX, clientY: 40 }),
      )
      return cardBox().style.transform
    }
    expect(await carriedTo(300)).toContain('translate3d(200px, 0px, 0)')
    // 1024 less the gap of 8, the card's 240 and where it started.
    expect(await carriedTo(1000)).toContain('translate3d(664px, 0px, 0)')
    await letGo()
  })

  it('scrolls the area at whose end it is held, only while it is held, and no box inside', async () => {
    const reach = (el: HTMLElement) => {
      el.getBoundingClientRect = () => new DOMRect(0, 0, 800, 500)
      Object.defineProperties(el, { clientHeight: { value: 500 }, scrollHeight: { value: 5000 } })
    }
    render(
      <div data-slot="scroll-area-viewport" data-testid="area">
        <div data-testid="box" style={{ overflowY: 'auto' }}>
          <RescheduleDragSourceProvider>
            <DayTaskList
              label="Overdue"
              titles={new Map()}
              tasks={[TASK]}
              onNavigateToPage={onNavigateToPage}
            />
          </RescheduleDragSourceProvider>
        </div>
      </div>,
    )
    const [area, box] = [screen.getByTestId('area'), screen.getByTestId('box')]
    reach(area)
    reach(box)
    const atTheEnd = async () => {
      await act(async () =>
        fireEvent.pointerMove(document, { isPrimary: true, clientX: 100, clientY: 499 }),
      )
      // Some frames, for either scrolling to show.
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    }
    putUnderPointer(box)
    await atTheEnd()
    expect(area.scrollTop).toBe(0)

    await carry(box)
    await atTheEnd()
    const reached = area.scrollTop
    expect(reached).toBeGreaterThan(0)
    expect(box.scrollTop).toBe(0)

    await letGo()
    await atTheEnd()
    expect(area.scrollTop).toBe(reached)
  })

  it('goes to a day from a list that is in none', async () => {
    render(
      <RescheduleDragSourceProvider>
        <DayTaskList
          label="Overdue"
          titles={new Map()}
          tasks={[TASK]}
          onNavigateToPage={onNavigateToPage}
        />
        <RescheduleDropZone dateStr={NEXT}>
          <p>Saturday</p>
        </RescheduleDropZone>
      </RescheduleDragSourceProvider>,
    )
    await carry(screen.getByText('Saturday'))
    await letGo()
    expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NEXT)
  })

  it('gives the find bar nothing to find that is not on the page', () => {
    const { container } = renderDays()
    const found = collectTextNodes(container)
    expect(found.map((node) => node.data)).toContain('Saturday')
    const hidden = found.filter((node) => node.parentElement?.style.display === 'none')
    expect(hidden.map((node) => node.data)).toEqual([])
  })

  it('goes to No date', async () => {
    renderDays()
    await carry(screen.getByText('No date'))
    await letGo()
    expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NO_DATE)
  })

  it.each(['Overdue', 'hinges'])('is where it was after a drop on %s', async (text) => {
    const { container } = renderDays()
    await carry(screen.getByText('Saturday'))
    const target = screen.getAllByText(text)[0] as Element
    putUnderPointer(target)
    await act(async () => moveOver(target))
    expect(container.querySelector('[data-drop-over]')).toBeNull()
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
  })

  it('is where it was after it was let go outside the window', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    // What `elementFromPoint` answers there.
    putUnderPointer(null)
    await act(async () => moveOver(document.body))
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
  })

  // Its press is on the date chip, whose keys the row does not get.
  it('is where it was after Escape', async () => {
    const { container } = renderDays()
    const chip = row().querySelector('[data-date-kind="due"]') as HTMLElement
    await carry(screen.getByText('Saturday'), chip)
    expect(zone(NEXT)).toHaveAttribute('data-drop-over')
    await escapeAndLetGo(chip)
    expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
    expect(container.querySelector('[data-drop-over]')).toBeNull()
    expect(moveTasks).not.toHaveBeenCalled()
    // The click that letting go over the row makes opens nothing.
    fireEvent.click(row(), { detail: 1 })
    expect(onNavigateToPage).not.toHaveBeenCalled()
  })

  it('opens from the keyboard after Escape, though letting go was no click', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    await escapeAndLetGo()
    // What Enter makes on a button.
    fireEvent.click(row(), { detail: 0 })
    expect(onNavigateToPage).toHaveBeenCalledOnce()
  })

  it('opens at a click again after Escape, though letting go was none', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    await escapeAndLetGo()
    // As a control does that keeps its press to itself (`BlockGutterControls`).
    row().addEventListener('pointerdown', (e) => e.stopPropagation())
    fireEvent.pointerDown(row())
    fireEvent.click(row(), { detail: 1 })
    expect(onNavigateToPage).toHaveBeenCalledOnce()
  })

  it('lands on the day that is under the pointer when it is let go, though the page moved', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    putUnderPointer(screen.getByText('No date'))
    await act(async () => fireEvent.scroll(document))
    expect(zone(NO_DATE)).toHaveAttribute('data-drop-over')
    putUnderPointer(screen.getByText('Saturday'))
    await letGo()
    expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NEXT)
  })

  it('is not lifted by a press in the calendar its row opened', async () => {
    renderDays()
    const button = screen.getByTestId('reschedule-btn')
    // dnd-kit swallows clicks for a moment after a drag, the one of the test before too.
    await waitFor(() => {
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'true')
    })
    const calendar = await screen.findByRole('dialog')
    await carry(screen.getByText('Saturday'), calendar)
    expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
  })

  it('is lifted only where its list says which dates put it there', async () => {
    render(
      <RescheduleDragSourceProvider>
        <ul>
          <BlockListItem
            content="Finished"
            pageId="P"
            testId="day-task"
            onClick={vi.fn()}
            onKeyDown={vi.fn()}
          />
        </ul>
        <p>Saturday</p>
      </RescheduleDragSourceProvider>,
    )
    await carry(screen.getByText('Saturday'))
    expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
    await letGo()
  })

  it('is not lifted by another drag’s view, as a page’s outline around an inline query', () => {
    const { result } = renderHook(() => useTaskDragSource(TASK), { wrapper: DndContext })
    expect(result.current.pickUp).toEqual({})
  })

  it('is lifted by its checkbox too, with a mouse', async () => {
    renderDays()
    const checkbox = row().querySelector<HTMLElement>('.task-marker') as HTMLElement
    await carry(screen.getByText('Saturday'), checkbox)
    expect(screen.getByTestId('task-drag-card')).toBeInTheDocument()
    await letGo()
  })

  describe('held by a finger', () => {
    const at = (clientX: number, clientY: number) => ({ touches: [{ clientX, clientY }] })
    beforeEach(() => {
      vi.mocked(useIsTouch).mockReturnValue(true)
      vi.useFakeTimers()
    })
    afterEach(() => vi.useRealTimers())

    /** Holds `on` past the delay and carries it over Saturday, still held. */
    async function holdAndCarry(on: HTMLElement): Promise<void> {
      putUnderPointer(on)
      await act(async () => fireEvent.touchStart(on, at(10, 20)))
      await act(async () => vi.advanceTimersByTime(LONG_PRESS_DELAY))
      putUnderPointer(screen.getByText('Saturday'))
      await act(async () => {
        fireEvent.touchMove(on, at(10, 90))
        fireEvent.pointerMove(on, { isPrimary: true, clientX: 10, clientY: 90 })
      })
    }

    it('goes to the day it is let go on', async () => {
      renderDays()
      await holdAndCarry(row())
      // Above the finger, which holds at 10, 20.
      expect(cardBox()).toHaveStyle({ left: '22px', top: '-44px' })
      expect(zone(NEXT)).toHaveAttribute('data-drop-over')
      await act(async () => fireEvent.touchEnd(row()))
      expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NEXT)
    })

    it('goes where the finger that holds it is, whatever a second one is on', async () => {
      renderDays()
      await holdAndCarry(row())
      putUnderPointer(screen.getByText('No date'))
      await act(async () => fireEvent.pointerMove(document, { isPrimary: false, clientX: 200 }))
      expect(zone(NEXT)).toHaveAttribute('data-drop-over')
      putUnderPointer(screen.getByText('Saturday'))
      await act(async () => fireEvent.touchEnd(row()))
      expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NEXT)
    })

    it('is not lifted by its checkbox, whose hold opens a menu', async () => {
      renderDays()
      const checkbox = row().querySelector<HTMLElement>('.task-marker') as HTMLElement
      await holdAndCarry(checkbox)
      expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
      await act(async () => fireEvent.touchEnd(checkbox))
      expect(moveTasks).not.toHaveBeenCalled()
    })
  })

  it('is a block by name when it has no text', async () => {
    render(
      <RescheduleDragSourceProvider>
        <DayTaskList
          label="Overdue"
          titles={new Map()}
          tasks={[{ ...TASK, task: { ...TASK.task, content: null } }]}
          onNavigateToPage={onNavigateToPage}
        />
        <p>Saturday</p>
      </RescheduleDragSourceProvider>,
    )
    await carry(screen.getByText('Saturday'))
    expect(screen.getByRole('status')).toHaveTextContent(
      t('dnd.pickedUp', { block: t('dnd.genericBlock') }),
    )
    await letGo()
  })

  it('says what is lifted by its shown text, and that a cancelled one went nowhere', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    expect(screen.getByRole('status')).toHaveTextContent('Picked up Oil the hinges.')
    await act(async () => fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' }))
    expect(screen.getByRole('status')).toHaveTextContent(
      /cancelled.*Oil the hinges|Oil the hinges.*cancelled/i,
    )
    await letGo()
  })
})
