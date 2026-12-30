/** useFocusOnClose: whether the focus is given back when an overlay closes, and when. */

import { act, render } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { giveFocusTo, useFocusOnClose } from '@/hooks/useFocusOnClose'

const giveBack = vi.fn()

function Dialog({ state, field }: { state: 'open' | 'closed'; field: string }) {
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the role is what the hook looks for on a Radix overlay
    <div role="dialog" aria-label={field} data-state={state}>
      <input aria-label={field} />
    </div>
  )
}

/** An overlay that is still in the page once closed, as one playing its exit is. */
function Overlay({ open, there = true }: { open: boolean; there?: boolean }) {
  useFocusOnClose(open, giveBack)
  return (
    <>
      <button type="button">Elsewhere</button>
      {there && <Dialog state={open ? 'open' : 'closed'} field="Field" />}
    </>
  )
}

function opened() {
  const view = render(<Overlay open />)
  act(() => view.getByRole('textbox', { name: 'Field' }).focus())
  return view
}

beforeEach(() => {
  vi.useFakeTimers()
  giveBack.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useFocusOnClose', () => {
  it('gives the focus back as the overlay starts to close, not while it is open', () => {
    const view = opened()
    vi.runAllTimers()
    expect(giveBack).not.toHaveBeenCalled()

    view.rerender(<Overlay open={false} />)
    vi.runAllTimers()
    expect(giveBack).toHaveBeenCalledTimes(1)
  })

  it('gives it back when the overlay is gone at once', () => {
    const view = opened()
    view.rerender(<Overlay open={false} there={false} />)
    expect(document.body).toHaveFocus()
    vi.runAllTimers()
    expect(giveBack).toHaveBeenCalledTimes(1)
  })

  it('leaves the focus where the close moved it', () => {
    const view = opened()
    view.rerender(<Overlay open={false} />)
    act(() => view.getByRole('button', { name: 'Elsewhere' }).focus())
    vi.runAllTimers()
    expect(giveBack).not.toHaveBeenCalled()
  })

  it('leaves it in the overlay the close opened', () => {
    const screens = (open: boolean) => (
      <>
        <Overlay open={open} />
        <Dialog state="open" field="Name" />
      </>
    )
    const view = render(screens(true))
    act(() => view.getByRole('textbox', { name: 'Name' }).focus())
    view.rerender(screens(false))
    vi.runAllTimers()
    expect(giveBack).not.toHaveBeenCalled()
  })

  // As a browser may leave it once the focused element is taken out of the page.
  it('gives it back when no element at all has it', () => {
    const view = opened()
    view.rerender(<Overlay open={false} there={false} />)
    const none = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null)
    vi.runAllTimers()
    none.mockRestore()
    expect(giveBack).toHaveBeenCalledTimes(1)
  })

  it('with nobody to give it to, takes it off the closing overlay', () => {
    const Plain = ({ open }: { open: boolean }) => {
      useFocusOnClose(open)
      return <Dialog state={open ? 'open' : 'closed'} field="Field" />
    }
    const view = render(<Plain open />)
    act(() => view.getByRole('textbox', { name: 'Field' }).focus())
    view.rerender(<Plain open={false} />)
    act(() => void vi.runAllTimers())
    expect(document.body).toHaveFocus()
  })

  it('does nothing once the overlay is open again', () => {
    const view = opened()
    view.rerender(<Overlay open={false} />)
    view.rerender(<Overlay open />)
    act(() => view.getByRole('textbox', { name: 'Field' }).blur())
    vi.runAllTimers()
    expect(giveBack).not.toHaveBeenCalled()
  })
})

describe('giveFocusTo', () => {
  it("gives an editor the focus with its caret, before ProseMirror's own correction", () => {
    const place = document.createElement('div')
    document.body.append(place)
    const editor = new Editor({
      element: place,
      extensions: [Document, Paragraph, Text],
      content: '<p>Water the</p>',
    })
    onTestFinished(() => {
      editor.destroy()
      place.remove()
    })
    editor.commands.setTextSelection(editor.state.doc.content.size)
    document.getSelection()?.removeAllRanges()

    giveFocusTo(editor.view.dom)

    expect(editor.view.dom).toHaveFocus()
    expect(document.getSelection()?.focusOffset).toBe('Water the'.length)
  })

  it('gives any other element the focus, without scrolling to it', () => {
    const { getByRole } = render(<button type="button">Open</button>)
    const focus = vi.spyOn(getByRole('button'), 'focus')
    act(() => giveFocusTo(getByRole('button')))
    expect(getByRole('button')).toHaveFocus()
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
  })
})
