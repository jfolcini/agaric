/**
 * The keys of a menu (`moveMenuFocus`), in each box a menu is shown in.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { useRovingTabindex } from '@/hooks/useRovingTabindex'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => phone }))
let phone = false
afterEach(() => {
  phone = false
})

const rows = (
  <>
    <PopoverMenuItem>First</PopoverMenuItem>
    <PopoverMenuItem disabled>Off</PopoverMenuItem>
    <PopoverMenuItem>Second</PopoverMenuItem>
    <button type="button">Edit second</button>
    <Popover>
      <PopoverAnchor asChild>
        <PopoverMenuItem>Third</PopoverMenuItem>
      </PopoverAnchor>
    </Popover>
    <input aria-label="Name" />
  </>
)

const row = (name: string) => screen.getByRole('button', { name })

describe('the arrow keys in a menu', () => {
  it.each([
    [
      'PopoverContent',
      <Popover key="p" defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Menu">{rows}</PopoverContent>
      </Popover>,
    ],
    [
      'MenuPopoverContent',
      <Popover key="m" defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <MenuPopoverContent aria-label="Menu">{rows}</MenuPopoverContent>
      </Popover>,
    ],
    [
      'MenuSheet',
      <MenuSheet key="s" open onOpenChange={() => {}} title="Menu">
        {rows}
      </MenuSheet>,
    ],
  ])('walk the rows of a %s and wrap', async (_name, menu) => {
    const user = userEvent.setup()
    render(menu)
    expect(await axe(document.body)).toHaveNoViolations()
    row('First').focus()
    await user.keyboard('{ArrowDown}')
    expect(row('Second')).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(row('First')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(row('Third')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(row('First')).toHaveFocus()
    await user.keyboard('{End}')
    expect(row('Third')).toHaveFocus()
  })

  it('walk the rows of a popover that is a sheet on a phone', async () => {
    phone = true
    const user = userEvent.setup()
    render(
      <Popover defaultOpen sheetTitle="Menu">
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Menu">{rows}</PopoverContent>
      </Popover>,
    )
    row('First').focus()
    await user.keyboard('{ArrowDown}')
    expect(row('Second')).toHaveFocus()
  })

  it('go on from the row a button inside the menu follows', async () => {
    const user = userEvent.setup()
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Menu">{rows}</PopoverContent>
      </Popover>,
    )
    row('Edit second').focus()
    await user.keyboard('{ArrowDown}')
    expect(row('Third')).toHaveFocus()
    row('Edit second').focus()
    await user.keyboard('{ArrowUp}')
    expect(row('Second')).toHaveFocus()
  })

  it('leave a letter to go to the next row that starts with it, and round again', async () => {
    const user = userEvent.setup()
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <MenuPopoverContent aria-label="Menu">
          <PopoverMenuItem>Bold</PopoverMenuItem>
          <PopoverMenuItem>Ändern</PopoverMenuItem>
          <PopoverMenuItem disabled>Alias</PopoverMenuItem>
          <PopoverMenuItem>Archive</PopoverMenuItem>
          <input aria-label="Name" />
        </MenuPopoverContent>
      </Popover>,
    )
    row('Bold').focus()
    await user.keyboard('a')
    expect(row('Ändern')).toHaveFocus()
    await user.keyboard('A')
    expect(row('Archive')).toHaveFocus()
    await user.keyboard('a')
    expect(row('Ändern')).toHaveFocus()
    await user.keyboard('x{Control>}b{/Control}')
    expect(row('Ändern')).toHaveFocus()
    const name = screen.getByRole('textbox', { name: 'Name' })
    name.focus()
    await user.keyboard('b')
    expect(name).toHaveFocus()
    expect(name).toHaveValue('b')
  })

  it('stay with a text field, and with a menu that moves the focus itself', async () => {
    const user = userEvent.setup()
    render(
      <Popover defaultOpen>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent
          aria-label="Menu"
          onKeyDown={(e) => e.key === 'ArrowDown' && e.preventDefault()}
        >
          {rows}
        </PopoverContent>
      </Popover>,
    )
    const name = screen.getByRole('textbox', { name: 'Name' })
    name.focus()
    await user.keyboard('{Home}{ArrowUp}')
    expect(name).toHaveFocus()
    row('First').focus()
    await user.keyboard('{ArrowDown}')
    expect(row('First')).toHaveFocus()
  })

  it('leave the toolbar the menu was opened from where it is', async () => {
    function Bar() {
      const { containerRef, onKeyDown, onFocus } = useRovingTabindex()
      return (
        <div
          role="toolbar"
          tabIndex={-1}
          ref={containerRef}
          onKeyDown={onKeyDown}
          onFocus={onFocus}
        >
          <button type="button">Bold</button>
          <Popover defaultOpen>
            <PopoverTrigger>More</PopoverTrigger>
            <MenuPopoverContent aria-label="Menu">{rows}</MenuPopoverContent>
          </Popover>
        </div>
      )
    }
    const user = userEvent.setup()
    render(<Bar />)
    row('First').focus()
    await user.keyboard('{ArrowDown}')
    expect(row('Second')).toHaveFocus()
    // A key no row answers is not the toolbar's either.
    await user.keyboard('{ArrowRight}')
    expect(row('Second')).toHaveFocus()
  })
})
