/**
 * WriteBelow: which presses on the empty part of a page start a line, and which do not.
 * `e2e/page-add-block-reuses-empty.spec.ts` has the real boxes.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { WriteBelow } from '@/components/editor/WriteBelow'
import { useBlockStore } from '@/stores/blocks'

function renderPage(onWrite: (() => void) | null = vi.fn()) {
  const view = render(
    <main id="main-content">
      <div data-testid="page">
        <p>a line of notes</p>
        <WriteBelow onWrite={onWrite}>
          <button type="button">Add block</button>
        </WriteBelow>
        <p>below the notes</p>
      </div>
    </main>,
  )
  const row = screen.getByRole('button').parentElement as HTMLElement
  row.getBoundingClientRect = () => new DOMRect(0, 100, 300, 20)
  return { ...view, onWrite }
}

/** A press at `y`, let go `moved` px to the right, on `target`. */
function press(target: Element, y: number, { moved = 0, button = 0 } = {}): void {
  fireEvent.pointerDown(target, { clientX: 10, clientY: y, button })
  fireEvent.mouseDown(target, { clientX: 10, clientY: y, button })
  fireEvent.click(target, { clientX: 10 + moved, clientY: y })
}

afterEach(() => {
  useBlockStore.setState({ selectedBlockIds: [] })
  document.querySelector('[data-radix-popper-content-wrapper]')?.remove()
})

describe('WriteBelow', () => {
  it('starts a line on a click on nothing, at the row or below it', () => {
    const { onWrite } = renderPage()
    press(screen.getByTestId('page'), 100)
    press(document.getElementById('main-content') as HTMLElement, 400)
    expect(onWrite).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['above the row', () => press(screen.getByTestId('page'), 99)],
    ['on what stands below the notes', () => press(screen.getByText('below the notes'), 200)],
    ['on the row’s own button', () => press(screen.getByRole('button'), 110)],
    ['outside the view', () => press(document.body, 200)],
    ['that swept over text', () => press(screen.getByTestId('page'), 200, { moved: 40 })],
    ['of another button', () => press(screen.getByTestId('page'), 200, { button: 2 })],
    [
      'that closes an open menu',
      () => {
        const menu = document.createElement('div')
        menu.setAttribute('data-radix-popper-content-wrapper', '')
        document.body.append(menu)
        press(screen.getByTestId('page'), 200)
      },
    ],
  ])('starts none on a press %s', (_where, act) => {
    const { onWrite } = renderPage()
    act()
    expect(onWrite).not.toHaveBeenCalled()
  })

  it.each([
    ['starts a line after Escape, which leaves its one block selected', ['B1'], 1],
    ['only ends a selection of several blocks', ['B1', 'B2'], 0],
  ])('%s', (_name, selectedBlockIds, times) => {
    useBlockStore.setState({ selectedBlockIds })
    const { onWrite } = renderPage()
    press(screen.getByTestId('page'), 200)
    expect(onWrite).toHaveBeenCalledTimes(times)
  })

  it('leaves a press alone while there is nothing to write', () => {
    renderPage(null)
    const pressed = fireEvent.pointerDown(screen.getByTestId('page'), {
      clientY: 200,
      button: 0,
      pointerType: 'touch',
    })
    expect(pressed && fireEvent.mouseDown(screen.getByTestId('page'), { clientY: 200 })).toBe(true)
  })

  it('has no a11y violations', async () => {
    const { container } = renderPage()
    expect(await axe(container)).toHaveNoViolations()
  })
})
