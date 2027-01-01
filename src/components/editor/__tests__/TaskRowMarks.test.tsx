/**
 * A row's task marks: their order, and that they are controls only with a task
 * to change. What each control does is shown in `BlockListItem.test.tsx`.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { hasTaskMarks, TaskRowMarks, useTaskMarkNames } from '@/components/editor/TaskRowMarks'
import { formatFullDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'

const DUE = '2099-08-09'
const SCHEDULED = '2099-08-01'
const TASK = makeBlockRow({
  id: 'T1',
  todo_state: 'TODO',
  priority: '1',
  due_date: DUE,
  scheduled_date: SCHEDULED,
})

function renderMarks(task: typeof TASK | null, over: Partial<typeof TASK> = {}, tabIndex?: number) {
  const { priority, due_date, scheduled_date } = { ...TASK, ...over }
  return render(
    <div>
      <TaskRowMarks
        task={task}
        taskState="TODO"
        priority={priority}
        dueDate={due_date}
        scheduledDate={scheduled_date}
        tabIndex={tabIndex}
      />
    </div>,
  )
}

/** What the marks are, in the order they stand. */
const marks = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-testid="priority-badge"], [data-date-kind]')].map((el) => [
    el.getAttribute('data-date-kind') ?? 'priority',
    el.tagName,
  ])

