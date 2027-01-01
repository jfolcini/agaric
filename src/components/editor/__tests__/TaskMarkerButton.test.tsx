/**
 * Tests for TaskMarkerButton: what a click sets, and the menu of all states
 * that a right-click, a hold and the menu keys open.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { TaskMarkerButton } from '@/components/editor/TaskMarkerButton'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { t } from '@/lib/i18n'
import { LONG_PRESS_DELAY } from '@/lib/touch-press'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => false) }))

/** What the row around the checkbox hears, as a list row and a block's row listen. */
const row = {
  onClick: vi.fn(),
  onKeyDown: vi.fn(),
  onTouchStart: vi.fn(),
  onTouchMove: vi.fn(),
  onContextMenu: vi.fn((e: React.MouseEvent) => e.defaultPrevented),
}
const onSetTodo = vi.fn()

function renderMarker(todoState = 'TODO') {
  render(
    <TooltipProvider>
      <div {...row}>
        <TaskMarkerButton blockId="B1" todoState={todoState} onSetTodo={onSetTodo} />
      </div>
    </TooltipProvider>,
  )
  return screen.getByTestId('task-marker')
}

const menu = () => screen.findByRole('dialog', { name: t('block.taskStateMenu') })
const state = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(usePhoneLayout).mockReturnValue(false)
})

describe('a click on the checkbox', () => {
  it.each([
    ['TODO', 'DONE'],
    ['WAITING', 'DONE'],
    ['CANCELLED', 'TODO'],
  ])('sets %s to %s', async (from, to) => {
    await userEvent.setup().click(renderMarker(from))
    expect(onSetTodo).toHaveBeenCalledExactlyOnceWith('B1', to)
  })

  it.each(['{Enter}', ' '])('the key %j does the same', async (key) => {
    renderMarker().focus()
    await userEvent.setup().keyboard(key)
    expect(onSetTodo).toHaveBeenCalledExactlyOnceWith('B1', 'DONE')
    expect(row.onKeyDown).not.toHaveBeenCalled()
  })

  it.each([
    ['TODO', 'To do', 'Click to complete'],
    ['DONE', 'Done', 'Click to open again'],
  ])('a %s task’s name is its state, and its tooltip the click', async (todoState, name, says) => {
    const marker = renderMarker(todoState)
    expect(marker).toHaveAccessibleName(name)
    await userEvent.setup().hover(marker)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(`${todoState}. ${says}`)
  })
})

describe('the drawing of a tick', () => {
  const view = (todoState: string) => (
    <TooltipProvider>
      <TaskMarkerButton blockId="B1" todoState={todoState} onSetTodo={onSetTodo} />
    </TooltipProvider>
  )
  const marker = () => screen.getByTestId('task-marker')

  it('runs once, for the click that ticked it', async () => {
    const { rerender } = render(view('TODO'))
    expect(marker()).not.toHaveClass('task-ticked')
    await userEvent.setup().click(marker())
    rerender(view('DONE'))
    expect(marker()).toHaveClass('task-ticked')

    fireEvent.animationEnd(marker(), { animationName: 'task-fill' })
    expect(marker()).toHaveClass('task-ticked')
    fireEvent.animationEnd(marker(), { animationName: 'icon-draw' })
    expect(marker()).not.toHaveClass('task-ticked')
  })

  it('does not run again on a Redo when an Undo came before its end', async () => {
    const { rerender } = render(view('TODO'))
    await userEvent.setup().click(marker())
    rerender(view('DONE'))
    rerender(view('TODO'))
    rerender(view('DONE'))
    expect(marker()).not.toHaveClass('task-ticked')
  })

  it('does not run with Animations off', async () => {
    localStorage.setItem('agaric-motion', 'off')
    render(view('TODO'))
    await userEvent.setup().click(marker())
    expect(onSetTodo).toHaveBeenCalledOnce()
    expect(marker()).not.toHaveClass('task-ticked')
    localStorage.removeItem('agaric-motion')
  })

  it('runs for a tick picked from the menu', async () => {
    render(view('TODO'))
    fireEvent.contextMenu(marker())
    fireEvent.click(within(await menu()).getByRole('button', { name: 'DONE' }))
    await waitFor(() => expect(marker()).toHaveClass('task-ticked'))
  })

  it('does not run for a state that arrives, a remount or a task opened again', async () => {
    const { rerender, unmount } = render(view('TODO'))
    rerender(view('DONE'))
    expect(marker()).not.toHaveClass('task-ticked')
    unmount()

    render(view('DONE'))
    expect(marker()).not.toHaveClass('task-ticked')
    await userEvent.setup().click(marker())
    expect(marker()).not.toHaveClass('task-ticked')
  })
})

