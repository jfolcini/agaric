/**
 * WriteBelow: which presses on the empty part of a page start a line, and which do not.
 * `e2e/page-add-block-reuses-empty.spec.ts` has the real boxes.
 */

import { fireEvent, render, screen } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import { WriteBelow } from '@/components/editor/WriteBelow'
import { setActiveEditor } from '@/editor/active-editor'
import { useBlockStore } from '@/stores/blocks'

function Page({ onWrite }: { onWrite: (() => void) | null }) {
  return (
    <main id="main-content">
      <div data-testid="page">
        <ul>
          <li data-block-id="B1">
            <p data-testid="first" />
          </li>
          <li data-block-id="B2">
            <p data-testid="last" />
          </li>
          <li>a row that is no block</li>
        </ul>
        <WriteBelow onWrite={onWrite}>
          <button type="button">Add block</button>
        </WriteBelow>
        <p>below the notes</p>
      </div>
    </main>
  )
}

function renderPage(onWrite: (() => void) | null = vi.fn()) {
  const view = render(<Page onWrite={onWrite} />)
  const row = screen.getByRole('button').parentElement as HTMLElement
  row.getBoundingClientRect = () => new DOMRect(0, 100, 300, 20)
  return { ...view, onWrite }
}

/** A press at `y`, let go `moved` px to the right, on `target`. */
function press(target: Element, y: number, { moved = 0, button = 0, detail = 1 } = {}): void {
  fireEvent.pointerDown(target, { clientX: 10, clientY: y, button })
  fireEvent.mouseDown(target, { clientX: 10, clientY: y, button })
  fireEvent.click(target, { clientX: 10 + moved, clientY: y, detail })
}

/** Whether a press below the notes leaves the focus where it is. */
function keepsFocus(pointerType: 'mouse' | 'touch'): boolean {
  const page = screen.getByTestId('page')
  fireEvent.pointerDown(page, { clientY: 200, button: 0, pointerType })
  return !fireEvent.mouseDown(page, { clientY: 200, button: 0 })
}

/** Puts the block editor on `dom`, as far as its line is asked about. */
function editOn(dom: HTMLElement, { isEmpty = true, isFocused = true } = {}): void {
  setActiveEditor({ isEmpty, isFocused, view: { dom } } as unknown as Editor)
}

afterEach(() => {
  setActiveEditor(null)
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

  it('starts the next on a second click soon after the first, with a line typed in between', () => {
    const { onWrite } = renderPage()
    press(screen.getByTestId('page'), 200)
    press(screen.getByTestId('page'), 200, { detail: 2 })
    expect(onWrite).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['above the row', () => press(screen.getByTestId('page'), 99)],
    ['on what stands below the notes', () => press(screen.getByText('below the notes'), 200)],
    ['on the row’s own button', () => press(screen.getByRole('button'), 110)],
    ['outside the view', () => press(document.body, 200)],
    ['that swept over text', () => press(screen.getByTestId('page'), 200, { moved: 9 })],
    [
      'that is the second of a double click whose first opened the page',
      () => press(screen.getByTestId('page'), 200, { detail: 2 }),
    ],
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

  it('starts a line on a click that slipped a little', () => {
    const { onWrite } = renderPage()
    press(screen.getByTestId('page'), 200, { moved: 8 })
    expect(onWrite).toHaveBeenCalledTimes(1)
  })

  it('starts none on a press that closes a menu on the press itself', () => {
    const menu = document.createElement('div')
    menu.setAttribute('data-radix-popper-content-wrapper', '')
    document.body.append(menu)
    document.addEventListener('pointerdown', () => menu.remove(), { once: true })
    const { onWrite } = renderPage()
    press(screen.getByTestId('page'), 200)
    expect(menu.isConnected).toBe(false)
    expect(onWrite).not.toHaveBeenCalled()
  })

  it('starts none, and keeps the focus, while the caret is in an empty last line', () => {
    const { onWrite } = renderPage()
    editOn(screen.getByTestId('last'))
    expect(keepsFocus('mouse')).toBe(true)
    press(screen.getByTestId('page'), 200)
    expect(onWrite).not.toHaveBeenCalled()
  })

  it.each([
    ['holds text', () => editOn(screen.getByTestId('last'), { isEmpty: false })],
    ['is not being edited', () => editOn(screen.getByTestId('last'), { isFocused: false })],
    ['is not the last one', () => editOn(screen.getByTestId('first'))],
    ['is in no list of blocks', () => editOn(screen.getByText('below the notes'))],
  ])('starts a line when the line with the caret %s', (_name, edit) => {
    const { onWrite } = renderPage()
    edit()
    expect(keepsFocus('mouse')).toBe(false)
    press(screen.getByTestId('page'), 200)
    expect(onWrite).toHaveBeenCalledTimes(1)
  })

  it('counts a line at the end of its list as the last', () => {
    renderPage()
    screen.getByText('a row that is no block').remove()
    editOn(screen.getByTestId('last'))
    expect(keepsFocus('mouse')).toBe(true)
  })

  it('keeps the focus on a tap, whose blur would come before its click', () => {
    renderPage()
    expect(keepsFocus('touch')).toBe(true)
  })

  it('writes nothing when the page zooms in between the press and its click', () => {
    const { onWrite, rerender } = renderPage()
    fireEvent.pointerDown(screen.getByTestId('page'), { clientY: 200, button: 0 })
    rerender(<Page onWrite={null} />)
    fireEvent.click(screen.getByTestId('page'), { clientY: 200 })
    expect(onWrite).not.toHaveBeenCalled()
  })

  it('leaves no listener behind', () => {
    expect(listenersLeftBy(document, () => renderPage().unmount())).toEqual([])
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
