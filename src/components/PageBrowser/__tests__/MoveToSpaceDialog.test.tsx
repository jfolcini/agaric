/** The dialog that asks which space a page goes to. */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { playExitAnimations } from '@/__tests__/helpers/exit-animation'
import { MoveToSpaceDialog } from '@/components/PageBrowser/MoveToSpaceDialog'

const WORK = { id: 'S2', name: 'Work', accent_color: null }
const HOME = { id: 'S3', name: 'Home', accent_color: 'accent-emerald' }
const onClose = vi.fn()
const onPick = vi.fn()
const dialogFor = (pageTitle: string | null) => (
  <MoveToSpaceDialog
    pageTitle={pageTitle}
    spaces={[WORK, HOME]}
    onClose={onClose}
    onPick={onPick}
  />
)

beforeEach(() => vi.clearAllMocks())

describe('MoveToSpaceDialog', () => {
  it('names the page, and moves it to the space picked', async () => {
    render(dialogFor('Plans'))
    const dialog = screen.getByRole('dialog', { name: 'Move “Plans” to' })
    expect(await axe(dialog)).toHaveNoViolations()
    await userEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(onPick.mock.calls).toEqual([[HOME]])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('has the colour of each space before its name', () => {
    render(dialogFor('Plans'))
    const dot = (name: string) =>
      screen.getByRole('button', { name }).querySelector<HTMLElement>('[aria-hidden]')?.style
        .backgroundColor
    expect(dot('Home')).toContain('--accent-emerald')
    // The default of a space without one.
    expect(dot('Work')).toContain('--accent-blue')
  })

  it('the arrow keys walk the spaces', async () => {
    render(dialogFor('Plans'))
    screen.getByRole('button', { name: 'Work' }).focus()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(onPick.mock.calls).toEqual([[HOME]])
  })

  it('Escape closes it and moves nothing', async () => {
    render(dialogFor('Plans'))
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onPick).not.toHaveBeenCalled()
  })

  it('gives the focus back to what had it when it opened', async () => {
    const { rerender } = render(
      <>
        <button type="button">Elsewhere</button>
        {dialogFor(null)}
      </>,
    )
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    const show = (pageTitle: string | null) =>
      rerender(
        <>
          <button type="button">Elsewhere</button>
          {dialogFor(pageTitle)}
        </>,
      )
    elsewhere.focus()
    show('Plans')
    expect(elsewhere).not.toHaveFocus()
    show(null)
    await waitFor(() => expect(elsewhere).toHaveFocus())
  })

  it('still names the page while it fades out', () => {
    playExitAnimations()
    const { rerender } = render(dialogFor('Plans'))
    const dialog = screen.getByRole('dialog')
    rerender(dialogFor(null))
    expect(dialog).toHaveAttribute('data-state', 'closed')
    expect(dialog).toHaveAccessibleName('Move “Plans” to')
  })
})
