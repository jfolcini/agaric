/**
 * The full-screen button on an inline picture: it opens and closes the viewer on
 * the picture, by click and by key, and nothing done to it or in the viewer
 * reaches the row the picture sits in.
 */

import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { OpenImageButton } from '@/components/rendering/OpenImageButton'
import { t } from '@/lib/i18n'

function mount() {
  const row = {
    onClick: vi.fn(),
    onKeyDown: vi.fn(),
    onContextMenu: vi.fn(),
    onTouchStart: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchEnd: vi.fn(),
  }
  const view = render(
    <div {...row}>
      <OpenImageButton src="blob:cat" label="a cat" />
    </div>,
  )
  const button = screen.getByRole('button', {
    name: t('attachment.openImageFullscreen', { filename: 'a cat' }),
  })
  return { ...view, row, button }
}

describe('OpenImageButton', () => {
  it('opens the picture full screen and Escape closes it, the row hearing neither', async () => {
    const user = userEvent.setup()
    const { row, button } = mount()
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(button)
    expect(screen.getByRole('dialog', { name: 'a cat' })).toBeVisible()
    expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', 'blob:cat')

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(row.onClick).not.toHaveBeenCalled()
  })

  it.each(['{Enter}', ' '])('opens on %j without the row taking the key', async (key) => {
    const user = userEvent.setup()
    const { row, button } = mount()
    button.focus()

    await user.keyboard(key)

    expect(screen.getByRole('dialog', { name: 'a cat' })).toBeVisible()
    expect(row.onKeyDown).not.toHaveBeenCalled()
    expect(row.onClick).not.toHaveBeenCalled()
  })

  it('leaves every other key to the row', () => {
    const { row, button } = mount()
    fireEvent.keyDown(button, { key: 'ArrowDown' })
    expect(row.onKeyDown).toHaveBeenCalledTimes(1)
  })

  it('keeps the viewer’s clicks and touches from the row', async () => {
    const user = userEvent.setup()
    const { row, button } = mount()
    await user.click(button)
    const picture = screen.getByTestId('lightbox-image')

    fireEvent.click(picture)
    fireEvent.contextMenu(picture)
    fireEvent.touchStart(picture)
    fireEvent.touchMove(picture)
    fireEvent.touchEnd(picture)

    for (const heard of [
      row.onClick,
      row.onContextMenu,
      row.onTouchStart,
      row.onTouchMove,
      row.onTouchEnd,
    ]) {
      expect(heard).not.toHaveBeenCalled()
    }
  })

  it('a press leaves the focus where it was, so the editor stays', () => {
    const { button } = mount()
    const press = createEvent.mouseDown(button)
    fireEvent(button, press)
    expect(press.defaultPrevented).toBe(true)
  })

  it('has no a11y violations', async () => {
    const { container } = mount()
    expect(await axe(container)).toHaveNoViolations()
  })
})
