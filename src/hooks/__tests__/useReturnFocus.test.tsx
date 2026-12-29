/** useReturnFocus, through the dialog that uses it: where the focus and the keys go as it closes. */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import { describe, expect, it, onTestFinished } from 'vitest'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { noteOpener, rememberFocus } from '@/hooks/useReturnFocus'
import { useBlockStore } from '@/stores/blocks'

function Layer({
  open,
  onCloseAutoFocus,
}: {
  open: boolean
  onCloseAutoFocus?: (event: Event) => void
}) {
  return (
    <Dialog open={open}>
      <DialogContent aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogTitle>Layer</DialogTitle>
        <input aria-label="Field" />
      </DialogContent>
    </Dialog>
  )
}

function focusedButton(name: string): HTMLElement {
  render(<button type="button">{name}</button>)
  const button = screen.getByText(name)
  button.focus()
  return button
}

const anExit = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('useReturnFocus', () => {
  it('gives the focus back to what had it, though no trigger opened the layer', async () => {
    const button = focusedButton('Written here')
    const { rerender } = render(<Layer open />)
    expect(button).not.toHaveFocus()
    rerender(<Layer open={false} />)
    await waitFor(() => expect(button).toHaveFocus())
  })

  it('leaves the focus free of a control in an editor’s text, which would swallow the shortcuts', async () => {
    const button = focusedButton('Image')
    ;(button.parentElement as HTMLElement).className = 'ProseMirror'
    const { rerender } = render(<Layer open />)
    rerender(<Layer open={false} />)
    await anExit()
    expect(button).not.toHaveFocus()
  })

  it('opens the block again that was still opening as the layer took the focus', async () => {
    onTestFinished(() => useBlockStore.getState().setFocused(null))
    useBlockStore.getState().setFocused('BLOCK')
    const { rerender } = render(<Layer open />)
    // The editor that opened behind the layer lost the focus to it, which closes the block.
    act(() => useBlockStore.getState().setFocused(null))
    rerender(<Layer open={false} />)
    await waitFor(() => expect(useBlockStore.getState().focusedBlockId).toBe('BLOCK'))
    expect(useBlockStore.getState().focusedSpan).toBe('start')
  })

  it('opens no block over blocks selected since', async () => {
    onTestFinished(() => useBlockStore.getState().clearSelected())
    useBlockStore.getState().setFocused('BLOCK')
    const { rerender } = render(<Layer open />)
    act(() => useBlockStore.getState().setSelected(['OTHER']))
    rerender(<Layer open={false} />)
    await anExit()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    expect(useBlockStore.getState().selectedBlockIds).toEqual(['OTHER'])
  })

  it('goes back to what opened the menu once the row that opened the layer is gone', async () => {
    const button = focusedButton('Written here')
    const opener = rememberFocus()
    const menu = render(
      <div
        role="menu"
        ref={(el) => {
          if (el) noteOpener(el, opener)
        }}
      >
        <button type="button" role="menuitem">
          Row
        </button>
      </div>,
    )
    screen.getByRole('menuitem').focus()
    const { rerender } = render(<Layer open />)
    menu.unmount()
    rerender(<Layer open={false} />)
    await waitFor(() => expect(button).toHaveFocus())
  })

  it('goes back to what opened the first of two layers, each opened from the one before', async () => {
    const button = focusedButton('Written here')
    const first = render(<Layer open />)
    screen.getByLabelText('Field').focus()
    const second = render(<Layer open />)
    first.unmount()
    second.rerender(<Layer open={false} />)
    await waitFor(() => expect(button).toHaveFocus())
  })

  it('stays in the modal behind it when the control there that opened the layer is gone', async () => {
    const button = focusedButton('Written here')
    render(<Layer open />)
    const field = screen.getByLabelText('Field')
    field.focus()
    const second = render(<Layer open />)
    field.remove()
    second.rerender(<Layer open={false} />)
    await anExit()
    expect(button).not.toHaveFocus()
  })

  it('leaves the focus where the caller’s own handler asks', async () => {
    const button = focusedButton('Written here')
    const prevent = (event: Event) => event.preventDefault()
    const { rerender } = render(<Layer open onCloseAutoFocus={prevent} />)
    rerender(<Layer open={false} onCloseAutoFocus={prevent} />)
    await anExit()
    expect(button).not.toHaveFocus()
  })

  describe('from an editor', () => {
    function focusedEditor(): Editor {
      const element = document.createElement('div')
      document.body.append(element)
      const editor = new Editor({
        element,
        extensions: [Document, Paragraph, Text],
        content: '<p>Welcome home</p>',
      })
      onTestFinished(() => {
        editor.destroy()
        element.remove()
      })
      editor.commands.setTextSelection(8)
      editor.view.dom.focus()
      return editor
    }

    it('keeps what is typed before the caret is back, and types it there', async () => {
      const editor = focusedEditor()
      const { rerender } = render(<Layer open />)
      rerender(<Layer open={false} />)
      for (const key of ' back') fireEvent.keyDown(document.body, { key })
      await waitFor(() => expect(editor.getText()).toBe('Welcome back home'))
      expect(editor.view.dom).toHaveFocus()
    })

    it('keeps it too for a layer opened from another one', async () => {
      const editor = focusedEditor()
      const first = render(<Layer open />)
      screen.getByLabelText('Field').focus()
      const second = render(<Layer open />)
      first.unmount()
      await anExit()
      second.rerender(<Layer open={false} />)
      for (const key of ' back') fireEvent.keyDown(document.body, { key })
      await waitFor(() => expect(editor.getText()).toBe('Welcome back home'))
    })

    it('leaves the keys to what took the focus instead', async () => {
      const editor = focusedEditor()
      const { rerender } = render(<Layer open />)
      rerender(<Layer open={false} />)
      const elsewhere = focusedButton('Elsewhere')
      await anExit()
      // Not prevented: the key is the button's.
      expect(fireEvent.keyDown(elsewhere, { key: 'x' })).toBe(true)
      expect(elsewhere).toHaveFocus()
      expect(editor.getText()).toBe('Welcome home')
    })
  })
})
