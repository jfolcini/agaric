/** useReturnFocus, through the dialog that uses it: where the focus and the keys go as it closes. */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor } from '@tiptap/react'
import { StrictMode, Suspense, use } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { setActiveEditor } from '@/editor/active-editor'
import { heldBlockLetGo } from '@/editor/held-caret'
import { noteOpener, rememberFocus } from '@/hooks/useReturnFocus'
import { useBlockStore } from '@/stores/blocks'
import { getPageStore, PageBlockStoreProvider } from '@/stores/page-blocks'
import { buildBlocksById } from '@/stores/page-blocks-map'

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

// happy-dom runs the timers without a delay together, in their order: this one after the closing
// layer's. One with a delay can come before them on a busy machine.
const anExit = () => new Promise((resolve) => setTimeout(resolve))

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

  it.each([
    [
      'opens the block again that was still opening as the layer took the focus',
      ['BLOCK'],
      'BLOCK',
    ],
    ['opens no block that is gone since', [], null],
  ])('%s', async (_name, held, opened) => {
    onTestFinished(() => useBlockStore.getState().setFocused(null))
    render(
      <PageBlockStoreProvider pageId="PAGE">
        <div />
      </PageBlockStoreProvider>,
    )
    const blocks = held.map((id) => makeBlock({ id }))
    getPageStore('PAGE')?.setState({ blocks, blocksById: buildBlocksById(blocks) })
    useBlockStore.getState().setFocused('BLOCK')
    const { rerender } = render(<Layer open />)
    // The editor that opened behind the layer lost the focus to it, which closes the block.
    act(() => useBlockStore.getState().setFocused(null))
    rerender(<Layer open={false} />)
    await anExit()
    const { focusedBlockId, focusedSpan } = useBlockStore.getState()
    expect(focusedBlockId).toBe(opened)
    expect(focusedSpan).toBe(opened === null ? null : 'start')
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

    it('goes to the editor that opened behind the layer, its click having focused the scroller', async () => {
      onTestFinished(() => useBlockStore.getState().setFocused(null))
      render(
        <div data-testid="scroller" tabIndex={-1}>
          <div data-block-id="BLOCK" />
        </div>,
      )
      const scroller = screen.getByTestId('scroller')
      scroller.focus()
      useBlockStore.getState().setFocused('BLOCK')
      const { rerender } = render(<Layer open />)
      const editor = focusedEditor()
      scroller.firstElementChild?.append(editor.view.dom)
      screen.getByLabelText('Field').focus()
      rerender(<Layer open={false} />)
      await anExit()
      expect(editor.view.dom).toHaveFocus()
    })

    it('leaves a block closed that was being left as the layer opened, by a click that focused the scroller', async () => {
      onTestFinished(() => useBlockStore.getState().setFocused(null))
      render(
        <PageBlockStoreProvider pageId="PAGE">
          <div data-testid="scroller" tabIndex={-1}>
            <div data-block-id="BLOCK" />
          </div>
        </PageBlockStoreProvider>,
      )
      const blocks = [makeBlock({ id: 'BLOCK', content: 'Left' })]
      getPageStore('PAGE')?.setState({ blocks, blocksById: buildBlocksById(blocks) })
      const scroller = screen.getByTestId('scroller')
      scroller.firstElementChild?.append(focusedEditor().view.dom)
      useBlockStore.getState().setFocused('BLOCK')
      scroller.focus()
      const { rerender } = render(<Layer open />)
      useBlockStore.getState().setFocused(null)
      screen.getByLabelText('Field').focus()
      rerender(<Layer open={false} />)
      await anExit()
      expect(useBlockStore.getState().focusedBlockId).toBeNull()
      expect(scroller).toHaveFocus()
    })

    it('keeps what is typed before the caret is back, and types it there', async () => {
      const editor = focusedEditor()
      const { rerender } = render(<Layer open />)
      rerender(<Layer open={false} />)
      for (const key of ' back') fireEvent.keyDown(document.body, { key })
      await waitFor(() => expect(editor.getText()).toBe('Welcome back home'))
      expect(editor.view.dom).toHaveFocus()
    })

    it('keeps nothing from an editor that has the focus again as the layer closes', () => {
      const editor = focusedEditor()
      const remembered = rememberFocus()
      onTestFinished(remembered.dropTyped)
      remembered.keepTyped()
      // Not cancelled: the editor hears it.
      expect(fireEvent.keyDown(editor.view.dom, { key: 'x' })).toBe(true)
    })

    it('gives it back once, a layer opened from another one too, and keeps no keys after', async () => {
      const editor = focusedEditor()
      const opener = rememberFocus()
      const first = render(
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
      const nested = rememberFocus()
      onTestFinished(nested.dropTyped)
      first.unmount()
      expect(opener.giveBack()).toBe(true)
      await anExit()
      expect(editor.view.dom).toHaveFocus()
      editor.view.dom.blur()

      expect(nested.giveBack()).toBe(true)
      expect(editor.view.dom).not.toHaveFocus()
      expect(fireEvent.keyDown(document.body, { key: 'x' })).toBe(true)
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

    it('holds the block while the layer is open, and no longer, with a render thrown away', async () => {
      const editor = focusedEditor()
      setActiveEditor(editor, {
        activeBlockId: 'BLOCK',
        getMarkdown: () => '',
        storedMarkdown: '',
        markCommitted: () => {},
        mount: () => {},
      })
      onTestFinished(() => setActiveEditor(null))
      let loaded = (): void => {}
      const loading = new Promise<void>((resolve) => (loaded = resolve))
      const Loading = () => {
        use(loading)
        return null
      }
      // The layer is rendered beside what is still loading, and again once that is there.
      const page = (open: boolean) => (
        <StrictMode>
          <Suspense>
            <Layer open={open} />
            <Loading />
          </Suspense>
        </StrictMode>
      )
      const { rerender } = await act(async () => render(page(true)))
      expect(screen.queryByRole('dialog')).toBeNull()
      await act(async () => loaded())
      expect(await screen.findByRole('dialog')).toBeInTheDocument()

      const letGo = vi.fn()
      void heldBlockLetGo('BLOCK').then(letGo)
      await anExit()
      expect(letGo).not.toHaveBeenCalled()
      rerender(page(false))
      await waitFor(() => expect(letGo).toHaveBeenCalledOnce())
    })

    it('leaves the keys to an open layer, which StrictMode unmounts once as it opens', async () => {
      focusedEditor()
      // As a field with `autoFocus` has it: before any effect runs.
      const own = (field: HTMLInputElement | null) => field?.focus()
      const { unmount } = render(
        <StrictMode>
          <Dialog open>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>Layer</DialogTitle>
              <input aria-label="Autofocused" ref={own} />
            </DialogContent>
          </Dialog>
        </StrictMode>,
      )
      const field = await screen.findByLabelText('Autofocused')
      expect(field).toHaveFocus()
      expect(fireEvent.keyDown(field, { key: 'x' })).toBe(true)
      unmount()
      await anExit()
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
