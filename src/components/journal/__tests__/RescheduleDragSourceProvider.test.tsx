/** Tests for RescheduleDragSourceProvider: a list row dragged over days, here a week's task lists. */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock } from '@/__tests__/fixtures'
import { dragToTarget, moveOver, releasePointer } from '@/__tests__/helpers/pointer-drag'
import { BlockListItem } from '@/components/editor/BlockListItem'
import { DayTaskList } from '@/components/journal/DayTaskList'
import { RescheduleDragSourceProvider } from '@/components/journal/RescheduleDragSourceProvider'
import { RescheduleDropZone } from '@/components/journal/RescheduleDropZone'
import { moveTasks } from '@/hooks/block-value-write'
import type { PlacedTask } from '@/hooks/useBlockReschedule'
import { NO_DATE } from '@/hooks/useDropDay'
import { useIsTouch } from '@/hooks/useIsTouch'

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

let under: Element | null = null
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useIsTouch).mockReturnValue(false)
  under = null
  // The test DOM lays nothing out, so nothing is under a pointer.
  document.elementFromPoint = () => under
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
async function carry(target: Element): Promise<void> {
  under = target
  await act(async () => dragToTarget(row(), target))
  // The drag's own listeners are there once it has begun.
  await act(async () => moveOver(target))
}
const letGo = () => act(async () => releasePointer())

describe('a task dragged to a day', () => {
  it('leaves its row at half strength, follows the pointer as a card, and outlines the day', async () => {
    const { container } = renderDays()
    under = screen.getByText('Saturday')
    await act(async () => moveOver(under as Element))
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

  it('goes to No date', async () => {
    renderDays()
    await carry(screen.getByText('No date'))
    await letGo()
    expect(moveTasks).toHaveBeenCalledExactlyOnceWith([TASK], NO_DATE)
  })

  it.each(['Overdue', 'hinges'])('is where it was after a drop on %s', async (text) => {
    const { container } = renderDays()
    await carry(screen.getByText('Saturday'))
    under = screen.getAllByText(text)[0] as Element
    await act(async () => moveOver(under as Element))
    expect(container.querySelector('[data-drop-over]')).toBeNull()
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
  })

  it('is where it was after it was let go outside the window', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    // What `elementFromPoint` answers there.
    under = null
    await act(async () => moveOver(document.body))
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
  })

  // Its press is on the date chip, whose keys the row does not get.
  it('is where it was after Escape', async () => {
    const { container } = renderDays()
    const chip = row().querySelector('[data-date-kind="due"]') as HTMLElement
    under = screen.getByText('Saturday')
    await act(async () => dragToTarget(chip, under as Element))
    await act(async () => moveOver(under as Element))
    expect(zone(NEXT)).toHaveAttribute('data-drop-over')
    await act(async () => fireEvent.keyDown(chip, { key: 'Escape', code: 'Escape' }))
    expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
    expect(container.querySelector('[data-drop-over]')).toBeNull()
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
  })

  it('lands on the day that is under the pointer when it is let go, though the page moved', async () => {
    renderDays()
    await carry(screen.getByText('Saturday'))
    under = screen.getByText('No date')
    await act(async () => fireEvent.scroll(document))
    expect(zone(NO_DATE)).toHaveAttribute('data-drop-over')
    under = screen.getByText('Saturday')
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
    under = screen.getByText('Saturday')
    await act(async () => dragToTarget(calendar, under as Element))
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

  it('stays put on touch', async () => {
    vi.mocked(useIsTouch).mockReturnValue(true)
    renderDays()
    await carry(screen.getByText('Saturday'))
    expect(screen.queryByTestId('task-drag-card')).not.toBeInTheDocument()
    await letGo()
    expect(moveTasks).not.toHaveBeenCalled()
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