describe('the state menu', () => {
  it('opens on a right-click with the four states, the current one marked', async () => {
    fireEvent.contextMenu(renderMarker('DOING'))
    const rows = within(await menu()).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual(['TODO', 'DOING', 'DONE', 'CANCELLED'])
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, 'true', null, null])
    expect(rows.map((r) => r.lastElementChild?.matches('.lucide-check.ml-auto'))).toEqual([
      false,
      true,
      false,
      false,
    ])
    expect(row.onContextMenu).toHaveReturnedWith(true)
    expect(screen.getByTestId('task-marker')).toHaveAttribute('aria-expanded', 'true')
    expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations()
  })

  it('sets the picked state and closes, and the row does not hear the click', async () => {
    fireEvent.contextMenu(renderMarker())
    await menu()
    // A repeating task asks from here, and the answer gives the focus back to what has it.
    onSetTodo.mockImplementation(() => expect(screen.getByTestId('task-marker')).toHaveFocus())
    await userEvent.setup().click(state('CANCELLED'))
    await vi.waitFor(() => expect(onSetTodo).toHaveReturned())
    expect(onSetTodo).toHaveBeenCalledExactlyOnceWith('B1', 'CANCELLED')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.onClick).not.toHaveBeenCalled()
  })

  it('keeps a press, a slide and a right-click in it from the row, which would swipe, lift or open its own menu', async () => {
    fireEvent.contextMenu(renderMarker())
    await menu()
    row.onContextMenu.mockClear()
    // A list row's hold menu (Radix) starts on a press nobody prevented.
    expect(fireEvent.pointerDown(state('DONE'), { pointerType: 'touch' })).toBe(false)
    fireEvent.touchStart(state('DONE'), { touches: [{ clientX: 0, clientY: 0 }] })
    fireEvent.touchMove(state('DONE'), { touches: [{ clientX: 90, clientY: 0 }] })
    fireEvent.contextMenu(state('DONE'))
    expect(row.onTouchMove).not.toHaveBeenCalled()
    expect(row.onTouchStart).not.toHaveBeenCalled()
    expect(row.onContextMenu).not.toHaveBeenCalled()
  })

  it('writes nothing when the current state is picked', async () => {
    fireEvent.contextMenu(renderMarker())
    await menu()
    await userEvent.setup().click(state('TODO'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await vi.waitFor(() => expect(screen.getByTestId('task-marker')).toHaveFocus())
    expect(onSetTodo).not.toHaveBeenCalled()
  })

  it.each(['{Shift>}{F10}{/Shift}', '{ContextMenu}'])(
    'opens on %s, and Escape gives the focus back to the checkbox',
    async (keys) => {
      const user = userEvent.setup()
      const marker = renderMarker()
      marker.focus()
      await user.keyboard(keys)
      expect(await menu()).toContainElement(document.activeElement as HTMLElement)
      expect(keyReachesWindow(document.activeElement as Element, CTRL_Q)).toBe(true)
      row.onKeyDown.mockClear()

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      await vi.waitFor(() => expect(marker).toHaveFocus())
      expect(row.onKeyDown).not.toHaveBeenCalled()
      expect(onSetTodo).not.toHaveBeenCalled()
    },
  )

  it('leaves every other key to the app', async () => {
    renderMarker().focus()
    await userEvent.setup().keyboard('{F10}{Shift>}a{/Shift}')
    expect(row.onKeyDown.mock.calls.map(([e]) => e.key)).toEqual(['F10', 'Shift', 'a'])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('gives the focus back to the field that had it, as the editor over which it opened', async () => {
    const marker = renderMarker()
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    fireEvent.contextMenu(marker)
    expect(await menu()).toHaveAttribute('data-editor-portal')
    await userEvent.setup().keyboard('{Escape}')
    await vi.waitFor(() => expect(field).toHaveFocus())
    field.remove()
  })

  it('is a bottom sheet on a phone, which a tap on its scrim closes', async () => {
    vi.mocked(usePhoneLayout).mockReturnValue(true)
    fireEvent.contextMenu(renderMarker())
    expect(await menu()).toHaveAttribute('data-slot', 'sheet-content')
    expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations()

    fireEvent.click(document.querySelector('[data-slot="sheet-overlay"]') as Element)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(row.onClick).not.toHaveBeenCalled()
    expect(onSetTodo).not.toHaveBeenCalled()
  })
})

describe('a hold on the checkbox', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  /** Press a finger down for `ms` and let go; whether the browser still clicks. */
  function hold(marker: HTMLElement, ms: number): boolean {
    const pressed = fireEvent.pointerDown(marker, { pointerType: 'touch' })
    // A list row's hold menu (Radix) starts on a press nobody prevented.
    expect(pressed).toBe(false)
    fireEvent.touchStart(marker, { touches: [{ clientX: 0, clientY: 0 }] })
    act(() => void vi.advanceTimersByTime(ms))
    fireEvent.touchMove(marker, { touches: [{ clientX: 20, clientY: 0 }] })
    fireEvent.pointerUp(marker, { pointerType: 'touch' })
    return fireEvent.touchEnd(marker)
  }

  it('opens the menu, and its release is no tap', () => {
    const clicks = hold(renderMarker(), LONG_PRESS_DELAY)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(clicks).toBe(false)
    expect(onSetTodo).not.toHaveBeenCalled()
    // The finger that drifts after it swipes no row.
    expect(row.onTouchMove).not.toHaveBeenCalled()
  })

  it('let go sooner is a tap', () => {
    const clicks = hold(renderMarker(), LONG_PRESS_DELAY - 1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(clicks).toBe(true)
    // A slide that starts on the checkbox swipes the row.
    expect(row.onTouchMove).toHaveBeenCalledOnce()
  })

  it('with a mouse opens nothing', () => {
    const marker = renderMarker()
    expect(fireEvent.pointerDown(marker, { pointerType: 'mouse' })).toBe(true)
    act(() => void vi.advanceTimersByTime(LONG_PRESS_DELAY))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
