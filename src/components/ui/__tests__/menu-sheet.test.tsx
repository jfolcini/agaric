/**
 * Tests for MenuSheet, the phone form of a long action menu.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { MenuSheet } from '@/components/ui/menu-sheet'
import { SheetTrigger } from '@/components/ui/sheet'

function renderSheet(onOpenChange = vi.fn()) {
  render(
    <MenuSheet open onOpenChange={onOpenChange} title="Block actions">
      <div role="menu" aria-label="Block actions">
        <button type="button" role="menuitem">
          Delete
        </button>
      </div>
    </MenuSheet>,
  )
  return onOpenChange
}

describe('MenuSheet', () => {
  it('is a bottom sheet named by its title, holding the rows and no close button', async () => {
    renderSheet()
    const sheet = screen.getByRole('dialog', { name: 'Block actions' })
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    expect(sheet.className).toContain('bottom-0')
    expect(within(sheet).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: 'Close' })).toBeNull()
    expect(await axe(sheet)).toHaveNoViolations()
  })

  it('Escape asks to close it', async () => {
    const user = userEvent.setup()
    const onOpenChange = renderSheet()
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  function MenuWithTrigger({ onPick }: { onPick: () => void }) {
    const [open, setOpen] = useState(false)
    return (
      <>
        <input aria-label="question" />
        <MenuSheet
          open={open}
          onOpenChange={setOpen}
          title="More"
          trigger={<SheetTrigger>More</SheetTrigger>}
        >
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              onPick()
            }}
          >
            Empty trash
          </button>
        </MenuSheet>
      </>
    )
  }

  // Its trigger's tooltip opens on focus, over whatever the row opened.
  it('leaves the focus where the picked row put it', async () => {
    const user = userEvent.setup()
    render(<MenuWithTrigger onPick={() => setTimeout(() => screen.getByRole('textbox').focus())} />)
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Empty trash' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Past the timer Radix gives the focus back on.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.getByRole('textbox')).toHaveFocus()
  })

  it('gives the focus back to its trigger when the picked row put it nowhere', async () => {
    const user = userEvent.setup()
    render(<MenuWithTrigger onPick={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(screen.getByRole('button', { name: 'Empty trash' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'More' })).toHaveFocus())
  })
})