describe('TaskRowMarks', () => {
  it('says priority, due, scheduled in that order, each a button for its task', async () => {
    const { container } = renderMarks(TASK)
    expect(marks(container)).toEqual([
      ['priority', 'BUTTON'],
      ['due', 'BUTTON'],
      ['scheduled', 'BUTTON'],
    ])
    expect(await axe(container)).toHaveNoViolations()
  })

  it('draws them as pictures without a task', async () => {
    const { container } = renderMarks(null)
    expect(marks(container)).toEqual([
      ['priority', 'SPAN'],
      ['due', 'SPAN'],
      ['scheduled', 'SPAN'],
    ])
    expect(within(container).queryByRole('button')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  it('draws only what is set', () => {
    const { container } = renderMarks(TASK, { priority: null, scheduled_date: null })
    expect(marks(container)).toEqual([['due', 'BUTTON']])
  })

  it('stays out of the Tab order where its list says so', () => {
    renderMarks(TASK, {}, -1)
    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveAttribute('tabindex', '-1')
    }
  })

  it('keeps the keys that press a date from the row, and no others', () => {
    const onKeyDown = vi.fn()
    render(
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the row that hears its marks' keys
      <ul onKeyDown={onKeyDown}>
        <TaskRowMarks
          task={TASK}
          taskState="TODO"
          priority={null}
          dueDate={DUE}
          scheduledDate={null}
        />
      </ul>,
    )
    const date = screen.getByRole('button')
    fireEvent.keyDown(date, { key: 'Enter' })
    fireEvent.keyDown(date, { key: ' ' })
    expect(onKeyDown).not.toHaveBeenCalled()
    fireEvent.keyDown(date, { key: 'ArrowDown' })
    expect(onKeyDown).toHaveBeenCalledOnce()
  })

  describe('the editor of a date', () => {
    const onRow = vi.fn()

    /** The marks in a row that hears clicks and keys, the due date's editor open. */
    async function openEditor(onDateChanged?: () => void) {
      stubInvoke(vi.mocked(invoke), {
        set_property_batch: () => ({ updated: 1, op_refs: [] }),
        get_block: () => TASK,
        list_spaces: () => [],
      })
      render(
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the row that hears its marks' events
        <ul onClick={onRow} onKeyDown={onRow}>
          <TaskRowMarks
            task={TASK}
            taskState="TODO"
            priority={null}
            dueDate={DUE}
            scheduledDate={null}
            onDateChanged={onDateChanged}
          />
        </ul>,
      )
      fireEvent.click(screen.getByRole('button'))
      const field = await screen.findByRole('textbox')
      onRow.mockClear()
      return field
    }

    it('keeps its clicks and keys from the row under it', async () => {
      const field = await openEditor()
      fireEvent.click(field)
      fireEvent.keyDown(field, { key: 'ArrowDown' })
      expect(onRow).not.toHaveBeenCalled()
    })

    it('leaves the app its own keys', async () => {
      expect(keyReachesWindow(await openEditor(), CTRL_Q)).toBe(true)
    })

    it.each([
      ['tells its list', vi.fn()],
      ['needs no list to tell', undefined],
    ])('closes on a pick, and %s', async (_name, onDateChanged) => {
      await openEditor(onDateChanged)
      fireEvent.click(screen.getByRole('button', { name: t('dateChip.tomorrow') }))
      await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
      if (onDateChanged) expect(onDateChanged).toHaveBeenCalledOnce()
    })
  })

  it('says its full date on a focus from the keyboard, not on one handed back', async () => {
    renderMarks(TASK, { priority: null, scheduled_date: null })
    render(<button type="button">before</button>)
    const date = screen.getByRole('button', { name: /2099/ })
    // Only a key that moves the focus has it open a tooltip.
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(date)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.blur(date)
    fireEvent.focus(date, { relatedTarget: screen.getByText('before') })
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      formatFullDate(new Date(`${DUE}T00:00`)),
    )
  })

  it('names each mark for a row with a label of its own', () => {
    const { result } = renderHook(() => useTaskMarkNames())
    const named = (date: string, key: string) =>
      expect.stringContaining(t(key, { date: formatFullDate(new Date(`${date}T00:00`)) }))
    expect(result.current(TASK)).toEqual([
      'P1',
      named(DUE, 'block.dueDate'),
      named(SCHEDULED, 'block.scheduledDate'),
    ])
  })

  describe('a date taken away', () => {
    const row = (dueDate: string | null) => (
      <ul>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a list's row holds the focus, as in `BlockListItem` */}
        <li tabIndex={0}>
          <TaskRowMarks
            task={TASK}
            taskState="TODO"
            priority={null}
            dueDate={dueDate}
            scheduledDate={null}
          />
        </li>
      </ul>
    )

    it('gives the focus of its chip to the row', () => {
      const { rerender } = render(row(DUE))
      screen.getByRole('button').focus()
      rerender(row(null))
      expect(screen.getByRole('listitem')).toHaveFocus()
    })

    it('gives the focus of its editor to the row', async () => {
      const { rerender } = render(row(DUE))
      fireEvent.click(screen.getByRole('button'))
      const clear = await screen.findByRole('button', { name: t('dateChip.clear') })
      clear.focus()
      rerender(row(null))
      expect(screen.getByRole('listitem', { hidden: true })).toHaveFocus()
    })

    it('gives the row the focus its closed editor was about to hand back', async () => {
      const { rerender } = render(row(DUE))
      fireEvent.click(screen.getByRole('button'))
      const clear = await screen.findByRole('button', { name: t('dateChip.clear') })
      clear.focus()
      // The editor is gone at once, and Radix gives its chip the focus a task later.
      fireEvent.keyDown(clear, { key: 'Escape' })
      expect(document.body).toHaveFocus()
      rerender(row(null))
      await waitFor(() => expect(screen.getByRole('listitem')).toHaveFocus())
    })

    it('leaves the focus where it went after its editor closed', async () => {
      const { rerender } = render(row(DUE))
      fireEvent.click(screen.getByRole('button'))
      const clear = await screen.findByRole('button', { name: t('dateChip.clear') })
      clear.focus()
      vi.useFakeTimers()
      try {
        fireEvent.keyDown(clear, { key: 'Escape' })
        rerender(
          <>
            {row(null)}
            <input />
          </>,
        )
        screen.getByRole('textbox').focus()
        act(() => {
          vi.runAllTimers()
        })
        expect(screen.getByRole('textbox')).toHaveFocus()
      } finally {
        vi.useRealTimers()
      }
    })

    it('leaves the focus its editor hands back to a chip that is still there', async () => {
      render(row(DUE))
      const onFocus = vi.fn()
      screen.getByRole('listitem').addEventListener('focus', onFocus)
      const chip = screen.getByRole('button')
      fireEvent.click(chip)
      const clear = await screen.findByRole('button', { name: t('dateChip.clear') })
      clear.focus()
      fireEvent.keyDown(clear, { key: 'Escape' })
      await waitFor(() => expect(chip).toHaveFocus())
      expect(onFocus).not.toHaveBeenCalled()
    })

    it('goes without a row to take the focus', () => {
      const { container, rerender } = render(<div>{row(DUE).props.children.props.children}</div>)
      within(container).getByRole('button').focus()
      rerender(<div />)
      expect(document.body).toHaveFocus()
    })

    it('takes no focus from elsewhere, not even for a moment', () => {
      const { rerender } = render(row(DUE))
      // React gives a focus taken during its commit back, so only the event shows it.
      const onFocus = vi.fn()
      screen.getByRole('listitem').addEventListener('focus', onFocus)
      rerender(row(null))
      expect(onFocus).not.toHaveBeenCalled()
    })
  })

  it.each([
    [{ priority: '1' }, true],
    [{ due_date: DUE }, true],
    [{ scheduled_date: SCHEDULED }, true],
    [{ todo_state: 'TODO' }, false],
  ])('a block with %o has marks: %s', (over, has) => {
    expect(hasTaskMarks(makeBlockRow({ id: 'B1', ...over }))).toBe(has)
  })
})
